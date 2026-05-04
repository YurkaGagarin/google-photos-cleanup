/**
 * Script 01: Fetch #FlickrMigration photos from Google Photos API
 * 
 * Purpose:
 *   1. Get all media items created by our app (scope: appcreateddata)
 *   2. Filter those with #FlickrMigration in description
 *   3. Determine date window (min/max creationTime)
 *   4. Build album map: mediaItemId → [albumNames]
 *   5. Save to data/flickr_photos.json
 * 
 * Output:
 *   - data/flickr_photos.json  — array of photo objects
 *   - data/album_map.json      — mediaItemId → album names
 *   - Console: statistics + date window
 */

import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import ora from 'ora';
import cliProgress from 'cli-progress';
import { getAuthClient } from './lib/google_auth.js';

const DATA_DIR = path.resolve('data');
const OUTPUT_FILE = path.join(DATA_DIR, 'flickr_photos.json');
const ALBUM_MAP_FILE = path.join(DATA_DIR, 'album_map.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/**
 * Fetch all media items from Google Photos (app-created only).
 * Uses pagination with pageToken.
 */
async function fetchAllMediaItems(authClient) {
  const baseUrl = 'https://photoslibrary.googleapis.com/v1/mediaItems';
  const items = [];
  let pageToken = null;
  let pageNum = 0;

  const spinner = ora('Fetching media items from Google Photos API...').start();

  do {
    pageNum++;
    const params = new URLSearchParams({ pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);

    const response = await authClient.request({
      url: `${baseUrl}?${params.toString()}`,
      method: 'GET',
    });

    const { mediaItems = [], nextPageToken } = response.data;
    items.push(...mediaItems);
    pageToken = nextPageToken;

    spinner.text = `Fetching media items... Page ${pageNum}, total: ${items.length}`;
  } while (pageToken);

  spinner.succeed(`Fetched ${items.length} media items in ${pageNum} pages`);
  return items;
}

/**
 * Fetch all albums created by our app.
 */
async function fetchAllAlbums(authClient) {
  const baseUrl = 'https://photoslibrary.googleapis.com/v1/albums';
  const albums = [];
  let pageToken = null;

  const spinner = ora('Fetching albums...').start();

  do {
    const params = new URLSearchParams({ pageSize: '50' });
    if (pageToken) params.set('pageToken', pageToken);

    const response = await authClient.request({
      url: `${baseUrl}?${params.toString()}`,
      method: 'GET',
    });

    const { albums: pageAlbums = [], nextPageToken } = response.data;
    albums.push(...pageAlbums);
    pageToken = nextPageToken;
  } while (pageToken);

  spinner.succeed(`Fetched ${albums.length} albums`);
  return albums;
}

/**
 * For each album, fetch its media items to build the album membership map.
 */
async function buildAlbumMap(authClient, albums) {
  const albumMap = {}; // mediaItemId → [{ albumId, albumTitle }]
  
  const bar = new cliProgress.SingleBar({
    format: `Scanning albums |${chalk.cyan('{bar}')}| {value}/{total} | {albumTitle}`,
    barCompleteChar: '█',
    barIncompleteChar: '░',
  });
  
  bar.start(albums.length, 0, { albumTitle: '' });

  for (let i = 0; i < albums.length; i++) {
    const album = albums[i];
    bar.update(i + 1, { albumTitle: album.title?.substring(0, 30) || 'Untitled' });

    let pageToken = null;
    do {
      const body = {
        albumId: album.id,
        pageSize: 100,
      };
      if (pageToken) body.pageToken = pageToken;

      const response = await authClient.request({
        url: 'https://photoslibrary.googleapis.com/v1/mediaItems:search',
        method: 'POST',
        data: body,
      });

      const { mediaItems = [], nextPageToken } = response.data;
      
      for (const item of mediaItems) {
        if (!albumMap[item.id]) albumMap[item.id] = [];
        albumMap[item.id].push({
          albumId: album.id,
          albumTitle: album.title,
        });
      }

      pageToken = nextPageToken;
    } while (pageToken);
  }

  bar.stop();
  return albumMap;
}

/**
 * Main execution
 */
async function main() {
  console.log(chalk.bold('\n📸 Script 01: Fetch #FlickrMigration Photos\n'));

  // 1. Auth
  const authClient = await getAuthClient();

  // 2. Fetch all media items
  const allItems = await fetchAllMediaItems(authClient);

  // 3. Filter #FlickrMigration
  const flickrPhotos = allItems.filter(item => 
    item.description && item.description.includes('#FlickrMigration')
  );

  console.log(chalk.green(`\n✅ Found ${flickrPhotos.length} #FlickrMigration photos out of ${allItems.length} total`));

  // 4. Extract relevant fields
  const photos = flickrPhotos.map(item => ({
    mediaItemId: item.id,
    filename: item.filename,
    creationTime: item.mediaMetadata?.creationTime || null,
    description: item.description || '',
    mimeType: item.mimeType,
    width: parseInt(item.mediaMetadata?.width) || null,
    height: parseInt(item.mediaMetadata?.height) || null,
    productUrl: item.productUrl || null,
  }));

  // 5. Determine date window
  const dates = photos
    .map(p => p.creationTime ? new Date(p.creationTime) : null)
    .filter(d => d && !isNaN(d.getTime()))
    .sort((a, b) => a - b);

  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];

  console.log(chalk.bold('\n📅 Date Window:'));
  console.log(`   Min: ${chalk.yellow(minDate?.toISOString() || 'N/A')}`);
  console.log(`   Max: ${chalk.yellow(maxDate?.toISOString() || 'N/A')}`);
  
  if (minDate && maxDate) {
    const minYear = minDate.getFullYear();
    const maxYear = maxDate.getFullYear();
    console.log(chalk.bold(`\n🎯 Takeout: request export for years ${chalk.cyan(minYear)} — ${chalk.cyan(maxYear)}`));
  }

  // 6. Fetch albums and build map
  const albums = await fetchAllAlbums(authClient);
  const albumMap = await buildAlbumMap(authClient, albums);

  // Count photos in albums
  let photosInAlbums = 0;
  for (const photo of photos) {
    if (albumMap[photo.mediaItemId]) {
      photosInAlbums++;
    }
  }

  // 7. Statistics
  console.log(chalk.bold('\n📊 Statistics:'));
  console.log(`   Total #FlickrMigration photos: ${chalk.cyan(photos.length)}`);
  console.log(`   Photos in albums:              ${chalk.cyan(photosInAlbums)}`);
  console.log(`   Photos NOT in albums:          ${chalk.cyan(photos.length - photosInAlbums)}`);
  console.log(`   Total albums:                  ${chalk.cyan(albums.length)}`);

  // MIME type breakdown
  const mimeGroups = {};
  for (const p of photos) {
    const mime = p.mimeType || 'unknown';
    mimeGroups[mime] = (mimeGroups[mime] || 0) + 1;
  }
  console.log(chalk.bold('\n📁 MIME Types:'));
  for (const [mime, count] of Object.entries(mimeGroups).sort((a, b) => b[1] - a[1])) {
    console.log(`   ${mime}: ${count}`);
  }

  // 8. Save
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(photos, null, 2));
  console.log(chalk.green(`\n💾 Saved ${photos.length} photos → ${OUTPUT_FILE}`));

  fs.writeFileSync(ALBUM_MAP_FILE, JSON.stringify(albumMap, null, 2));
  console.log(chalk.green(`💾 Saved album map (${Object.keys(albumMap).length} entries) → ${ALBUM_MAP_FILE}`));

  // 9. Summary for next steps
  console.log(chalk.bold.yellow('\n═══════════════════════════════════════'));
  console.log(chalk.bold('  Next Steps:'));
  console.log(chalk.bold.yellow('═══════════════════════════════════════'));
  console.log(`  1. Order Google Takeout for years ${minDate?.getFullYear() || '?'}–${maxDate?.getFullYear() || '?'}`);
  console.log(`  2. Run: npm run 02:icloud`);
  console.log(`  3. Wait for Takeout, then: npm run 03:takeout\n`);
}

main().catch(err => {
  console.error(chalk.red('❌ Fatal error:'), err.message);
  process.exit(1);
});
