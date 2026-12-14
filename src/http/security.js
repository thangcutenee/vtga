import crypto from 'node:crypto';

export const EMAIL_REGEX = /^[a-z0-9._%+@-]{3,64}$/;
export const USER_ID_REGEX = /^usr_[a-f0-9]{10}$/;

export const COMMON_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  'qwertyui',
  'abc12345',
  '11111111',
  '00000000',
  '88888888',
  'admin123',
  'admin1234',
  'matkhau1',
  'matkhau123',
  'iloveyou',
  'letmein1',
  'welcome1',
  'aaaaaaaa',
]);

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidRegisterEmail(raw) {
  const clean = normalizeEmail(raw);
  return EMAIL_REGEX.test(clean);
}

export function isValidUserId(raw) {
  return typeof raw === 'string' && USER_ID_REGEX.test(raw.trim());
}

export function validateNewPassword(password, email = '') {
  if (typeof password !== 'string') {
    return 'Mật khẩu không hợp lệ.';
  }
  if (password.length < 8) {
    return 'Mật khẩu mới phải từ 8 ký tự trở lên.';
  }
  if (password.length > 128) {
    return 'Mật khẩu không được vượt quá 128 ký tự.';
  }
  const lower = password.trim().toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return 'Mật khẩu quá phổ biến, vui lòng chọn mật khẩu mạnh hơn.';
  }
  const cleanEmail = normalizeEmail(email);
  if (cleanEmail && lower === cleanEmail) {
    return 'Mật khẩu không được trùng với email đăng nhập.';
  }
  return '';
}

