import { DEFAULT_GARENA_SETTINGS, sanitizeGarenaSettings } from './config.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function pruneWindow(arr, cutoff) {
  if (!arr || arr.length === 0) return [];
  let idx = 0;
  while (idx < arr.length && arr[idx] < cutoff) idx++;
  return idx > 0 ? arr.slice(idx) : arr;
}

/**
 * Multi-layer anti-spam, brute-force lockout, and global concurrency queue
 * for concurrent Garena skin checks.
 */
export class GarenaGuard {
  constructor(initialSettings = DEFAULT_GARENA_SETTINGS) {
    this.settings = sanitizeGarenaSettings(initialSettings);
    this._activeUsers = new Set();
    this._activeGlobal = 0;
    this._queue = [];

    this._userChecks = new Map(); // userId -> number[] timestamps (24h)
    this._ipChecks = new Map(); // ip -> number[] timestamps (24h)
    this._userLastCompleted = new Map(); // userId -> timestamp
    this._accountLastChecked = new Map(); // lowercase garena username -> timestamp
    this._authFails = new Map(); // key ('u:<id>' | 'ip:<ip>') -> { count, lockedUntil, lastFailAt }
    this._captchaHits = new Map(); // userId -> number[] timestamps (1m)

    // Periodic TTL sweep so long-running servers do not accumulate unbounded Map entries
    this._sweepTimer = setInterval(() => {
      this.pruneStaleEntries();
    }, 5 * 60 * 1000);
    if (typeof this._sweepTimer.unref === 'function') {
      this._sweepTimer.unref();
    }
  }

  dispose() {
    if (this._sweepTimer) {
      clearInterval(this._sweepTimer);
      this._sweepTimer = null;
    }
  }

  pruneStaleEntries(now = Date.now()) {
    const s = this.settings;
    for (const [k, arr] of this._userChecks) {
      const next = pruneWindow(arr, now - DAY_MS);
      if (next.length === 0) this._userChecks.delete(k);
      else if (next.length !== arr.length) this._userChecks.set(k, next);
    }
    for (const [k, arr] of this._ipChecks) {
      const next = pruneWindow(arr, now - DAY_MS);
      if (next.length === 0) this._ipChecks.delete(k);
      else if (next.length !== arr.length) this._ipChecks.set(k, next);
    }
    const userCdTtl = Math.max(Number(s.user_cooldown_sec || 0) * 1000, 5 * 60 * 1000);
    for (const [k, ts] of this._userLastCompleted) {
      if (now - ts > userCdTtl) this._userLastCompleted.delete(k);
    }
    const accCdTtl = Math.max(Number(s.same_account_cooldown_sec || 0) * 1000, 5 * 60 * 1000);
    for (const [k, ts] of this._accountLastChecked) {
      if (now - ts > accCdTtl) this._accountLastChecked.delete(k);
    }
    for (const [k, v] of this._authFails) {
      const last = Number(v.lastFailAt || 0);
      if (v.lockedUntil <= now && now - last > HOUR_MS) {
        this._authFails.delete(k);
      }
    }
    for (const [k, arr] of this._captchaHits) {
      const next = pruneWindow(arr, now - 60_000);
      if (next.length === 0) this._captchaHits.delete(k);
      else if (next.length !== arr.length) this._captchaHits.set(k, next);
    }
  }

  getQueuePosition(userId) {
    const idx = this._queue.findIndex((w) => w.userId === userId && !w.settled);
    return idx === -1 ? 0 : idx + 1;
  }

  updateSettings(nextSettings) {
    this.settings = sanitizeGarenaSettings(nextSettings);
    this._drainQueue();
  }

  clearLockouts() {
    this._authFails.clear();
    this._userLastCompleted.clear();
    this._accountLastChecked.clear();
  }

  _isBypass(isAdmin) {
    return Boolean(isAdmin && this.settings.admin_bypass_limits);
  }

  checkCaptchaRate(userId, isAdmin = false) {
    if (this._isBypass(isAdmin)) return { allowed: true };
    const now = Date.now();
    const hits = pruneWindow(this._captchaHits.get(userId), now - 60_000);
    if (hits.length >= 25) {
      return {
        allowed: false,
        statusCode: 429,
        error: 'Bạn thao tác xác thực quá nhanh. Vui lòng chờ 1 phút rồi thử lại.',
      };
    }
    hits.push(now);
    this._captchaHits.set(userId, hits);
    return { allowed: true };
  }

