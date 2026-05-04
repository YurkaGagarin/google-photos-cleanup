/**
 * Script 09: Puppeteer Sapper Robot (Safe Delete)
 * 
 * Logic:
 * 1. Search for filename (unique filenames from safe_to_delete.json).
 * 2. Open each photo in the search result.
 * 3. Open "Info" panel (hotkey 'i').
 * 4. Scan description for '#FlickrMigration'.
 * 5. If tag FOUND: Skip (this is the organized copy).
 * 6. If tag NOT FOUND: Human confirmation required for first N items.
 * 
 * Safe mode toggles to 'ALL' after confirmed by user.
 */

import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import readline from 'readline';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const SAFE_FILE = path.join(DATA_DIR, 'safe_to_delete.json');
const PROGRESS_FILE = path.join(DATA_DIR, 'puppeteer_progress.json');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function loadProgress() {
  if (fs.existsSync(PROGRESS_FILE)) {
    const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
    if (!p.skipped) p.skipped = [];
    if (!p.failed) p.failed = [];
    if (!p.deleted) p.deleted = [];
    return p;
  }
  return { deleted: [], failed: [], skipped: [] };
}

function saveProgress(progress) {
  fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

async function promptWait(msg) {
  return new Promise(resolve => {
    rl.question(chalk.yellow(msg), (input) => resolve(input.trim().toLowerCase()));
  });
}

const delay = ms => new Promise(res => setTimeout(res, ms));

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🤖 Script 09: Puppeteer Sapper Robot (Safe Mode)'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  if (!fs.existsSync(SAFE_FILE)) {
    console.error(chalk.red('❌ safe_to_delete.json not found!'));
    process.exit(1);
  }

  const items = JSON.parse(fs.readFileSync(SAFE_FILE, 'utf-8'));
  const uniqueFilenames = [...new Set(items.map(i => i.googleFile))];
  let progress = loadProgress();

  const itemsToProcess = uniqueFilenames.map(f => {
    // Collect all approved entries for this filename from safe_to_delete.json
    const matchingItems = items.filter(i => i.googleFile === f);
    return {
       filename: f,
       targets: matchingItems.map(i => ({
           year: String(i.targetYear),
           url: i.flickrDuplicateUrl
       }))
    };
  });
  
  // Also retry any failed or skipped items from previous runs 
  // (in case they were skipped due to UI glitches)
  progress.failed = []; 
  progress.skipped = [];
  
  const remaining = itemsToProcess.filter(i => 
     !progress.deleted.includes(i.filename)
  );

  console.log(`📋 Total unique files to check: ${uniqueFilenames.length}`);
  console.log(`📋 Remaining: ${remaining.length}\n`);

  if (remaining.length === 0) {
    console.log(chalk.green('✅ No files left to process.'));
    process.exit(0);
  }

  const userDataDir = path.join(DATA_DIR, 'chrome_profile');
  const browser = await puppeteer.launch({
    headless: false,
    userDataDir: userDataDir,
    defaultViewport: null,
    args: ['--start-maximized']
  });

  const page = await browser.newPage();
  await page.setDefaultNavigationTimeout(90000);
  
  await page.goto('https://photos.google.com', { waitUntil: 'domcontentloaded' });
  await promptWait('❓ Log in to Google Photos. When you see your photos grid, press ENTER here...');

  let autoMode = false;

  for (let i = 0; i < remaining.length; i++) {
    const itemData = remaining[i];
    const filename = itemData.filename;
    const targets = itemData.targets || [];
    const expectedYears = targets.map(t => t.year);
    
    console.log(chalk.blue(`\n[${i+1}/${remaining.length}] 🔍 Searching for: ${filename} (Expected Years: ${expectedYears.join(', ') || 'Unknown'})`));

    try {
      // 🎲 Random delay between searches to avoid rate limiting (3-8 sec)
      const jitter = 3000 + Math.floor(Math.random() * 5000);
      await delay(jitter);

      // Function to extract URLs from the current page
      async function extractPhotoUrls() {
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

      let photoUrls = [];

      // Search by base filename (without extension) via URL — proven reliable
      const baseName = filename.split('.')[0]; // IMG_1234.HEIC → IMG_1234
      
      for (let attempt = 1; attempt <= 2; attempt++) {
        const searchUrl = `https://photos.google.com/search/${baseName}`;
        await page.goto(searchUrl, { waitUntil: 'domcontentloaded' });
        
        try {
            // Increased timeout to 25s for slow loads
            await page.waitForSelector('a[href*="/photo/"]', { timeout: 25000 });
        } catch (e) {
            console.log(chalk.dim(`   ⚠️ Timeout waiting for thumbnails...`));
        }

        photoUrls = await extractPhotoUrls();

        if (photoUrls.length > 0) break;

        // Retry with backoff
        if (attempt < 2) {
          console.log(chalk.dim(`   ⏳ No results. Waiting 30s before retry...`));
          await delay(30000);
        }
      }

      console.log(chalk.dim(`   Found ${photoUrls.length} thumbnails in grid`));

      if (photoUrls.length === 0) {
        console.log(chalk.red(`   ⚠️ Not found: ${filename}. Taking diagnostic screenshot...`));
        const screenshotPath = path.join(PROJECT_ROOT, 'screenshots', `failed_search_${filename.replace(/[^a-z0-9]/gi, '_')}.png`);
        if (!fs.existsSync(path.dirname(screenshotPath))) fs.mkdirSync(path.dirname(screenshotPath), { recursive: True });
        await page.screenshot({ path: screenshotPath });
        
        progress.failed.push(filename);
        saveProgress(progress);
        continue;
      }

      let deletedOne = false;
      for (let t = 0; t < photoUrls.length; t++) {
        console.log(chalk.dim(`   Checking item #${t+1}...`));
        
        // Navigate directly to the photo URL
        await page.goto(photoUrls[t], { waitUntil: 'domcontentloaded' });
        // ⏳ Dynamic delay: give video files more time for UI to load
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
        
        // Polling for Info panel data to load
        let panelData = { description: '', fullText: '' };
        for (let tries = 0; tries < 12; tries++) {
           await delay(1000);
           panelData = await page.evaluate((expectedFilename) => {
             // Read ALL visible text on the page
             const bodyText = document.body.innerText || '';
             
             // Find the filename in the page text
             const filenameIdx = bodyText.indexOf(expectedFilename);
             
             if (filenameIdx === -1) {
                 // Maybe extension was stripped, try base name
                 const baseName = expectedFilename.split('.')[0];
                 const baseIdx = bodyText.indexOf(baseName);
                 if (baseIdx === -1) return { description: '', fullText: '' };
                 
                 const start = Math.max(0, baseIdx - 500);
                 const end = Math.min(bodyText.length, baseIdx + 500);
                 return { description: '', fullText: bodyText.substring(start, end) };
             }
             
             // Extract ~500 chars around the filename (Info panel context)
             const start = Math.max(0, filenameIdx - 500);
             const end = Math.min(bodyText.length, filenameIdx + 500);
             const contextText = bodyText.substring(start, end);
             
             // Check if #FlickrMigration appears anywhere nearby
             const descText = contextText.includes('#FlickrMigration') ? '#FlickrMigration' :
                              contextText.includes('Flickr:') ? 'Flickr:' : '';
             
             return {
                description: descText,
                fullText: contextText
             };
           }, filename);
           
           if (!panelData.fullText) {
               if (tries === 11) {
                   await page.screenshot({ path: `screenshots/failed_sidebar_${filename}.png` });
               }
               continue;
           }

           const yearMatch = expectedYears.find(y => {
               const yearStr = String(y);
               const regex = new RegExp(`\\b${yearStr}\\b`);
               return regex.test(panelData.fullText);
           });
           
           if ((expectedYears.length > 0 && yearMatch) || 
               panelData.description.includes('#FlickrMigration') || 
               panelData.description.includes('Flickr:')) {
               break; 
           }
        }

        const isMigration = panelData.description.includes('#FlickrMigration') || panelData.description.includes('Flickr:');
        
        if (isMigration) {
          console.log(chalk.yellow(`   ⏩ SKIP: Found #FlickrMigration tag. Keeping this original.`));
          continue; // Move to next URL
        }

        // Final check using strict word-bound regex
        const finalYearMatch = expectedYears.find(y => {
            const regex = new RegExp(`\\b${String(y)}\\b`);
            return regex.test(panelData.fullText);
        });

        if (expectedYears.length > 0 && !finalYearMatch) {
             console.log(chalk.yellow(`   ⏩ SKIP: Years [${expectedYears.join(', ')}] not found in specific Info panel data.`));
             if (panelData.fullText) {
                const cleanText = panelData.fullText.replace(/\n/g, ' ').substring(0, 150);
                console.log(chalk.dim(`      [Seen in Sidebar]: ${cleanText}...`));
             } else {
                console.log(chalk.red(`      ❌ Info sidebar did not load (empty text or panel didn't open).`));
             }
             continue; 
        }

        console.log(chalk.bold.red(`   🎯 TARGET FOUND: Year verified via strict regex match (${finalYearMatch}).`));

        const finalTarget = targets.find(t => t.year === finalYearMatch);
        if (finalTarget && finalTarget.url) {
           console.log(chalk.cyan(`   🔗 FLICKR DUPLICATE LINK: `) + chalk.underline.cyan(finalTarget.url));
        }
        
        if (!autoMode) {
          const answer = await promptWait(`   ❓ DELETE ${filename}? (j/Enter = Yes, n = Skip, a = ALL / Autopilot): `);
          if (answer === 'n') {
            console.log(chalk.gray('   Skipped by user.'));
            continue;
          }
          if (answer === 'a') {
            autoMode = true;
            console.log(chalk.bold.green('   🚀 AUTOPILOT ENABLED!'));
          }
        }

        // Delete action via UI clicks
        console.log(chalk.dim('   🗑 Triggering delete via UI...'));
        
        const deleteTriggered = await page.evaluate(() => {
          // STRICTLY look for the 'Delete' toolbar button. UK English accounts use 'Move to bin'.
          // We use EXACT matches (===) to guarantee we don't accidentally click the "Bin" sidebar navigation link.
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
          // Dive in to debug mode! Dump all buttons on the screen to see what they are labeled.
          const debugData = await page.evaluate(() => {
              const allButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
              return allButtons.map(b => b.getAttribute('aria-label') || b.getAttribute('title') || b.getAttribute('data-tooltip') || 'unlabeled').filter(l => l !== 'unlabeled').join(' | ');
          });
          throw new Error('Could not find Delete button in UI. Available buttons: ' + debugData);
        }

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

  console.log(chalk.bold.green('\n🏁 Robot work finished!'));
  await browser.close();
  process.exit(0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
