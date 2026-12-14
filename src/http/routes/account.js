import express from 'express';
import {
  changeSelfPasswordAsync,
  getAccountMe,
  listUserSessions,
  listWalletTransactions,
  logoutOtherSessions,
  redeemActivationCode,
  updateUserRecoveryEmail,
} from '../../db/database.js';
import { getJsonBody, requireAuth } from '../policy.js';
import { getClientIp, isSecureRequest, rateLimiters } from '../security.js';
import { getQueryParam, makeSessionCookie, sendJson } from '../utils.js';

export function registerSelfAccountRoutes(app) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/account/me', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const info = getAccountMe(curUser.id);
    if (!info) {
      sendJson(res, { ok: false, error: 'Không tìm thấy tài khoản.' }, 404);
      return;
    }
    sendJson(res, { ok: true, ...info, account: info });
  });

  router.post('/api/account/recovery-email', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const rawEmail = typeof payload.recovery_email === 'string' ? payload.recovery_email : '';
    const out = updateUserRecoveryEmail(curUser.id, rawEmail, {
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
    if (!out.ok) {
      sendJson(res, { ok: false, error: out.error || 'Không thể lưu email khôi phục.' }, out.statusCode || 400);
      return;
    }
    sendJson(res, { ok: true, recovery_email: out.recovery_email });
  });

  router.post('/api/account/change-password', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;

    const limKey = `chgpw:${curUser.id}`;
    const chk = rateLimiters.changePassUser.check(limKey);
    if (!chk.allowed) {
      sendJson(
        res,
        {
          ok: false,
          retry_after_sec: chk.retryAfterSec,
          error: `Bạn đã nhập sai mật khẩu hiện tại quá nhiều lần. Vui lòng thử lại sau ${chk.retryAfterSec} giây.`,
        },
        429
      );
      return;
    }

    // Strict field whitelist (ignores role, status, id, owner_user_id, etc.)
    const payload = getJsonBody(req);
    const currentPassword = typeof payload.current_password === 'string' ? payload.current_password : '';
    const newPassword = typeof payload.new_password === 'string' ? payload.new_password : '';
    const logoutOthers = payload.logout_others === undefined ? true : Boolean(payload.logout_others);

    if (!currentPassword) {
      sendJson(res, { ok: false, error: 'Vui lòng nhập mật khẩu hiện tại.' }, 400);
      return;
    }

    const resChange = await changeSelfPasswordAsync(curUser.id, currentPassword, newPassword, {
      logoutOthers,
      currentSessionHash: curUser._session?.hash || '',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });

    if (!resChange.ok) {
      if (resChange.reason === 'wrong_current') {
        const hit = rateLimiters.changePassUser.hit(limKey);
        if (!hit.allowed) {
          sendJson(
            res,
            {
              ok: false,
              retry_after_sec: hit.retryAfterSec,
              error: `Bạn đã nhập sai mật khẩu hiện tại quá nhiều lần. Vui lòng thử lại sau ${hit.retryAfterSec} giây.`,
            },
            429
          );
          return;
        }
      }
      sendJson(res, { ok: false, error: resChange.error }, resChange.statusCode || 400);
      return;
    }

    rateLimiters.changePassUser.reset(limKey);
    sendJson(
      res,
      { ok: true, password_changed_at: resChange.password_changed_at },
      200,
      [makeSessionCookie(resChange.newToken, { secure: isSecureRequest(req) })]
    );
  });

  router.get('/api/account/sessions', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const sessions = listUserSessions(curUser.id, curUser._session?.hash || '');
    sendJson(res, { ok: true, sessions });
  });

  router.post('/api/account/logout-others', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const revoked = logoutOtherSessions(curUser.id, curUser._session?.hash || '', {
      actorEmail: curUser.email,
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
    sendJson(res, { ok: true, revoked });
  });

  router.post('/api/account/redeem-code', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;

    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const uKey = `red_u:${curUser.id}`;
    const ipKey = `red_ip:${ip}`;

    const chkU = rateLimiters.redeemCodeUser.check(uKey);
    if (!chkU.allowed) {
      sendJson(
        res,
        {
          ok: false,
          retry_after_sec: chkU.retryAfterSec,
          error: `Bạn đã nhập sai mã kích hoạt quá nhiều lần. Vui lòng thử lại sau ${chkU.retryAfterSec} giây.`,
        },
        429
      );
      return;
    }

    const chkIp = rateLimiters.redeemCodeIp.check(ipKey);
    if (!chkIp.allowed) {
      sendJson(
        res,
        {
          ok: false,
          retry_after_sec: chkIp.retryAfterSec,
          error: `Quá nhiều lần thử mã kích hoạt từ địa chỉ này. Vui lòng thử lại sau ${chkIp.retryAfterSec} giây.`,
        },
        429
      );
      return;
    }

    const payload = getJsonBody(req);
    const code = typeof payload.code === 'string' ? payload.code.trim() : '';
    const result = redeemActivationCode(curUser.id, code, { ip, userAgent: ua });

    if (!result.ok) {
      if (result.reason !== 'already_used') {
        rateLimiters.redeemCodeUser.hit(uKey);
        rateLimiters.redeemCodeIp.hit(ipKey);
      }
      sendJson(res, { ok: false, error: result.error }, result.statusCode || 400);
      return;
    }

    rateLimiters.redeemCodeUser.reset(uKey);
    sendJson(res, {
      ok: true,
      code: result.code,
      code_kind: result.code_kind || 'gift',
      message: result.message || '',
      quota: result.quota,
    });
  });

  router.get('/api/account/wallet-history', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const limit = Number.parseInt(getQueryParam(req, 'limit', '30'), 10) || 30;
    const transactions = listWalletTransactions({ userId: curUser.id, limit });
    sendJson(res, { ok: true, transactions });
  });

  app.use(router);
}
