import crypto from 'node:crypto';
import os from 'node:os';
import { logger } from '../logger.js';
import { prepareStmt, runTx, withDbConn } from './connection.js';

export const QUEUE_SETTINGS_KEY = 'queue_settings';

function getDefaultNormalConcurrency() {
  const threads = os.availableParallelism?.() || os.cpus()?.length || 2;
  return Math.max(1, Math.min(8, Math.floor(threads / 2)));
}

export const DEFAULT_QUEUE_SETTINGS = Object.freeze({
  max_concurrent_normal: getDefaultNormalConcurrency(),
  max_concurrent_throttled: 1,
  cpu_high_pct: 85,
  cpu_sustain_sec: 5,
  slow_render_sec: 6,
  max_pending_per_user: 3,
  admin_priority: true,
  scan_queue_on_high_cpu: true,
});

function clampInt(val, fallback, min, max) {
  const n = Number.parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeQueueSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const normal = clampInt(src.max_concurrent_normal, DEFAULT_QUEUE_SETTINGS.max_concurrent_normal, 1, 16);
  const throttled = clampInt(src.max_concurrent_throttled, DEFAULT_QUEUE_SETTINGS.max_concurrent_throttled, 1, normal);
  return {
    max_concurrent_normal: normal,
    max_concurrent_throttled: Math.min(throttled, normal),
    cpu_high_pct: clampInt(src.cpu_high_pct, DEFAULT_QUEUE_SETTINGS.cpu_high_pct, 40, 99),
    cpu_sustain_sec: clampInt(src.cpu_sustain_sec, DEFAULT_QUEUE_SETTINGS.cpu_sustain_sec, 1, 60),
    slow_render_sec: clampInt(src.slow_render_sec, DEFAULT_QUEUE_SETTINGS.slow_render_sec, 1, 60),
    max_pending_per_user: clampInt(src.max_pending_per_user, DEFAULT_QUEUE_SETTINGS.max_pending_per_user, 1, 20),
    admin_priority: src.admin_priority === undefined ? true : Boolean(src.admin_priority),
    scan_queue_on_high_cpu: src.scan_queue_on_high_cpu === undefined ? true : Boolean(src.scan_queue_on_high_cpu),
  };
}

export function getQueueSettings() {
  return withDbConn((conn) => {
    try {
      const row = prepareStmt(conn, 'SELECT value FROM app_settings WHERE key = ?').get(QUEUE_SETTINGS_KEY);
      if (!row || !row.value) return sanitizeQueueSettings(DEFAULT_QUEUE_SETTINGS);
      return sanitizeQueueSettings(JSON.parse(row.value));
    } catch (err) {
      logger.warn('Failed to load queue_settings; using defaults', err);
      return sanitizeQueueSettings(DEFAULT_QUEUE_SETTINGS);
    }
  });
}

export function saveQueueSettings(raw) {
  const clean = sanitizeQueueSettings(raw);
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(QUEUE_SETTINGS_KEY, JSON.stringify(clean));
    });
  });
  return clean;
}

