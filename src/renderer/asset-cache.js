import fs from 'node:fs';
import path from 'node:path';
import { ALLOWED_DATA_SUBDIRS, DATA_DIR, PROJECT_ROOT, PUBLIC_DIR } from '../config.js';
import { inspectInternalDataPath } from '../http/upload-guard.js';
import { isWithinDir } from '../http/utils.js';
import { openImage } from '../pil/index.js';

const RENDER_ALLOWED_DATA_SUBDIRS = new Set([
  ...ALLOWED_DATA_SUBDIRS,
  'evo',
  'templates',
  'exports',
]);

const DECODED_MAX_BYTES = 384 * 1024 * 1024; // ~384 MB decoded PilImage budget per thread
const FITTED_CARD_MAX_ENTRIES = 3000; // max 3000 fitted RGB skin cards
const FITTED_BADGE_MAX_ENTRIES = 512; // max 512 fitted RGBA badges/icons
const COMPOSITE_CARD_MAX_ENTRIES = 3000; // max 3000 composite RGB cards

const IMMUTABLE_PREFIXES = [
  'data/skins/',
  'data/effects/',
  'data/items/',
  'data/evo/',
  'data/evo_badges/',
  'data/top_badges/',
  'data/accessories/',
  'data/vip/',
  'data/templates/',
  'rank_tags/',
];

/** @type {Map<string, { img: import('../pil/image.js').PilImage, bytes: number, mtimeMs: number, size: number }>} */
const decodedCache = new Map();
let decodedBytes = 0;

/** @type {Map<string, import('../pil/image.js').PilImage>} */
const fittedCardCache = new Map();

/** @type {Map<string, import('../pil/image.js').PilImage>} */
const fittedBadgeCache = new Map();

/** @type {Map<string, import('../pil/image.js').PilImage>} */
const compositeCardCache = new Map();

export function normalizeAssetRelPath(relUrl) {
  if (!relUrl) return '';
  return String(relUrl).split('?')[0].replaceAll('\\', '/').replace(/^\/+/, '');
}

export function isImmutableLibraryAsset(relUrl) {
  const clean = normalizeAssetRelPath(relUrl).toLowerCase();
  for (let i = 0; i < IMMUTABLE_PREFIXES.length; i++) {
    if (clean.startsWith(IMMUTABLE_PREFIXES[i])) return true;
  }
  return false;
}

/**
 * Load and decode a local `/data/...` asset into a READ-ONLY PilImage.
 * - Immutable library assets (`/data/skins/`, `/data/effects/`, `/data/items/`, etc.) are cached without repeated disk I/O.
 * - Dynamic assets (`/data/session_crops/`, `/data/saved_posters/`, `/data/saved_assets/`) ALWAYS check `fs.statSync` `mtimeMs` + `size` before reusing cache.
 * - Callers MUST NEVER mutate the returned PilImage in place (clone via `.copy()` or `.convert(...)` before drawing).
 */
export async function openCachedLocalAsset(relUrl) {
  const norm = normalizeAssetRelPath(relUrl);
  if (/^rank_tags\/[a-z0-9_-]+\.png$/i.test(norm)) {
    const hit = decodedCache.get(norm);
    if (hit) {
      decodedCache.delete(norm);
      decodedCache.set(norm, hit);
      return hit.img;
    }

    const p = path.resolve(PUBLIC_DIR, norm);
    if (!isWithinDir(p, PUBLIC_DIR)) return null;

    try {
      if (!fs.statSync(p).isFile()) return null;
    } catch {
      return null;
    }

    const img = await openImage(p);
    const bytes = img.data.byteLength;
    if (bytes <= DECODED_MAX_BYTES) {
      const prev = decodedCache.get(norm);
      if (prev) {
        decodedBytes -= prev.bytes;
        decodedCache.delete(norm);
      }
      while (decodedCache.size > 0 && decodedBytes + bytes > DECODED_MAX_BYTES) {
        const [oldestKey, oldestVal] = decodedCache.entries().next().value;
        decodedBytes -= oldestVal.bytes;
        decodedCache.delete(oldestKey);
      }
      decodedCache.set(norm, { img, bytes, mtimeMs: 0, size: 0 });
      decodedBytes += bytes;
    }
    return img;
  }

  const inspected = inspectInternalDataPath(relUrl);
  if (!inspected.isDataRef || !inspected.safe || !RENDER_ALLOWED_DATA_SUBDIRS.has(inspected.topDir)) {
    return null;
  }
  const clean = `data/${inspected.relUnderData}`;

  const immutable = isImmutableLibraryAsset(clean);
  if (immutable) {
    const hit = decodedCache.get(clean);
    if (hit) {
      decodedCache.delete(clean);
      decodedCache.set(clean, hit);
      return hit.img;
    }
  }

  const p = path.resolve(DATA_DIR, inspected.relUnderData);
  if (!isWithinDir(p, DATA_DIR)) return null;

  let st;
  try {
    st = fs.statSync(p);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }

  if (!immutable) {
    const hit = decodedCache.get(clean);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      decodedCache.delete(clean);
      decodedCache.set(clean, hit);
      return hit.img;
    }
    if (hit) {
      decodedBytes -= hit.bytes;
      decodedCache.delete(clean);
    }
  }

  const img = await openImage(p);
  const bytes = img.data.byteLength;
  if (bytes <= DECODED_MAX_BYTES) {
    const prev = decodedCache.get(clean);
    if (prev) {
      decodedBytes -= prev.bytes;
      decodedCache.delete(clean);
    }
    while (decodedCache.size > 0 && decodedBytes + bytes > DECODED_MAX_BYTES) {
      const [oldestKey, oldestVal] = decodedCache.entries().next().value;
      decodedBytes -= oldestVal.bytes;
      decodedCache.delete(oldestKey);
    }
    decodedCache.set(clean, { img, bytes, mtimeMs: st.mtimeMs, size: st.size });
    decodedBytes += bytes;
  }
  return img;
}

