import express from 'express';
import {
  authenticateOrRegisterGoogleUserAsync,
  authenticateUserDetailedAsync,
  changeUserPasswordAsync,
  createPasswordResetCode,
  createSession,
  deleteSession,
  deleteUser,
  getAllowRegister,
  getAuthMeSummary,
  getPosterDefaults,
  getPublicPosterRetentionPolicy,
  getUserQuotaStatus,
  listUsers,
  redeemActivationCode,
  registerUserAsync,
  resetPasswordWithCodeAsync,
  setAllowRegister,
  writeAuditLog,
  notifyAdminPasswordResetFallback,
} from '../../db/database.js';
import { getJsonBody, requireAdmin, requireAuth } from '../policy.js';
import {
  getClientIp,
  isDirectLocalhost,
  isSecureRequest,
  normalizeEmail,
  rateLimiters,
  timingSafeEqualStr,
} from '../security.js';
import { getSessionToken, makeSessionCookie, sendJson } from '../utils.js';
import { logger } from '../../logger.js';
import { isSmtpConfigured, sendPasswordResetEmail } from '../../mail/mailer.js';
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleCodeForProfile,
  generateOAuthPkceState,
  getGoogleOAuthConfig,
  isGoogleLoginEnabled,
  makeClearOAuthStateCookie,
  makeOAuthStateCookie,
  readAndVerifyOAuthStateCookie,
} from '../google-oauth.js';

const RESET_GENERIC_MSG = 'Nếu email tồn tại, mã đã được tạo. Liên hệ Admin để nhận mã.';
const RESET_GENERIC_EMAIL_MSG = 'Nếu email tồn tại, mã khôi phục đã được gửi tới hộp thư của bạn (hiệu lực 15 phút). Kiểm tra cả mục Spam/Quảng cáo.';
const RESET_NO_EMAIL_MSG = 'Tài khoản chưa có email, vui lòng liên hệ Admin để đổi mật khẩu (yêu cầu đã được gửi về cho Admin).';

function hasValidAdminSetupToken(req, payload) {
  const expected = String(process.env.ADMIN_SETUP_TOKEN || '').trim();
  if (!expected) return false;
  const provided = String(
    (payload && typeof payload.setup_token === 'string' ? payload.setup_token : '') ||
      req.headers['x-admin-setup-token'] ||
      ''
  ).trim();
  if (!provided) return false;
  return timingSafeEqualStr(provided, expected);
}

function sendRateLimit(res, retryAfterSec, error) {
  sendJson(res, { ok: false, retry_after_sec: retryAfterSec, error }, 429);
}

function handleFailedLoginResponse(res, ip, email, authRes) {
  if (authRes.statusCode === 401 || authRes.statusCode === 429) {
    const ipHit = rateLimiters.loginIp.hit(`login_ip:${ip}`);
    if (authRes.reason === 'not_found' && email) {
      const unkHit = rateLimiters.loginUnknownEmail.hit(`login_unk:${email}`);
      if (!unkHit.allowed) {
        sendRateLimit(
          res,
          unkHit.retryAfterSec,
          `Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau ${unkHit.retryAfterSec} giây.`
        );
        return;
      }
    }
    if (authRes.statusCode === 429) {
      sendRateLimit(res, authRes.retry_after_sec || 900, authRes.error);
      return;
    }
    if (!ipHit.allowed) {
      sendRateLimit(
        res,
        ipHit.retryAfterSec,
        `Quá nhiều lần đăng nhập sai từ địa chỉ này. Vui lòng thử lại sau ${ipHit.retryAfterSec} giây.`
      );
      return;
    }
  }
  sendJson(res, { ok: false, error: authRes.error }, authRes.statusCode || 401);
}

