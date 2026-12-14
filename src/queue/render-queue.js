import path from 'node:path';
import { MAX_IMAGE_JOBS } from '../config.js';
import {
  cancelQueuedRenderJob,
  claimRenderJobForProcessing,
  cleanupOldRenderJobs,
  consumePosterQuota,
  countUserActiveRenderJobs,
  createRenderJob,
  getQueueSettings,
  getRenderJob,
  listAllActiveRenderJobs,
  listRecoverableRenderJobs,
  listUserRenderJobs,
  markRenderJobDone,
  markRenderJobFailed,
  refundPosterQuota,
  resetProcessingJobToQueued,
  sanitizeFilename,
  saveOrUpdateAccount,
  saveQueueSettings,
} from '../db/database.js';
import { logger } from '../logger.js';
import { renderPoster } from '../renderer/render.js';
import { SystemLoadMonitor } from './system-monitor.js';

const MAX_AUTO_RETRIES = 2;

export class AdaptiveRenderQueue {
  constructor({
    runRenderJob = null,
    monitor = null,
    autoStartMonitor = true,
  } = {}) {
    this._runRenderJob = runRenderJob;
    this.monitor = monitor || new SystemLoadMonitor({ autoStart: autoStartMonitor });
    this.settings = getQueueSettings();
    this._pending = []; // Array<{ id: string, priority: number, createdAt: string }>
    this._active = new Map(); // jobId -> { startedAtMs, userId, orderCode }
    this._scanActive = 0;
    this._scanWaiters = []; // Array<() => void>
    this._closed = false;

    // Periodic lightweight cleanup of finished job metadata older than 24h
    this._cleanupTimer = setInterval(() => {
      try {
        cleanupOldRenderJobs(24);
      } catch {
        // ignore
      }
    }, 60 * 60 * 1000);
    this._cleanupTimer.unref();
  }

  reloadSettings() {
    this.settings = getQueueSettings();
    return this.settings;
  }

  updateSettings(raw) {
    this.settings = saveQueueSettings(raw);
    this._pump();
    this._pumpScans();
    return this.settings;
  }

  getEffectiveConcurrency() {
    const evalRes = this.monitor.evaluateThrottle(this.settings);
    if (evalRes.throttled) {
      return Math.max(1, Number(this.settings.max_concurrent_throttled || 1));
    }
    return Math.max(1, Number(this.settings.max_concurrent_normal || 2));
  }

  _insertPendingOrdered(entry) {
    if (this._pending.some((p) => p.id === entry.id)) return;
    // Higher priority first, then FIFO by createdAt
    let insertIdx = this._pending.length;
    for (let i = 0; i < this._pending.length; i++) {
      const cur = this._pending[i];
      if (entry.priority > cur.priority) {
        insertIdx = i;
        break;
      }
      if (entry.priority === cur.priority && entry.createdAt < cur.createdAt) {
        insertIdx = i;
        break;
      }
    }
    this._pending.splice(insertIdx, 0, entry);
  }

  _removePending(jobId) {
    const idx = this._pending.findIndex((p) => p.id === jobId);
    if (idx !== -1) {
      this._pending.splice(idx, 1);
    }
  }

  /**
   * Recover unfinished queued/processing jobs from SQLite on server startup
   * so laptop restarts automatically resume orders in FIFO order.
   */
  recoverOnStartup() {
    if (this._closed) return { resumed: 0, refunded: 0 };
    let resumed = 0;
    let refunded = 0;

    let rows = [];
    try {
      rows = listRecoverableRenderJobs();
    } catch (err) {
      logger.warn('Unable to recover render jobs on startup', err);
      return { resumed: 0, refunded: 0 };
    }

    for (const job of rows) {
      const missingPayload = !job.payload || typeof job.payload !== 'object';
      if (missingPayload || job.retry_count >= MAX_AUTO_RETRIES) {
        markRenderJobFailed(job.id, 'Đơn bị gián đoạn quá số lần thử lại. Hệ thống đã tự động hoàn 100% lượt/VNĐ.');
        if (job.billing_meta) {
          try {
            refundPosterQuota(job.user_id, job.billing_meta);
          } catch (err) {
            logger.error(`Failed to refund unrecoverable job ${job.id}`, err);
          }
        }
        refunded++;
        continue;
      }

      if (job.status === 'processing') {
        resetProcessingJobToQueued(job.id, true);
      }

      this._insertPendingOrdered({
        id: job.id,
        priority: Number(job.priority || 0),
        createdAt: job.created_at,
      });
      resumed++;
    }

    if (resumed > 0 || refunded > 0) {
      logger.info(`[render-queue] Startup recovery: resumed=${resumed}, refunded=${refunded}`);
    }

    this._pump();
    return { resumed, refunded };
  }

