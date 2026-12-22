import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import {
  isAdminSelfResetAllowed,
  isSafeInternalDataUrl,
  isValidRegisterEmail,
  normalizeEmail,
  sha256Hex,
  timingSafeEqualStr,
  validateNewPassword,
} from '../http/security.js';
import { logger } from '../logger.js';
import {
  addDaysLocalStr,
  addMinutesLocalStr,
  nowLocalStr,
  strftimeLocal,
} from '../py/time.js';
import {
  ADMIN_REAUTH_WINDOW_MS,
  RESET_MAX_ATTEMPTS,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  insertAuditLogConn,
  parseLocalDateStr,
  toPlain,
  uuidHex,
  writeAuditLog,
} from './audit.js';
import { isSqliteConstraintError, prepareStmt, runTx, withDbConn } from './connection.js';
import {
  equalizeMissingUserTimingAsync,
  equalizeMissingUserTimingSync,
  hashPassword,
  hashPasswordAsync,
  isPlaintextStoredPassword,
  needsPasswordRehash,
  verifyPassword,
  verifyPasswordAsync,
} from './crypto.js';
import {
  buildSessionUserObject,
  getCachedSession,
  invalidateSessionCache,
  setCachedSession,
  touchCachedSessionLastSeen,
} from './session-cache.js';
import {
  canonicalizeEmail,
  computeQuotaSnapshotFromRow,
  getLimitSettingsConn,
  insertWalletTxConn,
  isDisposableEmailDomain,
  SELECT_USER_QUOTA_ROW_SQL,
} from './quota.js';
import { persistAssetUrl } from './storage.js';

export function getAllowRegister() {
  return withDbConn((conn) => {
    const row = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'allow_register'").get();
    return (row ? row.value : '1') === '1';
  });
}

