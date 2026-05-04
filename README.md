# Google Photos Cleanup Toolkit

> Automated pipeline for deduplicating, cross-referencing, and safely cleaning up a Google Photos library — especially useful after migrating from Flickr or syncing with iCloud.

## The Problem

If you've migrated photos from Flickr to Google Photos, or if your iPhone uploads to both iCloud and Google Photos, you likely have thousands of duplicate or orphaned files. Google Photos has no built-in bulk deduplication, and its API is **read-only for deletions** — you can't programmatically delete photos via the API.

This toolkit solves that by:

1. **Indexing** your Google Takeout export, Flickr metadata, and iCloud library
2. **Cross-referencing** all three sources to find duplicates and orphans
3. **Safely deleting** photos via browser automation (Puppeteer), with strict verification before each deletion

## Features

- 📊 **Multi-source indexing** — Parse Google Takeout JSON, Flickr API metadata, and Apple Photos (via `osxphotos`)
- 🔍 **Smart deduplication engine** — Match by filename, date, dimensions, and configurable scoring
- 🎯 **Orphan detection** — Find photos in Google that don't exist in iCloud
- 🤖 **Automated deletion via Puppeteer** — Since Google's API doesn't support deletion, we automate the browser
- ✅ **Safety-first verification** — Every deletion is verified via the Info panel (filename + year match)
- 🔄 **Resumable progress** — Stop and restart at any time without losing progress
- 📈 **Detailed reporting** — HTML reports with confidence scores and visual pair comparisons

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Node.js | 20+ | ES Modules (`"type": "module"`) |
| Python | 3.9+ | Only for iCloud metadata export (Step 07) |
| Google Cloud OAuth | — | [Create credentials](https://console.cloud.google.com/apis/credentials) |
| Google Takeout | — | [Export your library](https://takeout.google.com/) |
| `osxphotos` | Latest | macOS only: `pip install osxphotos` |
| Flickr API key | — | Only if you have Flickr migration data |

## Installation

```bash
git clone https://github.com/YOUR_USERNAME/google-photos-cleanup.git
cd google-photos-cleanup
npm install
```

For iCloud cross-referencing (macOS only):

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install osxphotos
```

## Setup

### 1. Google Cloud OAuth

1. Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
2. Create an OAuth 2.0 Client ID (Desktop application)
3. Download the JSON file and save it as `credentials.json` in the project root
4. Enable the **Google Photos Library API**

### 2. Google Takeout

1. Go to [Google Takeout](https://takeout.google.com/)
2. Select only **Google Photos**
3. Export as `.zip` files
4. Place the zip files in the `takeout/` directory

### 3. Environment Variables

```bash
cp .env.example .env
# Edit .env with your API keys
```

## Usage — The Pipeline

Run each step sequentially. Every step produces data files that the next step consumes.

### Phase 1: Indexing & Deduplication

```bash
# Step 01: Fetch Flickr metadata (skip if no Flickr data)
npm run 01:fetch-flickr

# Step 03: Extract and index Google Takeout
npm run 03:takeout

# Step 04: Run the deduplication engine
npm run 04:dedup

# Step 05: Generate an HTML report of duplicates
npm run 05:report

# Step 06: Tag photos for deletion based on dedup results
npm run 06:tag
```

### Phase 2: iCloud Cross-Reference

```bash
# Step 07: Export iCloud/Apple Photos metadata (macOS only)
npm run 07:icloud

# Step 08: Cross-reference Google Photos with iCloud
npm run 08:crossref
```

### Phase 3: Orphan Detection & Cleanup

```bash
# Step 09: Delete tagged duplicates via Puppeteer
npm run 09:delete

# Step 12: Find orphan photos (in Google but not in iCloud)
npm run 12:orphans

# Step 13: Visual spot-check of random orphan candidates
npm run 13:spot-check

# Step 14: Mass-delete verified orphans via Puppeteer
npm run 14:delete-orphans
```

> **Tip:** On macOS, wrap long-running Puppeteer scripts with `caffeinate` to prevent sleep:
> ```bash
> caffeinate -dims npm run 14:delete-orphans
> ```

## How Deletion Works

Since the Google Photos API doesn't support deletion, this toolkit uses **Puppeteer** (headless browser automation) to:

1. **Search** for each photo by name + date in Google Photos
2. **Open** the photo and press `i` to reveal the Info panel
3. **Verify** that the filename and year match the target
4. **Delete** only after verification passes

### Safety Mechanisms

- **Filename verification** — The photo's name must appear in the Info panel
- **Year verification** — The year from iCloud metadata must match the year shown in Google Photos
- **Flickr exclusion** — Photos with `#FlickrMigration` tags are never deleted
- **Funnel search** — Three progressively broader search strategies to maximize hit rate
- **Persistent progress** — Every action is saved immediately to a JSON file; you can stop and resume at any time

### Progress Buckets

| Status | Description | Retried on restart? |
|---|---|---|
| `deleted` | Successfully moved to trash | Never |
| `excluded` | User manually skipped (pressed `n`) | Never |
| `skipped` | Auto-skipped (name/year mismatch) | Never |
| `failed` | Technical error (timeout, crash) | Yes |

## Project Structure

```
src/
├── 01_fetch_flickr_photos.js      # Flickr API metadata fetcher
├── 03_extract_and_index_takeout.js # Google Takeout parser
├── 04_dedup_engine.js             # Duplicate detection engine
├── 05_generate_report.js          # HTML report generator
├── 06_tag_for_deletion.js         # Tag duplicates for deletion
├── 07_export_icloud_metadata.py   # Apple Photos metadata export
├── 08_icloud_cross_reference.js   # iCloud ↔ Google cross-reference
├── 09_puppeteer_delete.js         # Browser-based deletion (duplicates)
├── 12_find_orphans.js             # Orphan candidate detection
├── 13_orphan_spot_check.js        # Random visual verification
├── 14_orphan_delete.js            # Browser-based deletion (orphans)
├── helpers/
│   └── extract_json_from_zip.py   # Extract JSON from Takeout zips
└── lib/
    ├── google_auth.js             # OAuth2 authentication flow
    ├── scoring.js                 # Duplicate confidence scoring
    └── utils.js                   # Shared utilities
```

## Data Flow

```
Flickr API ──→ flickr_photos.json ──┐
                                     ├──→ dedup_engine ──→ duplicate_pairs.json
Google Takeout ──→ takeout_index.json ┘          │
                                                  ├──→ safe_to_delete.json ──→ Puppeteer Delete
iCloud (osxphotos) ──→ icloud_index.json ────────┘
                              │
                              └──→ orphan_candidates.json ──→ Puppeteer Delete
```

## Limitations

- **Google Photos API** does not support deletion — browser automation is the only option
- **Puppeteer scripts** depend on Google Photos DOM structure, which may change
- **iCloud export** requires macOS with Apple Photos app
- **Step numbering** has gaps (02, 10, 11) — these were diagnostic tools used during development

## Contributing

Contributions are welcome! Please open an issue or submit a pull request.

## License

[MIT](LICENSE)
