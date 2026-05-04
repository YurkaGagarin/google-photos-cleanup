/**
 * Script 04: Deduplication Engine
 * 
 * Compares FlickrMigration photos (28,582) against the full Takeout index (51,503)
 * to identify duplicate pairs and determine which version to keep/delete.
 * 
 * Strategy:
 *   1. Load both datasets
 *   2. Build day-indexed lookup of NON-Flickr Takeout photos (iPhone + unknown)
 *   3. For each FlickrMigration photo, find best match via Scoring Engine
 *   4. Apply hierarchy:
 *      - Flickr IN album → KEEP Flickr, mark iPhone for deletion
 *      - Flickr NOT in album → KEEP iPhone, mark Flickr for deletion
 *   5. Handle edge cases: -edited, Live Photos
 *   6. Output: data/duplicate_pairs.json + data/dedup_summary.json
 * 
 * Data findings (from analysis):
 *   - 28,597 Flickr photos exist in both API and Takeout (100% overlap)
 *   - 19,991 iPhone photos + 2,915 unknown device
 *   - ~4,765 exact date matches (±2s), ~4,358 close matches (±2min)
 *   - ~19,474 Flickr photos have NO matching iPhone photo by date
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import cliProgress from 'cli-progress';
import { calculateScore, findBestMatch } from './lib/scoring.js';
import { normalizeDate, extractBaseName, formatBytes, isEdited, isLivePhotoVideo } from './lib/utils.js';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');

// ─────────────────────────────────────────────
// Load data
// ─────────────────────────────────────────────

function loadData() {
  const spinner = ora('Loading datasets...').start();

  const flickrPhotos = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'flickr_photos.json'), 'utf-8'));
  const albumMap = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'album_map.json'), 'utf-8'));
  const takeoutIndex = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'takeout_index.json'), 'utf-8'));

  // Build album lookup: mediaItemId → album names
  const albumLookup = {};
  for (const [mediaItemId, albums] of Object.entries(albumMap)) {
    albumLookup[mediaItemId] = albums;
  }

  // Filter Takeout: only NON-FlickrMigration photos are potential "other versions"
  const nonFlickrTakeout = takeoutIndex.filter(
    p => !(p.description && p.description.includes('#FlickrMigration'))
  );

  spinner.succeed(
    `Loaded: ${flickrPhotos.length} Flickr | ${nonFlickrTakeout.length} non-Flickr Takeout | ${Object.keys(albumLookup).length} album entries`
  );

  return { flickrPhotos, albumLookup, nonFlickrTakeout, takeoutIndex };
}

// ─────────────────────────────────────────────
// Build day index for fast lookup
// ─────────────────────────────────────────────

function buildDayIndex(photos) {
  const spinner = ora('Building day-based index...').start();
  const index = {};

  for (const photo of photos) {
    const ts = photo.photoTakenTime || photo.creationTime;
    if (!ts) continue;

    const day = new Date(ts * 1000).toISOString().slice(0, 10);
    if (!index[day]) index[day] = [];
    index[day].push(photo);
  }

  const days = Object.keys(index).length;
  spinner.succeed(`Day index: ${days} unique days, ${photos.length} photos`);
  return index;
}

// ─────────────────────────────────────────────
// Get candidates from day index (±1 day)
// ─────────────────────────────────────────────

function getCandidates(dayIndex, dateValue) {
  const date = normalizeDate(dateValue);
  if (!date) return [];

  const candidates = [];
  for (let offset = -1; offset <= 1; offset++) {
    const d = new Date(date.getTime() + offset * 86400000);
    const key = d.toISOString().slice(0, 10);
    if (dayIndex[key]) {
      candidates.push(...dayIndex[key]);
    }
  }
  return candidates;
}

// ─────────────────────────────────────────────
// Determine action based on hierarchy
// ─────────────────────────────────────────────

function determineAction(flickrPhoto, matchedPhoto, albumLookup) {
  const isInAlbum = !!albumLookup[flickrPhoto.mediaItemId];

  // Protection: never delete edited versions
  if (matchedPhoto && isEdited(matchedPhoto.filename)) {
    return {
      action: 'KEEP_BOTH',
      reason: 'Matched photo is an edited version — protected',
      deleteTarget: null,
    };
  }

  // Protection: never delete Live Photo video components
  if (matchedPhoto && isLivePhotoVideo(matchedPhoto.filename)) {
    return {
      action: 'KEEP_BOTH',
      reason: 'Matched photo is a Live Photo video — protected',
      deleteTarget: null,
    };
  }

  if (isInAlbum) {
    // Flickr version is in an album → rich metadata, KEEP Flickr, DELETE iPhone
    return {
      action: 'DELETE_IPHONE',
      reason: `Flickr in album → keep Flickr (richer metadata), delete iPhone version`,
      deleteTarget: 'iphone',
    };
  } else {
    // Flickr version NOT in album → iPhone likely higher quality, KEEP iPhone, DELETE Flickr
    return {
      action: 'DELETE_FLICKR',
      reason: `Flickr not in album → keep iPhone (higher quality), delete Flickr`,
      deleteTarget: 'flickr',
    };
  }
}

// ─────────────────────────────────────────────
// Main deduplication engine
// ─────────────────────────────────────────────

async function runDedup() {
  console.log(chalk.bold('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  🔍 Script 04: Deduplication Engine'));
  console.log(chalk.bold('═══════════════════════════════════════\n'));

  // Load data
  const { flickrPhotos, albumLookup, nonFlickrTakeout } = loadData();

  // Build day index from non-Flickr Takeout photos
  const dayIndex = buildDayIndex(nonFlickrTakeout);

  // Process each Flickr photo
  console.log(chalk.bold('\n🔄 Running deduplication...\n'));

  const bar = new cliProgress.SingleBar({
    format: `Dedup |${chalk.cyan('{bar}')}| {value}/{total} | matches: {matches}`,
    barCompleteChar: '█',
    barIncompleteChar: '░',
  });

  bar.start(flickrPhotos.length, 0, { matches: 0 });

  const results = {
    duplicates: [],       // Score ≥ 100: confirmed duplicates
    needsPhash: [],       // Score 50-99: need visual verification
    noMatch: [],          // Score < 50: no duplicate found
    protected: [],        // Edited or Live Photo — kept both
  };

  const stats = {
    deleteFlickr: 0,
    deleteIphone: 0,
    keepBoth: 0,
    noMatch: 0,
    needsPhash: 0,
  };

  let matchCount = 0;

  for (let i = 0; i < flickrPhotos.length; i++) {
    const flickr = flickrPhotos[i];

    // Prepare for scoring: need { filename, date } format
    const flickrForScoring = {
      filename: flickr.filename,
      date: flickr.creationTime, // ISO string from API
    };

    // Get candidates from ±1 day window
    const candidates = getCandidates(dayIndex, flickr.creationTime);

    // Prepare candidates for scoring
    const candidatesForScoring = candidates.map(c => ({
      ...c,
      date: c.photoTakenTime, // Unix timestamp from Takeout
    }));

    // Find best match
    const { bestMatch, score, breakdown, needsPhash } = findBestMatch(flickrForScoring, candidatesForScoring);

    if (score >= 100) {
      // Confirmed duplicate
      const decision = determineAction(flickr, bestMatch, albumLookup);

      if (decision.action === 'KEEP_BOTH') {
        results.protected.push({
          flickr: { mediaItemId: flickr.mediaItemId, filename: flickr.filename },
          match: { filename: bestMatch.filename, deviceType: bestMatch.deviceType },
          score,
          breakdown,
          reason: decision.reason,
        });
        stats.keepBoth++;
      } else {
        results.duplicates.push({
          flickr: {
            mediaItemId: flickr.mediaItemId,
            filename: flickr.filename,
            productUrl: flickr.productUrl,
            inAlbum: !!albumLookup[flickr.mediaItemId],
          },
          match: {
            filename: bestMatch.filename,
            deviceType: bestMatch.deviceType,
            albumName: bestMatch.albumName,
            sourceJsonPath: bestMatch.sourceJsonPath,
          },
          score,
          breakdown,
          action: decision.action,
          reason: decision.reason,
          deleteTarget: decision.deleteTarget,
        });

        if (decision.deleteTarget === 'flickr') stats.deleteFlickr++;
        else stats.deleteIphone++;
      }
      matchCount++;
    } else if (needsPhash) {
      // Needs phash verification
      results.needsPhash.push({
        flickr: {
          mediaItemId: flickr.mediaItemId,
          filename: flickr.filename,
          productUrl: flickr.productUrl,
        },
        match: {
          filename: bestMatch.filename,
          deviceType: bestMatch.deviceType,
        },
        score,
        breakdown,
      });
      stats.needsPhash++;
      matchCount++;
    } else {
      // No match
      results.noMatch.push({
        mediaItemId: flickr.mediaItemId,
        filename: flickr.filename,
        inAlbum: !!albumLookup[flickr.mediaItemId],
        bestScore: score,
      });
      stats.noMatch++;
    }

    bar.update(i + 1, { matches: matchCount });
  }

  bar.stop();

  // ─────────────────────────────────────────────
  // Statistics
  // ─────────────────────────────────────────────

  console.log(chalk.bold('\n📊 Deduplication Results:'));
  console.log(`   Total Flickr photos analyzed:  ${chalk.cyan(flickrPhotos.length)}`);
  console.log(`   ────────────────────────────────────`);
  console.log(`   ✅ Confirmed duplicates (≥100):  ${chalk.green(results.duplicates.length)}`);
  console.log(`      → Delete Flickr:             ${chalk.red(stats.deleteFlickr)}`);
  console.log(`      → Delete iPhone:             ${chalk.red(stats.deleteIphone)}`);
  console.log(`   🔶 Needs phash (50-99):          ${chalk.yellow(stats.needsPhash)}`);
  console.log(`   🛡️  Protected (edited/Live):      ${chalk.blue(stats.keepBoth)}`);
  console.log(`   ⚪ No match found:               ${chalk.dim(stats.noMatch)}`);

  // Score distribution for confirmed duplicates
  const scoreDist = {};
  results.duplicates.forEach(d => {
    const bucket = Math.floor(d.score / 10) * 10;
    scoreDist[bucket] = (scoreDist[bucket] || 0) + 1;
  });
  console.log(chalk.bold('\n📈 Score Distribution (confirmed):'));
  Object.entries(scoreDist).sort((a, b) => a[0] - b[0]).forEach(([bucket, count]) => {
    console.log(`   ${bucket}-${parseInt(bucket) + 9}: ${count}`);
  });

  // ─────────────────────────────────────────────
  // Save results
  // ─────────────────────────────────────────────

  const outputPairs = path.join(DATA_DIR, 'duplicate_pairs.json');
  const outputSummary = path.join(DATA_DIR, 'dedup_summary.json');

  fs.writeFileSync(outputPairs, JSON.stringify(results, null, 2));
  console.log(chalk.green(`\n💾 Full results → ${outputPairs} (${formatBytes(Buffer.byteLength(JSON.stringify(results, null, 2)))})`));

  const summary = {
    timestamp: new Date().toISOString(),
    totalFlickrAnalyzed: flickrPhotos.length,
    confirmedDuplicates: results.duplicates.length,
    deleteFlickr: stats.deleteFlickr,
    deleteIphone: stats.deleteIphone,
    needsPhash: stats.needsPhash,
    protected: stats.keepBoth,
    noMatch: stats.noMatch,
    scoreDist,
  };
  fs.writeFileSync(outputSummary, JSON.stringify(summary, null, 2));
  console.log(chalk.green(`💾 Summary → ${outputSummary}`));

  console.log(chalk.bold.yellow('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  ✅ Deduplication complete'));
  console.log(chalk.bold.yellow('═══════════════════════════════════════'));
  console.log(`  Next step: npm run 05:report\n`);

  return results;
}

runDedup().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
