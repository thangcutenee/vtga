import express from 'express';
import {
  addAdminNotifications,
  cleanupServerStorage,
  deleteAdminNotification,
  getPosterDefaults,
  getServerStorageBreakdown,
  getStorageSettings,
  listAdminNotifications,
  savePosterDefaults,
  saveStorageSettings,
  writeAuditLog,
} from '../../db/database.js';
import { StorageMaintenanceScheduler } from '../../queue/storage-scheduler.js';
import { getSmtpConfigSummary, sendTestEmail } from '../../mail/mailer.js';
import { getJsonBody, requireAdmin, requireAuth } from '../policy.js';
import { getClientIp, isSafeInternalDataUrl, rateLimiters } from '../security.js';
import { sendJson } from '../utils.js';

export function registerAdminRoutes(
  app,
  {
    withImageSlot = async (fn) => fn(),
    getCatalogSkins = () => null,
    standardizeAllSkins = () => ({}),
    storageScheduler = null,
    renderQueue = null,
  } = {}
) {
  const router = express.Router({ caseSensitive: true, strict: false });
  const localStorageRunner =
    storageScheduler ||
    new StorageMaintenanceScheduler({
      getCatalogSkins,
      isRenderIdle: () => (renderQueue ? renderQueue.getAdminStatus().queue.active_count === 0 : true),
      autoStart: false,
    });

  router.get('/api/admin/notifications', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const items = listAdminNotifications(true);
    sendJson(res, { ok: true, notifications: items, count: items.length });
  });

  router.post('/api/notifications/report', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;

    // I-11: Rate-limit 30 reports / hour / user
    const hit = rateLimiters.notifReportUser.hit(`ntf_rep:${curUser.id}`);
    if (!hit.allowed) {
      sendJson(
        res,
        {
          ok: false,
          retry_after_sec: hit.retryAfterSec,
          error: `Bạn đã gửi quá nhiều báo cáo. Vui lòng thử lại sau ${hit.retryAfterSec} giây.`,
        },
        429
      );
      return;
    }

    const payload = getJsonBody(req);
    if (!Array.isArray(payload.items)) {
      sendJson(res, { ok: false, error: 'Danh sách báo cáo không hợp lệ.' }, 400);
      return;
    }
    if (payload.items.length > 50) {
      sendJson(res, { ok: false, error: 'Chỉ được gửi tối đa 50 mục mỗi lần báo cáo.' }, 400);
      return;
    }

    // Validate each item strictly (I-11)
    const sanitized = [];
    for (const raw of payload.items) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const kind = String(raw.kind || 'missing_skin').trim();
      if (kind !== 'missing_skin' && kind !== 'missing_effect') {
        sendJson(res, { ok: false, error: 'Loại thông báo không hợp lệ.' }, 400);
        return;
      }
      const title = String(raw.title || 'Mục mới chưa có trong kho').trim();
      if (title.length > 120) {
        sendJson(res, { ok: false, error: 'Tiêu đề thông báo tối đa 120 ký tự.' }, 400);
        return;
      }
      const imageUrl = String(raw.image_url || '').trim();
      if (imageUrl && !isSafeInternalDataUrl(imageUrl)) {
        sendJson(res, { ok: false, error: 'Đường dẫn ảnh báo cáo không hợp lệ (chỉ chấp nhận /data/...).' }, 400);
        return;
      }
      const detail =
        raw.detail && typeof raw.detail === 'object' && !Array.isArray(raw.detail) ? raw.detail : {};
      if (Buffer.byteLength(JSON.stringify(detail), 'utf8') > 4096) {
        sendJson(res, { ok: false, error: 'Chi tiết thông báo vượt quá 4KB.' }, 400);
        return;
      }
      sanitized.push({ kind, title, image_url: imageUrl, detail });
    }

    const added = addAdminNotifications(sanitized, curUser.email || '', { fromUserReport: true });
    sendJson(res, { ok: true, added });
  });

  router.post('/api/admin/notifications/dismiss', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    deleteAdminNotification(String(payload.id || ''), Boolean(payload.clear_all));
    sendJson(res, { ok: true });
  });

  router.post('/api/system/cleanup', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const { stats, stdStats } = await withImageSlot(async () => {
      const s = cleanupServerStorage(getCatalogSkins(), 900);
      const st = await standardizeAllSkins();
      return { stats: s, stdStats: st };
    });
    sendJson(res, { ok: true, ...stats, ...stdStats });
  });

  router.get('/api/admin/poster-defaults', (req, res) => {
    if (!requireAdmin(req, res)) return;
    sendJson(res, { ok: true, defaults: getPosterDefaults() });
  });

  router.post('/api/admin/poster-defaults', (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    const payload = getJsonBody(req);
    const saved = savePosterDefaults(payload);
    writeAuditLog({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      action: 'admin_update_poster_defaults',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: saved,
    });
    sendJson(res, { ok: true, defaults: saved });
  });

  router.get('/api/admin/storage/status', (req, res) => {
    if (!requireAdmin(req, res)) return;
    sendJson(res, {
      ok: true,
      settings: getStorageSettings(),
      breakdown: getServerStorageBreakdown(),
    });
  });

  router.post('/api/admin/storage/settings', (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    const payload = getJsonBody(req);
    const saved = saveStorageSettings(payload);
    writeAuditLog({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      action: 'admin_update_storage_settings',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: {
        poster_retention_enabled: saved.poster_retention_enabled,
        poster_retention_hours: saved.poster_retention_hours,
        skip_admin_posters: saved.skip_admin_posters,
        auto_cleanup_enabled: saved.auto_cleanup_enabled,
        auto_cleanup_interval_hours: saved.auto_cleanup_interval_hours,
        auto_backup_keep_count: saved.auto_backup_keep_count,
        audit_log_retention_days: saved.audit_log_retention_days,
      },
    });
    sendJson(res, {
      ok: true,
      settings: saved,
      breakdown: getServerStorageBreakdown(),
    });
  });

  router.post('/api/admin/storage/cleanup-now', (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    const out = localStorageRunner.runNow({ trigger: 'manual', allowVacuum: true });
    if (!out.ok) {
      sendJson(res, out, out.busy ? 409 : 500);
      return;
    }
    writeAuditLog({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      action: 'admin_run_storage_cleanup',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: out.summary,
    });
    sendJson(res, out);
  });

  router.get('/api/admin/smtp/status', (req, res) => {
    if (!requireAdmin(req, res)) return;
    sendJson(res, { ok: true, smtp: getSmtpConfigSummary() });
  });

  router.post('/api/admin/smtp/test', async (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    const payload = getJsonBody(req);
    const summary = getSmtpConfigSummary();
    const targetEmail = String(payload?.to || adminUser.email || summary.from || '').trim();
    if (!targetEmail || !targetEmail.includes('@')) {
      sendJson(res, { ok: false, error: 'Vui lòng nhập email nhận thư thử hợp lệ.' }, 400);
      return;
    }
    try {
      const result = await sendTestEmail({ to: targetEmail });
      writeAuditLog({
        actorId: adminUser.id,
        actorEmail: adminUser.email,
        action: 'admin_smtp_test',
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || '',
        detail: { ok: true, to: targetEmail, provider: result.provider, host: summary.host, port: summary.port },
      });
      sendJson(res, { ok: true, to: targetEmail, provider: result.provider, smtp: summary });
    } catch (err) {
      writeAuditLog({
        actorId: adminUser.id,
        actorEmail: adminUser.email,
        action: 'admin_smtp_test',
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || '',
        detail: { ok: false, to: targetEmail, error: err?.message || String(err) },
      });
      sendJson(res, { ok: false, error: err?.message || 'Gửi mail thử thất bại.' }, 400);
    }
  });

  app.use(router);
}
