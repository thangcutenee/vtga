import crypto from 'node:crypto';

const DEFAULT_RESULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_TRACKED_JOBS = 500;
const DEFAULT_QUEUE_TIMEOUT_MS = 45_000;

/**
 * Lightweight in-memory Async Job Queue layered over `GarenaGuard`.
 * - Decouples long-running Garena SSO/TConnd checks from HTTP request lifetimes
 *   so reverse proxies never hit 504 timeouts and queued jobs can be cancelled cleanly.
 * - Credentials live only inside the transient task closure and are dereferenced
 *   immediately once the job starts or settles (never stored on job records).
 */
export class GarenaJobQueue {
  constructor(
    guard,
    {
      resultTtlMs = DEFAULT_RESULT_TTL_MS,
      maxTrackedJobs = DEFAULT_MAX_TRACKED_JOBS,
      queueTimeoutMs = DEFAULT_QUEUE_TIMEOUT_MS,
    } = {}
  ) {
    this.guard = guard;
    this.resultTtlMs = Math.max(10_000, Number(resultTtlMs) || DEFAULT_RESULT_TTL_MS);
    this.maxTrackedJobs = Math.max(50, Number(maxTrackedJobs) || DEFAULT_MAX_TRACKED_JOBS);
    this.queueTimeoutMs = Math.max(5_000, Number(queueTimeoutMs) || DEFAULT_QUEUE_TIMEOUT_MS);
    this._jobs = new Map(); // jobId -> internal job record

    this._sweepTimer = setInterval(() => {
      this.pruneExpiredJobs();
    }, 60 * 1000);
    if (typeof this._sweepTimer.unref === 'function') {
      this._sweepTimer.unref();
    }
  }

  dispose() {
    if (this._sweepTimer) {
      clearInterval(this._sweepTimer);
      this._sweepTimer = null;
    }
    for (const job of this._jobs.values()) {
      if (job.abortController && (job.status === 'queued' || job.status === 'running')) {
        job.abortController.abort();
      }
    }
  }

  pruneExpiredJobs(now = Date.now()) {
    for (const [id, job] of this._jobs) {
      if (job.finishedAt && now - job.finishedAt > this.resultTtlMs) {
        this._jobs.delete(id);
      }
    }
    while (this._jobs.size > this.maxTrackedJobs) {
      // Evict oldest finished job first
      let evicted = false;
      for (const [id, job] of this._jobs) {
        if (job.finishedAt) {
          this._jobs.delete(id);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  _serializeJob(job) {
    const isQueued = job.status === 'queued';
    const queuePosition = isQueued ? this.guard.getQueuePosition(job.userId) : 0;
    return {
      job_id: job.id,
      status: job.status, // 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
      queue_position: queuePosition,
      created_at: job.createdAt,
      started_at: job.startedAt || 0,
      finished_at: job.finishedAt || 0,
      queue: this.guard.getStats(),
      result: job.status === 'completed' ? job.result : null,
      error: job.status === 'failed' || job.status === 'cancelled' ? job.error : '',
      error_status: job.status === 'failed' || job.status === 'cancelled' ? job.errorStatus : '',
    };
  }

  enqueue({ userId, runTask, queueTimeoutMs = this.queueTimeoutMs }) {
    this.pruneExpiredJobs();
    const id = `gj_${crypto.randomBytes(12).toString('hex')}`;
    const abortController = new AbortController();
    const job = {
      id,
      userId,
      status: 'queued',
      createdAt: Date.now(),
      startedAt: 0,
      finishedAt: 0,
      result: null,
      error: '',
      errorStatus: '',
      abortController,
    };
    this._jobs.set(id, job);

    // Kick off slot acquisition immediately so `_activeUsers` & `_queue` reflect this job synchronously
    let taskFn = runTask;
    const slotPromise = this.guard.acquireSlot(userId, queueTimeoutMs, { signal: abortController.signal });

    slotPromise
      .then(async (release) => {
        if (abortController.signal.aborted || job.status === 'cancelled') {
          release();
          return;
        }
        job.status = 'running';
        job.startedAt = Date.now();
        const fn = taskFn;
        taskFn = null; // Release closure holding sensitive credentials as soon as execution begins
        try {
          const payload = await fn(abortController.signal);
          if (job.status === 'cancelled') return;
          job.result = payload;
          job.status = 'completed';
          job.finishedAt = Date.now();
        } catch (err) {
          if (job.status === 'cancelled') return;
          job.status = 'failed';
          job.errorStatus = err?.code === 'JOB_CANCELLED' ? 'cancelled' : 'error';
          job.error = String(err?.message || 'Lỗi xử lý phiên kiểm tra Garena.');
          job.finishedAt = Date.now();
        } finally {
          release();
          job.abortController = null;
        }
      })
      .catch((err) => {
        taskFn = null;
        job.abortController = null;
        if (job.status === 'cancelled') return;
        const isCancel = err?.code === 'JOB_CANCELLED' || abortController.signal.aborted;
        job.status = isCancel ? 'cancelled' : 'failed';
        job.errorStatus = isCancel ? 'cancelled' : err?.code === 'QUEUE_TIMEOUT' ? 'queue_timeout' : 'error';
        job.error = String(err?.message || (isCancel ? 'Đã hủy yêu cầu kiểm tra Garena.' : 'Hàng đợi quá thời gian chờ.'));
        job.finishedAt = Date.now();
      });

    return this._serializeJob(job);
  }

  getJob(jobId, { userId, isAdmin = false } = {}) {
    const job = this._jobs.get(String(jobId || '').trim());
    if (!job) return null;
    if (!isAdmin && String(job.userId) !== String(userId)) {
      return { forbidden: true };
    }
    return this._serializeJob(job);
  }

  cancelJob(jobId, { userId, isAdmin = false } = {}) {
    const job = this._jobs.get(String(jobId || '').trim());
    if (!job) return { found: false };
    if (!isAdmin && String(job.userId) !== String(userId)) {
      return { found: true, forbidden: true };
    }
    if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return { found: true, cancelled: false, job: this._serializeJob(job) };
    }
    job.status = 'cancelled';
    job.errorStatus = 'cancelled';
    job.error = 'Đã hủy yêu cầu kiểm tra Garena.';
    job.finishedAt = Date.now();
    if (job.abortController) {
      job.abortController.abort();
      job.abortController = null;
    }
    return { found: true, cancelled: true, job: this._serializeJob(job) };
  }
}
