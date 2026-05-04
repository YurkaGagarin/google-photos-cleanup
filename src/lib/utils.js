/**
 * Utility functions for photo metadata processing.
 */

/**
 * Extract base filename without Flickr suffixes, extensions, and counters.
 * 
 * Examples:
 *   "IMG_4521_48372615293_o.jpg" → "IMG_4521"
 *   "IMG_4521.HEIC"              → "IMG_4521"
 *   "IMG_4521(1).jpg"            → "IMG_4521"
 *   "IMG_4521-edited.jpg"        → "IMG_4521"
 *   "DSC_0042_12345678_o.jpg"    → "DSC_0042"
 *   "Screenshot 2024-01-15.png"  → "Screenshot 2024-01-15"
 * 
 * @param {string} filename
 * @returns {string} base name
 */
export function extractBaseName(filename) {
  if (!filename) return '';
  
  // Remove extension
  let name = filename.replace(/\.[^.]+$/, '');
  
  // Remove Flickr suffix pattern: _DIGITS_o or _DIGITS_b etc.
  name = name.replace(/_\d{5,}_[a-z]$/, '');
  
  // Remove duplicate counter: (1), (2), etc.
  name = name.replace(/\(\d+\)$/, '');
  
  // Remove -edited suffix
  name = name.replace(/-edited$/i, '');
  
  // Trim whitespace
  return name.trim();
}

/**
 * Normalize any date input to a UTC Date object.
 * Handles: ISO strings, Unix timestamps (seconds), Date objects.
 * 
 * @param {string|number|Date} date
 * @returns {Date|null}
 */
export function normalizeDate(date) {
  if (!date) return null;
  
  if (date instanceof Date) {
    return isNaN(date.getTime()) ? null : date;
  }
  
  // Unix timestamp in seconds (Google Takeout format)
  if (typeof date === 'number' || /^\d{10}$/.test(date)) {
    const ts = typeof date === 'number' ? date : parseInt(date);
    return new Date(ts * 1000);
  }
  
  // Unix timestamp in milliseconds
  if (/^\d{13}$/.test(date)) {
    return new Date(parseInt(date));
  }
  
  // ISO string or other parseable format
  const parsed = new Date(date);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Check if a filename indicates an edited version.
 * @param {string} filename
 * @returns {boolean}
 */
export function isEdited(filename) {
  if (!filename) return false;
  return /-edited\./i.test(filename) || /-edited$/i.test(filename);
}

/**
 * Check if a file is likely a Live Photo video component.
 * @param {string} filename
 * @param {number} sizeBytes - file size in bytes
 * @returns {boolean}
 */
export function isLivePhotoVideo(filename, sizeBytes) {
  if (!filename) return false;
  const isVideo = /\.(mov|mp4)$/i.test(filename);
  const isSmall = sizeBytes && sizeBytes < 5 * 1024 * 1024; // < 5 MB
  return isVideo && isSmall;
}

/**
 * Calculate file size difference as percentage.
 * @param {number} sizeA
 * @param {number} sizeB
 * @returns {number} percentage (positive = A is larger)
 */
export function fileSizeDiffPercent(sizeA, sizeB) {
  if (!sizeA || !sizeB) return 0;
  return ((sizeA - sizeB) / sizeB) * 100;
}

/**
 * Format bytes to human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

/**
 * Get YYYY-MM string from a date for grouping by month.
 * @param {Date|string} date
 * @returns {string} e.g. "2019-05"
 */
export function getMonthKey(date) {
  const d = normalizeDate(date);
  if (!d) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