export function setAllowRegister(enabled) {
  withDbConn((conn) => {
    prepareStmt(
      conn,
      "INSERT INTO app_settings (key, value) VALUES ('allow_register', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).run(enabled ? '1' : '0');
  });
}

export function getMaxUsers() {
  return withDbConn((conn) => {
    const row = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'max_users'").get();
    const n = Number.parseInt(row ? row.value : '0', 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
}

export function setMaxUsers(maxUsers, actor = null, meta = {}) {
  const n = Number(maxUsers);
  if (!Number.isInteger(n) || n < 0 || n > 100000) {
    return [false, 'Giới hạn số user phải là số nguyên từ 0 đến 100000.'];
  }
  withDbConn((conn) => {
    runTx(conn, () => {
      prepareStmt(
        conn,
        "INSERT INTO app_settings (key, value) VALUES ('max_users', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).run(String(n));
      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_set_max_users',
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: { max_users: n },
        });
      }
    });
  });
  return [true, ''];
}

export function getAppSettingJson(key, fallback = null) {
  return withDbConn((conn) => {
    const row = prepareStmt(conn, 'SELECT value FROM app_settings WHERE key = ?').get(String(key));
    if (!row || !row.value) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return fallback;
    }
  });
}

export function setAppSettingJson(key, valueObj) {
  withDbConn((conn) => {
    prepareStmt(
      conn,
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
    ).run(String(key), JSON.stringify(valueObj ?? {}));
  });
}

export function countUsers() {
  return withDbConn((conn) => {
    const row = prepareStmt(conn, 'SELECT COUNT(*) AS c FROM users').get();
    return row ? Number(row.c) : 0;
  });
}

/**
 * Single-connection summary for GET /api/auth/me (replaces 4 separate DB calls / 6 queries).
 */
export function getAuthMeSummary(userId = '') {
  return withDbConn((conn) => {
    const limitSettings = getLimitSettingsConn(conn);
    const allowRow = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'allow_register'").get();
    const hasUsersRow = prepareStmt(conn, 'SELECT 1 AS found FROM users LIMIT 1').get();
    let quota = null;
    if (userId) {
      try {
        const uRow = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (uRow) {
          quota = computeQuotaSnapshotFromRow(uRow, limitSettings);
        }
      } catch (err) {
        logger.warn(`Failed to compute quota snapshot in getAuthMeSummary for ${userId}`, err);
      }
    }
    return {
      quota,
      limit_enabled: Boolean(limitSettings.enabled),
      allow_register: (allowRow ? allowRow.value : '1') === '1',
      has_users: Boolean(hasUsersRow),
    };
  });
}

function commitRegisterUserTx(cleanEmail, pwHash, { allowFirstAdmin = true, ip = '', userAgent = '' } = {}) {
  return withDbConn((conn) =>
    runTx(conn, () => {
      const total = Number(prepareStmt(conn, 'SELECT COUNT(*) AS c FROM users').get().c);
      if (total === 0) {
        if (!allowFirstAdmin) {
          return [
            null,
            'Chỉ được tạo tài khoản Admin đầu tiên từ localhost hoặc với ADMIN_SETUP_TOKEN hợp lệ.',
            403,
          ];
        }
      } else {
        const rowAllow = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'allow_register'").get();
        if (rowAllow && rowAllow.value !== '1') {
          return [null, 'Admin đã tạm khoá chức năng đăng ký tài khoản mới.', 400];
        }
        const rowMax = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'max_users'").get();
        const maxU = Number.parseInt(rowMax ? rowMax.value : '0', 10) || 0;
        if (maxU > 0 && total >= maxU) {
          return [null, 'Hệ thống đã đạt giới hạn số lượng tài khoản tối đa.', 403];
        }
      }

      const limitSettings = getLimitSettingsConn(conn);
      const canonEmail = canonicalizeEmail(cleanEmail);

      if (total > 0 && limitSettings.enabled && limitSettings.block_disposable_emails) {
        if (isDisposableEmailDomain(cleanEmail)) {
          return [
            null,
            'Hệ thống không chấp nhận dịch vụ email tạm thời (mail ảo). Vui lòng dùng hộp thư chính thức.',
            400,
          ];
        }
      }

      const exists = prepareStmt(conn, 'SELECT id FROM users WHERE LOWER(email) = ?').get(cleanEmail);
      if (exists) {
        return [null, 'Email này đã tồn tại, vui lòng đăng nhập hoặc dùng email khác.', 409];
      }

      if (total > 0 && limitSettings.enabled && limitSettings.normalize_gmail_aliases) {
        const aliasExists = prepareStmt(
          conn,
          'SELECT id FROM users WHERE canonical_email = ? LIMIT 1'
        ).get(canonEmail);
        if (aliasExists) {
          return [
            null,
            'Hộp thư gốc của email này đã được đăng ký (chống tạo tài khoản phụ qua biến thể dấu chấm / dấu cộng).',
            409,
          ];
        }
      }

      const uid = `usr_${uuidHex().slice(0, 10)}`;
      const role = total === 0 ? 'admin' : 'user';
      const now = nowLocalStr();
      const initTier = role === 'admin' ? 'admin' : 'user';
      const initPosterDaily = role === 'admin' ? -1 : 0;
      const initPosterCredits = role === 'admin' ? 0 : limitSettings.default_new_user_poster_credits;
      const initBalanceVnd = role === 'admin' ? 0 : Math.max(0, Math.trunc(Number(limitSettings.default_new_user_balance_vnd || 0)));
      const initGarenaDaily = role === 'admin' ? -1 : limitSettings.default_new_user_garena_daily;

      try {
        prepareStmt(
          conn,
          `
          INSERT INTO users
          (id, email, canonical_email, password, role, status,
           plan_tier, poster_quota_daily, poster_credits, balance_vnd, garena_quota_daily, plan_expires_at,
           last_login_at, password_changed_at, failed_login_count, locked_until, token_version, created_at)
          VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, '', ?, ?, 0, '', 0, ?)
          `
        ).run(
          uid,
          cleanEmail,
          canonEmail,
          pwHash,
          role,
          initTier,
          initPosterDaily,
          initPosterCredits,
          initBalanceVnd,
          initGarenaDaily,
          now,
          now,
          now
        );
      } catch (err) {
        if (isSqliteConstraintError(err)) {
          return [null, 'Email này đã tồn tại, vui lòng đăng nhập hoặc dùng email khác.', 409];
        }
        throw err;
      }

      if (initBalanceVnd > 0) {
        insertWalletTxConn(conn, {
          userId: uid,
          userEmail: cleanEmail,
          amountVnd: initBalanceVnd,
          balanceAfter: initBalanceVnd,
          type: 'welcome_bonus',
          refCode: 'NEW_USER',
          note: 'Thưởng chào mừng tạo tài khoản mới',
          actorEmail: 'system',
          createdAt: now,
        });
      }

      insertAuditLogConn(conn, {
        actorId: uid,
        actorEmail: cleanEmail,
        action: role === 'admin' ? 'first_admin_register' : 'user_register',
        targetId: uid,
        targetEmail: cleanEmail,
        ip,
        userAgent,
        detail: { role, init_poster_credits: initPosterCredits, init_balance_vnd: initBalanceVnd },
        createdAt: now,
      });

      return [
        {
          id: uid,
          email: cleanEmail,
          role,
          status: 'active',
          created_at: now,
          last_login_at: now,
          password_changed_at: now,
        },
        '',
        200,
      ];
    })
  );
}

function validateRegisterInputs(email, password) {
  const cleanEmail = normalizeEmail(email);
  const rawPw = String(password || '');
  if (!isValidRegisterEmail(cleanEmail)) {
    return {
      ok: false,
      error: 'Email / tên đăng nhập chỉ được chứa chữ thường, số và ký tự . _ % + @ - (3–64 ký tự).',
      statusCode: 400,
    };
  }
  const pwErr = validateNewPassword(rawPw, cleanEmail);
  if (pwErr) {
    return { ok: false, error: pwErr, statusCode: 400 };
  }
  return { ok: true, cleanEmail, rawPw };
}

export function registerUser(email, password, opts = {}) {
  const check = validateRegisterInputs(email, password);
  if (!check.ok) return [null, check.error, check.statusCode];
  const pwHash = hashPassword(check.rawPw);
  return commitRegisterUserTx(check.cleanEmail, pwHash, opts);
}

export async function registerUserAsync(email, password, opts = {}) {
  const check = validateRegisterInputs(email, password);
  if (!check.ok) return [null, check.error, check.statusCode];
  const pwHash = await hashPasswordAsync(check.rawPw);
  return commitRegisterUserTx(check.cleanEmail, pwHash, opts);
}

const SELECT_AUTH_USER_SQL = `
  SELECT id, email, password, role, status, created_at, last_login_at, password_changed_at,
         failed_login_count, locked_until
  FROM users WHERE LOWER(email) = ?
`;

function recordFailedLoginAttempt(row, { ip = '', userAgent = '' } = {}) {
  let lockMinutes = 0;
  let nextFails = 0;
  const nowDate = new Date();
  const nowStr = strftimeLocal(nowDate, '%Y-%m-%d %H:%M:%S');

  withDbConn((conn) =>
    runTx(conn, () => {
      const cur = prepareStmt(conn, 'SELECT failed_login_count FROM users WHERE id = ?').get(row.id);
      nextFails = Number(cur?.failed_login_count || 0) + 1;
      let lockedUntil = '';
      if (nextFails >= 15 && nextFails % 5 === 0) {
        lockMinutes = 60;
        lockedUntil = addMinutesLocalStr(nowDate, lockMinutes);
      } else if (nextFails === 10) {
        lockMinutes = 30;
        lockedUntil = addMinutesLocalStr(nowDate, lockMinutes);
      } else if (nextFails === 5) {
        lockMinutes = 15;
        lockedUntil = addMinutesLocalStr(nowDate, lockMinutes);
      }
      prepareStmt(conn, 'UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?').run(
        nextFails,
        lockedUntil,
        row.id
      );
      if (lockMinutes > 0) {
        insertAuditLogConn(conn, {
          actorId: row.id,
          actorEmail: row.email,
          action: 'login_lockout',
          targetId: row.id,
          targetEmail: row.email,
          ip,
          userAgent,
          detail: { failed_count: nextFails, lock_minutes: lockMinutes },
          createdAt: nowStr,
        });
      }
    })
  );

  if (lockMinutes > 0) {
    const retryAfterSec = lockMinutes * 60;
    return {
      ok: false,
      statusCode: 429,
      reason: 'temp_locked',
      retry_after_sec: retryAfterSec,
      error: `Đăng nhập sai quá nhiều lần. Tài khoản tạm bị khoá ${lockMinutes} phút.`,
    };
  }
  return { ok: false, statusCode: 401, reason: 'bad_password', error: 'Email hoặc mật khẩu không đúng!' };
}

function finalizeSuccessfulLogin(row, newHash, { ip = '', userAgent = '' } = {}) {
  if (row.status === 'locked') {
    writeAuditLog({
      actorId: row.id,
      actorEmail: row.email,
      action: 'login_blocked_locked',
      targetId: row.id,
      targetEmail: row.email,
      ip,
      userAgent,
    });
    return {
      ok: false,
      statusCode: 403,
      reason: 'account_locked',
      error: 'Tài khoản đã bị khoá. Vui lòng liên hệ Admin.',
    };
  }

  const nowStr = nowLocalStr();
  const txCheck = withDbConn((conn) =>
    runTx(conn, () => {
      const fresh = prepareStmt(conn, 'SELECT role, status, locked_until, password_changed_at FROM users WHERE id = ?').get(
        row.id
      );
      if (!fresh) {
        return { ok: false, statusCode: 401, reason: 'not_found', error: 'Email hoặc mật khẩu không đúng!' };
      }
      if (fresh.status === 'locked') {
        insertAuditLogConn(conn, {
          actorId: row.id,
          actorEmail: row.email,
          action: 'login_blocked_locked',
          targetId: row.id,
          targetEmail: row.email,
          ip,
          userAgent,
          createdAt: nowStr,
        });
        return {
          ok: false,
          statusCode: 403,
          reason: 'account_locked',
          error: 'Tài khoản đã bị khoá. Vui lòng liên hệ Admin.',
        };
      }
      if (fresh.locked_until) {
        const lockUntilMs = parseLocalDateStr(fresh.locked_until);
        const nowMs = Date.now();
        if (lockUntilMs > nowMs) {
          const retryAfterSec = Math.max(1, Math.ceil((lockUntilMs - nowMs) / 1000));
          return {
            ok: false,
            statusCode: 429,
            reason: 'temp_locked',
            retry_after_sec: retryAfterSec,
            error: `Tài khoản tạm bị khoá do đăng nhập sai nhiều lần. Vui lòng thử lại sau ${retryAfterSec} giây.`,
          };
        }
      }

      if (newHash) {
        prepareStmt(
          conn,
          "UPDATE users SET password = ?, last_login_at = ?, failed_login_count = 0, locked_until = '' WHERE id = ?"
        ).run(newHash, nowStr, row.id);
      } else {
        prepareStmt(
          conn,
          "UPDATE users SET last_login_at = ?, failed_login_count = 0, locked_until = '' WHERE id = ?"
        ).run(nowStr, row.id);
      }

      return {
        ok: true,
        statusCode: 200,
        user: {
          id: row.id,
          email: row.email,
          role: fresh.role,
          status: fresh.status || 'active',
          created_at: row.created_at,
          last_login_at: nowStr,
          password_changed_at: fresh.password_changed_at || '',
        },
      };
    })
  );
  return txCheck;
}

function checkTempLockout(row, nowMs = Date.now()) {
  if (!row || !row.locked_until) return null;
  const lockUntilMs = parseLocalDateStr(row.locked_until);
  if (lockUntilMs <= nowMs) return null;
  const retryAfterSec = Math.max(1, Math.ceil((lockUntilMs - nowMs) / 1000));
  return {
    ok: false,
    statusCode: 429,
    reason: 'temp_locked',
    retry_after_sec: retryAfterSec,
    error: `Tài khoản tạm bị khoá do đăng nhập sai nhiều lần. Vui lòng thử lại sau ${retryAfterSec} giây.`,
  };
}

export function authenticateUserDetailed(email, password, { ip = '', userAgent = '' } = {}) {
  const cleanEmail = normalizeEmail(email);
  const rawPw = String(password || '');
  if (!cleanEmail || !rawPw) {
    return { ok: false, statusCode: 401, error: 'Email hoặc mật khẩu không đúng!' };
  }

  const row = withDbConn((conn) => prepareStmt(conn, SELECT_AUTH_USER_SQL).get(cleanEmail));
  if (!row) {
    equalizeMissingUserTimingSync(rawPw);
    return { ok: false, statusCode: 401, reason: 'not_found', error: 'Email hoặc mật khẩu không đúng!' };
  }

  const lockErr = checkTempLockout(row);
  if (lockErr) return lockErr;

  if (!verifyPassword(rawPw, row.password)) {
    return recordFailedLoginAttempt(row, { ip, userAgent });
  }

  let newHash = null;
  if (row.status !== 'locked' && needsPasswordRehash(row.password)) {
    if (isPlaintextStoredPassword(row.password)) {
      logger.warn(`[security] Plaintext password detected and rehashed on login for user ${row.id}`);
    }
    newHash = hashPassword(rawPw);
  }

  return finalizeSuccessfulLogin(row, newHash, { ip, userAgent });
}

export async function authenticateUserDetailedAsync(email, password, { ip = '', userAgent = '' } = {}) {
  const cleanEmail = normalizeEmail(email);
  const rawPw = String(password || '');
  if (!cleanEmail || !rawPw) {
    return { ok: false, statusCode: 401, error: 'Email hoặc mật khẩu không đúng!' };
  }

  const row = withDbConn((conn) => prepareStmt(conn, SELECT_AUTH_USER_SQL).get(cleanEmail));
  if (!row) {
    await equalizeMissingUserTimingAsync(rawPw);
    return { ok: false, statusCode: 401, reason: 'not_found', error: 'Email hoặc mật khẩu không đúng!' };
  }

  const lockErr = checkTempLockout(row);
  if (lockErr) return lockErr;

  if (!(await verifyPasswordAsync(rawPw, row.password))) {
    return recordFailedLoginAttempt(row, { ip, userAgent });
  }

  let newHash = null;
  if (row.status !== 'locked' && needsPasswordRehash(row.password)) {
    if (isPlaintextStoredPassword(row.password)) {
      logger.warn(`[security] Plaintext password detected and rehashed on login for user ${row.id}`);
    }
    newHash = await hashPasswordAsync(rawPw);
  }

  return finalizeSuccessfulLogin(row, newHash, { ip, userAgent });
}

export function authenticateUser(email, password) {
  const res = authenticateUserDetailed(email, password);
  return res.ok ? res.user : null;
}

const INSERT_SESSION_SQL = `
  INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at, user_agent, ip, reauth_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`;

export function createSession(userId, optsOrDays = 30) {
  const opts =
    typeof optsOrDays === 'number'
      ? { days: optsOrDays }
      : (optsOrDays && typeof optsOrDays === 'object' ? optsOrDays : {});
  const days = Number(opts.days) || 30;
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256Hex(rawToken);
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const expStr = addDaysLocalStr(now, days);
  const reauthAt = opts.reauthAt || nowStr;
  const ip = String(opts.ip || '').slice(0, 64);
  const userAgent = String(opts.userAgent || '').slice(0, 200);

  withDbConn((conn) => {
    prepareStmt(conn, INSERT_SESSION_SQL).run(
      tokenHash,
      userId,
      nowStr,
      expStr,
      nowStr,
      userAgent,
      ip,
      reauthAt
    );
  });
  return rawToken;
}

const SELECT_SESSION_USER_SQL = `
  SELECT u.id, u.email, u.role, u.status, u.created_at, u.last_login_at, u.password_changed_at,
         s.expires_at, s.last_seen_at, s.created_at AS session_created_at, s.reauth_at
  FROM sessions s
  JOIN users u ON u.id = s.user_id
  WHERE s.token = ?
`;
const DELETE_SESSION_SQL = 'DELETE FROM sessions WHERE token = ?';
const TOUCH_SESSION_SQL = 'UPDATE sessions SET last_seen_at = ? WHERE token = ?';

export function getSessionUser(rawToken) {
  if (!rawToken) return null;
  const tokHash = sha256Hex(rawToken);
  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const nowStr = strftimeLocal(nowDate, '%Y-%m-%d %H:%M:%S');

  const cached = getCachedSession(tokHash, nowMs, nowStr);
  if (cached) {
    if (!cached.lastSeenMs || nowMs - cached.lastSeenMs >= SESSION_TOUCH_INTERVAL_MS) {
      withDbConn((conn) => {
        prepareStmt(conn, TOUCH_SESSION_SQL).run(nowStr, tokHash);
      });
      touchCachedSessionLastSeen(tokHash, nowMs);
    }
    return buildSessionUserObject(cached.user, tokHash, cached.reauthAt);
  }

  return withDbConn((conn) => {
    const row = prepareStmt(conn, SELECT_SESSION_USER_SQL).get(tokHash);
    if (!row) return null;

    if (row.status === 'locked') {
      prepareStmt(conn, DELETE_SESSION_SQL).run(tokHash);
      return null;
    }

    if (row.expires_at < nowStr) {
      prepareStmt(conn, DELETE_SESSION_SQL).run(tokHash);
      return null;
    }

    const lastSeenStr = row.last_seen_at || row.session_created_at || '';
    const lastSeenMs = parseLocalDateStr(lastSeenStr);
    if (lastSeenMs > 0 && nowMs - lastSeenMs > SESSION_IDLE_TIMEOUT_MS) {
      prepareStmt(conn, DELETE_SESSION_SQL).run(tokHash);
      return null;
    }

    let effectiveLastSeenMs = lastSeenMs;
    if (!lastSeenMs || nowMs - lastSeenMs >= SESSION_TOUCH_INTERVAL_MS) {
      prepareStmt(conn, TOUCH_SESSION_SQL).run(nowStr, tokHash);
      effectiveLastSeenMs = nowMs;
    }

    const reauthAt = row.reauth_at || row.session_created_at || '';
    setCachedSession(
      tokHash,
      {
        user: row,
        reauthAt,
        expiresAt: row.expires_at,
        lastSeenMs: effectiveLastSeenMs,
      },
      nowMs
    );
    return buildSessionUserObject(row, tokHash, reauthAt);
  });
}

export function deleteSession(rawToken) {
  if (!rawToken) return;
  const tokHash = sha256Hex(rawToken);
  withDbConn((conn) => {
    prepareStmt(conn, DELETE_SESSION_SQL).run(tokHash);
  });
  invalidateSessionCache();
}

export function isSessionReauthFresh(curUser) {
  const reauthStr = curUser?._session?.reauth_at || '';
  if (!reauthStr) return false;
  const ms = parseLocalDateStr(reauthStr);
  return ms > 0 && Date.now() - ms <= ADMIN_REAUTH_WINDOW_MS;
}

function applySessionReauthRefresh(curUser) {
  const tokHash = curUser._session?.hash || '';
  const nowStr = nowLocalStr();
  if (tokHash) {
    withDbConn((conn) => {
      prepareStmt(conn, 'UPDATE sessions SET reauth_at = ? WHERE token = ?').run(nowStr, tokHash);
    });
    curUser._session.reauth_at = nowStr;
    invalidateSessionCache();
  }
  return true;
}

export function verifyAndRefreshSessionReauth(curUser, password) {
  if (!curUser || !curUser.id || !password) return false;
  const row = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT password FROM users WHERE id = ?').get(curUser.id)
  );
  if (!row || !verifyPassword(String(password), row.password)) {
    return false;
  }
  return applySessionReauthRefresh(curUser);
}