export function registerPublicAuthRoutes(app) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/auth/me', (req, res) => {
    const user = req.getCurrentUser();
    const summary = getAuthMeSummary(user?.id || '');
    sendJson(res, {
      ok: true,
      authenticated: Boolean(user),
      user,
      quota: summary.quota,
      limit_enabled: summary.limit_enabled,
      allow_register: summary.allow_register,
      has_users: summary.has_users,
      google_login_enabled: isGoogleLoginEnabled(),
      poster_defaults: getPosterDefaults(),
      poster_retention: getPublicPosterRetentionPolicy(),
    });
  });

  router.post('/api/auth/login', async (req, res) => {
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const ipCheck = rateLimiters.loginIp.check(`login_ip:${ip}`);
    if (!ipCheck.allowed) {
      sendRateLimit(
        res,
        ipCheck.retryAfterSec,
        `Quá nhiều lần đăng nhập sai từ địa chỉ này. Vui lòng thử lại sau ${ipCheck.retryAfterSec} giây.`
      );
      return;
    }

    const payload = getJsonBody(req);
    const email = normalizeEmail(payload.email || '');
    const password = typeof payload.password === 'string' ? payload.password : '';

    // Also rate-limit unknown emails in memory so nonexistent accounts can't be hammered
    if (email) {
      const unkChk = rateLimiters.loginUnknownEmail.check(`login_unk:${email}`);
      if (!unkChk.allowed) {
        sendRateLimit(
          res,
          unkChk.retryAfterSec,
          `Quá nhiều lần đăng nhập sai. Vui lòng thử lại sau ${unkChk.retryAfterSec} giây.`
        );
        return;
      }
    }

    const authRes = await authenticateUserDetailedAsync(email, password, { ip, userAgent: ua });
    if (!authRes.ok) {
      handleFailedLoginResponse(res, ip, email, authRes);
      return;
    }

    if (email) rateLimiters.loginUnknownEmail.reset(`login_unk:${email}`);
    const tok = createSession(authRes.user.id, { ip, userAgent: ua });
    const quota = getUserQuotaStatus(authRes.user.id);
    sendJson(res, { ok: true, user: authRes.user, quota }, 200, [
      makeSessionCookie(tok, { secure: isSecureRequest(req) }),
    ]);
  });

  router.post('/api/auth/register', async (req, res) => {
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const payload = getJsonBody(req);
    // Strict whitelist: only email, password, optional setup_token & activation_code (never accept role/status!)
    const email = typeof payload.email === 'string' ? payload.email : '';
    const password = typeof payload.password === 'string' ? payload.password : '';
    const activationCode = typeof payload.activation_code === 'string' ? payload.activation_code.trim() : '';
    const allowFirstAdmin = isDirectLocalhost(req) || hasValidAdminSetupToken(req, payload);

    const [user, err, statusCode] = await registerUserAsync(email, password, {
      allowFirstAdmin,
      ip,
      userAgent: ua,
    });
    if (err || !user) {
      sendJson(res, { ok: false, error: err || 'Không thể tạo tài khoản' }, statusCode || 400);
      return;
    }

    let codeRedeemError = '';
    if (activationCode && user.role !== 'admin') {
      const redeemRes = redeemActivationCode(user.id, activationCode, { ip, userAgent: ua });
      if (!redeemRes.ok) {
        codeRedeemError = redeemRes.error || 'Mã kích hoạt đi kèm không hợp lệ.';
      }
    }

    const tok = createSession(user.id, { ip, userAgent: ua });
    const quota = getUserQuotaStatus(user.id);
    sendJson(
      res,
      {
        ok: true,
        user,
        quota,
        ...(codeRedeemError ? { code_error: codeRedeemError } : {}),
      },
      200,
      [makeSessionCookie(tok, { secure: isSecureRequest(req) })]
    );
  });

  router.post('/api/auth/logout', (req, res) => {
    deleteSession(getSessionToken(req));
    sendJson(res, { ok: true }, 200, [
      makeSessionCookie('', { clear: true, secure: isSecureRequest(req) }),
    ]);
  });

  router.post('/api/auth/request-reset', async (req, res) => {
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const payload = getJsonBody(req);
    const email = normalizeEmail(payload.email || '');
    if (email.length < 3) {
      sendJson(res, { ok: false, error: 'Vui lòng nhập email cần khôi phục.' }, 400);
      return;
    }

    const ipHit = rateLimiters.resetReqIp.hit(`rst_req_ip:${ip}`);
    if (!ipHit.allowed) {
      sendRateLimit(
        res,
        ipHit.retryAfterSec,
        `Quá nhiều yêu cầu khôi phục mật khẩu. Vui lòng thử lại sau ${ipHit.retryAfterSec} giây.`
      );
      return;
    }

    const emailHit = rateLimiters.resetReqEmail.hit(`rst_req_em:${email}`);
    if (!emailHit.allowed) {
      sendRateLimit(
        res,
        emailHit.retryAfterSec,
        `Email này đã yêu cầu mã quá nhiều lần. Vui lòng thử lại sau ${emailHit.retryAfterSec} giây.`
      );
      return;
    }

    const smtpReady = isSmtpConfigured();
    const [code, err, , resetMeta] = createPasswordResetCode(email, { ip, userAgent: ua, deliverToAdmin: !smtpReady });
    if (err) {
      sendJson(res, { ok: false, error: err }, 400);
      return;
    }
    const deliveryEmail = String(resetMeta?.deliveryEmail || '').trim();
    const accountEmail = String(resetMeta?.accountEmail || email).trim();
    let smtpFailed = false;
    let noEmailAccount = false;
    if (code) {
      if (!deliveryEmail || !deliveryEmail.includes('@')) {
        noEmailAccount = true;
        if (smtpReady) {
          notifyAdminPasswordResetFallback({ email: accountEmail, code, reason: 'Tài khoản chưa có địa chỉ email khôi phục' });
        }
      } else if (smtpReady) {
        try {
          await sendPasswordResetEmail({ to: deliveryEmail, code, expiresMinutes: 15 });
          logger.info(`[auth] Password reset email sent to ${deliveryEmail} (account: ${accountEmail})`);
        } catch (mailErr) {
          const errMsg = mailErr?.message || String(mailErr || 'Gửi email thất bại');
          logger.error(`[auth] Failed to send password reset email to ${deliveryEmail}: ${errMsg}`);
          notifyAdminPasswordResetFallback({ email: accountEmail, code, reason: errMsg });
          smtpFailed = true;
        }
      } else {
        logger.info(`[auth] Password reset code generated for ${accountEmail} (saved offline in data/RESET_CODE.txt)`);
      }
    }

    // Always return identical 200 message to prevent email enumeration (I-3)
    const responseMsg = noEmailAccount
      ? RESET_NO_EMAIL_MSG
      : smtpReady && !smtpFailed
        ? RESET_GENERIC_EMAIL_MSG
        : RESET_GENERIC_MSG;
    sendJson(res, {
      ok: true,
      message: responseMsg,
      no_email: noEmailAccount,
    });
  });

  router.post('/api/auth/reset-password', async (req, res) => {
    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const ipHit = rateLimiters.resetSubmitIp.hit(`rst_sub_ip:${ip}`);
    if (!ipHit.allowed) {
      sendRateLimit(
        res,
        ipHit.retryAfterSec,
        `Quá nhiều lần thử mã khôi phục. Vui lòng thử lại sau ${ipHit.retryAfterSec} giây.`
      );
      return;
    }

    const payload = getJsonBody(req);
    const [user, err] = await resetPasswordWithCodeAsync(
      typeof payload.email === 'string' ? payload.email : '',
      typeof payload.code === 'string' || typeof payload.code === 'number' ? String(payload.code) : '',
      typeof payload.password === 'string' ? payload.password : '',
      { ip, userAgent: ua }
    );
    if (err || !user) {
      sendJson(res, { ok: false, error: err || 'Không thể đặt lại mật khẩu' }, 400);
      return;
    }
    const tok = createSession(user.id, { ip, userAgent: ua });
    sendJson(res, { ok: true, user }, 200, [
      makeSessionCookie(tok, { secure: isSecureRequest(req) }),
    ]);
  });

  router.get('/api/auth/google/start', (req, res) => {
    const cfg = getGoogleOAuthConfig(req);
    if (!cfg.enabled || !cfg.redirectUri) {
      res.writeHead(302, { Location: '/?auth_error=google_not_configured' });
      res.end();
      return;
    }
    const { state, codeVerifier, codeChallenge } = generateOAuthPkceState();
    const secure = isSecureRequest(req);
    const stateCookie = makeOAuthStateCookie({ state, codeVerifier, clientSecret: cfg.clientSecret, secure });
    const authUrl = buildGoogleAuthorizeUrl({
      clientId: cfg.clientId,
      redirectUri: cfg.redirectUri,
      state,
      codeChallenge,
    });
    res.setHeader(stateCookie[0], stateCookie[1]);
    res.setHeader('Cache-Control', 'no-store');
    res.writeHead(302, { Location: authUrl });
    res.end();
  });

  router.get('/api/auth/google/callback', async (req, res) => {
    const cfg = getGoogleOAuthConfig(req);
    const secure = isSecureRequest(req);
    const clearCookie = makeClearOAuthStateCookie(secure);
    const redirectErr = (code) => {
      res.setHeader(clearCookie[0], clearCookie[1]);
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(302, { Location: '/?auth_error=' + encodeURIComponent(code) });
      res.end();
    };

    if (!cfg.enabled || !cfg.redirectUri) return redirectErr('google_not_configured');

    if (req.query?.error) return redirectErr('google_cancelled');

    const code = String(req.query?.code || '').trim();
    const state = String(req.query?.state || '').trim();

    const saved = readAndVerifyOAuthStateCookie(req, cfg.clientSecret);
    if (!code || !state || !saved || !timingSafeEqualStr(saved.state, state)) {
      return redirectErr('google_state_invalid');
    }

    const ip = getClientIp(req);
    const ua = req.headers['user-agent'] || '';
    const ipCheck = rateLimiters.loginIp.check('login_ip:' + ip);
    if (!ipCheck.allowed) {
      return redirectErr('rate_limited');
    }

    try {
      const profile = await exchangeGoogleCodeForProfile({
        code,
        codeVerifier: saved.codeVerifier,
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        redirectUri: cfg.redirectUri,
      });
      const authRes = await authenticateOrRegisterGoogleUserAsync(profile, { ip, userAgent: ua });
      if (!authRes.ok) {
        return redirectErr(authRes.code || 'google_failed');
      }
      const tok = createSession(authRes.user.id, { ip, userAgent: ua });
      const sessionCookie = makeSessionCookie(tok, { secure });
      res.setHeader('Set-Cookie', [clearCookie[1], sessionCookie[1]]);
      res.setHeader('Cache-Control', 'no-store');
      res.writeHead(302, { Location: '/' });
      res.end();
    } catch (err) {
      logger.error('[auth] Google OAuth callback error: ' + (err?.message || err));
      return redirectErr('google_exchange_failed');
    }
  });

  app.use(router);
}

