/**
 * Scoring System for duplicate detection.
 * 
 * Compares two photo metadata objects and returns a confidence score.
 * 
 * Score Table:
 *   +50  Base filename match  (IMG_4521 ↔ IMG_4521_xxx_o)
 *   +100 Date match ±2 sec (Flickr vs iPhone names differ, date alone confirms)
 *   +50  Date match ±2 min (but NOT ±2 sec)
 *   +30  Date offset = exact N hours (timezone issue)
 * 
 * Decision:
 *   ≥ 100 → DUPLICATE (no phash needed)
 *   50-99 → NEEDS PHASH VERIFICATION
 *   < 50  → NOT DUPLICATE
 */

import { extractBaseName, normalizeDate } from './utils.js';

/**
 * @param {Object} photoA - { filename: string, date: string|Date }
 * @param {Object} photoB - { filename: string, date: string|Date }
 * @returns {{ score: number, breakdown: string[], needsPhash: boolean }}
 */
export function calculateScore(photoA, photoB) {
  let score = 0;
  const breakdown = [];

  // 1. Filename comparison
  const baseA = extractBaseName(photoA.filename);
  const baseB = extractBaseName(photoB.filename);
  
  if (baseA && baseB && baseA.toLowerCase() === baseB.toLowerCase()) {
    score += 50;
    breakdown.push(`+50 filename: "${baseA}" = "${baseB}"`);
  }

  // 2. Date comparison
  const dateA = normalizeDate(photoA.date);
  const dateB = normalizeDate(photoB.date);
  
  if (dateA && dateB) {
    const diffMs = Math.abs(dateA.getTime() - dateB.getTime());
    const diffSec = diffMs / 1000;

    if (diffSec <= 2) {
      score += 100;
      breakdown.push(`+100 date: ±${diffSec.toFixed(1)}s (exact match)`);
    } else if (diffSec <= 120) {
      score += 50;
      breakdown.push(`+50 date: ±${diffSec.toFixed(0)}s (soft match, ≤2min)`);
    } else {
      // Check for exact hour offset (timezone issue)
      const diffHours = diffMs / (3600 * 1000);
      const roundedHours = Math.round(diffHours);
      const hourRemainder = Math.abs(diffMs - roundedHours * 3600 * 1000) / 1000;
      
      if (roundedHours >= 1 && roundedHours <= 14 && hourRemainder <= 5) {
        score += 30;
        breakdown.push(`+30 date: ${roundedHours}h offset (timezone shift, remainder ${hourRemainder.toFixed(1)}s)`);
      }
    }
  }

  const needsPhash = score >= 50 && score < 100;

  return { score, breakdown, needsPhash };
}

/**
 * Batch score: for a single Flickr photo, find best match among candidates.
 * @param {Object} flickrPhoto - { filename, date, description, ... }
 * @param {Array} candidates - array of Takeout photos from same day
 * @returns {{ bestMatch: Object|null, score: number, breakdown: string[], needsPhash: boolean }}
 */
export function findBestMatch(flickrPhoto, candidates) {
  let bestMatch = null;
  let bestResult = { score: 0, breakdown: [], needsPhash: false };

  for (const candidate of candidates) {
    // Skip if candidate is also a FlickrMigration photo
    if (candidate.description && candidate.description.includes('#FlickrMigration')) {
      continue;
    }

    const result = calculateScore(flickrPhoto, candidate);
    
    if (result.score > bestResult.score) {
      bestResult = result;
      bestMatch = candidate;
    }
  }

  return { bestMatch, ...bestResult };
}