export async function verifyAndRefreshSessionReauthAsync(curUser, password) {
  if (!curUser || !curUser.id || !password) return false;
  const row = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT password FROM users WHERE id = ?').get(curUser.id)
  );
  if (!row || !(await verifyPasswordAsync(String(password), row.password))) {
    return false;
  }
  return applySessionReauthRefresh(curUser);
}

export function listUsers() {
  return withDbConn((conn) =>
    prepareStmt(
      conn,
      'SELECT id, email, role, status, created_at, last_login_at FROM users ORDER BY created_at ASC'
    )
      .all()
      .map(toPlain)
  );
}

export function deleteUser(userId, actor = null, meta = {}) {
  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const row = prepareStmt(conn, 'SELECT id, email, role, status FROM users WHERE id = ?').get(userId);
      if (!row) return [false, 'Không tìm thấy tài khoản.', 404];
      if (actor && row.id === actor.id) {
        return [false, 'Không thể tự xoá tài khoản của chính mình.', 400];
      }
      if (row.role === 'admin' && row.status === 'active') {
        const admins = Number(
          prepareStmt(conn, "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'").get().c
        );
        if (admins <= 1) {
          return [false, 'Không thể xoá tài khoản Admin đang hoạt động cuối cùng.', 400];
        }
      }
      prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(userId);
      prepareStmt(conn, 'DELETE FROM activation_redemptions WHERE user_id = ?').run(userId);
      prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = LOWER(?)').run(row.email);
      prepareStmt(conn, 'DELETE FROM users WHERE id = ?').run(userId);
      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_delete_user',
          targetId: row.id,
          targetEmail: row.email,
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
      }
      return [true, '', 200];
    })
  );
  if (res[0]) invalidateSessionCache();
  return res;
}

