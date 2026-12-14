import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import {
  canAccessAccount,
  canAccessSavedPoster,
  consumePosterQuota,
  getAccount,
  getLimitSettings,
  getUserQuotaStatus,
  refundPosterQuota,
  sanitizeFilename,
  saveOrUpdateAccount,
  writeAuditLog,
} from '../../db/database.js';
import { renderPoster } from '../../renderer/render.js';
import { getJsonBody, requireAdmin, requireAuth } from '../policy.js';
import { getClientIp } from '../security.js';
import { inspectInternalDataPath, sanitizeTextInput } from '../upload-guard.js';
import { getQueryParam, sendJson } from '../utils.js';

const RENDER_LIST_LIMITS = Object.freeze({
  skins: 600,
  ua_thich: 60,
  top_tinh: 40,
  effects: 40,
  evo_wheels: 20,
});

function validateRenderPayloadBounds(payload) {
  if (!payload || typeof payload !== 'object') return null;
  for (const [key, maxLen] of Object.entries(RENDER_LIST_LIMITS)) {
    const arr = payload[key];
    if (Array.isArray(arr) && arr.length > maxLen) {
      return `Danh sách ${key} vượt quá giới hạn tối đa (${maxLen} mục).`;
    }
  }
  return null;
}

function isValidProfileImageRef(val) {
  const s = String(val || '').trim();
  if (!s) return false;
  return s.startsWith('/data/') || s.startsWith('data:image/');
}

function hasProfileScreenshotPayload(payload) {
  const p = payload && typeof payload.profile === 'object' ? payload.profile : null;
  if (!p) return false;
  return isValidProfileImageRef(p.rank_full_url) || isValidProfileImageRef(p.rank_url);
}

function payloadContainsForbiddenSavedPoster(node, curUser, depth = 0) {
  if (!node || depth > 8) return false;
  if (typeof node === 'string') {
    const info = inspectInternalDataPath(node);
    if (!info.isDataRef) return false;
    if (!info.safe) return true;
    if (info.topDir === 'saved_posters') {
      return !canAccessSavedPoster(info.relUnderData, curUser);
    }
    return false;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      if (payloadContainsForbiddenSavedPoster(item, curUser, depth + 1)) return true;
    }
    return false;
  }
  if (typeof node === 'object') {
    for (const val of Object.values(node)) {
      if (payloadContainsForbiddenSavedPoster(val, curUser, depth + 1)) return true;
    }
  }
  return false;
}

function buildCatalogBadgeMaps(matcher) {
  const catalog = matcher?.catalog || {};
  return {
    evo_badges_by_id: Object.fromEntries(
      (catalog.evo_badges || []).map((b) => [b.id, b.image])
    ),
    top_badges_by_id: Object.fromEntries(
      (catalog.top_badges || []).map((b) => [b.id, b.image])
    ),
  };
}

function normalizePaymentMethod(raw) {
  const clean = String(raw || 'auto').trim().toLowerCase();
  return clean === 'credit' || clean === 'wallet' ? clean : 'auto';
}

const PREVIEW_RESP_CACHE_MAX = 24;

