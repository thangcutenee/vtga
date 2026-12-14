import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Project root directory (where server.js lives). */
export const PROJECT_ROOT = path.resolve(__dirname, '..');

/** Port to listen on (default 8686). */
export const PORT = Number.parseInt(process.env.PORT || '8686', 10) || 8686;

/** Data directory (default ./data resolved relative to PROJECT_ROOT). */
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(PROJECT_ROOT, process.env.DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');

export const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
export const THUMB_DIR = path.join(PROJECT_ROOT, '.thumb_cache');

export const LOG_DIR = process.env.LOG_DIR
  ? path.resolve(PROJECT_ROOT, process.env.LOG_DIR)
  : path.join(PROJECT_ROOT, 'logs');

export const LOG_KEEP_DAYS = Math.max(
  1,
  Number.parseInt(process.env.LOG_KEEP_DAYS || '14', 10) || 14
);

const defaultJobs = Math.max(1, Math.floor((os.availableParallelism?.() || os.cpus().length || 2) / 2));
const envJobs = Number.parseInt(process.env.MAX_IMAGE_JOBS || '', 10);
export const MAX_IMAGE_JOBS = Number.isFinite(envJobs) && envJobs >= 1 ? envJobs : defaultJobs;

// Data subdirectories (matching Python database.py & image_processor.py)
export const SAVED_ASSETS_DIR = path.join(DATA_DIR, 'saved_assets');
export const SAVED_POSTERS_DIR = path.join(DATA_DIR, 'saved_posters');
export const AUTO_BACKUPS_DIR = path.join(DATA_DIR, 'auto_backups');
export const SESSION_CROPS_DIR = path.join(DATA_DIR, 'session_crops');
export const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
export const SKINS_DIR = path.join(DATA_DIR, 'skins');
export const EFFECTS_DIR = path.join(DATA_DIR, 'effects');
export const IGNORED_THUMBS_DIR = path.join(DATA_DIR, 'ignored_thumbs');
export const TRASH_SKINS_DIR = path.join(DATA_DIR, '_trash_skins');
export const DB_PATH = path.join(DATA_DIR, 'studio.db');

export const CATALOG_PATH = path.join(DATA_DIR, 'catalog.json');
export const SIGNATURES_PATH = path.join(DATA_DIR, 'skin_signatures.json');
export const RULES_PATH = path.join(DATA_DIR, 'skin_order_rules.json');
export const IGNORED_SKINS_PATH = path.join(DATA_DIR, 'ignored_skins.json');

/** Whitelisted /data/<subdir> directories served publicly to authenticated users. */
export const ALLOWED_DATA_SUBDIRS = new Set([
  'skins',
  'effects',
  'items',
  'evo_badges',
  'top_badges',
  'accessories',
  'vip',
  'session_crops',
  'saved_assets',
  'saved_posters',
]);

/** Build version constant replacing Python _IP_MTIME in scan cache key. */
export const BUILD_VERSION = 'node-v2026-12-06';
