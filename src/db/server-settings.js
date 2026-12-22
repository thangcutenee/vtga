import { logger } from '../logger.js';
import { prepareStmt, runTx, withDbConn } from './connection.js';
import { DEFAULT_LIGHTROOM_PRESET, LEGACY_LIGHTROOM_PRESET, normalizeLightroomPreset } from '../processor/lightroom-presets.js';

export const POSTER_DEFAULTS_KEY = 'poster_defaults';
export const STORAGE_SETTINGS_KEY = 'storage_settings';

export const DEFAULT_POSTER_DEFAULTS = Object.freeze({
  row_gap_px: 24,
  block_gap_px: 9,
  tlt_gap_px: 24,
  outer_margin_px: 12,
  top_badge_scale: 60,
  lightroom_enabled: true,
  lightroom_preset: DEFAULT_LIGHTROOM_PRESET,
  editor_color_enabled: false,
  exposure_ev: 0,
  saturation_pct: 0,
  version: 1,
  updated_at: '',
});

export const DEFAULT_STORAGE_SETTINGS = Object.freeze({
  poster_retention_enabled: false,
  poster_retention_value: 7,
  poster_retention_unit: 'days', // 'hours' | 'days'
  poster_retention_hours: 168,
  skip_admin_posters: true,
  auto_cleanup_enabled: true,
  auto_cleanup_interval_value: 6,
  auto_cleanup_interval_unit: 'hours', // 'hours' | 'days'
  auto_cleanup_interval_hours: 6,
  session_crop_max_age_min: 30,
  thumb_cache_max_age_days: 7,
  trash_skin_retention_days: 7,
  audit_log_retention_days: 90,
  auto_backup_keep_count: 5,
  last_cleanup_at: '',
  last_cleanup_summary: null,
});

function clampInt(val, fallback, min, max) {
  const n = Number.parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampFloat(val, fallback, min, max, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return Number(clamped.toFixed(decimals));
}

function normalizeUnit(raw, fallback = 'hours') {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'days' || s === 'day') return 'days';
  if (s === 'hours' || s === 'hour') return 'hours';
  return fallback;
}

export function sanitizePosterDefaults(raw = {}, prev = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const prevObj = prev && typeof prev === 'object' ? prev : DEFAULT_POSTER_DEFAULTS;

  let preset;
  if (src.lightroom_preset !== undefined) {
    preset = normalizeLightroomPreset(src.lightroom_preset, LEGACY_LIGHTROOM_PRESET);
  } else if (prev && prev.lightroom_preset) {
    preset = normalizeLightroomPreset(prev.lightroom_preset, LEGACY_LIGHTROOM_PRESET);
  } else if (src.exposure_ev !== undefined || src.saturation_pct !== undefined) {
    preset = LEGACY_LIGHTROOM_PRESET;
  } else {
    preset = DEFAULT_LIGHTROOM_PRESET;
  }

  const defaultEv = preset === 'aov_glow' ? 0 : 0.4;
  const defaultSat = preset === 'aov_glow' ? 0 : 30;

  return {
    row_gap_px: clampInt(src.row_gap_px, prevObj.row_gap_px ?? 24, 0, 100),
    block_gap_px: clampInt(src.block_gap_px, prevObj.block_gap_px ?? 9, 0, 60),
    tlt_gap_px: clampInt(src.tlt_gap_px, prevObj.tlt_gap_px ?? 24, 0, 100),
    outer_margin_px: clampInt(src.outer_margin_px, prevObj.outer_margin_px ?? 12, 0, 60),
    top_badge_scale: clampInt(src.top_badge_scale, prevObj.top_badge_scale ?? 60, 30, 95),
    lightroom_enabled: src.lightroom_enabled === undefined ? (prevObj.lightroom_enabled !== false) : Boolean(src.lightroom_enabled),
    lightroom_preset: preset,
    editor_color_enabled: src.editor_color_enabled === undefined ? Boolean(prevObj.editor_color_enabled === true) : Boolean(src.editor_color_enabled),
    exposure_ev: clampFloat(src.exposure_ev, prevObj.exposure_ev ?? defaultEv, -0.5, 1.2, 2),
    saturation_pct: clampInt(src.saturation_pct, prevObj.saturation_pct ?? defaultSat, -30, 80),
    version: Math.max(1, Number.parseInt(String(src.version ?? prevObj.version ?? 1), 10) || 1),
    updated_at: String(src.updated_at ?? prevObj.updated_at ?? ''),
  };
}

export function getPosterDefaults() {
  try {
    return withDbConn((conn) => {
      const row = prepareStmt(conn, 'SELECT value FROM app_settings WHERE key = ?').get(POSTER_DEFAULTS_KEY);
      if (!row || !row.value) return sanitizePosterDefaults(DEFAULT_POSTER_DEFAULTS);
      return sanitizePosterDefaults(JSON.parse(row.value));
    });
  } catch (err) {
    logger.warn('Failed to load poster_defaults; using defaults', err);
    return sanitizePosterDefaults(DEFAULT_POSTER_DEFAULTS);
  }
}

