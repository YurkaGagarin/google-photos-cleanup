/**
 * Script 14: Orphan Deletion (based on proven Script 09 logic)
 * 
 * Searches for orphan photos by "basename" + Month + Year,
 * verifies via Info panel, then deletes using the same
 * reliable UI-click approach from Script 09.
 * 
 * Input:  data/final_delete_list.json
 * Output: logs/orphan_deletion_progress.json
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import readline from 'readline';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const LOGS_DIR = path.join(PROJECT_ROOT, 'logs');
const SCREENSHOTS_DIR = path.join(PROJECT_ROOT, 'screenshots');
const DELETE_LIST_FILE = path.join(DATA_DIR, 'final_delete_list.json');
const PROGRESS_FILE = path.join(LOGS_DIR, 'orphan_deletion_progress.json');

if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function promptWait(msg) {
  return new Promise(resolve => {
    rl.question(chalk.yellow(msg), input => resolve(input.trim().toLowerCase()));
  });
}

const delay = ms => new Promise(res => setTimeout(res, ms));

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function loadProgress() {
  if (fs.existsSync(PROGRESS_FILE)) {
    const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
    if (!p.deleted) p.deleted = [];
    if (!p.skipped) p.skipped = [];
    if (!p.failed) p.failed = [];
    if (!p.excluded) p.excluded = []; // Intentionally skipped by user (never reset)
    return p;
  }
  return { deleted: [], skipped: [], failed: [], excluded: [] };
}

function saveProgress(progress) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

// ─────────────────────────────────────────────
// Build search URLs (three-stage funnel):
//   Stage 1: "IMG_1057" Jan 2019  (quoted + month + year — most precise)
//   Stage 2: IMG_1057 Jan 2019    (unquoted + month + year)
//   Stage 3: IMG_1057 2019        (unquoted + year only — widest)
// ─────────────────────────────────────────────

function buildSearchStrategies(item) {
  const baseName = item.filename.split('.')[0];
  const strategies = [];
  
  // Determine month name
  let monthName = null;
  if (item.date && item.date !== 'Unknown') {
    const monthIndex = parseInt(item.date.split('-')[1], 10) - 1;
    if (monthIndex >= 0 && monthIndex <= 11) {
      monthName = MONTH_NAMES[monthIndex];
    }
  }
  
  // Stage 1: "basename" + Month + Year (quoted, most precise)
  const s1parts = [`"${baseName}"`];
  if (monthName) s1parts.push(monthName);
  if (item.year) s1parts.push(item.year);
  strategies.push({
    label: s1parts.join(' '),
    query: s1parts.join(' '),
    url: `https://photos.google.com/search/${encodeURIComponent(s1parts.join(' '))}`
  });
  
  // Stage 2: basename + Month + Year (unquoted)
  const s2parts = [baseName];
  if (monthName) s2parts.push(monthName);
  if (item.year) s2parts.push(item.year);
  strategies.push({
    label: s2parts.join(' '),
    query: s2parts.join(' '),
    url: `https://photos.google.com/search/${encodeURIComponent(s2parts.join(' '))}`
  });
  
  // Stage 3: basename + Year only (unquoted, widest net)
  const s3parts = [baseName];
  if (item.year) s3parts.push(item.year);
  strategies.push({
    label: s3parts.join(' '),
    query: s3parts.join(' '),
    url: `https://photos.google.com/search/${encodeURIComponent(s3parts.join(' '))}`
  });
  
  return strategies;
}

// ─────────────────────────────────────────────
// Extract photo URLs from search results page
// (Directly from Script 09)
// ─────────────────────────────────────────────

async function extractPhotoUrls(page) {
  const links = await page.$$('a');
  const urls = [];
  for (const link of links) {
    const href = await page.evaluate(el => el.getAttribute('href'), link);
    if (href && href.includes('/photo/')) {
      const absoluteUrl = href.startsWith('http') ? href : `https://photos.google.com${href.startsWith('.') ? href.substring(1) : href}`;
      urls.push(absoluteUrl);
    }
  }
  return urls;
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🗑️  Script 14: Orphan Deletion'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  if (!fs.existsSync(DELETE_LIST_FILE)) {
    console.error(chalk.red('❌ final_delete_list.json not found!'));
    process.exit(1);
  }

  const items = JSON.parse(fs.readFileSync(DELETE_LIST_FILE, 'utf-8'));
  let progress = loadProgress();

  // On resume: retry failed and skipped from previous run. deleted/excluded are permanent.
  progress.failed = [];
  progress.skipped = [];

  const remaining = items.filter(it =>
    !progress.deleted.includes(it.filename) &&
    !progress.excluded.includes(it.filename)
  );

  console.log(`📋 Total items in master list: ${items.length}`);
  console.log(`📋 Already deleted:  ${progress.deleted.length}`);
  console.log(`📋 User excluded:    ${progress.excluded.length} (permanent)`);
  console.log(`📋 Remaining to process: ${remaining.length}\n`);

  if (remaining.length === 0) {
    console.log(chalk.green('✅ All items already processed!'));
    process.exit(0);
  }

  const browser = await puppeteer.launch({
    headless: false,
    userDataDir: path.join(DATA_DIR, 'chrome_profile'),
    defaultViewport: null,
    args: ['--start-maximized']
  });

  const page = await browser.newPage();
  await page.setDefaultNavigationTimeout(90000);
  
  await page.goto('https://photos.google.com', { waitUntil: 'domcontentloaded' });
  await promptWait('❓ Log in to Google Photos. When you see your photos grid, press ENTER here...');

  let autoMode = false;

  for (let i = 0; i < remaining.length; i++) {
    const item = remaining[i];
    const filename = item.filename;
    const targetYear = item.year ? String(item.year) : null;

    console.log(chalk.blue(`\n[${i+1}/${remaining.length}] 🔍 Searching for: ${filename} (${item.date})`));

    try {
      // 🎲 Random delay between searches to avoid rate limiting (3-8 sec)
      const jitter = 3000 + Math.floor(Math.random() * 5000);
      await delay(jitter);

      // ── Funnel search (3 stages) ──
      const strategies = buildSearchStrategies(item);
      const stageResults = []; // { strategy, urls, count }

      let earlyMatch = null; // If exactly 1 result at any stage

      for (let s = 0; s < strategies.length; s++) {
        const strategy = strategies[s];
        console.log(chalk.dim(`   🔎 Stage ${s+1}: ${strategy.label}`));
        await page.goto(strategy.url, { waitUntil: 'domcontentloaded' });

        try {
          await page.waitForSelector('a[href*="/photo/"]', { timeout: 15000 });
        } catch (e) {
          // no results
        }

        const urls = await extractPhotoUrls(page);
        console.log(chalk.dim(`      → ${urls.length} result(s)`));

        if (urls.length === 1) {
          console.log(chalk.green(`   ✨ Exactly 1 result at Stage ${s+1}! Going to verify.`));
          earlyMatch = { strategy, urls };
          break;
        }

        if (urls.length > 0) {
          stageResults.push({ strategy, urls, count: urls.length });
        }
      }

      // Determine which URLs to check
      let photoUrls = [];
      let chosenLabel = '';

      if (earlyMatch) {
        photoUrls = earlyMatch.urls;
        chosenLabel = earlyMatch.strategy.label;
      } else if (stageResults.length > 0) {
        // Pick the strategy with the fewest results
        stageResults.sort((a, b) => a.count - b.count);
        const best = stageResults[0];
        console.log(chalk.dim(`   🏆 Best strategy: "${best.strategy.label}" (${best.count} results). Re-loading...`));
        
        // Re-navigate to the best strategy to get fresh URLs
        await page.goto(best.strategy.url, { waitUntil: 'domcontentloaded' });
        try {
          await page.waitForSelector('a[href*="/photo/"]', { timeout: 15000 });
        } catch (e) {}
        photoUrls = await extractPhotoUrls(page);
        chosenLabel = best.strategy.label;
      }

      if (photoUrls.length === 0) {
        console.log(chalk.red(`   ⚠️ Not found with any strategy: ${filename}.`));
        const screenshotPath = path.join(SCREENSHOTS_DIR, `failed_search_${filename.replace(/[^a-z0-9]/gi, '_')}.png`);
        await page.screenshot({ path: screenshotPath });
        progress.failed.push(filename);
        saveProgress(progress);
        continue;
      }

      // ── Check each search result (max 10) ──
      let deletedOne = false;
      const maxCheck = Math.min(photoUrls.length, 10);
      if (photoUrls.length > 1) {
        console.log(chalk.dim(`   Checking ${maxCheck} result(s) from: ${chosenLabel}`));
      }
      for (let t = 0; t < maxCheck; t++) {
        if (maxCheck > 1) console.log(chalk.dim(`   Checking item #${t+1}/${maxCheck}...`));
        
        await page.goto(photoUrls[t], { waitUntil: 'domcontentloaded' });
        const isVideo = filename.toLowerCase().endsWith('.mov') || filename.toLowerCase().endsWith('.mp4');
        await delay(isVideo ? 6000 : 3000);

        // Focus document body to ensure hotkeys work
        await page.mouse.click(500, 500);
        await delay(500);

        // 1. Try keypress 'i'
        await page.keyboard.press('i');
        await delay(1500);

        // 2. Fallback: Click "Info" button ONLY if panel didn't open
        const panelAlreadyOpen = await page.evaluate((fn) => {
          const text = document.body.innerText || '';
          return text.includes(fn) || text.includes(fn.split('.')[0]);
        }, filename);

        if (!panelAlreadyOpen) {
          await page.evaluate(() => {
            const infoBtn = Array.from(document.querySelectorAll('button'))
              .find(el => el.getAttribute('aria-label') === 'Open info' || 
                          el.getAttribute('aria-label') === 'Информация');
            if (infoBtn) infoBtn.click();
          });
          await delay(2000);
        }

        // ── Polling for Info panel data to load (up to 12 tries × 1s) ──
        let panelData = { description: '', fullText: '' };
        for (let tries = 0; tries < 12; tries++) {
          await delay(1000);
          panelData = await page.evaluate((expectedFilename) => {
            const bodyText = document.body.innerText || '';
            
            const filenameIdx = bodyText.indexOf(expectedFilename);
            if (filenameIdx === -1) {
              const baseName = expectedFilename.split('.')[0];
              const baseIdx = bodyText.indexOf(baseName);
              if (baseIdx === -1) return { description: '', fullText: '' };
              
              const start = Math.max(0, baseIdx - 500);
              const end = Math.min(bodyText.length, baseIdx + 500);
              return { description: '', fullText: bodyText.substring(start, end) };
            }
            
            const start = Math.max(0, filenameIdx - 500);
            const end = Math.min(bodyText.length, filenameIdx + 500);
            const contextText = bodyText.substring(start, end);
            
            const descText = contextText.includes('#FlickrMigration') ? '#FlickrMigration' :
                             contextText.includes('Flickr:') ? 'Flickr:' : '';
            
            return { description: descText, fullText: contextText };
          }, filename);

          if (!panelData.fullText) {
            if (tries === 11) {
              await page.screenshot({ path: path.join(SCREENSHOTS_DIR, `failed_sidebar_${filename.replace(/[^a-z0-9]/gi, '_')}.png`) });
            }
            continue;
          }

          // Check if we have what we need to proceed
          if (targetYear) {
            const yearRegex = new RegExp(`\\b${targetYear}\\b`);
            if (yearRegex.test(panelData.fullText) || panelData.description) break;
          } else {
            break;
          }
        }

        // ── Skip if Flickr ──
        const isMigration = panelData.description.includes('#FlickrMigration') || panelData.description.includes('Flickr:');
        if (isMigration) {
          console.log(chalk.yellow(`   ⏩ SKIP: Found #FlickrMigration tag. Keeping this original.`));
          continue;
        }

        // ── MANDATORY: Verify filename exists in Info panel ──
        const baseName = filename.split('.')[0];
        if (!panelData.fullText.includes(filename) && !panelData.fullText.includes(baseName)) {
          console.log(chalk.dim(`   ⏩ Item #${t+1}: wrong file ("${baseName}" not in panel).`));
          // Close Info panel before moving to next
          await page.keyboard.press('i');
          await delay(300);
          continue;
        }

        // ── MANDATORY: Verify year in Info panel (no year = no delete) ──
        if (!targetYear) {
          console.log(chalk.yellow(`   ⏩ SKIP: No year metadata available. Cannot verify. Skipping.`));
          continue;
        }
        const yearRegex = new RegExp(`\\b${targetYear}\\b`);
        if (!yearRegex.test(panelData.fullText)) {
          console.log(chalk.dim(`   ⏩ Item #${t+1}: filename match but year ${targetYear} not found.`));
          if (panelData.fullText) {
            const cleanText = panelData.fullText.replace(/\n/g, ' ').substring(0, 150);
            console.log(chalk.dim(`      [Seen in Sidebar]: ${cleanText}...`));
          }
          // Close Info panel before moving to next
          await page.keyboard.press('i');
          await delay(300);
          continue;
        }

        console.log(chalk.bold.red(`   🎯 TARGET FOUND: Filename ✓ + Year ${targetYear} ✓`));

        // ── Manual confirmation / Autopilot ──
        if (!autoMode) {
          const answer = await promptWait(`   ❓ DELETE ${filename}? (j/Enter = Yes, n = Exclude permanently, a = ALL / Autopilot): `);
          if (answer === 'n') {
            console.log(chalk.magenta('   🚫 Excluded permanently. Will never be retried.'));
            if (!progress.excluded.includes(filename)) {
              progress.excluded.push(filename);
            }
            saveProgress(progress);
            break; // Break out of photoUrls loop
          }
          if (answer === 'a') {
            autoMode = true;
            console.log(chalk.bold.green('   🚀 AUTOPILOT ENABLED!'));
          }
        }

        // ── Delete action via UI clicks (proven logic from Script 09) ──
        console.log(chalk.dim('   🗑 Triggering delete via UI...'));
        
        const deleteTriggered = await page.evaluate(() => {
          const deleteLabels = ['Delete', 'Удалить', 'Move to bin', 'Move to trash', 'Переместить в корзину'];
          let deleteBtn = null;
          
          const buttons = Array.from(document.querySelectorAll('button'));
          for (const label of deleteLabels) {
            deleteBtn = buttons.find(b => 
                (b.getAttribute('aria-label') === label) || 
                (b.getAttribute('title') === label) || 
                (b.getAttribute('data-tooltip') === label)
            );
            if (deleteBtn) break;
          }

          // Fallback: find trash icon via SVG path
          if (!deleteBtn) {
            const svgs = Array.from(document.querySelectorAll('svg path'));
            const trash = svgs.find(p => p.getAttribute('d') && (p.getAttribute('d').includes('M6 19c0') || p.getAttribute('d').includes('V7H6v12')));
            if (trash) deleteBtn = trash.closest('button') || trash.closest('[role="button"]') || trash.parentElement;
          }

          if (deleteBtn) {
            deleteBtn.click();
            return true;
          }
          return false;
        });

        if (!deleteTriggered) {
          const debugData = await page.evaluate(() => {
            const allButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
            return allButtons.map(b => b.getAttribute('aria-label') || b.getAttribute('title') || b.getAttribute('data-tooltip') || 'unlabeled').filter(l => l !== 'unlabeled').join(' | ');
          });
          throw new Error('Could not find Delete button in UI. Available buttons: ' + debugData);
        }

        // ── Wait for confirmation dialog ──
        console.log(chalk.dim('   ⏳ Waiting for confirmation dialog...'));
        try {
          await page.waitForFunction(() => {
            const confirmTexts = ['Move to trash', 'Move to bin', 'Переместить в корзину', 'Delete', 'Удалить'];
            const buttons = Array.from(document.querySelectorAll('button'));
            return buttons.some(b => b.innerText && confirmTexts.some(text => b.innerText.toLowerCase().includes(text.toLowerCase())));
          }, { timeout: 8000 });
        } catch (e) {
          throw new Error('Confirmation dialog did not appear in time');
        }

        const confirmed = await page.evaluate(() => {
          const confirmTexts = ['Move to trash', 'Move to bin', 'Переместить в корзину', 'Delete', 'Удалить'];
          const buttons = Array.from(document.querySelectorAll('button'));
          for (const btn of buttons) {
            if (btn.innerText && confirmTexts.some(text => btn.innerText.toLowerCase().includes(text.toLowerCase()))) {
              btn.click();
              return true;
            }
          }
          return false;
        });

        if (confirmed) {
          console.log(chalk.green(`   ✅ Deleted via UI click.`));
        } else {
          throw new Error('Could not click confirmation button in dialog');
        }

        await delay(2500); // Wait for the toast and transition
        deletedOne = true;
      }

      // ── Update progress ──
      if (deletedOne) {
        if (!progress.deleted.includes(filename)) {
          progress.deleted.push(filename);
        }
        saveProgress(progress);
      } else {
        if (!progress.skipped.includes(filename)) {
          progress.skipped.push(filename);
        }
        saveProgress(progress);
      }

    } catch (err) {
      console.log(chalk.red(`   ❌ Error for ${filename}: ${err.message}`));
      progress.failed.push(filename);
      saveProgress(progress);
    }
  }

  // ── Summary ──
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🏁 Orphan Deletion Finished'));
  console.log(chalk.bold('═══════════════════════════════════════════'));
  console.log(`   ✅ Deleted:          ${chalk.green(progress.deleted.length)}`);
  console.log(`   🚫 User excluded:    ${chalk.magenta(progress.excluded.length)} (permanent)`);
  console.log(`   ⏩ Auto-skipped:     ${chalk.yellow(progress.skipped.length)} (year mismatch etc)`);
  console.log(`   ❌ Failed:           ${chalk.red(progress.failed.length)} (will retry next run)`);

  await browser.close();
  rl.close();
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
