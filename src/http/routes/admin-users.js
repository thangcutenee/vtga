import express from 'express';
import {
  adminAdjustUserWallet,
  adminCreateActivationCodes,
  adminDeleteActivationCode,
  adminDeleteUser,
  adminListActivationCodes,
  adminResetUserPasswordAsync,
  adminRevokeUserSessions,
  adminSetUserQuota,
  adminSetUserRole,
  adminSetUserStatus,
  getAdminDashboardStats,
  getLimitSettings,
  listAdminUsers,
  listAuditLogs,
  listWalletTransactions,
  saveLimitSettings,
  setMaxUsers,
} from '../../db/database.js';
import { getJsonBody, requireAdmin } from '../policy.js';
import { ensureRecentAdminReauthAsync } from '../reauth.js';
import { getClientIp, isValidUserId } from '../security.js';
import { getQueryParam, sendJson } from '../utils.js';

function getReqMeta(req) {
  return {
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'] || '',
  };
}

function requireValidTargetId(payload, res) {
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  if (!isValidUserId(id)) {
    sendJson(res, { ok: false, error: 'ID tài khoản không hợp lệ.' }, 400);
    return null;
  }
  return id;
}

export function registerAdminUserRoutes(app) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/admin/dashboard/stats', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const stats = getAdminDashboardStats();
    sendJson(res, { ok: true, ...stats });
  });

  router.get('/api/admin/users', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const q = getQueryParam(req, 'q', '').trim().slice(0, 64);
    const role = getQueryParam(req, 'role', '').trim().toLowerCase();
    const status = getQueryParam(req, 'status', '').trim().toLowerCase();
    const tier = getQueryParam(req, 'tier', '').trim().toLowerCase();
    const sort = getQueryParam(req, 'sort', 'created_desc').trim().toLowerCase();
    const page = Number.parseInt(getQueryParam(req, 'page', '1'), 10) || 1;
    const limit = Number.parseInt(getQueryParam(req, 'limit', '20'), 10) || 20;

    const data = listAdminUsers({ q, role, status, tier, sort, page, limit });
    sendJson(res, { ok: true, ...data });
  });

  router.post('/api/admin/users/set-status', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const status = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : '';
    const result = adminSetUserStatus(id, status, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, user: result.user });
  });

  router.post('/api/admin/users/set-role', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const role = typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : '';
    if (!(await ensureRecentAdminReauthAsync(req, res, curUser, payload))) return;

    const result = adminSetUserRole(id, role, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, user: result.user });
  });

  router.post('/api/admin/users/revoke-sessions', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const result = adminRevokeUserSessions(id, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, revoked: result.revoked });
  });

  router.post('/api/admin/users/reset-password', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const newPassword = typeof payload.new_password === 'string' ? payload.new_password : '';
    if (!(await ensureRecentAdminReauthAsync(req, res, curUser, payload))) return;

    const result = await adminResetUserPasswordAsync(id, newPassword, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true });
  });

  router.post('/api/admin/users/delete', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const confirmEmail = typeof payload.confirm_email === 'string' ? payload.confirm_email.trim() : '';
    if (!(await ensureRecentAdminReauthAsync(req, res, curUser, payload))) return;

    const result = adminDeleteUser(id, confirmEmail, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true });
  });

  router.post('/api/admin/settings/max-users', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const rawMax = payload.max_users;
    const parsedMax = typeof rawMax === 'number' ? rawMax : Number.parseInt(String(rawMax ?? ''), 10);
    if (!Number.isInteger(parsedMax) || parsedMax < 0 || parsedMax > 100000) {
      sendJson(res, { ok: false, error: 'Giới hạn số user phải là số nguyên từ 0 đến 100000.' }, 400);
      return;
    }
    if (!(await ensureRecentAdminReauthAsync(req, res, curUser, payload))) return;

    const [ok, err] = setMaxUsers(parsedMax, curUser, getReqMeta(req));
    if (!ok) {
      sendJson(res, { ok: false, error: err }, 400);
      return;
    }
    sendJson(res, { ok: true, max_users: parsedMax });
  });

  router.get('/api/admin/limit/settings', (req, res) => {
    if (!requireAdmin(req, res)) return;
    sendJson(res, { ok: true, settings: getLimitSettings() });
  });

  router.post('/api/admin/limit/settings', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const current = getLimitSettings();
    const merged = { ...current, ...payload };
    const saved = saveLimitSettings(merged, curUser, getReqMeta(req));
    sendJson(res, { ok: true, settings: saved });
  });

  router.post('/api/admin/users/set-quota', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const result = adminSetUserQuota(id, payload, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, quota: result.quota });
  });

  router.post('/api/admin/users/adjust-wallet', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const id = requireValidTargetId(payload, res);
    if (!id) return;
    const result = adminAdjustUserWallet(id, payload, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, {
      ok: true,
      balance_vnd: result.balance_vnd,
      poster_credits: result.poster_credits,
      quota: result.quota,
    });
  });

  router.get('/api/admin/users/wallet-history', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const id = getQueryParam(req, 'id', '').trim();
    if (id && !isValidUserId(id)) {
      sendJson(res, { ok: false, error: 'ID tài khoản không hợp lệ.' }, 400);
      return;
    }
    const limit = Number.parseInt(getQueryParam(req, 'limit', '30'), 10) || 30;
    const transactions = listWalletTransactions({ userId: id, limit });
    sendJson(res, { ok: true, transactions });
  });

  router.get('/api/admin/codes', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const limit = Number.parseInt(getQueryParam(req, 'limit', '100'), 10) || 100;
    const codes = adminListActivationCodes({ limit });
    sendJson(res, { ok: true, codes });
  });

  router.post('/api/admin/codes/create', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const result = adminCreateActivationCodes(payload, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, codes: result.codes });
  });

  router.post('/api/admin/codes/delete', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const code = typeof payload.code === 'string' ? payload.code.trim() : '';
    const result = adminDeleteActivationCode(code, curUser, getReqMeta(req));
    if (!result.ok) {
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true });
  });

  router.get('/api/admin/audit-logs', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const page = Number.parseInt(getQueryParam(req, 'page', '1'), 10) || 1;
    const limit = Number.parseInt(getQueryParam(req, 'limit', '50'), 10) || 50;
    const action = getQueryParam(req, 'action', '').trim().slice(0, 64);
    const data = listAuditLogs({ page, limit, action });
    sendJson(res, { ok: true, ...data });
  });

  app.use(router);
}