  checkBeforeAcquire({ userId, ip, garenaUsername = '', isAdmin = false, isCaptchaRetry = false }) {
    const s = this.settings;
    if (!s.enabled && !isAdmin) {
      return {
        allowed: false,
        statusCode: 503,
        error: 'Admin đang tạm tắt tính năng đăng nhập Garena lấy Skin.',
      };
    }

    if (this._activeUsers.has(userId)) {
      return {
        allowed: false,
        statusCode: 429,
        error: 'Bạn đang có 1 phiên kiểm tra tài khoản Garena đang chạy. Vui lòng chờ hoàn tất.',
      };
    }

    const now = Date.now();
    const bypass = this._isBypass(isAdmin);

    if (!bypass) {
      // 1. Brute-force lockout check (User & IP)
      for (const key of [`u:${userId}`, `ip:${ip}`]) {
        const f = this._authFails.get(key);
        if (f && f.lockedUntil > now) {
          const waitSec = Math.ceil((f.lockedUntil - now) / 1000);
          return {
            allowed: false,
            statusCode: 429,
            retry_after_sec: waitSec,
            error: `Tạm khóa kiểm tra Garena do nhập sai tài khoản/mật khẩu liên tiếp. Thử lại sau ${waitSec} giây.`,
          };
        }
      }

      // 2. Per-user cooldown (skip when immediately retrying after solving SlideCaptcha)
      if (!isCaptchaRetry && s.user_cooldown_sec > 0) {
        const last = this._userLastCompleted.get(userId) || 0;
        const diffMs = now - last;
        if (diffMs < s.user_cooldown_sec * 1000) {
          const waitSec = Math.ceil((s.user_cooldown_sec * 1000 - diffMs) / 1000);
          return {
            allowed: false,
            statusCode: 429,
            retry_after_sec: waitSec,
            error: `Vui lòng chờ ${waitSec} giây trước khi kiểm tra tài khoản tiếp theo.`,
          };
        }
      }

      // 3. Same Garena username cooldown (prevents hammering same account)
      const accKey = String(garenaUsername || '').trim().toLowerCase();
      if (!isCaptchaRetry && accKey && s.same_account_cooldown_sec > 0) {
        const lastAcc = this._accountLastChecked.get(accKey) || 0;
        const diffMs = now - lastAcc;
        if (diffMs < s.same_account_cooldown_sec * 1000) {
          const waitSec = Math.ceil((s.same_account_cooldown_sec * 1000 - diffMs) / 1000);
          return {
            allowed: false,
            statusCode: 429,
            retry_after_sec: waitSec,
            error: `Tài khoản Garena này vừa được kiểm tra. Vui lòng chờ ${waitSec} giây để kiểm tra lại.`,
          };
        }
      }

      // 4. Per-user hourly & daily quota
      const uArr = pruneWindow(this._userChecks.get(userId), now - DAY_MS);
      this._userChecks.set(userId, uArr);
      const uHour = uArr.filter((t) => t >= now - HOUR_MS).length;
      if (uHour >= s.user_hourly_limit) {
        return {
          allowed: false,
          statusCode: 429,
          error: `Bạn đã đạt giới hạn ${s.user_hourly_limit} lượt kiểm tra Garena trong 1 giờ.`,
        };
      }
      if (uArr.length >= s.user_daily_limit) {
        return {
          allowed: false,
          statusCode: 429,
          error: `Bạn đã đạt giới hạn ${s.user_daily_limit} lượt kiểm tra Garena trong 24 giờ.`,
        };
      }

      // 5. Per-IP hourly & daily quota
      const ipArr = pruneWindow(this._ipChecks.get(ip), now - DAY_MS);
      this._ipChecks.set(ip, ipArr);
      const ipHour = ipArr.filter((t) => t >= now - HOUR_MS).length;
      if (ipHour >= s.ip_hourly_limit) {
        return {
          allowed: false,
          statusCode: 429,
          error: `Địa chỉ mạng của bạn đã đạt giới hạn ${s.ip_hourly_limit} lượt/giờ. Vui lòng thử lại sau.`,
        };
      }
      if (ipArr.length >= s.ip_daily_limit) {
        return {
          allowed: false,
          statusCode: 429,
          error: `Địa chỉ mạng của bạn đã đạt giới hạn ${s.ip_daily_limit} lượt/ngày.`,
        };
      }
    }

    // 6. Global queue cap
    if (this._activeGlobal >= s.max_concurrent && this._queue.length >= s.max_queue) {
      return {
        allowed: false,
        statusCode: 503,
        error: 'Hệ thống kiểm tra Garena đang quá tải. Vui lòng thử lại sau vài giây.',
      };
    }

    return { allowed: true };
  }

