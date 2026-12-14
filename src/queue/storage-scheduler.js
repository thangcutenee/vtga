import {
  cleanupServerStorage,
  getServerStorageBreakdown,
  getStorageSettings,
  recordStorageCleanupResult,
} from '../db/database.js';
import { logger } from '../logger.js';

/**
 * Periodic storage maintenance & expired-poster purge scheduler.
 * Runs lightweight checks every 5 minutes (unref'd timer) and executes
 * full cleanup / VACUUM safely when configured interval is due.
 */
export class StorageMaintenanceScheduler {
  constructor({
    getCatalogSkins = () => null,
    isRenderIdle = () => true,
    checkIntervalMs = 5 * 60 * 1000,
    autoStart = true,
  } = {}) {
    this._getCatalogSkins = getCatalogSkins;
    this._isRenderIdle = isRenderIdle;
    this._checkIntervalMs = Math.max(10_000, Number(checkIntervalMs || 5 * 60 * 1000));
    this._timer = null;
    this._running = false;
    this._lastPurgeOnlyMs = 0;

    if (autoStart) {
      this.start();
    }
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this._tick();
    }, this._checkIntervalMs);
    this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _tick() {
    if (this._running) return;
    let settings;
    try {
      settings = getStorageSettings();
    } catch {
      return;
    }

    const nowMs = Date.now();
    const lastCleanupMs = settings.last_cleanup_at ? Date.parse(settings.last_cleanup_at) || 0 : 0;
    const intervalMs = Math.max(1, Number(settings.auto_cleanup_interval_hours || 6)) * 3600 * 1000;

    if (settings.auto_cleanup_enabled && nowMs - lastCleanupMs >= intervalMs) {
      this.runNow({ trigger: 'scheduled' });
      return;
    }

    // Even if full cleanup interval hasn't elapsed yet, check expired posters every 30 min when enabled
    if (settings.poster_retention_enabled && nowMs - this._lastPurgeOnlyMs >= 30 * 60 * 1000) {
      this._lastPurgeOnlyMs = nowMs;
      this.runNow({ trigger: 'retention_check', allowVacuum: false });
    }
  }

  runNow({ trigger = 'manual', allowVacuum = true } = {}) {
    if (this._running) {
      return {
        ok: false,
        busy: true,
        error: 'Hệ thống đang dọn dẹp bộ nhớ, vui lòng đợi vài giây.',
      };
    }

    this._running = true;
    const t0 = Date.now();
    try {
      const settings = getStorageSettings();
      const canVacuum = Boolean(allowVacuum && this._isRenderIdle());
      const skins = typeof this._getCatalogSkins === 'function' ? this._getCatalogSkins() : null;

      const stats = cleanupServerStorage(skins, Math.max(60, Number(settings.session_crop_max_age_min || 30) * 60), {
        vacuum: canVacuum,
        thumbCacheMaxAgeDays: settings.thumb_cache_max_age_days,
        trashSkinRetentionDays: settings.trash_skin_retention_days,
        auditLogRetentionDays: settings.audit_log_retention_days,
        autoBackupKeepCount: settings.auto_backup_keep_count,
        purgeExpired: Boolean(settings.poster_retention_enabled),
        posterRetentionHours: settings.poster_retention_hours,
        skipAdminPosters: settings.skip_admin_posters !== false,
      });

      const summary = {
        trigger,
        ran_at: new Date().toISOString(),
        duration_ms: Date.now() - t0,
        vacuumed: canVacuum,
        ...stats,
      };
      const updatedSettings = recordStorageCleanupResult(summary);
      const breakdown = getServerStorageBreakdown();

      if (stats.removed_files > 0 || stats.purged_posters > 0 || stats.purged_db_rows > 0 || trigger === 'manual') {
        logger.info(
          `[storage] Cleanup (${trigger}): posters=${stats.purged_posters}, files=${stats.removed_files}, db_rows=${stats.purged_db_rows}, freed=${stats.freed_mb}MB, vacuum=${canVacuum}`
        );
      }

      return {
        ok: true,
        summary,
        settings: updatedSettings,
        breakdown,
      };
    } catch (err) {
      logger.error('[storage] Cleanup failed', err);
      return {
        ok: false,
        error: err?.message || 'Lỗi trong quá trình dọn dẹp bộ nhớ.',
      };
    } finally {
      this._running = false;
    }
  }
}