function commitChangeUserPasswordTx(target, pwHash, { keepSessionHash = '', actor = null, ip = '', userAgent = '' } = {}) {
  const nowStr = nowLocalStr();
  withDbConn((conn) =>
    runTx(conn, () => {
      prepareStmt(
        conn,
        "UPDATE users SET password = ?, password_changed_at = ?, failed_login_count = 0, locked_until = '', token_version = token_version + 1 WHERE id = ?"
      ).run(pwHash, nowStr, target.id);
      if (keepSessionHash) {
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ? AND token != ?').run(target.id, keepSessionHash);
      } else {
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(target.id);
      }
      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: actor.id === target.id ? 'change_password' : 'admin_reset_password',
          targetId: target.id,
          targetEmail: target.email,
          ip,
          userAgent,
          createdAt: nowStr,
        });
      }
    })
  );
  invalidateSessionCache();
  return [true, '', 200];
}

export function changeUserPassword(userId, newPassword, opts = {}) {
  const target = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT id, email FROM users WHERE id = ?').get(userId)
  );
  if (!target) {
    return [false, 'Không tìm thấy tài khoản.', 404];
  }
  const pwErr = validateNewPassword(String(newPassword || ''), target.email);
  if (pwErr) {
    return [false, pwErr, 400];
  }
  const pwHash = hashPassword(String(newPassword));
  return commitChangeUserPasswordTx(target, pwHash, opts);
}