  /**
   * Enqueues a full poster render job with atomic billing & SQLite durability.
   */
  enqueue({
    curUser,
    payload,
    renderPayload,
    existingAccount = null,
    billableSkinCount = 1,
    paymentMethod = 'auto',
  }) {
    const isAdmin = curUser.role === 'admin';
    const maxPerUser = Math.max(1, Number(this.settings.max_pending_per_user || 3));

    if (!isAdmin) {
      const activeCount = countUserActiveRenderJobs(curUser.id);
      if (activeCount >= maxPerUser) {
        return {
          ok: false,
          statusCode: 429,
          queue_full: true,
          error: `Bạn đang có ${activeCount} đơn đang xử lý (tối đa ${maxPerUser} đơn cùng lúc). Vui lòng đợi 1 đơn hoàn tất hoặc hủy bớt đơn đang chờ.`,
        };
      }
    }

    const quotaCheck = consumePosterQuota(curUser.id, {
      imageCount: billableSkinCount,
      existingAccount,
      paymentMethod,
    });
    if (!quotaCheck.allowed) {
      return {
        ok: false,
        statusCode: quotaCheck.statusCode || 403,
        quota_blocked: true,
        edit_limit_reached: Boolean(quotaCheck.edit_limit_reached),
        edit_expired: Boolean(quotaCheck.edit_expired),
        error: quotaCheck.error,
        quota: quotaCheck.quota || null,
      };
    }

    const priority = isAdmin && this.settings.admin_priority ? 1 : 0;
    const jobPayload = {
      renderPayload,
      save_db: payload.save_db !== false,
      account_id: String(payload.account_id || '').trim(),
      account_name: String(payload.account_name || '').trim(),
      full_state: payload.full_state || null,
      increment_edit: Boolean(existingAccount && !isAdmin && quotaCheck.quota?.limit_enabled),
      edit_window_hours: Number(quotaCheck.quota?.free_edit_window_hours || 24),
      billable_skin_count: billableSkinCount,
    };

    const billingMeta = {
      allowed: true,
      used_source: quotaCheck.used_source || 'free_mode',
      charged_vnd: Number(quotaCheck.charged_vnd || 0),
      unit_price_vnd: Number(quotaCheck.unit_price_vnd || quotaCheck.quota?.render_price_vnd || 0),
      billable_count: billableSkinCount,
      delta_images: Number(quotaCheck.delta_images || 0),
      is_reedit: Boolean(quotaCheck.is_reedit),
      used_credit: Boolean(quotaCheck.used_credit),
      discount_applied: quotaCheck.discount_applied || null,
      discount_refund_meta: quotaCheck.discount_refund_meta || null,
    };

    let createdJob;
    try {
      createdJob = createRenderJob({
        user_id: curUser.id,
        user_email: curUser.email || '',
        account_id: jobPayload.account_id,
        account_name: jobPayload.account_name,
        priority,
        billable_count: billableSkinCount,
        payload: jobPayload,
        billing_meta: billingMeta,
      });
    } catch (err) {
      refundPosterQuota(curUser.id, quotaCheck);
      throw err;
    }

    this._insertPendingOrdered({
      id: createdJob.id,
      priority,
      createdAt: createdJob.created_at,
    });

    // Trigger immediate dispatch asynchronously so HTTP enqueue returns fast with Order code
    setImmediate(() => this._pump());

    return {
      ok: true,
      job: this.enrichJob(createdJob),
      quota: quotaCheck.quota || null,
    };
  }