  async acquireSlot(userId, timeoutMs = 25_000, { signal = null } = {}) {
    if (signal?.aborted) {
      const err = new Error('Yêu cầu kiểm tra Garena đã được hủy.');
      err.code = 'JOB_CANCELLED';
      throw err;
    }
    this._activeUsers.add(userId);
    if (this._activeGlobal < this.settings.max_concurrent) {
      this._activeGlobal++;
      return () => this._releaseSlot(userId);
    }

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
      };
      const waiter = {
        userId,
        settled: false,
        resolve: () => {
          if (waiter.settled) return;
          waiter.settled = true;
          cleanup();
          resolve(() => this._releaseSlot(userId));
        },
        reject: (err) => {
          if (waiter.settled) return;
          waiter.settled = true;
          cleanup();
          this._activeUsers.delete(userId);
          reject(err);
        },
      };
      const onAbort = () => {
        const idx = this._queue.indexOf(waiter);
        if (idx !== -1) this._queue.splice(idx, 1);
        const err = new Error('Yêu cầu kiểm tra Garena đã được hủy.');
        err.code = 'JOB_CANCELLED';
        waiter.reject(err);
      };
      const timer = setTimeout(() => {
        const idx = this._queue.indexOf(waiter);
        if (idx !== -1) this._queue.splice(idx, 1);
        const err = new Error('Hàng đợi kiểm tra Garena quá thời gian chờ. Vui lòng thử lại.');
        err.code = 'QUEUE_TIMEOUT';
        waiter.reject(err);
      }, timeoutMs);
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this._queue.push(waiter);
    });
  }

  _releaseSlot(userId) {
    this._activeUsers.delete(userId);
    this._activeGlobal = Math.max(0, this._activeGlobal - 1);
    this._drainQueue();
  }

  _drainQueue() {
    while (this._activeGlobal < this.settings.max_concurrent && this._queue.length > 0) {
      const next = this._queue.shift();
      if (next && !next.settled) {
        this._activeGlobal++;
        next.resolve();
      }
    }
  }

  recordAttempt({ userId, ip, garenaUsername = '', outcome = 'other' }) {
    const now = Date.now();
    // Count completed attempts (ok, banned, no_role, auth_failed) toward quota
    if (outcome !== 'slide_captcha_required') {
      const uArr = pruneWindow(this._userChecks.get(userId), now - DAY_MS);
      uArr.push(now);
      this._userChecks.set(userId, uArr);

      const ipArr = pruneWindow(this._ipChecks.get(ip), now - DAY_MS);
      ipArr.push(now);
      this._ipChecks.set(ip, ipArr);

      this._userLastCompleted.set(userId, now);
    }

    if (outcome === 'ok' || outcome === 'no_role' || outcome === 'banned') {
      const accKey = String(garenaUsername || '').trim().toLowerCase();
      if (accKey) this._accountLastChecked.set(accKey, now);
      this._authFails.delete(`u:${userId}`);
      this._authFails.delete(`ip:${ip}`);
    } else if (outcome === 'auth_failed') {
      for (const key of [`u:${userId}`, `ip:${ip}`]) {
        const cur = this._authFails.get(key) || { count: 0, lockedUntil: 0, lastFailAt: 0 };
        cur.count += 1;
        cur.lastFailAt = now;
        if (cur.count >= this.settings.max_consecutive_auth_fails) {
          cur.lockedUntil = now + this.settings.auth_fail_lockout_sec * 1000;
          cur.count = 0;
        }
        this._authFails.set(key, cur);
      }
    }
  }

  getUserQuotaSnapshot(userId, ip, isAdmin = false) {
    const now = Date.now();
    const s = this.settings;
    const uArr = pruneWindow(this._userChecks.get(userId), now - DAY_MS);
    const uHour = uArr.filter((t) => t >= now - HOUR_MS).length;
    const ipArr = pruneWindow(this._ipChecks.get(ip), now - DAY_MS);
    const ipHour = ipArr.filter((t) => t >= now - HOUR_MS).length;
    return {
      bypass: this._isBypass(isAdmin),
      cooldown_sec: s.user_cooldown_sec,
      user_hourly_used: uHour,
      user_hourly_limit: s.user_hourly_limit,
      user_daily_used: uArr.length,
      user_daily_limit: s.user_daily_limit,
      ip_hourly_used: ipHour,
      ip_hourly_limit: s.ip_hourly_limit,
    };
  }

  getStats() {
    const now = Date.now();
    let lockedCount = 0;
    for (const v of this._authFails.values()) {
      if (v.lockedUntil > now) lockedCount++;
    }
    return {
      active_jobs: this._activeGlobal,
      queued_jobs: this._queue.length,
      max_concurrent: this.settings.max_concurrent,
      max_queue: this.settings.max_queue,
      locked_entities: lockedCount,
    };
  }
}