export async function changeUserPasswordAsync(userId, newPassword, opts = {}) {
  const target = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT id, email FROM users WHERE id = ?').get(userId)
  );
  if (!target) {
    return [false, 'Không tìm thấy tài khoản.', 404];
  }
  const pwErr = validateNewPassword(String(newPassword || ''), target.email);
  if (pwErr) {
    return [false, pwErr, 400];
  }
  const pwHash = await hashPasswordAsync(String(newPassword));
  return commitChangeUserPasswordTx(target, pwHash, opts);
}

export function addAdminNotifications(items, reportedBy = '', { fromUserReport = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  const maxItems = fromUserReport ? Math.min(items.length, 50) : items.length;
  const now = nowLocalStr();
  let inserted = 0;
  withDbConn((conn) =>
    runTx(conn, () => {
      for (let i = 0; i < maxItems; i++) {
        const it = items[i];
        let kind = String(it?.kind || 'missing_skin').trim();
        if (fromUserReport && kind !== 'missing_skin' && kind !== 'missing_effect') {
          kind = 'missing_skin';
        }
        const title = String(it?.title || 'Mục mới chưa có trong kho').trim().slice(0, 120);
        const rawImg = String(it?.image_url || '').trim();
        const safeImg = isSafeInternalDataUrl(rawImg) ? persistAssetUrl(rawImg) : '';
        const detail =
          it && typeof it.detail === 'object' && !Array.isArray(it.detail) && it.detail !== null
            ? it.detail
            : {};
        let detailStr = JSON.stringify(detail);
        if (Buffer.byteLength(detailStr, 'utf8') > 4096) {
          detailStr = '{}';
        }
        if (kind === 'missing_effect' && title) {
          const dup = prepareStmt(
            conn,
            "SELECT id FROM admin_notifications WHERE kind = 'missing_effect' AND LOWER(title) = LOWER(?) AND status = 'pending'"
          ).get(title);
          if (dup) continue;
        }
        const nid = `ntf_${uuidHex().slice(0, 10)}`;
        prepareStmt(
          conn,
          `
          INSERT INTO admin_notifications (id, kind, title, detail_json, image_url, reported_by, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
          `
        ).run(nid, kind, title, detailStr, safeImg, reportedBy || '', now);
        inserted++;
      }
    })
  );
  return inserted;
}

export function listAdminNotifications(onlyPending = true) {
  const rows = withDbConn((conn) => {
    if (onlyPending) {
      return prepareStmt(
        conn,
        "SELECT id, kind, title, detail_json, image_url, reported_by, status, created_at FROM admin_notifications WHERE status = 'pending' ORDER BY created_at DESC LIMIT 200"
      ).all();
    }
    return prepareStmt(
      conn,
      'SELECT id, kind, title, detail_json, image_url, reported_by, status, created_at FROM admin_notifications ORDER BY created_at DESC LIMIT 200'
    ).all();
  });
  return rows.map((r) => {
    const d = toPlain(r);
    const rawDetail = d.detail_json;
    delete d.detail_json;
    try {
      d.detail = JSON.parse(rawDetail || '{}');
    } catch {
      d.detail = {};
    }
    return d;
  });
}

export function deleteAdminNotification(notifId = '', clearAll = false) {
  withDbConn((conn) => {
    if (clearAll) {
      prepareStmt(conn, 'DELETE FROM admin_notifications').run();
    } else if (notifId) {
      prepareStmt(conn, 'DELETE FROM admin_notifications WHERE id = ?').run(notifId);
    }
  });
}

function resetCodePaths() {
  const paths = [];
  if (process.env.SKIP_DESKTOP_RESET_FILE !== '1') {
    const home = os.homedir();
    for (const cand of [path.join(home, 'Desktop'), path.join(home, 'OneDrive', 'Desktop')]) {
      try {
        if (fs.statSync(cand).isDirectory()) {
          paths.push(path.join(cand, 'RESET_CODE.txt'));
        }
      } catch {
        // ignore missing dir
      }
    }
  }
  paths.push(path.join(DATA_DIR, 'RESET_CODE.txt'));
  return paths;
}

function removeResetCodeFiles() {
  for (const rp of resetCodePaths()) {
    try {
      fs.rmSync(rp, { force: true });
    } catch {
      // ignore
    }
  }
}

export function notifyAdminPasswordResetFallback({ email, code, expiresAt = '', reason = '' } = {}) {
  const cleanEmail = normalizeEmail(email);
  const safeCode = String(code || '').trim();
  if (!cleanEmail || !safeCode) return;
  const expStr = expiresAt || addMinutesLocalStr(new Date(), 15);
  const expTimeOnly = expStr.slice(11);
  const content =
    `Email: ${cleanEmail}\n` +
    `Ma khoi phuc (hieu luc 15 phut): ${safeCode}\n` +
    `Het han luc: ${expStr}\n` +
    (reason ? `Ly do du phong: ${reason}\n` : '');
  for (const rp of resetCodePaths()) {
    try {
      fs.writeFileSync(rp, content, 'utf8');
    } catch {
      // ignore write errors
    }
  }
  try {
    addAdminNotifications(
      [
        {
          kind: 'password_reset',
          title: `Yêu cầu đặt lại mật khẩu: ${cleanEmail}`,
          image_url: '',
          detail: {
            email: cleanEmail,
            code: safeCode,
            expires_at: expTimeOnly,
            ...(reason ? { fallback_reason: reason } : {}),
          },
        },
      ],
      cleanEmail
    );
  } catch {
    // ignore notification errors
  }
}

export function createPasswordResetCode(email, { ip = '', userAgent = '', deliverToAdmin = true } = {}) {
  const cleanEmail = normalizeEmail(email);
  if (cleanEmail.length < 3) {
    return [null, 'Vui lòng nhập email cần khôi phục.', 'invalid', { deliveryEmail: '', accountEmail: '' }];
  }
  const now = new Date();
  const expStr = addMinutesLocalStr(now, 15);
  const expTimeOnly = expStr.slice(11);
  let code = null;
  let status = 'ok';
  let accountEmail = cleanEmail;
  let deliveryEmail = '';

  withDbConn((conn) =>
    runTx(conn, () => {
      const row = prepareStmt(
        conn,
        "SELECT id, email, COALESCE(recovery_email, '') AS recovery_email, role, status FROM users WHERE LOWER(email) = ? OR (recovery_email <> '' AND LOWER(recovery_email) = ?) LIMIT 1"
      ).get(cleanEmail, cleanEmail);
      if (!row) {
        status = 'not_found';
        return;
      }
      accountEmail = normalizeEmail(row.email);
      deliveryEmail = row.email.includes('@')
        ? row.email
        : row.recovery_email && row.recovery_email.includes('@')
        ? row.recovery_email
        : '';
      if (row.status === 'locked') {
        status = 'locked';
        return;
      }
      if (row.role === 'admin' && !isAdminSelfResetAllowed()) {
        status = 'admin_blocked';
        insertAuditLogConn(conn, {
          actorId: '',
          actorEmail: cleanEmail,
          action: 'password_reset_blocked_admin',
          targetId: row.id,
          targetEmail: row.email,
          ip,
          userAgent,
          detail: { reason: 'ALLOW_ADMIN_SELF_RESET=0' },
        });
        return;
      }

      code = String(crypto.randomInt(100000, 1000000));
      const codeHash = sha256Hex(code);
      prepareStmt(
        conn,
        `
        INSERT INTO password_resets (email, code, code_hash, attempts, expires_at)
        VALUES (?, '', ?, 0, ?)
        ON CONFLICT(email) DO UPDATE SET code='', code_hash=excluded.code_hash, attempts=0, expires_at=excluded.expires_at
        `
      ).run(accountEmail, codeHash, expStr);

      insertAuditLogConn(conn, {
        actorId: '',
        actorEmail: cleanEmail,
        action: 'password_reset_requested',
        targetId: row.id,
        targetEmail: row.email,
        ip,
        userAgent,
      });
    })
  );

  if (!code) {
    return [null, '', status, { deliveryEmail: '', accountEmail: '' }];
  }

  if (deliverToAdmin !== false) {
    notifyAdminPasswordResetFallback({ email: accountEmail, code, expiresAt: expStr });
  }

  return [code, '', 'ok', { deliveryEmail, accountEmail }];
}

export function updateUserRecoveryEmail(userId, rawEmail, { ip = '', userAgent = '' } = {}) {
  const clean = normalizeEmail(rawEmail);
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) || clean.length > 100) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Vui lòng nhập địa chỉ email hợp lệ (ví dụ: tenban@gmail.com).',
    };
  }

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const user = prepareStmt(conn, 'SELECT id, email, recovery_email FROM users WHERE id = ?').get(userId);
      if (!user) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }

      const dup = prepareStmt(
        conn,
        "SELECT id FROM users WHERE id <> ? AND (LOWER(email) = ? OR (recovery_email <> '' AND LOWER(recovery_email) = ?)) LIMIT 1"
      ).get(userId, clean, clean);
      if (dup) {
        return {
          ok: false,
          statusCode: 409,
          error: 'Email này đã được gắn với một tài khoản khác.',
        };
      }

      prepareStmt(conn, 'UPDATE users SET recovery_email = ? WHERE id = ?').run(clean, userId);

      insertAuditLogConn(conn, {
        actorId: userId,
        actorEmail: user.email,
        action: 'update_recovery_email',
        targetId: userId,
        targetEmail: user.email,
        ip,
        userAgent,
        detail: { recovery_email: clean },
      });

      return { ok: true, recovery_email: clean };
    })
  );

  if (res && res.ok) invalidateSessionCache();
  return res;
}

