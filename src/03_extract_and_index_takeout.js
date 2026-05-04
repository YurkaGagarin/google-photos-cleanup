/**
 * Script 03: Extract JSON metadata from Google Takeout ZIPs & build index
 * 
 * Workflow:
 *   1. Scan takeout/ for .zip files
 *   2. For each ZIP (in order):
 *      a. Extract ONLY *.json files (preserving paths) → takeout/extracted/
 *      b. Delete the ZIP to free disk space
 *      c. Log space recovered
 *   3. Parse all extracted JSON sidecar files
 *   4. Build unified index → data/takeout_index.json
 * 
 * Takeout JSON sidecar structure (per photo):
 *   {
 *     "title": "IMG_4521.HEIC",
 *     "description": "",
 *     "imageViews": "0",
 *     "creationTime": { "timestamp": "1648123456", "formatted": "..." },
 *     "photoTakenTime": { "timestamp": "1648123400", "formatted": "..." },
 *     "geoData": { "latitude": 0.0, "longitude": 0.0, ... },
 *     "googlePhotosOrigin": { "mobileUpload": { "deviceType": "IOS_PHONE" } }
 *   }
 * 
 * Peak disk usage: ~345 GB ZIPs (shrinking) + ~2 GB JSONs
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import chalk from 'chalk';
import ora from 'ora';
import cliProgress from 'cli-progress';
import { formatBytes } from './lib/utils.js';

const PROJECT_ROOT = path.resolve('.');
const TAKEOUT_DIR = path.join(PROJECT_ROOT, 'takeout');
const EXTRACTED_DIR = path.join(TAKEOUT_DIR, 'extracted');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const OUTPUT_FILE = path.join(DATA_DIR, 'takeout_index.json');

// Ensure directories exist
for (const dir of [EXTRACTED_DIR, DATA_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

// ─────────────────────────────────────────────
// Phase 1: Extract JSON from ZIPs
// ─────────────────────────────────────────────

function getZipFiles() {
  return fs.readdirSync(TAKEOUT_DIR)
    .filter(f => f.endsWith('.zip'))
    .sort()
    .map(f => path.join(TAKEOUT_DIR, f));
}

function getZipSizeBytes(zipPath) {
  return fs.statSync(zipPath).size;
}

const PYTHON_EXTRACTOR = path.join(PROJECT_ROOT, 'src', 'helpers', 'extract_json_from_zip.py');

function extractJsonFromZip(zipPath, index, total) {
  const basename = path.basename(zipPath);
  const sizeBytes = getZipSizeBytes(zipPath);
  
  console.log(chalk.bold(`\n📦 [${index}/${total}] Processing: ${basename} (${formatBytes(sizeBytes)})`));

  // Extract only .json files using Python (handles UTF-8/Cyrillic correctly)
  const extractSpinner = ora('Extracting JSON sidecar files (via Python)...').start();
  try {
    const output = execSync(
      `python3 "${PYTHON_EXTRACTOR}" "${zipPath}" "${EXTRACTED_DIR}"`,
      { 
        encoding: 'utf-8',
        maxBuffer: 100 * 1024 * 1024,
        timeout: 1200000, // 20 min timeout per ZIP (50 GB)
      }
    );
    extractSpinner.succeed('JSON files extracted');
    // Print Python output
    output.trim().split('\n').forEach(line => console.log(chalk.dim(`   ${line}`)));
  } catch (err) {
    extractSpinner.fail(`Extraction error: ${err.message}`);
    throw err;
  }

  // Delete the ZIP
  const deleteSpinner = ora(`Deleting ${basename}...`).start();
  fs.unlinkSync(zipPath);
  deleteSpinner.succeed(`Deleted ${basename} → freed ${formatBytes(sizeBytes)}`);

  return { basename, sizeBytes, jsonCount: 0 };
}

async function processAllZips() {
  const zips = getZipFiles();
  
  if (zips.length === 0) {
    console.log(chalk.red('\n❌ No ZIP files found in takeout/ directory.'));
    console.log(chalk.yellow('   Download Google Takeout archives to:'));
    console.log(chalk.cyan(`   ${TAKEOUT_DIR}/\n`));
    process.exit(1);
  }

  console.log(chalk.bold(`\n📥 Found ${zips.length} ZIP archives in takeout/`));
  
  const totalSize = zips.reduce((sum, z) => sum + getZipSizeBytes(z), 0);
  console.log(chalk.dim(`   Total archive size: ${formatBytes(totalSize)}`));

  let totalFreed = 0;
  const results = [];

  for (let i = 0; i < zips.length; i++) {
    const result = extractJsonFromZip(zips[i], i + 1, zips.length);
    totalFreed += result.sizeBytes;
    results.push(result);
    
    console.log(chalk.green(`   ✅ Total freed so far: ${formatBytes(totalFreed)}`));
  }

  console.log(chalk.bold.green(`\n🎉 All ${zips.length} archives processed. Freed ${formatBytes(totalFreed)} total.`));
  return results;
}

// ─────────────────────────────────────────────
// Phase 2: Parse extracted JSONs into index
// ─────────────────────────────────────────────

function findAllJsonFiles(dir) {
  const results = [];
  
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.name.endsWith('.json')) {
        results.push(fullPath);
      }
    }
  }
  
  walk(dir);
  return results;
}

function parsePhotoJson(jsonPath) {
  try {
    const raw = fs.readFileSync(jsonPath, 'utf-8');
    const data = JSON.parse(raw);
    
    // Skip album/album-metadata JSON (no title or no photoTakenTime)
    if (!data.title) return null;
    
    // Determine relative path (for album detection)
    const relative = path.relative(EXTRACTED_DIR, jsonPath);
    const parts = relative.split(path.sep);
    
    // Structure: Takeout/Google Photos/{Album or "Photos from YYYY"}/file.json
    let albumName = null;
    const gpIndex = parts.indexOf('Google Photos');
    if (gpIndex >= 0 && gpIndex + 1 < parts.length - 1) {
      const folderName = parts[gpIndex + 1];
      // "Photos from YYYY" folders are timeline, not albums
      if (!folderName.startsWith('Photos from ')) {
        albumName = folderName;
      }
    }

    return {
      filename: data.title || null,
      description: data.description || '',
      photoTakenTime: data.photoTakenTime?.timestamp 
        ? parseInt(data.photoTakenTime.timestamp) 
        : null,
      creationTime: data.creationTime?.timestamp 
        ? parseInt(data.creationTime.timestamp) 
        : null,
      geoLat: data.geoData?.latitude || null,
      geoLng: data.geoData?.longitude || null,
      deviceType: data.googlePhotosOrigin?.mobileUpload?.deviceType || null,
      albumName,
      isEdited: data.title ? /[-_]edited\./i.test(data.title) : false,
      sourceJsonPath: relative,
    };
  } catch {
    return null;
  }
}

async function buildIndex() {
  const spinner = ora('Scanning for extracted JSON files...').start();
  const jsonFiles = findAllJsonFiles(EXTRACTED_DIR);
  spinner.succeed(`Found ${jsonFiles.length} JSON files`);

  console.log(chalk.bold('\n🔍 Parsing JSON sidecar files...\n'));

  const bar = new cliProgress.SingleBar({
    format: `Parsing |${chalk.cyan('{bar}')}| {value}/{total} | {filename}`,
    barCompleteChar: '█',
    barIncompleteChar: '░',
  });

  bar.start(jsonFiles.length, 0, { filename: '' });

  const photos = [];
  let skipped = 0;
  let errors = 0;

  for (let i = 0; i < jsonFiles.length; i++) {
    const jsonPath = jsonFiles[i];
    bar.update(i + 1, { filename: path.basename(jsonPath).substring(0, 30) });

    const photo = parsePhotoJson(jsonPath);
    if (photo) {
      photos.push(photo);
    } else {
      skipped++;
    }
  }

  bar.stop();

  // Deduplicate: same filename can appear in multiple Takeout folders
  const seen = new Map();
  const unique = [];
  for (const photo of photos) {
    const key = `${photo.filename}|${photo.photoTakenTime || photo.creationTime}`;
    if (!seen.has(key)) {
      seen.set(key, true);
      unique.push(photo);
    }
  }

  const duplicatesRemoved = photos.length - unique.length;

  // Date range
  const dates = unique
    .map(p => p.photoTakenTime || p.creationTime)
    .filter(Boolean)
    .sort((a, b) => a - b);

  const minDate = dates[0] ? new Date(dates[0] * 1000) : null;
  const maxDate = dates[dates.length - 1] ? new Date(dates[dates.length - 1] * 1000) : null;

  // Device type breakdown
  const deviceGroups = {};
  for (const p of unique) {
    const device = p.deviceType || 'UNKNOWN';
    deviceGroups[device] = (deviceGroups[device] || 0) + 1;
  }

  // Album stats
  const inAlbum = unique.filter(p => p.albumName).length;

  // Statistics
  console.log(chalk.bold('\n📊 Takeout Index Statistics:'));
  console.log(`   Total JSON files parsed: ${chalk.cyan(jsonFiles.length)}`);
  console.log(`   Photo records:           ${chalk.cyan(photos.length)}`);
  console.log(`   Skipped (non-photo):     ${chalk.dim(skipped)}`);
  console.log(`   Internal duplicates:     ${chalk.dim(duplicatesRemoved)}`);
  console.log(`   Unique photos:           ${chalk.green(unique.length)}`);
  console.log(`   In album folders:        ${chalk.cyan(inAlbum)}`);
  console.log(`   In timeline only:        ${chalk.cyan(unique.length - inAlbum)}`);

  if (minDate && maxDate) {
    console.log(chalk.bold('\n📅 Date Range:'));
    console.log(`   Min: ${chalk.yellow(minDate.toISOString())}`);
    console.log(`   Max: ${chalk.yellow(maxDate.toISOString())}`);
  }

  console.log(chalk.bold('\n📱 Device Types:'));
  for (const [device, count] of Object.entries(deviceGroups).sort((a, b) => b[1] - a[1])) {
    console.log(`   ${device}: ${count}`);
  }

  // Save
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(unique, null, 2));
  const fileSizeBytes = fs.statSync(OUTPUT_FILE).size;
  console.log(chalk.green(`\n💾 Saved ${unique.length} records → ${OUTPUT_FILE} (${formatBytes(fileSizeBytes)})`));

  return unique;
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  📦 Script 03: Google Takeout Processor'));
  console.log(chalk.bold('═══════════════════════════════════════\n'));

  // Phase 1: Extract JSONs from ZIPs
  const zipResults = await processAllZips();

  // Phase 2: Build index from extracted JSONs
  const index = await buildIndex();

  // Summary
  console.log(chalk.bold.yellow('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  ✅ Takeout processing complete'));
  console.log(chalk.bold.yellow('═══════════════════════════════════════'));
  console.log(`  Archives processed: ${zipResults.length}`);
  console.log(`  Unique photos indexed: ${index.length}`);
  console.log(`  Next step: npm run 04:dedup\n`);
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