export function escapeLikePattern(str) {
  return String(str ?? '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function isTrustProxyEnabled() {
  return process.env.TRUST_PROXY === '1';
}

export function isAdminSelfResetAllowed() {
  return process.env.ALLOW_ADMIN_SELF_RESET === '1';
}

export function normalizeIp(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'unknown';
  return s.replace(/^::ffff:/i, '');
}

/**
 * Returns client IP. Trusts X-Forwarded-For / CF-Connecting-IP ONLY when TRUST_PROXY=1.
 */
export function getClientIp(req) {
  if (isTrustProxyEnabled()) {
    const cf = req?.headers?.['cf-connecting-ip'];
    if (cf && typeof cf === 'string' && cf.trim()) {
      return normalizeIp(cf.trim());
    }
    const xff = req?.headers?.['x-forwarded-for'];
    if (xff && typeof xff === 'string') {
      const first = xff.split(',')[0]?.trim();
      if (first) return normalizeIp(first);
    }
  }
  return normalizeIp(req?.socket?.remoteAddress || 'unknown');
}

/**
 * True ONLY when the direct TCP socket peer is loopback (never trusts X-Forwarded-For).
 */
export function isDirectLocalhost(req) {
  const addr = String(req?.socket?.remoteAddress || '').trim();
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * True when the request arrived over HTTPS (or behind a trusted proxy with X-Forwarded-Proto=https).
 */
export function isSecureRequest(req) {
  if (req?.secure || req?.socket?.encrypted) return true;
  if (isTrustProxyEnabled()) {
    const proto = String(req?.headers?.['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

/**
 * Masks the last octet (IPv4) or last segment (IPv6) for user-facing session display.
 */
export function maskIp(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip || ip === 'unknown') return 'Không rõ';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.');
    parts[3] = '***';
    return parts.join('.');
  }
  if (ip.includes(':')) {
    const parts = ip.split(':');
    parts[parts.length - 1] = '***';
    return parts.join(':');
  }
  return '***';
}

/**
 * Rejects raw request URL paths containing null bytes, semicolons, control characters,
 * or malformed percent sequences before routing.
 */
export function hasDangerousRawPath(rawPath) {
  const s = String(rawPath || '');
  if (!s) return false;
  if (s.includes('\0') || /%00/i.test(s) || s.includes(';') || /%3b/i.test(s)) {
    return true;
  }
  if (/[\x00-\x1f\x7f]/.test(s)) {
    return true;
  }
  // Check for malformed percent-encoding (e.g. %ZZ or trailing %)
  if (/%(?![0-9a-fA-F]{2})/.test(s)) {
    return true;
  }
  return false;
}

/**
 * Bounded in-memory fixed-window rate limiter with unref'd background GC.
 */
export class RateLimiter {
  constructor({ windowMs, maxHits, maxEntries = 10000 }) {
    this.windowMs = Math.max(1000, Number(windowMs) || 60_000);
    this.maxHits = Math.max(1, Number(maxHits) || 10);
    this.maxEntries = Math.max(100, Number(maxEntries) || 10000);
    this.store = new Map();

    const sweepInterval = Math.max(10_000, Math.min(this.windowMs, 60_000));
    this._timer = setInterval(() => this.sweep(), sweepInterval);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  sweep(now = Date.now()) {
    for (const [k, rec] of this.store) {
      if (rec.resetAt <= now) {
        this.store.delete(k);
      }
    }
  }

  _evictIfNeeded(now) {
    if (this.store.size < this.maxEntries) return;
    this.sweep(now);
    while (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  check(key, now = Date.now()) {
    const k = String(key || '');
    const rec = this.store.get(k);
    if (!rec || rec.resetAt <= now) {
      return { allowed: true, remaining: this.maxHits, retryAfterSec: 0, count: 0 };
    }
    const allowed = rec.count < this.maxHits;
    const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
    return {
      allowed,
      remaining: Math.max(0, this.maxHits - rec.count),
      retryAfterSec,
      count: rec.count,
    };
  }

  hit(key, now = Date.now()) {
    const k = String(key || '');
    let rec = this.store.get(k);
    if (!rec || rec.resetAt <= now) {
      this._evictIfNeeded(now);
      rec = { count: 0, resetAt: now + this.windowMs };
      this.store.set(k, rec);
    }
    rec.count += 1;
    // Move to end for approximate LRU
    this.store.delete(k);
    this.store.set(k, rec);
    const allowed = rec.count <= this.maxHits;
    const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((rec.resetAt - now) / 1000));
    return {
      allowed,
      remaining: Math.max(0, this.maxHits - rec.count),
      retryAfterSec,
      count: rec.count,
    };
  }

  reset(key) {
    this.store.delete(String(key || ''));
  }

  clear() {
    this.store.clear();
  }
}

export const rateLimiters = {
  // I-3: Password reset limits
  resetReqEmail: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 3 }),
  resetReqIp: new RateLimiter({ windowMs: 60 * 60 * 1000, maxHits: 10 }),
  resetSubmitIp: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 10 }),

  // I-4: Login brute-force limits
  loginIp: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 20 }),
  loginUnknownEmail: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 5 }),

  // II-2: Change password & Admin re-auth limits
  changePassUser: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 5 }),
  reauthUser: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 5 }),

  // I-11: Admin notification report spam limit
  notifReportUser: new RateLimiter({ windowMs: 60 * 60 * 1000, maxHits: 30 }),

  // Activation / Giftcode brute-force limits
  redeemCodeUser: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 8 }),
  redeemCodeIp: new RateLimiter({ windowMs: 15 * 60 * 1000, maxHits: 15 }),
};

export function resetAllRateLimiters() {
  for (const lim of Object.values(rateLimiters)) {
    lim.clear();
  }
}

/**
 * Validates that a local asset image_url is strictly under /data/ without traversal.
 */
export function isSafeInternalDataUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return true;
  if (!s.startsWith('/data/')) return false;
  if (s.includes('..') || s.includes('\\') || s.includes('//') || /[\x00-\x1f\x7f]/.test(s)) {
    return false;
  }
  return /^\/data\/[a-zA-Z0-9_./-]+$/.test(s);
}