export function generateOrderCode(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const yy = String(now.getFullYear()).slice(-2);
  const stamp = `${yy}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rnd = crypto.randomBytes(3).toString('hex');
  return `Order_${stamp}_${rnd}`;
}

function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function formatJobRow(row, { includePayload = false, includeBilling = false } = {}) {
  if (!row) return null;
  const out = {
    id: row.id,
    order_code: row.order_code,
    user_id: row.user_id,
    user_email: row.user_email || '',
    account_id: row.account_id || '',
    account_name: row.account_name || '',
    status: row.status,
    priority: Number(row.priority || 0),
    billable_count: Number(row.billable_count || 1),
    result: safeJsonParse(row.result_json, null),
    error_message: row.error_message || '',
    retry_count: Number(row.retry_count || 0),
    created_at: row.created_at,
    started_at: row.started_at || '',
    finished_at: row.finished_at || '',
  };
  if (includePayload) {
    out.payload = safeJsonParse(row.payload_json, null);
  }
  if (includeBilling) {
    out.billing_meta = safeJsonParse(row.billing_meta_json, null);
  }
  return out;
}

export function countUserActiveRenderJobs(userId) {
  return withDbConn((conn) => {
    const row = prepareStmt(
      conn,
      "SELECT COUNT(*) AS cnt FROM render_jobs WHERE user_id = ? AND status IN ('queued', 'processing')"
    ).get(String(userId || ''));
    return Number(row?.cnt || 0);
  });
}

export function createRenderJob({
  id = '',
  order_code = '',
  user_id,
  user_email = '',
  account_id = '',
  account_name = '',
  priority = 0,
  billable_count = 1,
  payload = null,
  billing_meta = null,
}) {
  const nowIso = new Date().toISOString();
  const jobId = id || `rjob_${crypto.randomBytes(8).toString('hex')}`;
  const orderCode = order_code || generateOrderCode();
  const payloadStr = payload ? JSON.stringify(payload) : '';
  const billingStr = billing_meta ? JSON.stringify(billing_meta) : '{}';

  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        `INSERT INTO render_jobs (
          id, order_code, user_id, user_email, account_id, account_name,
          status, priority, billable_count, payload_json, billing_meta_json,
          result_json, error_message, retry_count, created_at, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, '', '', 0, ?, '', '')`
      ).run(
        jobId,
        orderCode,
        String(user_id || ''),
        String(user_email || ''),
        String(account_id || ''),
        String(account_name || ''),
        priority ? 1 : 0,
        Math.max(1, Number(billable_count || 1)),
        payloadStr,
        billingStr,
        nowIso
      );
    });
  });

  return getRenderJob(jobId, { includePayload: false, includeBilling: false });
}

export function getRenderJob(jobId, opts = {}) {
  return withDbConn((conn) => {
    const row = prepareStmt(conn, 'SELECT * FROM render_jobs WHERE id = ?').get(String(jobId || ''));
    return formatJobRow(row, opts);
  });
}

export function listUserRenderJobs(userId, limit = 20) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit || 20)));
  return withDbConn((conn) => {
    const rows = prepareStmt(
      conn,
      `SELECT id, order_code, user_id, user_email, account_id, account_name,
              status, priority, billable_count, result_json, error_message,
              retry_count, created_at, started_at, finished_at
       FROM render_jobs
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    ).all(String(userId || ''), safeLimit);
    return rows.map((r) => formatJobRow(r));
  });
}

export function listAllActiveRenderJobs(limit = 50) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit || 50)));
  return withDbConn((conn) => {
    const rows = prepareStmt(
      conn,
      `SELECT id, order_code, user_id, user_email, account_id, account_name,
              status, priority, billable_count, result_json, error_message,
              retry_count, created_at, started_at, finished_at
       FROM render_jobs
       WHERE status IN ('queued', 'processing')
       ORDER BY CASE status WHEN 'processing' THEN 0 ELSE 1 END, priority DESC, created_at ASC
       LIMIT ?`
    ).all(safeLimit);
    return rows.map((r) => formatJobRow(r));
  });
}

export function listRecoverableRenderJobs() {
  return withDbConn((conn) => {
    const rows = prepareStmt(
      conn,
      `SELECT * FROM render_jobs
       WHERE status IN ('queued', 'processing')
       ORDER BY priority DESC, created_at ASC`
    ).all();
    return rows.map((r) => formatJobRow(r, { includePayload: true, includeBilling: true }));
  });
}

export function claimRenderJobForProcessing(jobId) {
  const nowIso = new Date().toISOString();
  return withDbConn((conn) =>
    runTx(conn, () => {
      const info = prepareStmt(
        conn,
        `UPDATE render_jobs
         SET status = 'processing', started_at = ?
         WHERE id = ? AND status = 'queued'`
      ).run(nowIso, String(jobId || ''));
      if (!info.changes) return null;
      const row = prepareStmt(conn, 'SELECT * FROM render_jobs WHERE id = ?').get(String(jobId || ''));
      return formatJobRow(row, { includePayload: true, includeBilling: true });
    })
  );
}