export function registerRenderRoutes(app, { matcher, withImageSlot, runRenderJob = null, renderQueue = null }) {
  const router = express.Router({ caseSensitive: true, strict: false });
  const previewRespCache = new Map();

  // Dedicated lightweight preview lane so interactive Editor preview never gets stuck behind full-render FIFO queue
  let activePreviews = 0;
  const previewWaiters = [];
  async function withPreviewSlot(fn) {
    if (activePreviews >= 2) {
      await new Promise((resolve) => previewWaiters.push(resolve));
    }
    activePreviews++;
    try {
      return await fn();
    } finally {
      activePreviews = Math.max(0, activePreviews - 1);
      const next = previewWaiters.shift();
      if (next) next();
    }
  }

  // Fast 37.5%-scale real poster preview for interactive Editor (baked watermark, no quota deduction, no DB save)
  router.post('/api/render/preview', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const boundsErr = validateRenderPayloadBounds(payload);
    if (boundsErr) {
      sendJson(res, { ok: false, error: boundsErr }, 400);
      return;
    }

    if (curUser.role !== 'admin' && payloadContainsForbiddenSavedPoster(payload, curUser)) {
      sendJson(res, { ok: false, error: 'Bạn không có quyền sử dụng tệp ảnh của tài khoản khác' }, 403);
      return;
    }

    const limitSettings = getLimitSettings();
    const wmEnabled = limitSettings.edit_watermark_enabled !== false;
    const shouldWatermark =
      wmEnabled && (curUser.role !== 'admin' || Boolean(payload.preview_watermark_force));

    const previewPayload = {
      ...payload,
      preview_mode: true,
      preview_scale: 0.375,
      preview_watermark: shouldWatermark
        ? {
            line1: limitSettings.edit_watermark_line1 || 'VTGA.CLICK',
            line2: limitSettings.edit_watermark_line2 || 'CHƯA THANH TOÁN',
          }
        : null,
      watermark_text: '',
      ...buildCatalogBadgeMaps(matcher),
    };

    const previewHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(previewPayload))
      .digest('hex');

    if (previewRespCache.has(previewHash)) {
      const cached = previewRespCache.get(previewHash);
      // refresh LRU ordering
      previewRespCache.delete(previewHash);
      previewRespCache.set(previewHash, cached);
      sendJson(res, {
        ok: true,
        watermarked: shouldWatermark,
        ...cached,
      });
      return;
    }

    const previewRes = await withPreviewSlot(async () => {
      if (res.destroyed || res.writableEnded) return null;
      return renderPoster(previewPayload);
    });
    if (!previewRes || res.destroyed || res.writableEnded) return;

    previewRespCache.set(previewHash, previewRes);
    if (previewRespCache.size > PREVIEW_RESP_CACHE_MAX) {
      const oldestKey = previewRespCache.keys().next().value;
      if (oldestKey !== undefined) previewRespCache.delete(oldestKey);
    }

    sendJson(res, {
      ok: true,
      watermarked: shouldWatermark,
      ...previewRes,
    });
  });

  // Enqueue full poster render into Adaptive FIFO Queue (SQLite-backed, crash-resilient)
  router.post('/api/render/enqueue', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: false, error: 'Hàng chờ xử lý chưa sẵn sàng.' }, 503);
      return;
    }

    const payload = getJsonBody(req);
    const boundsErr = validateRenderPayloadBounds(payload);
    if (boundsErr) {
      sendJson(res, { ok: false, error: boundsErr }, 400);
      return;
    }
    if (payload.account_name !== undefined) {
      payload.account_name = sanitizeTextInput(payload.account_name, { maxLen: 120 });
    }
    const reqAccId = String(payload.account_id || '').trim();
    let existingAcc = null;
    if (reqAccId) {
      existingAcc = getAccount(reqAccId, false);
      if (existingAcc && !canAccessAccount(existingAcc, curUser)) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền ghi đè ảnh ghép của tài khoản khác' }, 403);
        return;
      }
    }

    if (curUser.role !== 'admin' && payloadContainsForbiddenSavedPoster(payload, curUser)) {
      sendJson(res, { ok: false, error: 'Bạn không có quyền sử dụng tệp ảnh của tài khoản khác' }, 403);
      return;
    }

    if (curUser.role !== 'admin' && !hasProfileScreenshotPayload(payload)) {
      sendJson(
        res,
        {
          ok: false,
          code: 'PROFILE_IMAGE_REQUIRED',
          error: 'Vui lòng tải lên ảnh chụp màn hình hồ sơ tài khoản trước khi ghép ảnh.',
        },
        400
      );
      return;
    }

    const skinsCount = Array.isArray(payload.skins) ? payload.skins.length : 0;
    const billableSkinCount = Math.max(1, skinsCount);
    const paymentMethod = normalizePaymentMethod(payload.payment_method);

    const renderPayload = {
      ...payload,
      watermark_text: '',
      ...buildCatalogBadgeMaps(matcher),
    };

    const enqueueRes = renderQueue.enqueue({
      curUser,
      payload,
      renderPayload,
      existingAccount: existingAcc,
      billableSkinCount,
      paymentMethod,
    });

    if (!enqueueRes.ok) {
      sendJson(res, enqueueRes, enqueueRes.statusCode || 400);
      return;
    }

    sendJson(res, enqueueRes, 200);
  });

  router.get('/api/render/jobs', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: true, jobs: [] });
      return;
    }
    const limit = Number.parseInt(getQueryParam(req, 'limit', '15'), 10) || 15;
    sendJson(res, {
      ok: true,
      jobs: renderQueue.listJobsForUser(curUser, limit),
    });
  });

  router.get('/api/render/jobs/get', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: false, error: 'Hàng chờ xử lý chưa sẵn sàng.' }, 503);
      return;
    }
    const jobId = String(getQueryParam(req, 'id', '') || '').trim();
    if (!jobId) {
      sendJson(res, { ok: false, error: 'Thiếu mã đơn xử lý.' }, 400);
      return;
    }
    const out = renderQueue.getJobForUser(jobId, curUser);
    if (!out.ok) {
      sendJson(res, out, out.statusCode || 404);
      return;
    }
    const includeQuota = out.job.status === 'done' || out.job.status === 'failed' || out.job.status === 'cancelled';
    sendJson(res, {
      ok: true,
      job: out.job,
      ...(includeQuota ? { quota: getUserQuotaStatus(curUser.id) } : {}),
    });
  });

  router.post('/api/render/jobs/cancel', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: false, error: 'Hàng chờ xử lý chưa sẵn sàng.' }, 503);
      return;
    }
    const payload = getJsonBody(req);
    const jobId = String(payload.id || '').trim();
    if (!jobId) {
      sendJson(res, { ok: false, error: 'Thiếu mã đơn cần hủy.' }, 400);
      return;
    }
    const out = renderQueue.cancelJob(jobId, curUser);
    if (!out.ok) {
      sendJson(res, out, out.statusCode || 400);
      return;
    }
    sendJson(res, {
      ...out,
      quota: getUserQuotaStatus(curUser.id),
    });
  });

  router.get('/api/admin/queue/status', (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: false, error: 'Hàng chờ xử lý chưa sẵn sàng.' }, 503);
      return;
    }
    sendJson(res, renderQueue.getAdminStatus());
  });

  router.post('/api/admin/queue/settings', (req, res) => {
    const adminUser = requireAdmin(req, res);
    if (!adminUser) return;
    if (!renderQueue) {
      sendJson(res, { ok: false, error: 'Hàng chờ xử lý chưa sẵn sàng.' }, 503);
      return;
    }
    const payload = getJsonBody(req);
    const saved = renderQueue.updateSettings(payload);
    writeAuditLog({
      actorId: adminUser.id,
      actorEmail: adminUser.email,
      action: 'admin_update_queue_settings',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: saved,
    });
    sendJson(res, {
      ok: true,
      settings: saved,
      ...renderQueue.getAdminStatus(),
    });
  });

  router.post('/api/render', async (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const boundsErr = validateRenderPayloadBounds(payload);
    if (boundsErr) {
      sendJson(res, { ok: false, error: boundsErr }, 400);
      return;
    }
    if (payload.account_name !== undefined) {
      payload.account_name = sanitizeTextInput(payload.account_name, { maxLen: 120 });
    }
    const reqAccId = String(payload.account_id || '').trim();
    let existingAcc = null;
    if (reqAccId) {
      existingAcc = getAccount(reqAccId, false);
      if (existingAcc && !canAccessAccount(existingAcc, curUser)) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền ghi đè ảnh ghép của tài khoản khác' }, 403);
        return;
      }
    }

    if (curUser.role !== 'admin' && payloadContainsForbiddenSavedPoster(payload, curUser)) {
      sendJson(res, { ok: false, error: 'Bạn không có quyền sử dụng tệp ảnh của tài khoản khác' }, 403);
      return;
    }

    if (curUser.role !== 'admin' && !hasProfileScreenshotPayload(payload)) {
      sendJson(
        res,
        {
          ok: false,
          code: 'PROFILE_IMAGE_REQUIRED',
          error: 'Vui lòng tải lên ảnh chụp màn hình hồ sơ tài khoản trước khi ghép ảnh.',
        },
        400
      );
      return;
    }

    // Billable count = exact number of skin cards being rendered (minimum 1)
    const skinsCount = Array.isArray(payload.skins) ? payload.skins.length : 0;
    const billableSkinCount = Math.max(1, skinsCount);
    const paymentMethod = normalizePaymentMethod(payload.payment_method);

    const quotaCheck = consumePosterQuota(curUser.id, {
      imageCount: billableSkinCount,
      existingAccount: existingAcc,
      paymentMethod,
    });
    if (!quotaCheck.allowed) {
      sendJson(
        res,
        {
          ok: false,
          quota_blocked: true,
          edit_limit_reached: Boolean(quotaCheck.edit_limit_reached),
          edit_expired: Boolean(quotaCheck.edit_expired),
          error: quotaCheck.error,
          quota: quotaCheck.quota || null,
        },
        quotaCheck.statusCode || 403
      );
      return;
    }

    const renderPayload = {
      ...payload,
      watermark_text: '',
      ...buildCatalogBadgeMaps(matcher),
    };

    let renderRes;
    let accRecord = null;
    let persistedState = null;
    try {
      renderRes = await withImageSlot(async () =>
        typeof runRenderJob === 'function' ? runRenderJob(renderPayload) : renderPoster(renderPayload)
      );

      if (payload.save_db !== false && payload.full_state) {
        const saved = saveOrUpdateAccount(
          payload.account_id || '',
          payload.account_name || '',
          renderRes,
          payload.full_state,
          curUser.id || '',
          curUser.email || '',
          {
            image_count: billableSkinCount,
            unit_price_vnd: Number(quotaCheck.unit_price_vnd || quotaCheck.quota?.render_price_vnd || 0),
            charged_vnd: Number(quotaCheck.charged_vnd || 0),
            increment_edit: Boolean(existingAcc && curUser.role !== 'admin' && quotaCheck.quota?.limit_enabled),
            edit_window_hours: Number(quotaCheck.quota?.free_edit_window_hours || 24),
          }
        );
        if (saved?._persisted_state) {
          persistedState = saved._persisted_state;
          delete saved._persisted_state;
        }
        accRecord = saved;
        renderRes.export_url = accRecord.export_url;
        const ext = path.extname(accRecord.export_url) || '.jpg';
        renderRes.filename = `${sanitizeFilename(accRecord.account_name)}${ext}`;
      }
    } catch (err) {
      // Compensating refund if rendering OR account persistence throws after quota/VND deduction
      refundPosterQuota(curUser.id, quotaCheck);
      throw err;
    }

    sendJson(res, {
      ok: true,
      account: accRecord,
      persisted_state: persistedState,
      watermarked: false,
      used_source: quotaCheck.used_source || 'free_mode',
      charged_vnd: Number(quotaCheck.charged_vnd || 0),
      unit_price_vnd: Number(quotaCheck.unit_price_vnd || 0),
      billable_count: billableSkinCount,
      delta_images: Number(quotaCheck.delta_images || 0),
      is_reedit: Boolean(quotaCheck.is_reedit),
      used_credit: Boolean(quotaCheck.used_credit),
      discount_applied: quotaCheck.discount_applied || null,
      quota: quotaCheck.quota || null,
      ...renderRes,
    });
  });

  app.use(router);
}