function verifyAndConsumeResetCodeTx(cleanEmail, codeHash, nowStr, { ip = '', userAgent = '' } = {}) {
  let shouldRemoveFile = false;
  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const uMatch = prepareStmt(
        conn,
        "SELECT email FROM users WHERE LOWER(email) = ? OR (recovery_email <> '' AND LOWER(recovery_email) = ?) LIMIT 1"
      ).get(cleanEmail, cleanEmail);
      const resetKey = uMatch ? normalizeEmail(uMatch.email) : cleanEmail;

      const row = prepareStmt(
        conn,
        'SELECT code_hash, attempts, expires_at FROM password_resets WHERE LOWER(email) = ?'
      ).get(resetKey);
      if (!row || !row.code_hash) {
        return { ok: false, error: 'Mã khôi phục không đúng hoặc đã hết hạn!' };
      }
      if (row.expires_at < nowStr) {
        prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = ?').run(resetKey);
        shouldRemoveFile = true;
        return { ok: false, error: "Mã khôi phục đã hết hạn (quá 15 phút), vui lòng bấm 'Lấy mã' lại." };
      }

      if (!timingSafeEqualStr(row.code_hash, codeHash)) {
        const nextAttempts = Number(row.attempts || 0) + 1;
        if (nextAttempts >= RESET_MAX_ATTEMPTS) {
          prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = ?').run(resetKey);
          shouldRemoveFile = true;
          insertAuditLogConn(conn, {
            actorId: '',
            actorEmail: resetKey,
            action: 'password_reset_code_invalidated',
            targetEmail: resetKey,
            ip,
            userAgent,
            detail: { attempts: nextAttempts },
            createdAt: nowStr,
          });
          return {
            ok: false,
            error: 'Bạn đã nhập sai mã quá 5 lần. Mã khôi phục đã bị huỷ, vui lòng xin mã mới.',
          };
        }
        prepareStmt(conn, 'UPDATE password_resets SET attempts = ? WHERE LOWER(email) = ?').run(
          nextAttempts,
          resetKey
        );
        return { ok: false, error: 'Mã khôi phục không đúng! Vui lòng kiểm tra lại mã 6 số.' };
      }

      const u = prepareStmt(conn, 'SELECT id, email, role, status, created_at FROM users WHERE LOWER(email) = ?').get(
        resetKey
      );
      if (!u) return { ok: false, error: 'Không tìm thấy tài khoản.' };
      if (u.status === 'locked') {
        prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = ?').run(resetKey);
        shouldRemoveFile = true;
        return { ok: false, error: 'Tài khoản đã bị khoá. Vui lòng liên hệ Admin.' };
      }
      if (u.role === 'admin' && !isAdminSelfResetAllowed()) {
        prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = ?').run(resetKey);
        shouldRemoveFile = true;
        return { ok: false, error: 'Không thể đặt lại mật khẩu Admin qua luồng công khai.' };
      }

      // Atomically consume reset token before async PBKDF2 hashing so it cannot be replayed
      prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = ?').run(resetKey);
      shouldRemoveFile = true;
      return { ok: true, user: u };
    })
  );
  if (shouldRemoveFile) removeResetCodeFiles();
  return res;
}