export function savePosterDefaults(raw) {
  const prev = getPosterDefaults();
  const next = sanitizePosterDefaults(
    {
      ...raw,
      version: Math.max(1, Number(prev.version || 1)) + 1,
      updated_at: new Date().toISOString(),
    },
    prev
  );
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(POSTER_DEFAULTS_KEY, JSON.stringify(next));
    });
  });
  return next;
}

export function sanitizeStorageSettings(raw = {}, prev = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const p = prev && typeof prev === 'object' ? prev : DEFAULT_STORAGE_SETTINGS;

  const retEnabled =
    src.poster_retention_enabled === undefined
      ? Boolean(p.poster_retention_enabled)
      : Boolean(src.poster_retention_enabled);
  const retUnit = normalizeUnit(src.poster_retention_unit ?? p.poster_retention_unit, 'days');
  const retMax = retUnit === 'days' ? 365 : 8760;
  const retVal = clampInt(src.poster_retention_value, p.poster_retention_value ?? 7, 1, retMax);
  const retHours = retUnit === 'days' ? retVal * 24 : retVal;

  const cleanEnabled =
    src.auto_cleanup_enabled === undefined
      ? Boolean(p.auto_cleanup_enabled)
      : Boolean(src.auto_cleanup_enabled);
  const cleanUnit = normalizeUnit(src.auto_cleanup_interval_unit ?? p.auto_cleanup_interval_unit, 'hours');
  const cleanMax = cleanUnit === 'days' ? 30 : 720;
  const cleanVal = clampInt(src.auto_cleanup_interval_value, p.auto_cleanup_interval_value ?? 6, 1, cleanMax);
  const cleanHours = cleanUnit === 'days' ? cleanVal * 24 : cleanVal;

  const summary =
    src.last_cleanup_summary && typeof src.last_cleanup_summary === 'object'
      ? src.last_cleanup_summary
      : p.last_cleanup_summary || null;

  return {
    poster_retention_enabled: retEnabled,
    poster_retention_value: retVal,
    poster_retention_unit: retUnit,
    poster_retention_hours: retHours,
    skip_admin_posters:
      src.skip_admin_posters === undefined ? p.skip_admin_posters !== false : Boolean(src.skip_admin_posters),
    auto_cleanup_enabled: cleanEnabled,
    auto_cleanup_interval_value: cleanVal,
    auto_cleanup_interval_unit: cleanUnit,
    auto_cleanup_interval_hours: cleanHours,
    session_crop_max_age_min: clampInt(src.session_crop_max_age_min, p.session_crop_max_age_min ?? 30, 15, 1440),
    thumb_cache_max_age_days: clampInt(src.thumb_cache_max_age_days, p.thumb_cache_max_age_days ?? 7, 1, 90),
    trash_skin_retention_days: clampInt(src.trash_skin_retention_days, p.trash_skin_retention_days ?? 7, 1, 90),
    audit_log_retention_days: clampInt(src.audit_log_retention_days, p.audit_log_retention_days ?? 90, 0, 3650),
    auto_backup_keep_count: clampInt(src.auto_backup_keep_count, p.auto_backup_keep_count ?? 5, 1, 30),
    last_cleanup_at: String(src.last_cleanup_at ?? p.last_cleanup_at ?? ''),
    last_cleanup_summary: summary,
  };
}

export function getStorageSettings() {
  try {
    return withDbConn((conn) => {
      const row = prepareStmt(conn, 'SELECT value FROM app_settings WHERE key = ?').get(STORAGE_SETTINGS_KEY);
      if (!row || !row.value) return sanitizeStorageSettings(DEFAULT_STORAGE_SETTINGS);
      return sanitizeStorageSettings(JSON.parse(row.value));
    });
  } catch (err) {
    logger.warn('Failed to load storage_settings; using defaults', err);
    return sanitizeStorageSettings(DEFAULT_STORAGE_SETTINGS);
  }
}

export function saveStorageSettings(raw) {
  const prev = getStorageSettings();
  const next = sanitizeStorageSettings(raw, prev);
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(STORAGE_SETTINGS_KEY, JSON.stringify(next));
    });
  });
  return next;
}

export function recordStorageCleanupResult(summary) {
  const prev = getStorageSettings();
  return saveStorageSettings({
    ...prev,
    last_cleanup_at: new Date().toISOString(),
    last_cleanup_summary: summary,
  });
}

export function getPublicPosterRetentionPolicy() {
  const s = getStorageSettings();
  return {
    enabled: Boolean(s.poster_retention_enabled),
    value: s.poster_retention_value,
    unit: s.poster_retention_unit,
    hours: s.poster_retention_hours,
    skip_admin: Boolean(s.skip_admin_posters),
  };
}
