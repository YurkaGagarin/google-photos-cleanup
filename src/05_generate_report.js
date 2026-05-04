/**
 * Script 05: Generate HTML Review Report
 * 
 * Creates a paginated HTML gallery for manual review of duplicate pairs.
 * Groups by action: DELETE_FLICKR | DELETE_IPHONE | NEEDS_PHASH
 * 
 * Output: reports/dedup_report.html
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import { formatBytes } from './lib/utils.js';

const PROJECT_ROOT = path.resolve('.');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');
const REPORTS_DIR = path.join(PROJECT_ROOT, 'reports');

if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPairCard(pair, index, type) {
  const flickrUrl = pair.flickr.productUrl || '#';
  const inAlbum = pair.flickr.inAlbum ? '📁 In Album' : '📄 No Album';
  const score = pair.score || '?';
  const action = pair.action || type;
  const reason = escapeHtml(pair.reason || '');
  const breakdown = (pair.breakdown || []).map(b => `<li>${escapeHtml(b)}</li>`).join('');
  const deleteClass = action === 'DELETE_FLICKR' ? 'delete-flickr' : action === 'DELETE_IPHONE' ? 'delete-iphone' : 'needs-phash';
  const actionLabel = action === 'DELETE_FLICKR' ? '🗑️ Delete Flickr' : action === 'DELETE_IPHONE' ? '🗑️ Delete iPhone' : '🔬 Needs Phash';

  return `
<div class="card ${deleteClass}" data-index="${index}">
  <div class="card-header">
    <span class="badge score">Score: ${score}</span>
    <span class="badge ${deleteClass}-badge">${actionLabel}</span>
    <span class="badge album">${inAlbum}</span>
    <span class="card-num">#${index + 1}</span>
  </div>
  <div class="card-body">
    <div class="photo-col flickr-col ${action === 'DELETE_FLICKR' ? 'marked-delete' : 'marked-keep'}">
      <div class="col-label">
        ${action === 'DELETE_FLICKR' ? '🗑️ DELETE' : '✅ KEEP'}
        <span class="source-label">Flickr Version</span>
      </div>
      <div class="filename">${escapeHtml(pair.flickr.filename)}</div>
      <a href="${escapeHtml(flickrUrl)}" target="_blank" class="btn-view">Open in Google Photos →</a>
    </div>
    <div class="divider">
      <div class="score-circle">${score}</div>
      <div class="match-info">
        <ul>${breakdown}</ul>
      </div>
    </div>
    <div class="photo-col iphone-col ${action === 'DELETE_IPHONE' ? 'marked-delete' : 'marked-keep'}">
      <div class="col-label">
        ${action === 'DELETE_IPHONE' ? '🗑️ DELETE' : action === 'NEEDS_PHASH' ? '🔬 CHECK' : '✅ KEEP'}
        <span class="source-label">iPhone / Other Version</span>
      </div>
      <div class="filename">${escapeHtml(pair.match?.filename || 'N/A')}</div>
      <div class="device-type">${escapeHtml(pair.match?.deviceType || 'UNKNOWN')}</div>
      ${pair.match?.albumName ? `<div class="album-name">Album: ${escapeHtml(pair.match.albumName)}</div>` : ''}
    </div>
  </div>
  ${reason ? `<div class="card-footer"><span class="reason">${reason}</span></div>` : ''}
</div>`;
}

function generateHTML(data, summary) {
  const allDuplicates = data.duplicates || [];
  const needsPhash = data.needsPhash || [];

  const deleteFlickr = allDuplicates.filter(p => p.action === 'DELETE_FLICKR');
  const deleteIphone = allDuplicates.filter(p => p.action === 'DELETE_IPHONE');

  // Limit display to first 500 per category for performance
  const MAX = 500;

  const deleteFlickrCards = deleteFlickr.slice(0, MAX).map((p, i) => buildPairCard(p, i, 'DELETE_FLICKR')).join('');
  const deleteIphoneCards = deleteIphone.slice(0, MAX).map((p, i) => buildPairCard(p, i, 'DELETE_IPHONE')).join('');
  const phashCards = needsPhash.slice(0, MAX).map((p, i) => buildPairCard(p, i, 'NEEDS_PHASH')).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Google Photos Dedup Report</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif;
      background: #0f1117;
      color: #e1e4e8;
      min-height: 100vh;
    }
    header {
      background: linear-gradient(135deg, #1a1d2e 0%, #16213e 100%);
      border-bottom: 1px solid #30363d;
      padding: 24px 32px;
      position: sticky; top: 0; z-index: 100;
    }
    header h1 { font-size: 22px; font-weight: 700; color: #fff; }
    header p { font-size: 13px; color: #8b949e; margin-top: 4px; }
    .stats-bar {
      display: flex; gap: 24px; margin-top: 16px; flex-wrap: wrap;
    }
    .stat {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 8px;
      padding: 10px 16px;
      text-align: center;
    }
    .stat .num { font-size: 22px; font-weight: 700; }
    .stat .lbl { font-size: 11px; color: #8b949e; margin-top: 2px; }
    .stat.red .num  { color: #f85149; }
    .stat.green .num { color: #3fb950; }
    .stat.yellow .num { color: #d29922; }
    .stat.blue .num { color: #58a6ff; }

    .tabs {
      display: flex; gap: 0;
      border-bottom: 1px solid #30363d;
      padding: 0 32px;
      background: #0f1117;
      position: sticky; top: 105px; z-index: 99;
    }
    .tab {
      padding: 12px 20px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      color: #8b949e;
      border-bottom: 2px solid transparent;
      transition: all 0.2s;
      user-select: none;
    }
    .tab.active { color: #fff; border-bottom-color: #58a6ff; }
    .tab:hover { color: #c9d1d9; }
    .tab .count {
      margin-left: 8px;
      background: #30363d;
      border-radius: 10px;
      padding: 1px 8px;
      font-size: 11px;
    }

    .section { display: none; padding: 24px 32px; }
    .section.active { display: block; }

    .section-title {
      font-size: 16px; font-weight: 700; margin-bottom: 16px;
      display: flex; align-items: center; gap: 10px;
    }
    .truncation-note {
      background: #1c2128; border: 1px solid #30363d; border-radius: 8px;
      padding: 12px 16px; margin-bottom: 20px; font-size: 13px; color: #8b949e;
    }

    .cards { display: flex; flex-direction: column; gap: 16px; }
    .card {
      background: #161b22;
      border: 1px solid #30363d;
      border-radius: 12px;
      overflow: hidden;
    }
    .card.delete-flickr { border-left: 4px solid #f85149; }
    .card.delete-iphone { border-left: 4px solid #3fb950; }
    .card.needs-phash   { border-left: 4px solid #d29922; }

    .card-header {
      display: flex; align-items: center; gap: 8px;
      padding: 10px 16px;
      background: #0d1117;
      border-bottom: 1px solid #21262d;
    }
    .card-num { margin-left: auto; color: #484f58; font-size: 12px; }

    .badge {
      padding: 2px 10px; border-radius: 12px; font-size: 11px; font-weight: 600;
    }
    .score { background: #1f2937; color: #93c5fd; }
    .album { background: #1f2937; color: #8b949e; }
    .delete-flickr-badge { background: #3d1a1a; color: #f85149; }
    .delete-iphone-badge { background: #1a3d2a; color: #3fb950; }
    .needs-phash-badge   { background: #3d2e1a; color: #d29922; }

    .card-body {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      gap: 0;
    }
    .photo-col {
      padding: 16px 20px;
    }
    .flickr-col { border-right: 1px solid #21262d; }
    .marked-delete { background: rgba(248,81,73,0.05); }
    .marked-keep   { background: rgba(63,185,80,0.05); }

    .col-label {
      font-size: 11px; font-weight: 700; text-transform: uppercase;
      letter-spacing: 0.5px; margin-bottom: 8px;
      display: flex; align-items: center; gap: 6px;
    }
    .source-label { color: #484f58; font-weight: 400; }
    .filename {
      font-family: 'SF Mono', 'Fira Code', monospace;
      font-size: 12px; color: #8b949e;
      word-break: break-all; margin-bottom: 12px;
    }
    .device-type { font-size: 11px; color: #484f58; margin-top: 4px; }
    .album-name { font-size: 11px; color: #58a6ff; margin-top: 4px; }
    .btn-view {
      display: inline-block;
      background: #1f6feb;
      color: #fff;
      text-decoration: none;
      padding: 6px 14px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      transition: background 0.2s;
    }
    .btn-view:hover { background: #388bfd; }

    .divider {
      width: 180px;
      display: flex; flex-direction: column; align-items: center;
      justify-content: center; padding: 16px 8px;
      gap: 12px;
    }
    .score-circle {
      width: 52px; height: 52px;
      border-radius: 50%;
      background: linear-gradient(135deg, #1f6feb, #388bfd);
      display: flex; align-items: center; justify-content: center;
      font-size: 14px; font-weight: 800; color: #fff;
      flex-shrink: 0;
    }
    .match-info ul {
      list-style: none; padding: 0;
      font-size: 11px; color: #6e7681;
    }
    .match-info li { padding: 2px 0; }

    .card-footer {
      padding: 8px 20px 12px;
      font-size: 12px; color: #6e7681;
      border-top: 1px solid #21262d;
    }
    .reason { font-style: italic; }

    @media (max-width: 768px) {
      .card-body { grid-template-columns: 1fr; }
      .divider { width: 100%; flex-direction: row; border-top: 1px solid #21262d; }
      .tabs { overflow-x: auto; }
    }
  </style>
</head>
<body>
<header>
  <h1>📸 Google Photos Deduplication Report</h1>
  <p>Generated: ${new Date().toLocaleString()} · Safety-first: review before any deletion</p>
  <div class="stats-bar">
    <div class="stat red">
      <div class="num">${deleteFlickr.length.toLocaleString()}</div>
      <div class="lbl">Delete Flickr</div>
    </div>
    <div class="stat green">
      <div class="num">${deleteIphone.length.toLocaleString()}</div>
      <div class="lbl">Delete iPhone</div>
    </div>
    <div class="stat yellow">
      <div class="num">${needsPhash.length.toLocaleString()}</div>
      <div class="lbl">Needs Review</div>
    </div>
    <div class="stat blue">
      <div class="num">${(summary.noMatch || 0).toLocaleString()}</div>
      <div class="lbl">No Match (Keep All)</div>
    </div>
    <div class="stat">
      <div class="num">${(summary.totalFlickrAnalyzed || 0).toLocaleString()}</div>
      <div class="lbl">Total Analyzed</div>
    </div>
  </div>
</header>

<div class="tabs">
  <div class="tab active" onclick="showTab('tab-df')">
    🗑️ Delete Flickr
    <span class="count">${deleteFlickr.length.toLocaleString()}</span>
  </div>
  <div class="tab" onclick="showTab('tab-di')">
    🗑️ Delete iPhone
    <span class="count">${deleteIphone.length.toLocaleString()}</span>
  </div>
  <div class="tab" onclick="showTab('tab-ph')">
    🔬 Needs Review
    <span class="count">${needsPhash.length.toLocaleString()}</span>
  </div>
</div>

<div id="tab-df" class="section active">
  <div class="section-title">🗑️ Delete Flickr Version <small style="font-weight:400;color:#8b949e;font-size:13px">(Flickr not in album → iPhone quality preferred)</small></div>
  ${deleteFlickr.length > MAX ? `<div class="truncation-note">⚠️ Showing first ${MAX} of ${deleteFlickr.length.toLocaleString()} entries for performance.</div>` : ''}
  <div class="cards">${deleteFlickrCards}</div>
</div>

<div id="tab-di" class="section">
  <div class="section-title">🗑️ Delete iPhone Version <small style="font-weight:400;color:#8b949e;font-size:13px">(Flickr in album → rich metadata preferred)</small></div>
  ${deleteIphone.length > MAX ? `<div class="truncation-note">⚠️ Showing first ${MAX} of ${deleteIphone.length.toLocaleString()} entries for performance.</div>` : ''}
  <div class="cards">${deleteIphoneCards}</div>
</div>

<div id="tab-ph" class="section">
  <div class="section-title">🔬 Needs Manual Review <small style="font-weight:400;color:#8b949e;font-size:13px">(soft date match, verify visually)</small></div>
  ${needsPhash.length > MAX ? `<div class="truncation-note">⚠️ Showing first ${MAX} of ${needsPhash.length.toLocaleString()} entries for performance.</div>` : ''}
  <div class="cards">${phashCards}</div>
</div>

<script>
  function showTab(id) {
    document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.getElementById(id).classList.add('active');
    event.currentTarget.classList.add('active');
  }
</script>
</body>
</html>`;
}

async function main() {
  console.log(chalk.bold('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  📄 Script 05: HTML Report Generator'));
  console.log(chalk.bold('═══════════════════════════════════════\n'));

  const spinner = ora('Loading deduplication data...').start();
  const data = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'duplicate_pairs.json'), 'utf-8'));
  const summary = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'dedup_summary.json'), 'utf-8'));
  spinner.succeed(`Loaded: ${data.duplicates.length} confirmed + ${data.needsPhash.length} phash`);

  const renderSpinner = ora('Rendering HTML report...').start();
  const html = generateHTML(data, summary);
  renderSpinner.succeed('HTML rendered');

  const outputPath = path.join(REPORTS_DIR, 'dedup_report.html');
  fs.writeFileSync(outputPath, html);
  const size = fs.statSync(outputPath).size;

  console.log(chalk.green(`\n💾 Report saved → ${outputPath} (${formatBytes(size)})`));
  console.log(chalk.bold('\n📊 Summary:'));
  console.log(`   Delete Flickr:  ${chalk.red(data.duplicates.filter(p => p.action === 'DELETE_FLICKR').length.toLocaleString())}`);
  console.log(`   Delete iPhone:  ${chalk.green(data.duplicates.filter(p => p.action === 'DELETE_IPHONE').length.toLocaleString())}`);
  console.log(`   Needs Review:   ${chalk.yellow(data.needsPhash.length.toLocaleString())}`);

  // Open in browser
  const { execSync } = await import('child_process');
  try {
    execSync(`open "${outputPath}"`);
    console.log(chalk.cyan('\n🌐 Opened in browser'));
  } catch {
    console.log(chalk.dim(`\nOpen manually: ${outputPath}`));
  }

  console.log(chalk.bold.yellow('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  ✅ Report complete. Review before deleting.'));
  console.log(chalk.bold.yellow('═══════════════════════════════════════\n'));
}

main().catch(err => {
  console.error(chalk.red('\n❌ Fatal error:'), err.message);
  process.exit(1);
});