function finalizePasswordResetTx(u, pwHash, nowStr, { ip = '', userAgent = '' } = {}) {
  withDbConn((conn) =>
    runTx(conn, () => {
      prepareStmt(
        conn,
        "UPDATE users SET password = ?, password_changed_at = ?, last_login_at = ?, failed_login_count = 0, locked_until = '', token_version = token_version + 1 WHERE id = ?"
      ).run(pwHash, nowStr, nowStr, u.id);
      prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(u.id);
      insertAuditLogConn(conn, {
        actorId: u.id,
        actorEmail: u.email,
        action: 'password_reset_success',
        targetId: u.id,
        targetEmail: u.email,
        ip,
        userAgent,
        createdAt: nowStr,
      });
    })
  );
  invalidateSessionCache();
  return [
    {
      id: u.id,
      email: u.email,
      role: u.role,
      status: u.status || 'active',
      created_at: u.created_at,
      last_login_at: nowStr,
      password_changed_at: nowStr,
    },
    '',
  ];
}

function validateResetInputs(email, code, newPassword) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = String(code || '').replace(/\s+/g, '');
  const rawPw = String(newPassword || '');
  const pwErr = validateNewPassword(rawPw, cleanEmail);
  if (pwErr) return { ok: false, error: pwErr };
  if (!/^\d{6}$/.test(cleanCode)) {
    return { ok: false, error: 'Mã khôi phục không đúng! Vui lòng kiểm tra lại mã 6 số.' };
  }
  return { ok: true, cleanEmail, cleanCode, rawPw };
}

export function resetPasswordWithCode(email, code, newPassword, opts = {}) {
  const check = validateResetInputs(email, code, newPassword);
  if (!check.ok) return [null, check.error];

  const nowStr = nowLocalStr();
  const codeHash = sha256Hex(check.cleanCode);
  const consumed = verifyAndConsumeResetCodeTx(check.cleanEmail, codeHash, nowStr, opts);
  if (!consumed.ok) return [null, consumed.error];

  const pwHash = hashPassword(check.rawPw);
  return finalizePasswordResetTx(consumed.user, pwHash, nowStr, opts);
}

export async function resetPasswordWithCodeAsync(email, code, newPassword, opts = {}) {
  const check = validateResetInputs(email, code, newPassword);
  if (!check.ok) return [null, check.error];

  const nowStr = nowLocalStr();
  const codeHash = sha256Hex(check.cleanCode);
  const consumed = verifyAndConsumeResetCodeTx(check.cleanEmail, codeHash, nowStr, opts);
  if (!consumed.ok) return [null, consumed.error];

  const pwHash = await hashPasswordAsync(check.rawPw);
  return finalizePasswordResetTx(consumed.user, pwHash, nowStr, opts);
}

