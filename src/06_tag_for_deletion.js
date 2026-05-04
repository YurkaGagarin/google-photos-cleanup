/**
 * Script 06: Tag Duplicate Photos for Deletion
 * 
 * Adds #TO_DELETE tag to description of confirmed duplicate Flickr photos.
 * Uses mediaItems.patch via edit.appcreateddata scope.
 * 
 * Two categories from duplicate_pairs.json:
 *   DELETE_FLICKR → Flickr photo not in album → tag its description with #TO_DELETE_FLICKR
 *   DELETE_IPHONE → Flickr in album → we KEEP Flickr, but we can't tag iPhone via API
 *                   (iPhone was uploaded by Apple, not our app → no edit rights)
 *                   Instead: we ADD the Flickr photo's albumName to a deletion-tracker JSON
 * 
 * After this script:
 *   1. You search "#TO_DELETE_FLICKR" in Google Photos → select all → Move to Trash
 *   2. iPhone duplicates: handled separately (iCloud / manual)
 * 
 * Rate limits: Google Photos API → ~10,000 requests/day, ~1 req/sec safe rate
 * Batch strategy: 1 PATCH per photo, throttle to 3 req/sec, retry on 429
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import cliProgress from 'cli-progress';
import { getAuthClient } from './lib/google_auth.js';
import { formatBytes } from './lib/utils.js';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');

const TAG_FLICKR = '#TO_DELETE_FLICKR';
const PROGRESS_FILE = path.join(DATA_DIR, 'tag_progress.json');

// ─────────────────────────────────────────────
// API helpers
// ─────────────────────────────────────────────

async function patchMediaItemDescription(authClient, mediaItemId, newDescription) {
  const token = await authClient.getAccessToken();
  const accessToken = token.token;

  const url = `https://photoslibrary.googleapis.com/v1/mediaItems/${mediaItemId}?updateMask=description`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ description: newDescription }),
  });

  if (res.status === 429) {
    throw new Error('RATE_LIMITED');
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function tagWithRetry(authClient, mediaItemId, description, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await patchMediaItemDescription(authClient, mediaItemId, description);
      return { success: true };
    } catch (err) {
      if (err.message === 'RATE_LIMITED') {
        console.log(chalk.yellow(`\n  Rate limited, waiting 60s...`));
        await sleep(60000);
      } else if (attempt < maxRetries) {
        await sleep(2000 * attempt);
      } else {
        return { success: false, error: err.message };
      }
    }
  }
  return { success: false, error: 'Max retries exceeded' };
}

// ─────────────────────────────────────────────
// Load / save progress
// ─────────────────────────────────────────────

function loadProgress() {
  if (fs.existsSync(PROGRESS_FILE)) {
    return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
  }
  return { tagged: [], failed: [], skipped: [] };
}

function saveProgress(progress) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🏷️  Script 06: Tag Duplicates for Deletion'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  // Load data
  const spinner = ora('Loading dedup data...').start();
  const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'duplicate_pairs.json'), 'utf-8'));
  spinner.succeed(`Loaded ${data.duplicates.length} confirmed duplicates`);

  // Filter: only DELETE_FLICKR (these are app-created, so we can patch)
  const toTagFlickr = data.duplicates.filter(p => p.action === 'DELETE_FLICKR');
  const toKeepFlickr = data.duplicates.filter(p => p.action === 'DELETE_IPHONE');

  console.log(chalk.bold('\n📋 Plan:'));
  console.log(`   DELETE_FLICKR to tag:      ${chalk.red(toTagFlickr.length)} (will PATCH description)`);
  console.log(`   DELETE_IPHONE (info only): ${chalk.yellow(toKeepFlickr.length)} (iPhone photos — no API edit rights)`);

  // Save DELETE_IPHONE info to a separate report for manual handling
  const iphoneReport = path.join(REPORTS_DIR, 'iphone_duplicates.json');
  fs.writeFileSync(iphoneReport, JSON.stringify(
    toKeepFlickr.map(p => {
      // Extract year from sourceJsonPath (e.g. "Photos from 2024")
      let targetYear = null;
      if (p.match.sourceJsonPath) {
        const yearMatch = p.match.sourceJsonPath.match(/from (\d{4})/);
        if (yearMatch) targetYear = parseInt(yearMatch[1], 10);
      }

      return {
        flickrFile: p.flickr.filename,
        iphoneFile: p.match.filename,
        targetYear: targetYear,
        productUrl: p.flickr.productUrl,
        score: p.score,
        albumName: p.match.albumName,
      };
    }),
    null, 2
  ));
  console.log(chalk.dim(`\n   iPhone duplicates report → ${iphoneReport}`));

  // Confirm before proceeding
  console.log(chalk.bold.yellow('\n⚠️  About to PATCH descriptions of Flickr photos in Google Photos.'));
  console.log(chalk.dim(`   Tag to add: "${TAG_FLICKR}"`));
  console.log(chalk.dim(`   This is reversible — you can search & clear the tag anytime.`));
  console.log(chalk.dim(`   Progress saved to ${PROGRESS_FILE} — safe to interrupt & resume.\n`));

  // Load progress (resume support)
  const progress = loadProgress();
  const taggedIds = new Set(progress.tagged.map(t => t.mediaItemId));
  const failedIds = new Set(progress.failed.map(f => f.mediaItemId));
  const remaining = toTagFlickr.filter(p => !taggedIds.has(p.flickr.mediaItemId));
  
  console.log(`   Already tagged: ${chalk.green(taggedIds.size)}`);
  console.log(`   Remaining:      ${chalk.cyan(remaining.length)}`);
  console.log(`   Failed prev:    ${chalk.red(failedIds.size)}\n`);

  if (remaining.length === 0) {
    console.log(chalk.bold.green('✅ All photos already tagged! Nothing to do.'));
    printFinalInstructions(taggedIds.size, toKeepFlickr.length);
    return;
  }

  // Auth
  const authSpinner = ora('Authenticating...').start();
  const authClient = await getAuthClient();
  authSpinner.succeed('Authenticated');

  // Progress bar
  const bar = new cliProgress.SingleBar({
    format: `Tagging |${chalk.cyan('{bar}')}| {value}/{total} | ✅ {tagged} ❌ {failed} | {filename}`,
    barCompleteChar: '█',
    barIncompleteChar: '░',
  });

  bar.start(remaining.length, 0, { tagged: taggedIds.size, failed: progress.failed.length, filename: '' });

  // Handle Ctrl+C safely
  process.on('SIGINT', () => {
    console.log(chalk.bold.yellow('\n\n⚠️  Process interrupted. Saving progress...'));
    bar.stop();
    saveProgress(progress);
    console.log(chalk.green(`   Progress saved to ${PROGRESS_FILE}. Safe to exit.`));
    process.exit(130);
  });

  const RATE_MS = 400; // 2.5 req/sec (conservative)
  let sessionTagged = 0;
  let sessionFailed = 0;

  for (let i = 0; i < remaining.length; i++) {
    const pair = remaining[i];
    const { mediaItemId, filename } = pair.flickr;

    // Build new description: keep Flickr URL + FlickrMigration tag, add TO_DELETE tag
    const originalDesc = pair.flickr.description || '';
    const newDesc = originalDesc.trimEnd() + `\n${TAG_FLICKR}`;

    bar.update(i + 1, {
      tagged: taggedIds.size + sessionTagged,
      failed: progress.failed.length + sessionFailed,
      filename: filename.substring(0, 25),
    });

    const result = await tagWithRetry(authClient, mediaItemId, newDesc);

    if (result.success) {
      sessionTagged++;
      progress.tagged.push({ mediaItemId, filename, taggedAt: new Date().toISOString() });
    } else {
      sessionFailed++;
      progress.failed.push({ mediaItemId, filename, error: result.error });
      console.log(chalk.red(`\n  ❌ Failed: ${filename} — ${result.error}`));
    }

    // Save progress every 50 items
    if ((i + 1) % 50 === 0) {
      saveProgress(progress);
    }

    // Rate limiting
    await sleep(RATE_MS);
  }

  bar.stop();
  saveProgress(progress);

  // Final stats
  const totalTagged = progress.tagged.length;
  const totalFailed = progress.failed.length;

  console.log(chalk.bold('\n📊 Results:'));
  console.log(`   ✅ Tagged this session:  ${chalk.green(sessionTagged)}`);
  console.log(`   ✅ Total tagged ever:    ${chalk.green(totalTagged)}`);
  console.log(`   ❌ Failed:               ${chalk.red(totalFailed)}`);

  if (totalFailed > 0) {
    const failReport = path.join(REPORTS_DIR, 'tag_failures.json');
    fs.writeFileSync(failReport, JSON.stringify(progress.failed, null, 2));
    console.log(chalk.yellow(`\n   Failed items saved → ${failReport}`));
  }

  printFinalInstructions(totalTagged, toKeepFlickr.length);
}

function printFinalInstructions(taggedCount, iphoneCount) {
  console.log(chalk.bold.yellow('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  ✅ Tagging complete. Next steps:'));
  console.log(chalk.bold.yellow('═══════════════════════════════════════════'));
  console.log(chalk.bold(`\n  Step 1 — Delete tagged Flickr photos (${taggedCount}):`));
  console.log(`    1. Open Google Photos: https://photos.google.com`);
  console.log(`    2. In search bar, type: ${chalk.cyan(TAG_FLICKR)}`);
  console.log(`    3. Select all → Move to Trash`);
  console.log(chalk.bold(`\n  Step 2 — iPhone duplicates (${iphoneCount}):`));
  console.log(`    • File: reports/iphone_duplicates.json`);
  console.log(`    • These are Flickr-in-album photos whose iPhone copies need manual cleanup`);
  console.log(`    • We'll handle these in Phase 5 via iCloud comparison\n`);
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