export function registerProtectedAuthRoutes(app) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/auth/users', (req, res) => {
    if (!requireAdmin(req, res)) return;
    sendJson(res, { ok: true, users: listUsers(), allow_register: getAllowRegister() });
  });

  router.post('/api/auth/toggle-register', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const allow = Boolean(payload.allow_register ?? true);
    setAllowRegister(allow);
    writeAuditLog({
      actorId: curUser.id,
      actorEmail: curUser.email,
      action: 'admin_toggle_register',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: { allow_register: allow },
    });
    sendJson(res, { ok: true, allow_register: allow });
  });

  router.post('/api/auth/delete-user', (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const [ok, err, code] = deleteUser(String(payload.id || ''), curUser, {
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
    if (!ok) {
      sendJson(res, { ok: false, error: err }, code || 400);
      return;
    }
    sendJson(res, { ok: true });
  });

  router.post('/api/auth/change-password', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const targetId = String(payload.id || curUser.id);
    if (targetId !== curUser.id && curUser.role !== 'admin') {
      sendJson(res, { ok: false, error: 'Không có quyền đổi mật khẩu tài khoản khác' }, 403);
      return;
    }
    const keepSessionHash = targetId === curUser.id ? curUser._session?.hash || '' : '';
    const [ok, err, code] = await changeUserPasswordAsync(targetId, String(payload.password || ''), {
      keepSessionHash,
      actor: curUser,
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
    });
    if (!ok) {
      sendJson(res, { ok: false, error: err }, code || 400);
      return;
    }
    sendJson(res, { ok: true });
  });

  app.use(router);
}