export async function authenticateOrRegisterGoogleUserAsync(
  { googleSub, email, emailVerified },
  { ip = '', userAgent = '' } = {}
) {
  const sub = String(googleSub || '').trim();
  const cleanEmail = normalizeEmail(email);

  if (!sub || sub.length > 128) {
    return {
      ok: false,
      statusCode: 400,
      code: 'google_invalid',
      error: 'Thông tin định danh Google không hợp lệ.',
    };
  }

  if (
    !emailVerified ||
    !cleanEmail ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)
  ) {
    return {
      ok: false,
      statusCode: 400,
      code: 'google_unverified_email',
      error: 'Tài khoản Google chưa xác minh địa chỉ email.',
    };
  }

  const randomPwHash = await hashPasswordAsync(crypto.randomBytes(32).toString('hex'));

  const res = await withDbConn((conn) =>
    runTx(conn, () => {
      const nowStr = nowLocalStr();
      const limitSettings = getLimitSettingsConn(conn);
      const canonEmail = canonicalizeEmail(cleanEmail);

      let existing = prepareStmt(conn, 'SELECT * FROM users WHERE google_sub = ? LIMIT 1').get(sub);
      if (!existing) {
        existing = prepareStmt(conn, 'SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1').get(cleanEmail);
      }
      if (!existing) {
        existing = prepareStmt(
          conn,
          "SELECT * FROM users WHERE recovery_email <> '' AND LOWER(recovery_email) = ? LIMIT 1"
        ).get(cleanEmail);
      }
      if (!existing && limitSettings.enabled && limitSettings.normalize_gmail_aliases) {
        existing = prepareStmt(conn, 'SELECT * FROM users WHERE canonical_email = ? LIMIT 1').get(canonEmail);
      }

      if (existing) {
        if (existing.role === 'admin') {
          insertAuditLogConn(conn, {
            actorId: existing.id,
            actorEmail: existing.email,
            action: 'google_login_blocked_admin',
            targetId: existing.id,
            targetEmail: existing.email,
            ip,
            userAgent,
            detail: { google_email: cleanEmail },
          });
          return {
            ok: false,
            statusCode: 403,
            code: 'admin_google_blocked',
            error:
              'Tài khoản Quản trị viên (Admin) không được phép đăng nhập bằng Google. Vui lòng đăng nhập bằng mật khẩu.',
          };
        }

        if (existing.status === 'locked') {
          return {
            ok: false,
            statusCode: 403,
            code: 'account_locked',
            error: 'Tài khoản của bạn đã bị khoá. Vui lòng liên hệ Admin.',
          };
        }

        if (existing.google_sub && existing.google_sub !== sub) {
          return {
            ok: false,
            statusCode: 409,
            code: 'google_already_linked',
            error: 'Email này đã được liên kết với một tài khoản Google khác.',
          };
        }

        const linkedNow = !existing.google_sub;
        prepareStmt(
          conn,
          "UPDATE users SET google_sub = ?, last_login_at = ?, failed_login_count = 0, locked_until = '' WHERE id = ?"
        ).run(sub, nowStr, existing.id);

        insertAuditLogConn(conn, {
          actorId: existing.id,
          actorEmail: existing.email,
          action: 'login_google_success',
          targetId: existing.id,
          targetEmail: existing.email,
          ip,
          userAgent,
          detail: { linked_existing: linkedNow, google_email: cleanEmail },
        });

        return {
          ok: true,
          isNew: false,
          user: {
            id: existing.id,
            email: existing.email,
            role: existing.role,
            status: existing.status || 'active',
            created_at: existing.created_at,
            last_login_at: nowStr,
            password_changed_at: existing.password_changed_at || '',
          },
        };
      }

      const total = Number(prepareStmt(conn, 'SELECT COUNT(*) AS c FROM users').get().c);
      if (total === 0) {
        return {
          ok: false,
          statusCode: 403,
          code: 'first_admin_required',
          error:
            'Hệ thống chưa có tài khoản Admin đầu tiên. Vui lòng tạo tài khoản Admin bằng mật khẩu trước.',
        };
      }

      const rowAllow = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'allow_register'").get();
      if (rowAllow && rowAllow.value !== '1') {
        return {
          ok: false,
          statusCode: 403,
          code: 'register_disabled',
          error: 'Admin đã tạm khoá chức năng đăng ký tài khoản mới.',
        };
      }

      const rowMax = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'max_users'").get();
      const maxU = rowMax ? parseInt(rowMax.value, 10) || 0 : 0;
      if (maxU > 0 && total >= maxU) {
        return {
          ok: false,
          statusCode: 403,
          code: 'max_users_reached',
          error: 'Hệ thống đã đạt giới hạn số lượng tài khoản tối đa.',
        };
      }

      if (
        limitSettings.enabled &&
        limitSettings.block_disposable_emails &&
        isDisposableEmailDomain(cleanEmail)
      ) {
        return {
          ok: false,
          statusCode: 400,
          code: 'disposable_email',
          error: 'Hệ thống không chấp nhận email tạm thời.',
        };
      }

      const uid = 'usr_' + uuidHex().slice(0, 10);
      const initPosterCredits = limitSettings.default_new_user_poster_credits;
      const initGarenaDaily = limitSettings.default_new_user_garena_daily;
      const initBalanceVnd = Math.max(0, Math.trunc(Number(limitSettings.default_new_user_balance_vnd || 0)));

      prepareStmt(
        conn,
        "INSERT INTO users (id, email, canonical_email, recovery_email, google_sub, password, role, status, plan_tier, poster_quota_daily, poster_credits, garena_quota_daily, plan_expires_at, last_login_at, password_changed_at, failed_login_count, locked_until, token_version, balance_vnd, created_at) VALUES (?, ?, ?, '', ?, ?, 'user', 'active', 'user', 0, ?, ?, '', ?, ?, 0, '', 0, ?, ?)"
      ).run(
        uid,
        cleanEmail,
        canonEmail,
        sub,
        randomPwHash,
        initPosterCredits,
        initGarenaDaily,
        nowStr,
        nowStr,
        initBalanceVnd,
        nowStr
      );

      if (initBalanceVnd > 0) {
        insertWalletTxConn(conn, {
          userId: uid,
          userEmail: cleanEmail,
          amountVnd: initBalanceVnd,
          balanceAfter: initBalanceVnd,
          type: 'welcome_bonus',
          refCode: 'NEW_USER',
          note: 'Thưởng chào mừng tạo tài khoản mới (Google)',
          actorEmail: 'system',
          createdAt: nowStr,
        });
      }

      insertAuditLogConn(conn, {
        actorId: uid,
        actorEmail: cleanEmail,
        action: 'register_google_success',
        targetId: uid,
        targetEmail: cleanEmail,
        ip,
        userAgent,
        detail: { init_poster_credits: initPosterCredits, init_balance_vnd: initBalanceVnd },
        createdAt: nowStr,
      });

      return {
        ok: true,
        isNew: true,
        user: {
          id: uid,
          email: cleanEmail,
          role: 'user',
          status: 'active',
          created_at: nowStr,
          last_login_at: nowStr,
          password_changed_at: nowStr,
        },
      };
    })
  );

  if (res && res.ok) {
    invalidateSessionCache();
  }
  return res;
}
