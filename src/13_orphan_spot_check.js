/**
 * Script 13: Orphan Spot Check
 * 
 * Opens 20 random orphan candidates in Google Photos via Puppeteer
 * and takes screenshots for visual verification before mass deletion.
 * 
 * Input:  data/orphan_candidates.json
 * Output: screenshots/spot_check/
 *         reports/orphan_spot_check.html
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import readline from 'readline';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');
const SCREENSHOTS_DIR = path.join(PROJECT_ROOT, 'screenshots', 'spot_check');
const CANDIDATES_FILE = path.join(DATA_DIR, 'orphan_candidates.json');

if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const promptWait = msg => new Promise(resolve => rl.question(chalk.yellow(msg), input => resolve(input.trim().toLowerCase())));
const delay = ms => new Promise(res => setTimeout(res, ms));

const SAMPLE_SIZE = 20;

// ─────────────────────────────────────────────
// Shuffle array (Fisher-Yates)
// ─────────────────────────────────────────────

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ─────────────────────────────────────────────
async function findAndScreenshotOrphan(page, item, outputPath) {
  const filename = item.filename;
  const targetYear = item.year;
  const baseName = filename.split('.')[0]; 
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  let targetMonth = '';
  if (item.date && item.date !== 'Unknown') {
    const monthIndex = parseInt(item.date.split('-')[1], 10) - 1;
    if (monthIndex >= 0 && monthIndex <= 11) {
      targetMonth = monthNames[monthIndex];
    }
  }

  // URL Encode the search query (e.g. '"IMG_1057" Jan 2019')
  const searchTerms = [`"${baseName}"`];
  if (targetMonth) searchTerms.push(targetMonth);
  if (targetYear) searchTerms.push(targetYear);
  
  const searchQuery = encodeURIComponent(searchTerms.join(' '));
  const searchUrl = `https://photos.google.com/search/${searchQuery}`;
  
  await page.goto(searchUrl, { waitUntil: 'domcontentloaded' });
  
  try {
    await page.waitForSelector('a[href*="/photo/"]', { timeout: 20000 });
  } catch (e) {
    return false; // No results
  }

  // Get ALL photo URLs from search results
  const photoUrls = await page.evaluate(() => {
    const links = document.querySelectorAll('a[href*="/photo/"]');
    return [...links].map(link => {
      const href = link.getAttribute('href');
      return href.startsWith('http') ? href : `https://photos.google.com${href.startsWith('.') ? href.substring(1) : href}`;
    });
  });

  for (const url of photoUrls) {
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    // ⏳ Dynamic delay: videos need more time for UI to load
    const isVideo = filename.toLowerCase().endsWith('.mov') || filename.toLowerCase().endsWith('.mp4');
    await delay(isVideo ? 5000 : 3000);

    // Focus document body to ensure hotkeys work
    await page.mouse.click(500, 500);
    await delay(500);

    // Check if panel is open
    let panelAlreadyOpen = await page.evaluate((fn) => {
      const text = document.body.innerText || '';
      return text.includes(fn) || text.includes(fn.split('.')[0]);
    }, filename);

    if (!panelAlreadyOpen) {
      await page.keyboard.press('i');
      await delay(1500);
      
      // Fallback: Click "Info" button if panel didn't open
      panelAlreadyOpen = await page.evaluate((fn) => {
        const text = document.body.innerText || '';
        return text.includes(fn) || text.includes(fn.split('.')[0]);
      }, filename);

      if (!panelAlreadyOpen) {
        await page.evaluate(() => {
          const infoBtn = Array.from(document.querySelectorAll('button'))
            .find(el => el.getAttribute('aria-label') === 'Open info' || el.getAttribute('aria-label') === 'Информация');
          if (infoBtn) infoBtn.click();
        });
        await delay(2000);
      }
    }
    
    // Polling for Info panel data to load (Context Window Extraction)
    let pageText = '';
    for (let poll = 0; poll < 8; poll++) {
      await delay(1000);
      pageText = await page.evaluate((expectedFilename) => {
        const bodyText = document.body.innerText || '';
        const baseName = expectedFilename.split('.')[0];
        
        const filenameIdx = bodyText.indexOf(expectedFilename);
        const baseIdx = bodyText.indexOf(baseName);
        
        const targetIdx = filenameIdx !== -1 ? filenameIdx : baseIdx;
        if (targetIdx === -1) return '';
        
        // Extract ~500 chars around the filename (Info panel context)
        const start = Math.max(0, targetIdx - 500);
        const end = Math.min(bodyText.length, targetIdx + 500);
        return bodyText.substring(start, end);
      }, filename);
      
      if (pageText.length > 0) break;
    }

    // 🚫 Immediate Rejection: If the photo is from Flickr, skip it entirely
    if (pageText.includes('Flickr:') || pageText.includes('#FlickrMigration')) {
      console.log(chalk.yellow(`   ⏭️  Skipping: Found Flickr tag in description.`));
      continue;
    }

    // Strict year matching using regex to ensure it's a standalone year (e.g. " 2018 " or "2018,")
    const yearStr = String(targetYear);
    const regex = new RegExp(`(?:^|\\s|,|\\.)${yearStr}(?:\\s|,|\\.|$)`);
    
    if (regex.test(pageText) || !targetYear) {
      // 🎯 Match found! Take screenshot.
      
      // Try to close info panel for a cleaner screenshot, but don't fail if we can't
      try {
        await page.keyboard.press('i');
        await delay(1000);
      } catch (e) {}

      // Try to ensure image is loaded before screenshot
      try {
        await page.waitForSelector('img[data-latest-bg], img[aria-hidden="true"]', { timeout: 10000 });
      } catch (e) {}
      
      await delay(1500);
      await page.screenshot({ path: outputPath, fullPage: false });
      return true;
    }
    
    // Year didn't match, try next photo URL
  }

  return false;
}

// ─────────────────────────────────────────────
// Generate HTML gallery
// ─────────────────────────────────────────────

function generateReport(results) {
  const cards = results.map((r, i) => {
    const statusClass = r.found ? 'found' : 'missing';
    const statusLabel = r.found ? '📸 Found in Google Photos' : '❓ Not found (may be already deleted)';
    
    return `
    <div class="card ${statusClass}">
      <div class="card-header">
        <span class="badge">#${i + 1}</span>
        <span class="filename">${r.filename}</span>
        <span class="date">${r.date}</span>
        <span class="status">${statusLabel}</span>
      </div>
      ${r.found ? `<img src="../screenshots/spot_check/${r.screenshotFile}" alt="${r.filename}" loading="lazy">` : '<div class="no-image">No screenshot available</div>'}
    </div>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Orphan Spot Check</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Inter', -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px; }
    h1 { text-align: center; margin-bottom: 8px; font-size: 1.8rem; }
    .summary { text-align: center; margin-bottom: 32px; color: #94a3b8; font-size: 1.1rem; }
    .summary strong { color: #f8fafc; }
    .card { background: #1e293b; border-radius: 12px; margin-bottom: 20px; overflow: hidden; }
    .card.found { border-left: 4px solid #f59e0b; }
    .card.missing { border-left: 4px solid #64748b; }
    .card-header { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: #0f172a; flex-wrap: wrap; }
    .badge { background: #334155; padding: 4px 10px; border-radius: 6px; font-size: 0.85rem; font-weight: 600; }
    .filename { font-weight: 600; font-size: 0.95rem; word-break: break-all; }
    .date { color: #94a3b8; font-size: 0.85rem; margin-left: auto; }
    .status { color: #f59e0b; font-size: 0.8rem; }
    .card img { width: 100%; max-height: 600px; object-fit: contain; background: #000; }
    .no-image { padding: 40px; text-align: center; color: #64748b; font-style: italic; }
    .verdict { text-align: center; padding: 32px; margin-top: 24px; background: #1e293b; border-radius: 12px; }
    .verdict h2 { margin-bottom: 12px; }
    .verdict p { color: #94a3b8; }
  </style>
</head>
<body>
  <h1>🔍 Orphan Spot Check</h1>
  <p class="summary">
    Random sample of <strong>${results.length}</strong> orphan candidates |
    Found: <strong>${results.filter(r => r.found).length}</strong> |
    Missing: <strong>${results.filter(r => !r.found).length}</strong>
  </p>

  ${cards}

  <div class="verdict">
    <h2>✅ Verification Question</h2>
    <p>Review the photos above. Are these photos safe to delete from Google Photos?</p>
    <p>They are NOT in your iCloud library and NOT in any Google Photos album.</p>
  </div>
</body>
</html>`;
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🔍 Script 13: Orphan Spot Check'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  if (!fs.existsSync(CANDIDATES_FILE)) {
    console.error(chalk.red('❌ orphan_candidates.json not found! Run npm run 12:orphans first.'));
    process.exit(1);
  }

  const candidates = JSON.parse(fs.readFileSync(CANDIDATES_FILE, 'utf-8'));
  console.log(`📋 Total orphan candidates: ${candidates.length}`);

  // Select random sample
  const sample = shuffle(candidates).slice(0, SAMPLE_SIZE);
  console.log(`🎲 Random sample size: ${sample.length}\n`);

  // Launch browser
  const userDataDir = path.join(DATA_DIR, 'chrome_profile');
  const browser = await puppeteer.launch({
    headless: false,
    userDataDir,
    defaultViewport: null,
    args: ['--start-maximized']
  });

  const page = await browser.newPage();
  await page.setDefaultNavigationTimeout(90000);
  
  await page.goto('https://photos.google.com', { waitUntil: 'domcontentloaded' });
  await promptWait('❓ Log in to Google Photos if needed. Press ENTER when ready...');

  const results = [];

  for (let i = 0; i < sample.length; i++) {
    const item = sample[i];
    console.log(chalk.blue(`\n[${i + 1}/${sample.length}] 🔍 ${item.filename} (${item.date})`));

    await delay(2000 + Math.floor(Math.random() * 2000));

    try {
      const screenshotFile = `spot_${String(i).padStart(3, '0')}_${item.filename.replace(/[^a-z0-9._-]/gi, '_')}.png`;
      const outputPath = path.join(SCREENSHOTS_DIR, screenshotFile);
      
      const found = await findAndScreenshotOrphan(page, item, outputPath);

      if (!found) {
        console.log(chalk.dim(`   ❓ Not found or year mismatched`));
        results.push({ ...item, found: false, screenshotFile: null });
      } else {
        console.log(chalk.green(`   ✅ Screenshot saved`));
        results.push({ ...item, found: true, screenshotFile });
      }

    } catch (err) {
      console.log(chalk.red(`   ❌ Error: ${err.message}`));
      results.push({ ...item, found: false, screenshotFile: null });
    }
  }

  // ── Generate report ──
  const reportPath = path.join(REPORTS_DIR, 'orphan_spot_check.html');
  fs.writeFileSync(reportPath, generateReport(results));

  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  📊 Spot Check Complete'));
  console.log(chalk.bold('═══════════════════════════════════════════'));
  console.log(`   📸 Found:   ${chalk.green(results.filter(r => r.found).length)}`);
  console.log(`   ❓ Missing: ${chalk.dim(results.filter(r => !r.found).length)}`);
  console.log(chalk.green(`\n📄 Report → ${reportPath}`));
  console.log(chalk.bold(`\n   Review the report, then proceed to deletion.\n`));

  await browser.close();
  rl.close();
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
