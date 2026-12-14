import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { SESSION_CROPS_DIR } from '../../config.js';
import {
  checkGarenaPlanQuota,
  consumeGarenaPlanQuota,
  getAppSettingJson,
  getUserQuotaStatus,
  setAppSettingJson,
} from '../../db/database.js';
import { generateSlideCaptcha, verifySlideCaptcha } from '../../garena/auth.js';
import { sharedLqCatalog } from '../../garena/catalog.js';
import { checkGarenaSkins } from '../../garena/checker.js';
import { DEFAULT_GARENA_SETTINGS, sanitizeGarenaSettings } from '../../garena/config.js';
import { httpRequest } from '../../garena/http-client.js';
import { GarenaJobQueue } from '../../garena/job-queue.js';
import { ProxyPool } from '../../garena/proxy-pool.js';
import { GarenaGuard } from '../../garena/rate-limit.js';
import { logger } from '../../logger.js';
import { getJsonBody, requireAdmin, requireAuth } from '../policy.js';
import { getClientIp } from '../security.js';
import { isSafeExternalUrlAsync, validateImageMagicBytes } from '../upload-guard.js';
import { sendJson } from '../utils.js';
import { matchTextSkinList } from './scan.js';

const AVATAR_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

async function tryDownloadGarenaAvatar(rawHeadUrl, proxyUrl = null) {
  let curUrl = String(rawHeadUrl || '').trim();
  if (!(await isSafeExternalUrlAsync(curUrl))) return '';

  const urlHash = crypto.createHash('sha256').update(curUrl).digest('hex').slice(0, 24);
  const cachedName = `avatar_garena_${urlHash}.jpg`;
  const cachedPath = path.join(SESSION_CROPS_DIR, cachedName);
  try {
    const st = fs.statSync(cachedPath);
    if (st.isFile() && st.size > 64 && Date.now() - st.mtimeMs < AVATAR_CACHE_TTL_MS) {
      return `/data/session_crops/${cachedName}`;
    }
  } catch {
    // cache miss
  }

  try {
    for (let hop = 0; hop < 3; hop++) {
      const resp = await httpRequest(curUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
          Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        },
        timeoutMs: 4500,
        proxyUrl,
      });

      if (resp.status >= 300 && resp.status < 400 && resp.headers?.location) {
        const nextUrl = new URL(String(resp.headers.location), curUrl).toString();
        if (!(await isSafeExternalUrlAsync(nextUrl))) return '';
        curUrl = nextUrl;
        continue;
      }

      if (resp.status !== 200 || !resp.buffer || resp.buffer.length < 64 || resp.buffer.length > 2 * 1024 * 1024) {
        return '';
      }

      const magic = validateImageMagicBytes(resp.buffer, { maxBytes: 2 * 1024 * 1024 });
      if (!magic.ok) return '';

      fs.mkdirSync(SESSION_CROPS_DIR, { recursive: true });
      const tmpPath = `${cachedPath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await sharp(resp.buffer, { limitInputPixels: 25_000_000 })
        .resize(256, 256, { fit: 'cover' })
        .jpeg({ quality: 92 })
        .toFile(tmpPath);
      try {
        fs.renameSync(tmpPath, cachedPath);
      } catch {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup failure
        }
      }
      return `/data/session_crops/${cachedName}`;
    }
  } catch {
    // Non-fatal if CDN blocks or image is unreachable
  }
  return '';
}

const GARENA_SETTINGS_KEY = 'garena_settings';
const USER_GENERIC_ERROR = 'Không thể kiểm tra tài khoản lúc này. Vui lòng thử lại sau.';

function formatUserError(isAdmin, detailedMsg, { status = '', errorCode = '' } = {}) {
  if (isAdmin) return detailedMsg || USER_GENERIC_ERROR;
  switch (String(status || '')) {
    case 'missing_credentials':
      return 'Vui lòng nhập đầy đủ Tài khoản và Mật khẩu Garena.';
    case 'rate_limited':
      return detailedMsg || 'Bạn thao tác hơi nhanh. Vui lòng chờ ít giây rồi thử lại.';
    case 'auth_failed':
      if (String(errorCode || '') === 'error_no_account') {
        return 'Không tìm thấy tài khoản Garena này. Vui lòng kiểm tra lại tên đăng nhập.';
      }
      return 'Sai tài khoản hoặc mật khẩu Garena. Vui lòng kiểm tra lại.';
    case 'challenge_required':
      return 'Garena đang tạm giới hạn / yêu cầu xác thực bảo mật. Vui lòng thử lại sau ít phút hoặc dùng cách tải ảnh / dán danh sách trang phục.';
    case 'slide_captcha_required':
      return detailedMsg || 'Garena yêu cầu kéo mảnh ghép xác thực.';
    case 'mismatch':
      return 'Vị trí kéo mảnh ghép chưa khớp. Vui lòng kéo lại.';
    case 'banned':
      return 'Tài khoản Liên Quân này hiện đang bị khóa, không thể lấy dữ liệu sảnh.';
    case 'no_role':
      return 'Tài khoản này chưa tạo nhân vật Liên Quân tại máy chủ Việt Nam.';
    case 'network_error':
    case 'lobby_error':
    case 'msdk_error':
    case 'proxy_unavailable':
      return 'Kết nối tới máy chủ Garena đang tạm gián đoạn. Vui lòng thử lại sau ít giây.';
    default:
      return USER_GENERIC_ERROR;
  }
}

function maskProxyForDisplay(raw) {
  try {
    const s = String(raw || '').trim();
    const at = s.indexOf('@');
    if (at === -1) return s;
    const schemeIdx = s.indexOf('://');
    if (schemeIdx !== -1 && schemeIdx < at) {
      return `${s.slice(0, schemeIdx + 3)}***@${s.slice(at + 1)}`;
    }
    return `***@${s.slice(at + 1)}`;
  } catch {
    return raw;
  }
}

export function createGarenaService() {
  let saved = DEFAULT_GARENA_SETTINGS;
  try {
    const fromDb = getAppSettingJson(GARENA_SETTINGS_KEY, null);
    if (fromDb && typeof fromDb === 'object') saved = fromDb;
  } catch {
    // DB may not be initialized yet in isolated unit tests
  }
  const settings = sanitizeGarenaSettings(saved);
  const guard = new GarenaGuard(settings);
  const jobQueue = new GarenaJobQueue(guard);
  const proxyPool = new ProxyPool();
  proxyPool.configure(settings.proxies);

  return {
    guard,
    jobQueue,
    proxyPool,
    dispose() {
      jobQueue.dispose();
      guard.dispose();
    },
    getSettings() {
      return guard.settings;
    },
    reloadFromDb() {
      try {
        const fromDb = getAppSettingJson(GARENA_SETTINGS_KEY, null);
        if (fromDb && typeof fromDb === 'object') {
          const next = sanitizeGarenaSettings(fromDb);
          guard.updateSettings(next);
          proxyPool.configure(next.proxies);
        }
      } catch {
        // ignore
      }
      return guard.settings;
    },
    saveSettings(nextRaw) {
      const next = sanitizeGarenaSettings(nextRaw);
      setAppSettingJson(GARENA_SETTINGS_KEY, next);
      guard.updateSettings(next);
      proxyPool.configure(next.proxies);
      return next;
    },
  };
}

export function registerGarenaRoutes(app, { matcher = null, garenaService = null, checkSkinsFn = checkGarenaSkins } = {}) {
  const router = express.Router({ caseSensitive: true, strict: false });
  const svc = garenaService || createGarenaService();
  // Warm up in-memory AoV catalog once (non-blocking if missing)
  try {
    sharedLqCatalog.ensureLoaded();
  } catch {
    // ignore
  }

  router.get('/api/garena/status', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const isAdmin = curUser.role === 'admin';
    const ip = getClientIp(req);
    const settings = svc.getSettings();
    const planQuota = getUserQuotaStatus(curUser.id);
    const planAllows = isAdmin || !planQuota?.limit_enabled || Boolean(planQuota?.can_use_garena);
    sendJson(res, {
      ok: true,
      enabled: Boolean(settings.enabled),
      can_use: Boolean((settings.enabled || isAdmin) && planAllows),
      is_admin: isAdmin,
      queue: svc.guard.getStats(),
      quota: svc.guard.getUserQuotaSnapshot(curUser.id, ip, isAdmin),
      plan_quota: planQuota,
      proxy_summary: svc.proxyPool.getSummary(),
    });
  });

  router.post('/api/garena/captcha/generate', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const isAdmin = curUser.role === 'admin';
    if (!svc.getSettings().enabled && !isAdmin) {
      sendJson(res, { ok: false, status: 'disabled', error: 'Tính năng đăng nhập Garena hiện đang tạm tắt.' }, 503);
      return;
    }
    const planCheck = checkGarenaPlanQuota(curUser.id);
    if (!planCheck.allowed) {
      sendJson(
        res,
        { ok: false, status: 'quota_blocked', quota_blocked: true, error: planCheck.error, plan_quota: planCheck.quota },
        planCheck.statusCode || 403
      );
      return;
    }
    const rate = svc.guard.checkCaptchaRate(curUser.id, isAdmin);
    if (!rate.allowed) {
      sendJson(res, { ok: false, error: formatUserError(isAdmin, rate.error) }, rate.statusCode || 429);
      return;
    }
    const payload = getJsonBody(req);
    const dd = String(payload.datadome_cookie || '').trim();
    const s = svc.getSettings();
    const proxyUrl = s.proxy_mode === 'proxy_only' || s.proxy_mode === 'proxy_first' ? svc.proxyPool.pick() : null;
    const cap = await generateSlideCaptcha({ datadomeCookie: dd, proxyUrl, timeoutMs: 10000 });
    if (!cap.ok) {
      sendJson(res, { ok: false, error: formatUserError(isAdmin, cap.message || 'Không tải được SlideCaptcha.') }, 400);
      return;
    }
    sendJson(res, cap, 200);
  });

  router.post('/api/garena/captcha/verify', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const isAdmin = curUser.role === 'admin';
    if (!svc.getSettings().enabled && !isAdmin) {
      sendJson(res, { ok: false, status: 'disabled', error: 'Tính năng đăng nhập Garena hiện đang tạm tắt.' }, 503);
      return;
    }
    const planCheck = checkGarenaPlanQuota(curUser.id);
    if (!planCheck.allowed) {
      sendJson(
        res,
        { ok: false, status: 'quota_blocked', quota_blocked: true, error: planCheck.error, plan_quota: planCheck.quota },
        planCheck.statusCode || 403
      );
      return;
    }
    const rate = svc.guard.checkCaptchaRate(curUser.id, isAdmin);
    if (!rate.allowed) {
      sendJson(res, { ok: false, error: formatUserError(isAdmin, rate.error) }, rate.statusCode || 429);
      return;
    }
    const payload = getJsonBody(req);
    const captchaId = String(payload.captcha_id || '').trim();
    const xPixels = Number(payload.x_pixels);
    const startMs = Number(payload.start_ms);
    const endMs = Number(payload.end_ms);
    const dd = String(payload.datadome_cookie || '').trim();
    if (!captchaId || !Number.isFinite(xPixels)) {
      sendJson(res, { ok: false, error: formatUserError(isAdmin, 'Thiếu dữ liệu SlideCaptcha hợp lệ.') }, 400);
      return;
    }
    const s = svc.getSettings();
    const proxyUrl = s.proxy_mode === 'proxy_only' || s.proxy_mode === 'proxy_first' ? svc.proxyPool.pick() : null;
    const ver = await verifySlideCaptcha({
      captchaId,
      xPixels,
      startMs,
      endMs,
      datadomeCookie: dd,
      proxyUrl,
      timeoutMs: 10000,
    });
    if (!ver.ok) {
      sendJson(
        res,
        {
          ok: false,
          status: ver.status || 'error',
          error: formatUserError(isAdmin, ver.message || 'Xác thực thất bại.', {
            status: ver.status || 'error',
          }),
        },
        400
      );
      return;
    }
    sendJson(res, ver, 200);
  });

  function validateCheckRequest(req, res) {
    const curUser = requireAuth(req, res);
    if (!curUser) return null;
    const isAdmin = curUser.role === 'admin';
    if (!svc.getSettings().enabled && !isAdmin) {
      sendJson(res, { ok: false, status: 'disabled', error: 'Tính năng đăng nhập Garena hiện đang tạm tắt.' }, 503);
      return null;
    }
    const ip = getClientIp(req);
    const payload = getJsonBody(req);

    const username = String(payload.username || '').trim();
    const password = String(payload.password || '');
    const oauthUrl = String(payload.oauth_url || '').trim();
    const datadomeCookie = String(payload.datadome_cookie || '').trim();
    const captchaToken = String(payload.captcha_token || '').trim();

    if (!oauthUrl && (!username || !password)) {
      sendJson(
        res,
        {
          ok: false,
          status: 'missing_credentials',
          error: formatUserError(isAdmin, 'Vui lòng nhập đầy đủ Tài khoản và Mật khẩu Garena.', {
            status: 'missing_credentials',
          }),
        },
        400
      );
      return null;
    }

    const planCheck = checkGarenaPlanQuota(curUser.id);
    if (!planCheck.allowed) {
      sendJson(
        res,
        {
          ok: false,
          status: 'quota_blocked',
          quota_blocked: true,
          error: planCheck.error,
          plan_quota: planCheck.quota,
        },
        planCheck.statusCode || 403
      );
      return null;
    }

    const preCheck = svc.guard.checkBeforeAcquire({
      userId: curUser.id,
      ip,
      garenaUsername: username,
      isAdmin,
      isCaptchaRetry: Boolean(captchaToken),
    });
    if (!preCheck.allowed) {
      sendJson(
        res,
        {
          ok: false,
          status: 'rate_limited',
          retry_after_sec: preCheck.retry_after_sec || 0,
          error: formatUserError(isAdmin, preCheck.error, { status: 'rate_limited' }),
        },
        preCheck.statusCode || 429
      );
      return null;
    }

    return {
      curUser,
      isAdmin,
      ip,
      username,
      password,
      oauthUrl,
      datadomeCookie,
      captchaToken,
    };
  }

  async function executeGarenaCheck({
    curUser,
    isAdmin,
    ip,
    username,
    password,
    oauthUrl,
    datadomeCookie,
    captchaToken,
  }) {
    const s = svc.getSettings();
    const result = await checkSkinsFn({
      username,
      password,
      oauthRedirectOrCode: oauthUrl,
      datadomeCookie,
      captchaToken,
      proxyPool: svc.proxyPool,
      proxyMode: s.proxy_mode,
      proxyMaxRetries: s.proxy_max_retries,
      proxyDatadomeCooldownSec: s.proxy_datadome_cooldown_sec,
    });

    svc.guard.recordAttempt({
      userId: curUser.id,
      ip,
      garenaUsername: username || result?.account?.garena_username || '',
      outcome: result.ok ? 'ok' : result.status || 'error',
    });

    if (!result.ok) {
      logger.info(
        `[garena] check failed user=${curUser.email} status=${result.status || 'error'} code=${result.error_code || ''}`
      );
      const isSlide = result.status === 'slide_captcha_required';
      return {
        ok: false,
        status: result.status || 'error',
        error: isSlide
          ? result.message || 'Garena yêu cầu kéo mảnh ghép xác thực.'
          : formatUserError(isAdmin, result.message || 'Đăng nhập Garena thất bại.', {
              status: result.status || 'error',
              errorCode: result.error_code || '',
            }),
        authorize_url: result.authorize_url || '',
        captcha_url: result.captcha_url || '',
        datadome_cookie: isAdmin || isSlide || result.status === 'challenge_required' ? result.datadome_cookie || '' : '',
        slide_captcha: result.slide_captcha || null,
        quota: svc.guard.getUserQuotaSnapshot(curUser.id, ip, isAdmin),
      };
    }

    let matched = { skins: [], unmatched: [], total_input: 0 };
    if (matcher && result.match_text) {
      matched = matchTextSkinList(result.match_text, matcher);
    }

    const accountOut = { ...(result.account || {}) };
    if (!accountOut.avatar_url && accountOut.head_url) {
      const proxyCandidate =
        s.proxy_mode === 'proxy_only' || s.proxy_mode === 'proxy_first' ? svc.proxyPool.pick() : null;
      const downloadedAvatar = await tryDownloadGarenaAvatar(accountOut.head_url, proxyCandidate);
      if (downloadedAvatar) {
        accountOut.avatar_url = downloadedAvatar;
      }
    }

    logger.info(
      `[garena] check ok user=${curUser.email} role=${accountOut.role_name || '-'} skins=${result.counts?.permanent_skins || 0} matched=${matched.skins.length} qh=${result.currency?.coupons ?? 0} total_qh=${result.currency?.total_save_coupons ?? 0} vip=${result.vip?.vip_level ?? 0} avatar=${Boolean(accountOut.avatar_url)}`
    );

    const updatedPlanQuota = consumeGarenaPlanQuota(curUser.id);

    return {
      ok: true,
      status: 'ok',
      account: accountOut,
      currency: result.currency || {
        gold: 0,
        gold_text: '0',
        ruby: 0,
        coupons: 0,
        qh_text: '',
        limit_coupons: 0,
        total_save_coupons: 0,
        coupons_synced: false,
      },
      vip: result.vip || { vip_level: 0, vip_max_level: 0, vip_score: 0, last_recharge_ts: 0 },
      bag_items: result.bag_items || { da_quy: 0, the_doi_ten: 0, gts_xanh: 0, gts_hong: 0 },
      counts: result.counts,
      stats: result.stats || { total_matches: 0, total_wins: 0, win_rate_pct: 0 },
      buckets: result.buckets,
      pipe_line_no_pass: result.pipe_line_no_pass,
      matched_skins: matched.skins,
      unmatched_skins: matched.unmatched,
      total_matched: matched.skins.length,
      total_input: matched.total_input,
      evo_skins: result.evo_skins || [],
      quota: svc.guard.getUserQuotaSnapshot(curUser.id, ip, isAdmin),
      plan_quota: updatedPlanQuota,
    };
  }

  // Async Job Queue endpoints (non-blocking submit -> poll -> cancel)
  const jobQueue = svc.jobQueue || new GarenaJobQueue(svc.guard);

  router.post('/api/garena/check-jobs/enqueue', (req, res) => {
    const ctx = validateCheckRequest(req, res);
    if (!ctx) return;
    const job = jobQueue.enqueue({
      userId: ctx.curUser.id,
      runTask: () => executeGarenaCheck(ctx),
    });
    sendJson(res, { ok: true, job }, 202);
  });

  router.get('/api/garena/check-jobs/get', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const isAdmin = curUser.role === 'admin';
    const jobId = String(req.query?.id || '').trim();
    if (!jobId) {
      sendJson(res, { ok: false, error: 'Thiếu mã tác vụ (id).' }, 400);
      return;
    }
    const job = jobQueue.getJob(jobId, { userId: curUser.id, isAdmin });
    if (!job) {
      sendJson(res, { ok: false, status: 'not_found', error: 'Tác vụ không tồn tại hoặc đã hết hạn.' }, 404);
      return;
    }
    if (job.forbidden) {
      sendJson(res, { ok: false, status: 'forbidden', error: 'Bạn không có quyền xem tác vụ này.' }, 403);
      return;
    }
    sendJson(res, { ok: true, job }, 200);
  });

  router.post('/api/garena/check-jobs/cancel', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const isAdmin = curUser.role === 'admin';
    const payload = getJsonBody(req);
    const jobId = String(payload.job_id || payload.id || '').trim();
    if (!jobId) {
      sendJson(res, { ok: false, error: 'Thiếu mã tác vụ (job_id).' }, 400);
      return;
    }
    const out = jobQueue.cancelJob(jobId, { userId: curUser.id, isAdmin });
    if (!out.found) {
      sendJson(res, { ok: false, status: 'not_found', error: 'Tác vụ không tồn tại hoặc đã hết hạn.' }, 404);
      return;
    }
    if (out.forbidden) {
      sendJson(res, { ok: false, status: 'forbidden', error: 'Bạn không có quyền hủy tác vụ này.' }, 403);
      return;
    }
    sendJson(res, { ok: true, cancelled: Boolean(out.cancelled), job: out.job }, 200);
  });

  // Legacy synchronous endpoint (kept for backwards compatibility; now cancels queued slot on client disconnect)
  router.post('/api/garena/check-skins', async (req, res) => {
    const ctx = validateCheckRequest(req, res);
    if (!ctx) return;

    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    req.on('close', onClose);

    let release;
    try {
      release = await svc.guard.acquireSlot(ctx.curUser.id, 25_000, { signal: ac.signal });
    } catch (err) {
      req.off('close', onClose);
      if (ac.signal.aborted || res.writableEnded) return;
      sendJson(res, { ok: false, status: 'queue_timeout', error: formatUserError(ctx.isAdmin, err.message) }, 503);
      return;
    }

    try {
      const responsePayload = await executeGarenaCheck(ctx);
      if (!res.writableEnded) {
        sendJson(res, responsePayload, 200);
      }
    } finally {
      req.off('close', onClose);
      release();
    }
  });

  // Admin-only routes (protected by policy + handler-level requireAdmin)
  router.get('/api/admin/garena/settings', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const s = svc.reloadFromDb();
    sendJson(res, {
      ok: true,
      settings: s,
      proxies_masked: s.proxies.map(maskProxyForDisplay),
      stats: svc.guard.getStats(),
      proxy_summary: svc.proxyPool.getSummary(),
    });
  });

  router.post('/api/admin/garena/settings', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const merged = { ...svc.getSettings(), ...payload };
    const saved = svc.saveSettings(merged);
    sendJson(res, {
      ok: true,
      settings: saved,
      proxies_masked: saved.proxies.map(maskProxyForDisplay),
      stats: svc.guard.getStats(),
      proxy_summary: svc.proxyPool.getSummary(),
    });
  });

  router.post('/api/admin/garena/clear-lockouts', (req, res) => {
    if (!requireAdmin(req, res)) return;
    svc.guard.clearLockouts();
    sendJson(res, { ok: true, stats: svc.guard.getStats() });
  });

  app.use(router);
}
