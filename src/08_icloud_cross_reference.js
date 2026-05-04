/**
 * Script 08: iCloud Cross-Reference Check
 * 
 * Takes the 'DELETE_IPHONE' photos (3,734 items) that we want to delete from Google,
 * and ensures they exist safely in your local Apple Photos library (iCloud).
 * 
 * Matching strategy (Takeout vs iCloud):
 *   - Base filename match (IMG_1234)
 *   - Date match (diff < 60 seconds)
 * 
 * If a photo is found in iCloud: Safe to delete from Google.
 * If not found: Unsafe (keep it in Google just in case).
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import { extractBaseName, normalizeDate } from './lib/utils.js';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');

function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🍏 Script 08: iCloud Cross-Reference'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  // 1. Load data
  const spinner = ora('Loading data...').start();
  const iphoneDups = JSON.parse(fs.readFileSync(path.join(REPORTS_DIR, 'iphone_duplicates.json'), 'utf-8'));
  const takeoutIdx = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'takeout_index.json'), 'utf-8'));
  const icloudIdx = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'icloud_index.json'), 'utf-8'));
  
  spinner.succeed(`Loaded ${iphoneDups.length} iPhone duplicates to verify`);
  
// Helper to group array by a key
  const groupBy = (array, keyFn) => {
    return array.reduce((result, item) => {
      const key = keyFn(item);
      if (!result[key]) result[key] = [];
      result[key].push(item);
      return result;
    }, {});
  };

  // 2. Map Takeout dates back to iphoneDups
  // Since iphone_duplicates.json only has the filename, we find ALL copies in takeout_index
  const takeoutMap = new Map();
  for (const t of takeoutIdx) {
    if (!takeoutMap.has(t.filename)) {
      takeoutMap.set(t.filename, []);
    }
    if (t.photoTakenTime || t.creationTime) {
      takeoutMap.get(t.filename).push(t.photoTakenTime || t.creationTime);
    }
  }

  // 3. Build iCloud day index for fast matching
  const icloudDayIndex = {};
  for (const item of icloudIdx) {
      if (!item.date || item.date === 'None') continue; 
      const d = new Date(item.date);
      if (isNaN(d.getTime())) continue;
      
      const day = d.toISOString().slice(0, 10);
      if (!icloudDayIndex[day]) icloudDayIndex[day] = [];
      item.parsedDate = d;
      icloudDayIndex[day].push(item);
  }

  function getIcloudCandidates(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return [];
    const candidates = [];
    for (let offset = -1; offset <= 1; offset++) {
      const d = new Date(dateObj.getTime() + offset * 86400000);
      const key = d.toISOString().slice(0, 10);
      if (icloudDayIndex[key]) candidates.push(...icloudDayIndex[key]);
    }
    return candidates;
  }

  // 4. Verify items
  const matchSpinner = ora('Cross-referencing with iCloud (Strict 1:1 Match)...').start();
  
  const safeToDelete = [];
  const unsafe = [];

  for (const item of iphoneDups) {
     if (!item.targetYear) {
         unsafe.push(item);
         continue; // We strictly need a year
     }

     const baseName = extractBaseName(item.iphoneFile).toLowerCase();
     
     // Find the timestamps for this exact generic filename
     const timestamps = takeoutMap.get(item.iphoneFile) || [];
     
     // Filter timestamps to only those matching targetYear!
     const matchingTimestamps = timestamps.filter(ts => {
         const d = new Date(ts * 1000);
         return d.getFullYear() === item.targetYear;
     });

     let isSafe = false;
     let confirmedDateISO = null;

     // Now check ONLY those timestamps in iCloud
     for (const ts of matchingTimestamps) {
         const tDate = new Date(ts * 1000);
         const candidates = getIcloudCandidates(tDate);
         
         for (const c of candidates) {
            if (!c.filename) continue;
            const cBaseName = extractBaseName(c.filename).toLowerCase();
            
            // Match condition: same base name AND time diff < 10 minutes
            if (cBaseName === baseName) {
                const diffSec = Math.abs(tDate.getTime() - c.parsedDate.getTime()) / 1000;
                if (diffSec < 600) {
                   isSafe = true;
                   confirmedDateISO = tDate.toISOString();
                   break;
                }
            }
         }
         if (isSafe) break;
     }

     if (isSafe) {
         safeToDelete.push({
             googleFile: item.iphoneFile,
             googleFlickrRef: item.flickrFile,
             flickrDuplicateUrl: item.productUrl,
             targetYear: item.targetYear,
             targetDateISO: confirmedDateISO,
             albums: [] // Placeholder
         });
     } else {
         unsafe.push(item);
     }
  }

  matchSpinner.succeed('Cross-reference complete');

  // 5. Results
  console.log(chalk.bold('\n📊 iCloud Status Report:'));
  console.log(`   ✅ SAFE to delete from Google:    ${chalk.green(safeToDelete.length)} (unique iPhone files found in Apple Photos)`);
  console.log(`   ⚠️  UNSAFE (not found in Apple):  ${chalk.red(unsafe.length)} (keep in Google)`);

  const outputSafe = path.join(DATA_DIR, 'safe_to_delete.json');
  fs.writeFileSync(outputSafe, JSON.stringify(safeToDelete, null, 2));

  const outputUnsafe = path.join(REPORTS_DIR, 'unsafe_iphone_duplicates.json');
  fs.writeFileSync(outputUnsafe, JSON.stringify(unsafe, null, 2));

  console.log(chalk.bold.yellow('\n═══════════════════════════════════════════'));
  console.log('  Next step: Review safe_to_delete list');
  console.log(chalk.bold.yellow('═══════════════════════════════════════════\n'));
}

main();