/**
 * Return a READ-ONLY fitted RGB card for immutable library assets (`${cleanRel}|${w}x${h}`),
 * computing via `computeFn()` on cache miss. Never caches mutable crops without immutable flag.
 * Callers MUST NOT mutate the returned PilImage in place!
 */
export function getCachedFittedCard(relUrl, targetW, targetH, computeFn) {
  const clean = normalizeAssetRelPath(relUrl);
  if (!clean || !isImmutableLibraryAsset(clean)) {
    return computeFn();
  }
  const key = `${clean}|${targetW}x${targetH}`;
  const hit = fittedCardCache.get(key);
  if (hit) {
    fittedCardCache.delete(key);
    fittedCardCache.set(key, hit);
    return hit;
  }
  const card = computeFn();
  fittedCardCache.set(key, card);
  while (fittedCardCache.size > FITTED_CARD_MAX_ENTRIES) {
    const oldestKey = fittedCardCache.keys().next().value;
    fittedCardCache.delete(oldestKey);
  }
  return card;
}

/**
 * Return a READ-ONLY fitted RGBA badge/icon/template (`${cleanRel}|${opTag}|${w}x${h}`) for immutable library assets.
 * Callers MUST call `.copy()` if they plan to mutate pixels/alpha (e.g. `.putalpha(...)` or `drawOpsOnPilImage(...)`).
 */
export function getCachedFittedBadge(relUrl, opTag, targetW, targetH, computeFn) {
  const clean = normalizeAssetRelPath(relUrl);
  if (!clean || !isImmutableLibraryAsset(clean)) {
    return computeFn();
  }
  const key = `${clean}|${opTag}|${targetW}x${targetH}`;
  const hit = fittedBadgeCache.get(key);
  if (hit) {
    fittedBadgeCache.delete(key);
    fittedBadgeCache.set(key, hit);
    return hit;
  }
  const badge = computeFn();
  fittedBadgeCache.set(key, badge);
  while (fittedBadgeCache.size > FITTED_BADGE_MAX_ENTRIES) {
    const oldestKey = fittedBadgeCache.keys().next().value;
    fittedBadgeCache.delete(oldestKey);
  }
  return badge;
}

/**
 * Peek (without computing) a cached fitted RGB card for immutable library assets.
 * Returns the cached PilImage (refreshing LRU) or `null` on miss / ineligible asset.
 * Callers MUST NOT mutate the returned PilImage in place!
 */
export function peekCachedFittedCard(relUrl, targetW, targetH) {
  const clean = normalizeAssetRelPath(relUrl);
  if (!clean || !isImmutableLibraryAsset(clean)) {
    return null;
  }
  const key = `${clean}|${targetW}x${targetH}`;
  const hit = fittedCardCache.get(key);
  if (!hit) return null;
  fittedCardCache.delete(key);
  fittedCardCache.set(key, hit);
  return hit;
}

/**
 * Peek (without computing) a cached fitted RGBA badge/icon/template for immutable library assets.
 * Returns the cached PilImage (refreshing LRU) or `null` on miss / ineligible asset.
 * Callers MUST call `.copy()` if they plan to mutate pixels/alpha.
 */
export function peekCachedFittedBadge(relUrl, opTag, targetW, targetH) {
  const clean = normalizeAssetRelPath(relUrl);
  if (!clean || !isImmutableLibraryAsset(clean)) {
    return null;
  }
  const key = `${clean}|${opTag}|${targetW}x${targetH}`;
  const hit = fittedBadgeCache.get(key);
  if (!hit) return null;
  fittedBadgeCache.delete(key);
  fittedBadgeCache.set(key, hit);
  return hit;
}

/**
 * Return a READ-ONLY composite RGB card for `key`, computing via `computeAsyncFn()` on cache miss.
 * `computeAsyncFn` may return `null`/`undefined` to skip caching.
 * Callers MUST NOT mutate the returned PilImage in place!
 */
export async function getCachedCompositeCard(key, computeAsyncFn) {
  const hit = compositeCardCache.get(key);
  if (hit) {
    compositeCardCache.delete(key);
    compositeCardCache.set(key, hit);
    return hit;
  }
  const val = await computeAsyncFn();
  if (val !== null && val !== undefined) {
    compositeCardCache.set(key, val);
    while (compositeCardCache.size > COMPOSITE_CARD_MAX_ENTRIES) {
      const oldestKey = compositeCardCache.keys().next().value;
      compositeCardCache.delete(oldestKey);
    }
  }
  return val;
}

export function clearAssetCache() {
  decodedCache.clear();
  decodedBytes = 0;
  fittedCardCache.clear();
  fittedBadgeCache.clear();
  compositeCardCache.clear();
}
