import express from 'express';
import { sendJson } from './utils.js';

/**
 * Centralized deny-by-default policy table for ALL /api/* routes (I-1, I-6, I-7).
 * Any /api/* route not listed here is denied automatically before reaching any handler.
 *
 * Fields:
 *   method: 'GET' | 'POST'
 *   path: canonical lowercase path without trailing slash
 *   auth: 'public' | 'user' | 'admin'
 *   bodyType: 'none' | 'json' | 'raw'
 *   bodyLimit: size string for POST routes (default '16kb')
 *   timeoutMs: body read timeout in ms (default 30000)
 */
export const API_POLICY = [
  // Health & Public Auth
  { method: 'GET', path: '/api/health', auth: 'public', bodyType: 'none' },
  { method: 'GET', path: '/api/auth/me', auth: 'public', bodyType: 'none' },
  { method: 'POST', path: '/api/auth/login', auth: 'public', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/register', auth: 'public', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/logout', auth: 'public', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/request-reset', auth: 'public', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/reset-password', auth: 'public', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/auth/google/start', auth: 'public', bodyType: 'none' },
  { method: 'GET', path: '/api/auth/google/callback', auth: 'public', bodyType: 'none', timeoutMs: 20000 },

  // Legacy Auth Protected (kept for backwards compatibility)
  { method: 'GET', path: '/api/auth/users', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/auth/toggle-register', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/delete-user', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/auth/change-password', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },

  // Self Account API (Part II)
  { method: 'GET', path: '/api/account/me', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/account/change-password', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/account/recovery-email', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/account/sessions', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/account/logout-others', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/account/redeem-code', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/account/wallet-history', auth: 'user', bodyType: 'none' },

  // Saved Poster Accounts
  { method: 'GET', path: '/api/accounts', auth: 'user', bodyType: 'none' },
  { method: 'GET', path: '/api/accounts/get', auth: 'user', bodyType: 'none' },
  { method: 'GET', path: '/api/accounts/download-batch', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/accounts/rename', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/accounts/delete', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },

  // User Notifications Report
  { method: 'POST', path: '/api/notifications/report', auth: 'user', bodyType: 'json', bodyLimit: '256kb' },

  // Catalog, Scan, Match, Render & Adaptive Render Queue
  { method: 'GET', path: '/api/catalog', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/scan-one', auth: 'user', bodyType: 'raw', bodyLimit: '30mb', timeoutMs: 60000 },
  { method: 'POST', path: '/api/match-text-list', auth: 'user', bodyType: 'json', bodyLimit: '256kb' },
  { method: 'POST', path: '/api/render/preview', auth: 'user', bodyType: 'json', bodyLimit: '4mb', timeoutMs: 30000 },
  { method: 'POST', path: '/api/render', auth: 'user', bodyType: 'json', bodyLimit: '4mb', timeoutMs: 60000 },
  { method: 'POST', path: '/api/render/enqueue', auth: 'user', bodyType: 'json', bodyLimit: '4mb', timeoutMs: 60000 },
  { method: 'GET', path: '/api/render/jobs', auth: 'user', bodyType: 'none' },
  { method: 'GET', path: '/api/render/jobs/get', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/render/jobs/cancel', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },

  // Garena User Endpoints
  { method: 'GET', path: '/api/garena/status', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/garena/captcha/generate', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/garena/captcha/verify', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/garena/check-skins', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/garena/check-jobs/enqueue', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/garena/check-jobs/get', auth: 'user', bodyType: 'none' },
  { method: 'POST', path: '/api/garena/check-jobs/cancel', auth: 'user', bodyType: 'json', bodyLimit: '16kb' },

  // Admin: Backup & System
  { method: 'GET', path: '/api/backup/download', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/backup/restore', auth: 'admin', bodyType: 'raw', bodyLimit: '300mb', timeoutMs: 120000 },
  { method: 'POST', path: '/api/system/cleanup', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },

  // Admin: Notifications
  { method: 'GET', path: '/api/admin/notifications', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/notifications/dismiss', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },

  // Admin: Garena Settings
  { method: 'GET', path: '/api/admin/garena/settings', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/garena/settings', auth: 'admin', bodyType: 'json', bodyLimit: '64kb' },
  { method: 'POST', path: '/api/admin/garena/clear-lockouts', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },

  // Admin: Library & Rules
  { method: 'GET', path: '/api/library/find-duplicates', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/library/save-skins-batch', auth: 'admin', bodyType: 'json', bodyLimit: '256kb' },
  { method: 'POST', path: '/api/library/ignore-skins-batch', auth: 'admin', bodyType: 'json', bodyLimit: '256kb' },
  { method: 'POST', path: '/api/library/unignore-skin', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/library/update-skin', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/library/batch-update-tag', auth: 'admin', bodyType: 'json', bodyLimit: '128kb' },
  { method: 'POST', path: '/api/library/batch-delete', auth: 'admin', bodyType: 'json', bodyLimit: '128kb' },
  { method: 'POST', path: '/api/library/restore-skins', auth: 'admin', bodyType: 'json', bodyLimit: '2mb' },
  { method: 'POST', path: '/api/library/replace-skin-image', auth: 'admin', bodyType: 'raw', bodyLimit: '30mb', timeoutMs: 60000 },
  { method: 'POST', path: '/api/library/tags/save', auth: 'admin', bodyType: 'json', bodyLimit: '64kb' },
  { method: 'POST', path: '/api/library/delete-skin', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/library/update-effect', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/library/delete-effect', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/library/upload-asset', auth: 'admin', bodyType: 'raw', bodyLimit: '30mb', timeoutMs: 60000 },
  { method: 'GET', path: '/api/rules/export', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/rules/learn-order', auth: 'admin', bodyType: 'json', bodyLimit: '256kb' },
  { method: 'GET', path: '/api/rules/clusters', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/rules/clusters', auth: 'admin', bodyType: 'json', bodyLimit: '256kb' },

  // Admin: User Management Dashboard & Audit Logs (Part II)
  { method: 'GET', path: '/api/admin/dashboard/stats', auth: 'admin', bodyType: 'none' },
  { method: 'GET', path: '/api/admin/users', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/users/set-status', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/users/set-role', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/users/set-quota', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/users/adjust-wallet', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/users/wallet-history', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/users/revoke-sessions', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/users/reset-password', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/users/delete', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/settings/max-users', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/limit/settings', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/limit/settings', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/codes', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/codes/create', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/codes/delete', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/audit-logs', auth: 'admin', bodyType: 'none' },
  { method: 'GET', path: '/api/admin/queue/status', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/queue/settings', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/poster-defaults', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/poster-defaults', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/storage/status', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/storage/settings', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'POST', path: '/api/admin/storage/cleanup-now', auth: 'admin', bodyType: 'json', bodyLimit: '16kb' },
  { method: 'GET', path: '/api/admin/smtp/status', auth: 'admin', bodyType: 'none' },
  { method: 'POST', path: '/api/admin/smtp/test', auth: 'admin', bodyType: 'json', bodyLimit: '16kb', timeoutMs: 25000 },
];

const POLICY_MAP = new Map();
for (const rule of API_POLICY) {
  POLICY_MAP.set(`${rule.method.toUpperCase()} ${rule.path.toLowerCase()}`, rule);
}

const RAW_PARSERS_BY_LIMIT = new Map();
function getRawParser(limit) {
  const key = String(limit || '16kb');
  if (!RAW_PARSERS_BY_LIMIT.has(key)) {
    RAW_PARSERS_BY_LIMIT.set(key, express.raw({ type: () => true, limit: key }));
  }
  return RAW_PARSERS_BY_LIMIT.get(key);
}

export function parseSizeBytes(limitStr) {
  const m = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?$/i.exec(String(limitStr || '16kb').trim());
  if (!m) return 16 * 1024;
  const val = Number(m[1]);
  const unit = (m[2] || 'b').toLowerCase();
  if (unit === 'kb') return Math.floor(val * 1024);
  if (unit === 'mb') return Math.floor(val * 1024 * 1024);
  if (unit === 'gb') return Math.floor(val * 1024 * 1024 * 1024);
  return Math.floor(val);
}

export function canonicalApiPath(normPath) {
  let p = String(normPath || '/').toLowerCase();
  if (p.length > 1 && p.endsWith('/')) {
    p = p.replace(/\/+$/, '');
  }
  return p;
}

export function lookupApiPolicy(method, normPath) {
  const key = `${String(method || 'GET').toUpperCase()} ${canonicalApiPath(normPath)}`;
  return POLICY_MAP.get(key) || null;
}

/**
 * Handler-level defense-in-depth auth check.
 */
export function requireAuth(req, res) {
  const curUser = req.getCurrentUser();
  if (!curUser) {
    sendJson(res, { ok: false, error: 'Vui lòng đăng nhập để tiếp tục' }, 401);
    return null;
  }
  if (curUser.status === 'locked') {
    sendJson(res, { ok: false, error: 'Tài khoản đã bị khoá. Vui lòng liên hệ Admin.' }, 403);
    return null;
  }
  return curUser;
}

/**
 * Handler-level defense-in-depth admin check (I-1 item 4).
 */
export function requireAdmin(req, res) {
  const curUser = requireAuth(req, res);
  if (!curUser) return null;
  if (curUser.role !== 'admin') {
    sendJson(res, { ok: false, error: 'Chức năng này chỉ dành cho tài khoản Admin' }, 403);
    return null;
  }
  return curUser;
}

/**
 * Safe JSON body reader for API route handlers.
 */
export function getJsonBody(req) {
  if (req.jsonBody && typeof req.jsonBody === 'object' && !Array.isArray(req.jsonBody)) {
    return req.jsonBody;
  }
  if (!req.body || req.body.length === 0) return {};
  const str = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  const parsed = JSON.parse(str || '{}');
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function checkCsrfSameOrigin(req) {
  const origin = req.headers.origin;
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (origin !== undefined && origin !== '') {
    try {
      const parsed = new URL(String(origin));
      if (!host || parsed.host.toLowerCase() !== host) {
        return false;
      }
    } catch {
      return false;
    }
    return true;
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }
  return true;
}

/**
 * Centralized API Policy Middleware:
 * 1. Matches /api/* on lowercased normalized path (blocks case/slash/dot bypass).
 * 2. Deny-by-default for any unlisted /api/* route.
 * 3. CSRF Origin / Sec-Fetch-Site check on non-GET API requests (I-6).
 * 4. Auth & Role enforcement BEFORE reading request body (I-1, I-7).
 * 5. Content-Type: application/json enforcement for JSON endpoints (I-6).
 * 6. Per-route body size limit + read timeout + safe JSON parsing (I-7).
 */
export function createApiPolicyMiddleware() {
  return (req, res, next) => {
    const p = canonicalApiPath(req.normPath);
    if (p !== '/api' && !p.startsWith('/api/')) {
      next();
      return;
    }

    const rule = lookupApiPolicy(req.method, p);
    if (!rule) {
      const msg = req.method === 'POST' ? 'Unknown endpoint' : 'Not found';
      sendJson(res, { ok: false, error: msg }, 404);
      return;
    }

    // Reject uppercase/non-canonical API URL even before auth/role check?
    // Checking auth/role first returns 401/403 (standard security response),
    // and case-sensitive Express routing will still 404 any non-canonical URL!

    // 1. CSRF same-origin enforcement on state-changing requests
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (!checkCsrfSameOrigin(req)) {
        sendJson(res, { ok: false, error: 'Yêu cầu cross-site không được phép' }, 403);
        return;
      }
    }

    // 2. Auth & role enforcement BEFORE body parsing
    if (rule.auth === 'user' || rule.auth === 'admin') {
      const curUser = req.getCurrentUser();
      if (!curUser) {
        sendJson(res, { ok: false, error: 'Vui lòng đăng nhập để tiếp tục' }, 401);
        return;
      }
      if (curUser.status === 'locked') {
        sendJson(res, { ok: false, error: 'Tài khoản đã bị khoá. Vui lòng liên hệ Admin.' }, 403);
        return;
      }
      if (rule.auth === 'admin' && curUser.role !== 'admin') {
        sendJson(res, { ok: false, error: 'Chức năng này chỉ dành cho tài khoản Admin' }, 403);
        return;
      }
    }

    // 3. Reject non-canonical path variants (e.g. /API/..., /api/backup/download/, %2F)
    // Even an authenticated admin must use canonical lowercase paths with no encoded slashes.
    const qIdx = req.url.indexOf('?');
    const rawPathOnly = qIdx === -1 ? req.url : req.url.slice(0, qIdx);
    if (rawPathOnly !== rule.path) {
      const msg = req.method === 'POST' ? 'Unknown endpoint' : 'Not found';
      sendJson(res, { ok: false, error: msg }, 404);
      return;
    }

    // 4. GET/HEAD or no-body routes finish here
    if (req.method === 'GET' || req.method === 'HEAD' || rule.bodyType === 'none') {
      next();
      return;
    }

    // 5. Enforce Content-Type: application/json for JSON endpoints (I-6)
    if (rule.bodyType === 'json') {
      const ct = String(req.headers['content-type'] || '').trim().toLowerCase();
      if (!/^application\/json(?:\s*;|$)/.test(ct)) {
        sendJson(res, { ok: false, error: 'Yêu cầu Content-Type: application/json' }, 415);
        return;
      }
    }

    // 6. Early Content-Length check BEFORE reading stream (I-7)
    const maxBytes = parseSizeBytes(rule.bodyLimit || '16kb');
    const clRaw = req.headers['content-length'];
    if (clRaw !== undefined) {
      const clNum = Number.parseInt(String(clRaw), 10);
      if (Number.isFinite(clNum) && clNum > maxBytes) {
        sendJson(res, { ok: false, error: 'Dữ liệu gửi lên quá lớn' }, 413);
        return;
      }
    }

    // 7. Read body with per-route size limit and read timeout
    const timeoutMs = Number(rule.timeoutMs) || 30_000;
    let timedOut = false;
    const bodyTimer = setTimeout(() => {
      timedOut = true;
      if (!res.headersSent) {
        sendJson(res, { ok: false, error: 'Hết thời gian đọc dữ liệu gửi lên' }, 408);
      }
      req.destroy();
    }, timeoutMs);
    if (typeof bodyTimer.unref === 'function') bodyTimer.unref();

    const parser = getRawParser(rule.bodyLimit || '16kb');
    parser(req, res, (err) => {
      clearTimeout(bodyTimer);
      if (timedOut || res.headersSent) return;
      if (err) {
        if (err.type === 'entity.too.large' || err.status === 413) {
          sendJson(res, { ok: false, error: 'Dữ liệu gửi lên quá lớn' }, 413);
          return;
        }
        if (err.status === 400) {
          sendJson(res, { ok: false, error: 'Dữ liệu không hợp lệ' }, 400);
          return;
        }
        next(err);
        return;
      }

      if (rule.bodyType === 'json') {
        const rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
        if (rawBuf.length === 0) {
          req.jsonBody = {};
        } else {
          try {
            const parsed = JSON.parse(rawBuf.toString('utf8'));
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
              sendJson(res, { ok: false, error: 'Dữ liệu không hợp lệ' }, 400);
              return;
            }
            req.jsonBody = parsed;
          } catch {
            sendJson(res, { ok: false, error: 'Dữ liệu không hợp lệ' }, 400);
            return;
          }
        }
      }

      next();
    });
  };
}
