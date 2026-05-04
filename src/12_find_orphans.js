/**
 * Script 12: Find Orphan Photos in Google Photos
 * 
 * Identifies photos in Google Photos that don't exist in iCloud.
 * Filters out: Flickr migrations, album-protected photos, basename matches.
 * 
 * Input:  data/takeout_index.json, data/icloud_index.json
 * Output: data/orphan_candidates.json
 *         reports/orphan_report.html
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');

if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });

function loadJSON(file) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf-8'));
}

// ─────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  🔍 Script 12: Find Orphan Photos'));
  console.log(chalk.bold('═══════════════════════════════════════════\n'));

  // ── Load data ──
  const takeout = loadJSON('takeout_index.json');
  const icloud = loadJSON('icloud_index.json');

  console.log(`📋 Google Photos (Takeout): ${takeout.length}`);
  console.log(`📋 iCloud Photos: ${icloud.length}`);

  // ── Build iCloud lookup indexes ──
  const icloudByFilename = new Set();
  const icloudByBasename = new Map(); // basename -> [{filename, date}]

  for (const item of icloud) {
    icloudByFilename.add(item.filename);
    const base = item.filename.split('.').slice(0, -1).join('.');
    if (!icloudByBasename.has(base)) icloudByBasename.set(base, []);
    icloudByBasename.get(base).push({
      filename: item.filename,
      date: item.date ? new Date(item.date) : null,
    });
  }

  console.log(`📋 iCloud unique filenames: ${icloudByFilename.size}`);
  console.log(`📋 iCloud unique basenames: ${icloudByBasename.size}`);

  // ── Filter: target ONLY iPhone photos ──
  const nonFlickr = takeout.filter(t => {
    if (typeof t.filename !== 'string') return false;
    const desc = t.description || '';
    
    // 1. Exclude explicit Flickr migration items (based on description/hashtags)
    if (desc.includes('Flickr') || desc.includes('#FlickrMigration')) return false;

    // 2. ONLY include items identified by Google as coming from an iOS device
    return t.deviceType === 'IOS_PHONE';
  });
  console.log(`\n📊 iPhone (IOS_PHONE) items: ${nonFlickr.length}`);

  // ── Classify each photo ──
  const stats = {
    exactMatch: 0,
    basenameMatch: 0,
    inAlbum: 0,
    orphan: 0,
  };

  const orphans = [];

  for (const item of nonFlickr) {
    const filename = item.filename;
    const basename = filename.split('.').slice(0, -1).join('.');

    // 1. Basename + Year Match (Covers both exact names and extension mismatches)
    if (icloudByBasename.has(basename)) {
      const candidates = icloudByBasename.get(basename);
      const itemDate = item.photoTakenTime ? new Date(item.photoTakenTime * 1000) : null;

      if (itemDate) {
        const itemYear = itemDate.getFullYear();
        const yearMatch = candidates.some(c => {
          if (!c.date) return true; // If iCloud photo lacks date, assume match
          return c.date.getFullYear() === itemYear;
        });

        if (yearMatch) {
          stats.basenameMatch++;
          continue;
        }
        // Same basename but different year = different photo, continue to orphan check
      } else {
        // No taken date available in Google Photos, trust basename match
        stats.basenameMatch++;
        continue;
      }
    }

    // 3. Album protection
    if (item.albumName) {
      stats.inAlbum++;
      continue;
    }

    // 4. Orphan!
    stats.orphan++;
    const dt = item.photoTakenTime ? new Date(item.photoTakenTime * 1000) : null;
    orphans.push({
      filename: item.filename,
      date: dt ? dt.toISOString().split('T')[0] : 'Unknown',
      year: dt ? dt.getFullYear() : null,
      deviceType: item.deviceType || null,
      isEdited: item.isEdited || false,
      sourceJsonPath: item.sourceJsonPath || null,
    });
  }

  // ── Sort orphans by date ──
  orphans.sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  // ── Print stats ──
  console.log(chalk.bold('\n═══════════════════════════════════════════'));
  console.log(chalk.bold('  📊 Classification Results'));
  console.log(chalk.bold('═══════════════════════════════════════════'));
  console.log(`   ✅ Exact filename match:  ${chalk.green(stats.exactMatch)}`);
  console.log(`   ✅ Basename match:        ${chalk.green(stats.basenameMatch)}`);
  console.log(`   🛡️  Album protected:       ${chalk.blue(stats.inAlbum)}`);
  console.log(`   🗑️  Orphan candidates:     ${chalk.red(stats.orphan)}`);

  // ── Year distribution ──
  const yearDist = {};
  for (const o of orphans) {
    const y = o.year || 'Unknown';
    yearDist[y] = (yearDist[y] || 0) + 1;
  }
  console.log(chalk.bold('\n📈 Orphan Year Distribution:'));
  Object.entries(yearDist)
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .forEach(([year, count]) => {
      const bar = '█'.repeat(Math.min(Math.ceil(count / 10), 50));
      console.log(`   ${String(year).padStart(7)}: ${bar} ${count}`);
    });

  // ── Save orphan candidates ──
  const outputPath = path.join(DATA_DIR, 'orphan_candidates.json');
  fs.writeFileSync(outputPath, JSON.stringify(orphans, null, 2));
  console.log(chalk.green(`\n💾 Orphan candidates → ${outputPath} (${orphans.length} items)`));

  // ── Generate HTML Report ──
  const reportPath = path.join(REPORTS_DIR, 'orphan_report.html');
  fs.writeFileSync(reportPath, generateReport(orphans, stats, yearDist));
  console.log(chalk.green(`📄 Report → ${reportPath}`));

  console.log(chalk.bold(`\n   Next step: npm run 13:spot-check\n`));
}

// ─────────────────────────────────────────────
// HTML Report
// ─────────────────────────────────────────────

function generateReport(orphans, stats, yearDist) {
  const yearRows = Object.entries(yearDist)
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    .map(([year, count]) => `<tr><td>${year}</td><td>${count}</td><td><div class="bar" style="width:${Math.min(count / 10, 100)}%"></div></td></tr>`)
    .join('');

  const fileRows = orphans.map((o, i) => 
    `<tr><td>${i + 1}</td><td>${o.filename}</td><td>${o.date}</td><td>${o.deviceType || '-'}</td></tr>`
  ).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Orphan Photos Report</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Inter', -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; padding: 24px; }
    h1 { text-align: center; margin-bottom: 8px; font-size: 1.8rem; }
    .summary { text-align: center; margin-bottom: 32px; color: #94a3b8; font-size: 1.1rem; }
    .summary strong { color: #f8fafc; }
    .stats { display: flex; justify-content: center; gap: 24px; margin-bottom: 32px; flex-wrap: wrap; }
    .stat-card { background: #1e293b; padding: 16px 24px; border-radius: 12px; text-align: center; min-width: 150px; }
    .stat-card .value { font-size: 2rem; font-weight: 700; }
    .stat-card .label { color: #94a3b8; font-size: 0.85rem; margin-top: 4px; }
    .safe .value { color: #22c55e; }
    .danger .value { color: #ef4444; }
    .shield .value { color: #3b82f6; }
    .tabs { display: flex; justify-content: center; gap: 12px; margin-bottom: 24px; }
    .tab { padding: 10px 24px; border-radius: 8px; cursor: pointer; font-weight: 600; border: 2px solid transparent; transition: all 0.2s; }
    .tab.active { border-color: #3b82f6; background: #1e293b; }
    .tab:hover { background: #1e293b; }
    .section { display: none; }
    .section.active { display: block; }
    table { width: 100%; border-collapse: collapse; margin-top: 16px; }
    th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid #334155; }
    th { background: #1e293b; position: sticky; top: 0; }
    tr:hover { background: #1e293b; }
    .bar { height: 16px; background: linear-gradient(90deg, #ef4444, #f97316); border-radius: 4px; min-width: 2px; }
    input[type="search"] { width: 100%; padding: 10px 16px; border-radius: 8px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; font-size: 1rem; margin-bottom: 16px; }
  </style>
</head>
<body>
  <h1>🧹 Orphan Photos Report</h1>
  <p class="summary">Photos in Google Photos that are <strong>not in iCloud</strong> and <strong>not in any album</strong></p>

  <div class="stats">
    <div class="stat-card safe"><div class="value">${stats.exactMatch}</div><div class="label">Exact Match (Safe)</div></div>
    <div class="stat-card safe"><div class="value">${stats.basenameMatch}</div><div class="label">Basename Match (Safe)</div></div>
    <div class="stat-card shield"><div class="value">${stats.inAlbum}</div><div class="label">Album Protected</div></div>
    <div class="stat-card danger"><div class="value">${stats.orphan}</div><div class="label">Orphan Candidates</div></div>
  </div>

  <div class="tabs">
    <div class="tab active" onclick="showTab('dist')">📈 Distribution</div>
    <div class="tab" onclick="showTab('list')">📋 Full List (${orphans.length})</div>
  </div>

  <div id="dist" class="section active">
    <table>
      <tr><th>Year</th><th>Count</th><th>Chart</th></tr>
      ${yearRows}
    </table>
  </div>

  <div id="list" class="section">
    <input type="search" id="filter" placeholder="🔍 Filter by filename..." oninput="filterTable(this.value)">
    <table id="fileTable">
      <tr><th>#</th><th>Filename</th><th>Date</th><th>Device</th></tr>
      ${fileRows}
    </table>
  </div>

  <script>
    function showTab(id) {
      document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.getElementById(id).classList.add('active');
      event.target.classList.add('active');
    }
    function filterTable(q) {
      const rows = document.querySelectorAll('#fileTable tr');
      q = q.toLowerCase();
      rows.forEach((r, i) => {
        if (i === 0) return;
        r.style.display = r.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    }
  </script>
</body>
</html>`;
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  console.error(err.stack);
  process.exit(1);
});