  _pump() {
    if (this._closed) return;
    const maxSlots = this.getEffectiveConcurrency();

    while (this._active.size < maxSlots && this._pending.length > 0) {
      const next = this._pending.shift();
      if (!next) break;
      const claimed = claimRenderJobForProcessing(next.id);
      if (!claimed) continue;

      this._active.set(claimed.id, {
        startedAtMs: Date.now(),
        userId: claimed.user_id,
        orderCode: claimed.order_code,
      });

      this._executeJob(claimed).catch((err) => {
        logger.error(`[render-queue] Unexpected error in _executeJob(${claimed.id})`, err);
      });
    }
  }

  async _executeJob(job) {
    const t0 = Date.now();
    try {
      const jp = job.payload || {};
      const renderPayload = jp.renderPayload;
      if (!renderPayload || typeof renderPayload !== 'object') {
        throw new Error('Dữ liệu đơn ghép không hợp lệ hoặc bị thiếu.');
      }

      const renderRes =
        typeof this._runRenderJob === 'function'
          ? await this._runRenderJob(renderPayload)
          : await renderPoster(renderPayload);

      const durationMs = Date.now() - t0;
      this.monitor.recordRenderDuration(durationMs);

      let accRecord = null;
      let persistedState = null;
      if (jp.save_db !== false && jp.full_state) {
        const saved = saveOrUpdateAccount(
          jp.account_id || '',
          jp.account_name || '',
          renderRes,
          jp.full_state,
          job.user_id || '',
          job.user_email || '',
          {
            image_count: Number(jp.billable_skin_count || job.billable_count || 1),
            unit_price_vnd: Number(job.billing_meta?.unit_price_vnd || 0),
            charged_vnd: Number(job.billing_meta?.charged_vnd || 0),
            increment_edit: Boolean(jp.increment_edit),
            edit_window_hours: Number(jp.edit_window_hours || 24),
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

      const finalResult = {
        ok: true,
        account: accRecord,
        persisted_state: persistedState,
        watermarked: false,
        used_source: job.billing_meta?.used_source || 'free_mode',
        charged_vnd: Number(job.billing_meta?.charged_vnd || 0),
        unit_price_vnd: Number(job.billing_meta?.unit_price_vnd || 0),
        billable_count: Number(job.billing_meta?.billable_count || job.billable_count || 1),
        delta_images: Number(job.billing_meta?.delta_images || 0),
        is_reedit: Boolean(job.billing_meta?.is_reedit),
        used_credit: Boolean(job.billing_meta?.used_credit),
        discount_applied: job.billing_meta?.discount_applied || null,
        duration_ms: durationMs,
        ...renderRes,
      };

      markRenderJobDone(job.id, {
        account_id: accRecord?.id || jp.account_id || '',
        account_name: accRecord?.account_name || jp.account_name || '',
        result: finalResult,
      });
    } catch (err) {
      logger.error(`[render-queue] Job ${job.order_code} (${job.id}) failed`, err);
      markRenderJobFailed(job.id, err?.message || 'Lỗi ghép ảnh trên server');
      if (job.billing_meta) {
        try {
          refundPosterQuota(job.user_id, job.billing_meta);
        } catch (refundErr) {
          logger.error(`[render-queue] Refund failed for job ${job.id}`, refundErr);
        }
      }
    } finally {
      this._active.delete(job.id);
      this._pump();
      this._pumpScans();
    }
  }

  cancelJob(jobId, curUser) {
    const isAdmin = curUser.role === 'admin';
    const res = cancelQueuedRenderJob(jobId, curUser.id, isAdmin);
    if (!res.ok) return res;

    this._removePending(res.job.id);
    if (res.job.billing_meta) {
      try {
        refundPosterQuota(res.job.user_id, res.job.billing_meta);
      } catch (err) {
        logger.error(`[render-queue] Failed to refund cancelled job ${res.job.id}`, err);
      }
    }

    const cleanJob = { ...res.job };
    delete cleanJob.billing_meta;
    return {
      ok: true,
      refunded: true,
      job: this.enrichJob(cleanJob),
    };
  }

  _getMaxScanConcurrency() {
    const cpuHigh =
      Boolean(this.settings.scan_queue_on_high_cpu) &&
      (this.monitor.isCpuHighNow(this.settings) || this.monitor.evaluateThrottle(this.settings).throttled);
    if (cpuHigh) return 1;
    const renderNormal = Math.max(2, Number(this.settings.max_concurrent_normal || 2));
    // When heavy poster renders are active, keep scan concurrency moderate; otherwise cap at 3 (~70-85% CPU, avoids 100% peg)
    if (this._active.size > 0) {
      return Math.min(2, renderNormal);
    }
    return Math.min(3, Math.max(2, MAX_IMAGE_JOBS, renderNormal));
  }

  /**
   * Adaptive FIFO scan gate: allows parallel scan bursts up to MAX_IMAGE_JOBS when idle,
   * scales down while heavy poster renders run, and queues 1-by-1 when CPU >= cpu_high_pct.
   */
  async withScanGate(fn) {
    if (this._scanActive >= this._getMaxScanConcurrency()) {
      await new Promise((resolve) => this._scanWaiters.push(resolve));
    }
    this._scanActive++;
    try {
      return await fn();
    } finally {
      this._scanActive = Math.max(0, this._scanActive - 1);
      this._pumpScans();
    }
  }

  _pumpScans() {
    if (this._closed || this._scanWaiters.length === 0) return;
    const maxScanConcurrency = this._getMaxScanConcurrency();
    let slots = Math.max(0, maxScanConcurrency - this._scanActive);
    while (slots > 0 && this._scanWaiters.length > 0) {
      const next = this._scanWaiters.shift();
      slots--;
      if (next) next();
    }
  }

  enrichJob(job) {
    if (!job) return null;
    const pendingIdx = this._pending.findIndex((p) => p.id === job.id);
    const queuePosition = job.status === 'queued' ? (pendingIdx >= 0 ? pendingIdx + 1 : 1) : 0;
    const jobsAhead = job.status === 'queued' ? Math.max(0, queuePosition - 1) : 0;
    const avgSec = Math.max(2, Math.round((this.monitor.getAvgRenderMs() || 3500) / 1000));
    const effConc = this.getEffectiveConcurrency();
    const estimatedWaitSec =
      job.status === 'queued'
        ? Math.max(2, Math.ceil(((jobsAhead + 1) / Math.max(1, effConc)) * avgSec))
        : job.status === 'processing'
          ? avgSec
          : 0;

    const createdMs = Date.parse(job.created_at || '') || Date.now();
    const endMs = job.finished_at ? Date.parse(job.finished_at) || Date.now() : Date.now();
    const elapsedSec = Math.max(0, Math.floor((endMs - createdMs) / 1000));

    let step = 1;
    if (job.status === 'queued') step = 2;
    else if (job.status === 'processing') step = 3;
    else if (job.status === 'done') step = 4;

    const throttleState = this.monitor.evaluateThrottle(this.settings);
    return {
      ...job,
      step,
      queue_position: queuePosition,
      jobs_ahead: jobsAhead,
      active_count: this._active.size,
      queue_length: this._pending.length,
      estimated_wait_sec: estimatedWaitSec,
      elapsed_sec: elapsedSec,
      server_throttled: throttleState.throttled,
    };
  }

  getJobForUser(jobId, curUser) {
    const job = getRenderJob(jobId);
    if (!job) return { ok: false, statusCode: 404, error: 'Không tìm thấy đơn xử lý.' };
    if (curUser.role !== 'admin' && job.user_id !== curUser.id) {
      return { ok: false, statusCode: 403, error: 'Bạn không có quyền xem đơn của tài khoản khác.' };
    }
    return { ok: true, job: this.enrichJob(job) };
  }

  listJobsForUser(curUser, limit = 15) {
    const rows = listUserRenderJobs(curUser.id, limit);
    return rows.map((r) => this.enrichJob(r));
  }

  getAdminStatus() {
    const monitorSnap = this.monitor.getSnapshot(this.settings);
    const activeRows = listAllActiveRenderJobs(60).map((r) => this.enrichJob(r));
    return {
      ok: true,
      monitor: monitorSnap,
      settings: this.settings,
      queue: {
        active_count: this._active.size,
        queued_count: this._pending.length,
        scan_active_count: this._scanActive,
        scan_queued_count: this._scanWaiters.length,
        effective_concurrency: this.getEffectiveConcurrency(),
        jobs: activeRows,
      },
    };
  }

  close() {
    this._closed = true;
    this.monitor.stop();
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
      this._cleanupTimer = null;
    }
  }
}
