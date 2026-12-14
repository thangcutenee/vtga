import {
  isSessionReauthFresh,
  verifyAndRefreshSessionReauth,
  verifyAndRefreshSessionReauthAsync,
  writeAuditLog,
} from '../db/database.js';
import { getClientIp, rateLimiters } from './security.js';
import { sendJson } from './utils.js';

function preCheckReauth(req, res, curUser, payload) {
  const pw = String(
    (payload && typeof payload.re_auth_password === 'string' ? payload.re_auth_password : '') ||
      req.headers['x-reauth-password'] ||
      ''
  );
  if (!pw) {
    sendJson(
      res,
      {
        ok: false,
        need_reauth: true,
        error: 'Phiên xác thực đã quá 10 phút. Vui lòng nhập lại mật khẩu Admin để tiếp tục.',
      },
      403
    );
    return null;
  }

  const limKey = `reauth:${curUser.id}`;
  const chk = rateLimiters.reauthUser.check(limKey);
  if (!chk.allowed) {
    sendJson(
      res,
      {
        ok: false,
        need_reauth: true,
        retry_after_sec: chk.retryAfterSec,
        error: `Bạn đã nhập sai mật khẩu xác nhận quá nhiều lần. Vui lòng thử lại sau ${chk.retryAfterSec} giây.`,
      },
      429
    );
    return null;
  }
  return { pw, limKey };
}

function handleReauthFailure(req, res, curUser, limKey) {
  const hit = rateLimiters.reauthUser.hit(limKey);
  writeAuditLog({
    actorId: curUser.id,
    actorEmail: curUser.email,
    action: 'admin_reauth_failed',
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'] || '',
  });
  if (!hit.allowed) {
    sendJson(
      res,
      {
        ok: false,
        need_reauth: true,
        retry_after_sec: hit.retryAfterSec,
        error: `Bạn đã nhập sai mật khẩu xác nhận quá nhiều lần. Vui lòng thử lại sau ${hit.retryAfterSec} giây.`,
      },
      429
    );
    return false;
  }
  sendJson(
    res,
    {
      ok: false,
      need_reauth: true,
      error: 'Mật khẩu Admin xác nhận không đúng.',
    },
    403
  );
  return false;
}

export function ensureRecentAdminReauth(req, res, curUser, payload = null) {
  if (isSessionReauthFresh(curUser)) {
    return true;
  }
  const pre = preCheckReauth(req, res, curUser, payload);
  if (!pre) return false;
  if (!verifyAndRefreshSessionReauth(curUser, pre.pw)) {
    return handleReauthFailure(req, res, curUser, pre.limKey);
  }
  rateLimiters.reauthUser.reset(pre.limKey);
  return true;
}

export async function ensureRecentAdminReauthAsync(req, res, curUser, payload = null) {
  if (isSessionReauthFresh(curUser)) {
    return true;
  }
  const pre = preCheckReauth(req, res, curUser, payload);
  if (!pre) return false;
  if (!(await verifyAndRefreshSessionReauthAsync(curUser, pre.pw))) {
    return handleReauthFailure(req, res, curUser, pre.limKey);
  }
  rateLimiters.reauthUser.reset(pre.limKey);
  return true;
}