export function resetProcessingJobToQueued(jobId, incrementRetry = true) {
  return withDbConn((conn) =>
    runTx(conn, () => {
      const sql = incrementRetry
        ? `UPDATE render_jobs SET status = 'queued', started_at = '', retry_count = retry_count + 1 WHERE id = ? AND status IN ('queued', 'processing')`
        : `UPDATE render_jobs SET status = 'queued', started_at = '' WHERE id = ? AND status = 'processing'`;
      prepareStmt(conn, sql).run(String(jobId || ''));
      const row = prepareStmt(conn, 'SELECT * FROM render_jobs WHERE id = ?').get(String(jobId || ''));
      return formatJobRow(row, { includePayload: true, includeBilling: true });
    })
  );
}

export function markRenderJobDone(jobId, { account_id = '', account_name = '', result = null } = {}) {
  const nowIso = new Date().toISOString();
  const resStr = result ? JSON.stringify(result) : '{}';
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        `UPDATE render_jobs
         SET status = 'done',
             account_id = COALESCE(NULLIF(?, ''), account_id),
             account_name = COALESCE(NULLIF(?, ''), account_name),
             result_json = ?,
             payload_json = '',
             error_message = '',
             finished_at = ?
         WHERE id = ?`
      ).run(String(account_id || ''), String(account_name || ''), resStr, nowIso, String(jobId || ''));
    });
  });
}

export function markRenderJobFailed(jobId, errorMessage = 'Lỗi ghép ảnh') {
  const nowIso = new Date().toISOString();
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        `UPDATE render_jobs
         SET status = 'failed',
             error_message = ?,
             payload_json = '',
             finished_at = ?
         WHERE id = ?`
      ).run(String(errorMessage || 'Lỗi ghép ảnh').slice(0, 500), nowIso, String(jobId || ''));
    });
  });
}

export function cancelQueuedRenderJob(jobId, userId, isAdmin = false) {
  const nowIso = new Date().toISOString();
  return withDbConn((conn) =>
    runTx(conn, () => {
      const existing = prepareStmt(conn, 'SELECT * FROM render_jobs WHERE id = ?').get(String(jobId || ''));
      if (!existing) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy đơn xử lý.' };
      }
      if (!isAdmin && existing.user_id !== String(userId || '')) {
        return { ok: false, statusCode: 403, error: 'Bạn không có quyền hủy đơn của tài khoản khác.' };
      }
      if (existing.status !== 'queued') {
        const msg =
          existing.status === 'processing'
            ? 'Đơn đã vào bước ghép ảnh, không thể hủy ngang.'
            : 'Đơn này đã kết thúc hoặc đã bị hủy trước đó.';
        return { ok: false, statusCode: 409, error: msg };
      }

      const info = prepareStmt(
        conn,
        `UPDATE render_jobs
         SET status = 'cancelled',
             payload_json = '',
             error_message = 'Người dùng đã hủy khi đang chờ',
             finished_at = ?
         WHERE id = ? AND status = 'queued'`
      ).run(nowIso, existing.id);

      if (!info.changes) {
        return { ok: false, statusCode: 409, error: 'Đơn vừa chuyển sang bước ghép ảnh, không thể hủy.' };
      }

      const updated = prepareStmt(conn, 'SELECT * FROM render_jobs WHERE id = ?').get(existing.id);
      return {
        ok: true,
        job: formatJobRow(updated, { includePayload: false, includeBilling: true }),
      };
    })
  );
}

export function cleanupOldRenderJobs(olderThanHours = 24) {
  const cutoffIso = new Date(Date.now() - Math.max(1, Number(olderThanHours || 24)) * 3600 * 1000).toISOString();
  return withDbConn((conn) =>
    runTx(conn, () => {
      const info = prepareStmt(
        conn,
        `DELETE FROM render_jobs
         WHERE status IN ('done', 'failed', 'cancelled')
           AND finished_at <> ''
           AND finished_at < ?`
      ).run(cutoffIso);
      return Number(info.changes || 0);
    })
  );
}
