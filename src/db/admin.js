import crypto from 'node:crypto';
import {
  escapeLikePattern,
  isValidRegisterEmail,
  isValidUserId,
  maskIp,
  normalizeEmail,
  sha256Hex,
  validateNewPassword,
} from '../http/security.js';
import { addDaysLocalStr, nowLocalStr, strftimeLocal } from '../py/time.js';
import {
  SESSION_IDLE_TIMEOUT_MS,
  insertAuditLogConn,
  uuidHex,
  writeAuditLog,
} from './audit.js';
import { prepareStmt, runTx, withDbConn } from './connection.js';
import {
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  verifyPasswordAsync,
} from './crypto.js';
import {
  canonicalizeEmail,
  computeQuotaSnapshotFromRow,
  getLimitSettingsConn,
} from './quota.js';
import { invalidateSessionCache } from './session-cache.js';
import { changeUserPassword, changeUserPasswordAsync } from './users.js';

function getIdleCutoffStr(now = new Date()) {
  return strftimeLocal(new Date(now.getTime() - SESSION_IDLE_TIMEOUT_MS), '%Y-%m-%d %H:%M:%S');
}

function getOnlineCutoffStr(now = new Date()) {
  return strftimeLocal(new Date(now.getTime() - 15 * 60 * 1000), '%Y-%m-%d %H:%M:%S');
}

const GET_ACCOUNT_ME_USER_SQL = `
  SELECT id, email, role, status, created_at, last_login_at, password_changed_at,
         poster_quota_daily, poster_credits, garena_quota_daily,
         plan_expires_at, usage_date, posters_used_today,
         garena_used_today, balance_vnd,
         discount_code, discount_type, discount_value,
         discount_mode, discount_uses_left, discount_expires_at,
         COALESCE(recovery_email, '') AS recovery_email
  FROM users WHERE id = ?
`;
const GET_ACCOUNT_ME_POSTER_SQL = 'SELECT COUNT(*) AS c FROM accounts WHERE owner_user_id = ?';
const GET_ACCOUNT_ME_SESS_SQL = `
  SELECT COUNT(*) AS c FROM sessions
  WHERE user_id = ? AND expires_at >= ?
    AND COALESCE(NULLIF(last_seen_at, ''), created_at) >= ?
`;

export function getAccountMe(userId) {
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const idleCutoff = getIdleCutoffStr(now);
  return withDbConn((conn) => {
    const u = prepareStmt(conn, GET_ACCOUNT_ME_USER_SQL).get(userId);
    if (!u) return null;
    const posterRow = prepareStmt(conn, GET_ACCOUNT_ME_POSTER_SQL).get(userId);
    const sessRow = prepareStmt(conn, GET_ACCOUNT_ME_SESS_SQL).get(userId, nowStr, idleCutoff);
    const limitSettings = getLimitSettingsConn(conn);
    return {
      id: u.id,
      email: u.email,
      recovery_email: u.recovery_email || '',
      role: u.role,
      status: u.status || 'active',
      created_at: u.created_at,
      last_login_at: u.last_login_at || '',
      password_changed_at: u.password_changed_at || '',
      poster_count: Number(posterRow?.c || 0),
      active_sessions: Number(sessRow?.c || 0),
      quota: computeQuotaSnapshotFromRow(u, limitSettings, now),
    };
  });
}

const LIST_USER_SESSIONS_SQL = `
  SELECT token, created_at, expires_at, last_seen_at, user_agent, ip
  FROM sessions
  WHERE user_id = ? AND expires_at >= ?
    AND COALESCE(NULLIF(last_seen_at, ''), created_at) >= ?
  ORDER BY COALESCE(NULLIF(last_seen_at, ''), created_at) DESC
`;

export function listUserSessions(userId, currentSessionHash = '') {
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const idleCutoff = getIdleCutoffStr(now);
  return withDbConn((conn) => {
    const rows = prepareStmt(conn, LIST_USER_SESSIONS_SQL).all(userId, nowStr, idleCutoff);
    return rows.map((r) => ({
      sid: String(r.token || '').slice(0, 8),
      user_agent: String(r.user_agent || ''),
      ip: maskIp(r.ip || ''),
      created_at: r.created_at || '',
      last_seen_at: r.last_seen_at || r.created_at || '',
      expires_at: r.expires_at || '',
      is_current: Boolean(currentSessionHash && r.token === currentSessionHash),
    }));
  });
}

export function logoutOtherSessions(userId, currentSessionHash, { actorEmail = '', ip = '', userAgent = '' } = {}) {
  const revoked = withDbConn((conn) =>
    runTx(conn, () => {
      const info = prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ? AND token != ?').run(
        userId,
        currentSessionHash || ''
      );
      const cnt = Number(info?.changes || 0);
      insertAuditLogConn(conn, {
        actorId: userId,
        actorEmail,
        action: 'logout_other_sessions',
        targetId: userId,
        targetEmail: actorEmail,
        ip,
        userAgent,
        detail: { revoked: cnt },
      });
      return cnt;
    })
  );
  invalidateSessionCache();
  return revoked;
}

function commitChangeSelfPasswordTx(
  row,
  newHash,
  { logoutOthers = true, currentSessionHash = '', ip = '', userAgent = '' } = {}
) {
  const rawNewToken = crypto.randomBytes(32).toString('base64url');
  const newTokenHash = sha256Hex(rawNewToken);
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const expStr = addDaysLocalStr(now, 30);

  withDbConn((conn) =>
    runTx(conn, () => {
      prepareStmt(
        conn,
        "UPDATE users SET password = ?, password_changed_at = ?, failed_login_count = 0, locked_until = '', token_version = token_version + 1 WHERE id = ?"
      ).run(newHash, nowStr, row.id);

      if (logoutOthers) {
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(row.id);
      } else if (currentSessionHash) {
        prepareStmt(conn, 'DELETE FROM sessions WHERE token = ?').run(currentSessionHash);
      }

      prepareStmt(
        conn,
        `
        INSERT INTO sessions (token, user_id, created_at, expires_at, last_seen_at, user_agent, ip, reauth_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `
      ).run(
        newTokenHash,
        row.id,
        nowStr,
        expStr,
        nowStr,
        String(userAgent || '').slice(0, 200),
        String(ip || '').slice(0, 64),
        nowStr
      );

      insertAuditLogConn(conn, {
        actorId: row.id,
        actorEmail: row.email,
        action: 'change_password',
        targetId: row.id,
        targetEmail: row.email,
        ip,
        userAgent,
        detail: { logout_others: Boolean(logoutOthers) },
        createdAt: nowStr,
      });
    })
  );

  invalidateSessionCache();
  return {
    ok: true,
    statusCode: 200,
    newToken: rawNewToken,
    password_changed_at: nowStr,
  };
}

function recordFailedSelfPasswordChange(row, opts = {}) {
  writeAuditLog({
    actorId: row.id,
    actorEmail: row.email,
    action: 'change_password_failed',
    targetId: row.id,
    targetEmail: row.email,
    ip: opts.ip || '',
    userAgent: opts.userAgent || '',
  });
  return { ok: false, statusCode: 400, reason: 'wrong_current', error: 'Mật khẩu hiện tại không đúng.' };
}

function validateSelfNewPassword(row, currentPassword, newPassword) {
  if (String(newPassword || '') === String(currentPassword || '')) {
    return { ok: false, statusCode: 400, error: 'Mật khẩu mới phải khác mật khẩu hiện tại.' };
  }
  const pwErr = validateNewPassword(String(newPassword || ''), row.email);
  if (pwErr) {
    return { ok: false, statusCode: 400, error: pwErr };
  }
  return null;
}

export function changeSelfPassword(userId, currentPassword, newPassword, opts = {}) {
  const row = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT id, email, password, status FROM users WHERE id = ?').get(userId)
  );
  if (!row) {
    return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
  }
  if (!verifyPassword(String(currentPassword || ''), row.password)) {
    return recordFailedSelfPasswordChange(row, opts);
  }
  const invalid = validateSelfNewPassword(row, currentPassword, newPassword);
  if (invalid) return invalid;
  const newHash = hashPassword(String(newPassword));
  return commitChangeSelfPasswordTx(row, newHash, opts);
}

export async function changeSelfPasswordAsync(userId, currentPassword, newPassword, opts = {}) {
  const row = withDbConn((conn) =>
    prepareStmt(conn, 'SELECT id, email, password, status FROM users WHERE id = ?').get(userId)
  );
  if (!row) {
    return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
  }
  if (!(await verifyPasswordAsync(String(currentPassword || ''), row.password))) {
    return recordFailedSelfPasswordChange(row, opts);
  }
  const invalid = validateSelfNewPassword(row, currentPassword, newPassword);
  if (invalid) return invalid;
  const newHash = await hashPasswordAsync(String(newPassword));
  return commitChangeSelfPasswordTx(row, newHash, opts);
}

export function getAdminDashboardStats() {
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const todayDate = strftimeLocal(now, '%Y-%m-%d');
  const onlineCutoff = getOnlineCutoffStr(now);

  const dayList = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    dayList.push(strftimeLocal(d, '%Y-%m-%d'));
  }
  const start30Str = `${dayList[0]} 00:00:00`;
  const start7Date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const start7Str = `${strftimeLocal(start7Date, '%Y-%m-%d')} 00:00:00`;
  const start14Date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13);
  const start14Str = `${strftimeLocal(start14Date, '%Y-%m-%d')} 00:00:00`;

  return withDbConn((conn) => {
    // Single consolidated scan over users (replaces separate uTotals + quotaTotals scans)
    const uTotals = prepareStmt(
      conn,
      `
      SELECT
        COUNT(*) AS total_users,
        SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS admin_count,
        SUM(CASE WHEN role != 'admin' THEN 1 ELSE 0 END) AS member_count,
        SUM(CASE WHEN status = 'locked' THEN 1 ELSE 0 END) AS locked_users,
        SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new_7d,
        SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS prev_7d,
        SUM(CASE
          WHEN role != 'admin'
           AND (
             ((plan_expires_at IS NULL OR plan_expires_at = '' OR plan_expires_at >= ?)
              AND (COALESCE(poster_quota_daily, 0) != 0 OR COALESCE(garena_quota_daily, 0) != 0))
             OR COALESCE(poster_credits, 0) > 0
             OR COALESCE(balance_vnd, 0) > 0
           )
          THEN 1 ELSE 0 END) AS activated_users,
        COALESCE(SUM(CASE WHEN role != 'admin' THEN COALESCE(balance_vnd, 0) ELSE 0 END), 0) AS total_balance_vnd
      FROM users
      `
    ).get(start7Str, start14Str, start7Str, nowStr);

    const activeRow = prepareStmt(
      conn,
      `
      SELECT COUNT(DISTINCT s.user_id) AS c
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE u.status = 'active'
        AND s.expires_at >= ?
        AND COALESCE(NULLIF(s.last_seen_at, ''), s.created_at) >= ?
      `
    ).get(nowStr, onlineCutoff);

    const posterTotals = prepareStmt(
      conn,
      `
      SELECT
        COUNT(*) AS total_posters,
        SUM(CASE WHEN substr(created_at, 1, 10) = ? THEN 1 ELSE 0 END) AS posters_today
      FROM accounts
      `
    ).get(todayDate);

    const signupRows = prepareStmt(
      conn,
      `
      SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c
      FROM users
      WHERE created_at >= ?
      GROUP BY substr(created_at, 1, 10)
      `
    ).all(start30Str);
    const signupMap = new Map(signupRows.map((r) => [r.d, Number(r.c)]));

    const posterRows = prepareStmt(
      conn,
      `
      SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c
      FROM accounts
      WHERE created_at >= ?
      GROUP BY substr(created_at, 1, 10)
      `
    ).all(start30Str);
    const posterMap = new Map(posterRows.map((r) => [r.d, Number(r.c)]));

    const allowRow = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'allow_register'").get();
    const maxRow = prepareStmt(conn, "SELECT value FROM app_settings WHERE key = 'max_users'").get();
    const limitSettings = getLimitSettingsConn(conn);

    const codeRow = prepareStmt(
      conn,
      `
      SELECT COUNT(*) AS c
      FROM activation_codes
      WHERE (expires_at IS NULL OR expires_at = '' OR expires_at >= ?)
        AND (max_uses <= 0 OR used_count < max_uses)
      `
    ).get(nowStr);

    const new7 = Number(uTotals?.new_7d || 0);
    const prev7 = Number(uTotals?.prev_7d || 0);
    let pctChange = 0;
    if (prev7 === 0) {
      pctChange = new7 > 0 ? 100 : 0;
    } else {
      pctChange = Math.round(((new7 - prev7) / prev7) * 100);
    }

    const memberCount = Number(uTotals?.member_count || 0);
    const activatedUsers = Number(uTotals?.activated_users || 0);

    return {
      total_users: Number(uTotals?.total_users || 0),
      admin_count: Number(uTotals?.admin_count || 0),
      member_count: memberCount,
      new_users_7d: new7,
      prev_users_7d: prev7,
      new_users_7d_pct: pctChange,
      active_users_15m: Number(activeRow?.c || 0),
      locked_users: Number(uTotals?.locked_users || 0),
      total_posters: Number(posterTotals?.total_posters || 0),
      posters_today: Number(posterTotals?.posters_today || 0),
      allow_register: (allowRow ? allowRow.value : '1') === '1',
      max_users: Number.parseInt(maxRow ? maxRow.value : '0', 10) || 0,
      limit_enabled: Boolean(limitSettings.enabled),
      activated_users: activatedUsers,
      unactivated_users: Math.max(0, memberCount - activatedUsers),
      total_balance_vnd: Number(uTotals?.total_balance_vnd || 0),
      active_codes: Number(codeRow?.c || 0),
      daily_signups: dayList.map((date) => ({ date, count: signupMap.get(date) || 0 })),
      daily_posters: dayList.map((date) => ({ date, count: posterMap.get(date) || 0 })),
    };
  });
}

const ADMIN_USER_SORT_SQL = {
  created_desc: 'u.created_at DESC, u.id DESC',
  created_asc: 'u.created_at ASC, u.id ASC',
  last_login_desc: "COALESCE(NULLIF(u.last_login_at, ''), '') DESC, u.created_at DESC",
  email_asc: 'LOWER(u.email) ASC',
  posters_desc: 'poster_count DESC, u.created_at DESC',
  balance_desc: 'COALESCE(u.balance_vnd, 0) DESC, u.created_at DESC',
};

export function listAdminUsers({ q = '', role = '', status = '', tier = '', sort = 'created_desc', page = 1, limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 20));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const offset = (safePage - 1) * safeLimit;
  const orderSql = ADMIN_USER_SORT_SQL[sort] || ADMIN_USER_SORT_SQL.created_desc;

  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const idleCutoff = getIdleCutoffStr(now);
  const onlineCutoff = getOnlineCutoffStr(now);

  const whereParts = [];
  const params = [];

  const cleanQ = String(q || '').trim().toLowerCase();
  if (cleanQ) {
    whereParts.push("LOWER(u.email) LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLikePattern(cleanQ)}%`);
  }
  if (role === 'admin' || role === 'user') {
    whereParts.push('u.role = ?');
    params.push(role);
  }
  if (status === 'active' || status === 'locked') {
    whereParts.push('u.status = ?');
    params.push(status);
  }
  if (tier === 'no_quota' || tier === 'trial') {
    whereParts.push(
      "u.role != 'admin' AND (((u.plan_expires_at != '' AND u.plan_expires_at < ?) OR (COALESCE(u.poster_quota_daily, 0) = 0 AND COALESCE(u.garena_quota_daily, 0) = 0)) AND COALESCE(u.poster_credits, 0) = 0 AND COALESCE(u.balance_vnd, 0) = 0)"
    );
    params.push(nowStr);
  } else if (tier === 'has_quota') {
    whereParts.push(
      "u.role != 'admin' AND (((u.plan_expires_at = '' OR u.plan_expires_at >= ?) AND (COALESCE(u.poster_quota_daily, 0) != 0 OR COALESCE(u.garena_quota_daily, 0) != 0)) OR COALESCE(u.poster_credits, 0) > 0)"
    );
    params.push(nowStr);
  } else if (tier === 'has_balance') {
    whereParts.push("u.role != 'admin' AND COALESCE(u.balance_vnd, 0) > 0");
  } else if (tier === 'expired') {
    whereParts.push("u.role != 'admin' AND u.plan_expires_at != '' AND u.plan_expires_at < ?");
    params.push(nowStr);
  }

  const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  return withDbConn((conn) => {
    const limitSettings = getLimitSettingsConn(conn);
    const totalRow = prepareStmt(conn, `SELECT COUNT(*) AS c FROM users u ${whereSql}`).get(...params);
    const total = Number(totalRow?.c || 0);

    const sortByPosters = sort === 'posters_desc';
    const userColsSql = `
        u.id,
        u.email,
        u.role,
        u.status,
        u.created_at,
        u.last_login_at,
        u.password_changed_at,
        u.poster_quota_daily,
        u.poster_credits,
        u.garena_quota_daily,
        u.plan_expires_at,
        u.usage_date,
        u.posters_used_today,
        u.garena_used_today,
        u.balance_vnd,
        u.discount_code,
        u.discount_type,
        u.discount_value,
        u.discount_mode,
        u.discount_uses_left,
        u.discount_expires_at
    `;

    // Eliminate per-row correlated subqueries on accounts & sessions:
    // Use aggregated LEFT JOIN only when sorting by poster_count, and batch-fetch page stats via IN (...).
    const rows = sortByPosters
      ? prepareStmt(
          conn,
          `
          SELECT ${userColsSql}, COALESCE(ap.poster_count, 0) AS poster_count
          FROM users u
          LEFT JOIN (
            SELECT owner_user_id, COUNT(*) AS poster_count
            FROM accounts
            GROUP BY owner_user_id
          ) ap ON ap.owner_user_id = u.id
          ${whereSql}
          ORDER BY ${orderSql}
          LIMIT ? OFFSET ?
          `
        ).all(...params, safeLimit, offset)
      : prepareStmt(
          conn,
          `
          SELECT ${userColsSql}
          FROM users u
          ${whereSql}
          ORDER BY ${orderSql}
          LIMIT ? OFFSET ?
          `
        ).all(...params, safeLimit, offset);

    const pageIds = rows.map((r) => r.id);
    const posterCountMap = new Map();
    const sessionStatsMap = new Map();

    if (pageIds.length > 0) {
      const placeholders = pageIds.map(() => '?').join(', ');

      if (!sortByPosters) {
        const pRows = conn
          .prepare(
            `SELECT owner_user_id, COUNT(*) AS c FROM accounts WHERE owner_user_id IN (${placeholders}) GROUP BY owner_user_id`
          )
          .all(...pageIds);
        for (const pr of pRows) {
          posterCountMap.set(pr.owner_user_id, Number(pr.c || 0));
        }
      }

      const sRows = conn
        .prepare(
          `
          SELECT
            user_id,
            COUNT(*) AS active_sessions,
            MAX(COALESCE(NULLIF(last_seen_at, ''), created_at)) AS last_seen_at
          FROM sessions
          WHERE user_id IN (${placeholders})
            AND expires_at >= ?
            AND COALESCE(NULLIF(last_seen_at, ''), created_at) >= ?
          GROUP BY user_id
          `
        )
        .all(...pageIds, nowStr, idleCutoff);
      for (const sr of sRows) {
        sessionStatsMap.set(sr.user_id, {
          active_sessions: Number(sr.active_sessions || 0),
          last_seen_at: sr.last_seen_at || '',
        });
      }
    }

    const users = rows.map((r) => {
      const sInfo = sessionStatsMap.get(r.id);
      const lastSeen = sInfo?.last_seen_at || '';
      const activeSessions = sInfo?.active_sessions || 0;
      const posterCount = sortByPosters ? Number(r.poster_count || 0) : posterCountMap.get(r.id) || 0;
      return {
        id: r.id,
        email: r.email,
        role: r.role,
        status: r.status || 'active',
        created_at: r.created_at,
        last_login_at: r.last_login_at || '',
        password_changed_at: r.password_changed_at || '',
        poster_count: posterCount,
        active_sessions: activeSessions,
        last_seen_at: lastSeen,
        is_online: Boolean(activeSessions > 0 && lastSeen && lastSeen >= onlineCutoff && (r.status || 'active') === 'active'),
        quota: computeQuotaSnapshotFromRow(r, limitSettings, now),
      };
    });

    return {
      users,
      total,
      page: safePage,
      limit: safeLimit,
      total_pages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  });
}

export function adminSetUserStatus(targetId, status, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  if (status !== 'active' && status !== 'locked') {
    return { ok: false, statusCode: 400, error: 'Trạng thái không hợp lệ.' };
  }
  if (actor && targetId === actor.id) {
    return { ok: false, statusCode: 400, error: 'Không thể tự thay đổi trạng thái khoá của chính mình.' };
  }

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, 'SELECT id, email, role, status FROM users WHERE id = ?').get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }
      if (status === 'locked' && target.role === 'admin' && target.status === 'active') {
        const admins = Number(
          prepareStmt(conn, "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'").get().c
        );
        if (admins <= 1) {
          return { ok: false, statusCode: 400, error: 'Không thể khoá tài khoản Admin đang hoạt động cuối cùng.' };
        }
      }

      if (status === 'locked') {
        prepareStmt(conn, 'UPDATE users SET status = ?, token_version = token_version + 1 WHERE id = ?').run(
          'locked',
          targetId
        );
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(targetId);
      } else {
        prepareStmt(
          conn,
          "UPDATE users SET status = 'active', failed_login_count = 0, locked_until = '' WHERE id = ?"
        ).run(targetId);
      }

      insertAuditLogConn(conn, {
        actorId: actor.id,
        actorEmail: actor.email,
        action: status === 'locked' ? 'admin_lock_user' : 'admin_unlock_user',
        targetId: target.id,
        targetEmail: target.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { prev_status: target.status, status },
      });

      return { ok: true, statusCode: 200, user: { id: target.id, email: target.email, role: target.role, status } };
    })
  );
  if (res.ok) invalidateSessionCache();
  return res;
}

export function adminSetUserRole(targetId, role, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  if (role !== 'admin' && role !== 'user') {
    return { ok: false, statusCode: 400, error: 'Vai trò không hợp lệ.' };
  }
  if (actor && targetId === actor.id) {
    return { ok: false, statusCode: 400, error: 'Không thể tự thay đổi vai trò của chính mình.' };
  }

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, 'SELECT id, email, role, status FROM users WHERE id = ?').get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }
      if (target.role === 'admin' && role !== 'admin' && target.status === 'active') {
        const admins = Number(
          prepareStmt(conn, "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'").get().c
        );
        if (admins <= 1) {
          return { ok: false, statusCode: 400, error: 'Không thể hạ quyền tài khoản Admin đang hoạt động cuối cùng.' };
        }
      }

      prepareStmt(conn, 'UPDATE users SET role = ? WHERE id = ?').run(role, targetId);
      if (target.role === 'admin' && role === 'user') {
        prepareStmt(conn, 'UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(targetId);
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(targetId);
      }

      insertAuditLogConn(conn, {
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'admin_set_role',
        targetId: target.id,
        targetEmail: target.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { prev_role: target.role, role },
      });

      return { ok: true, statusCode: 200, user: { id: target.id, email: target.email, role, status: target.status } };
    })
  );
  if (res.ok) invalidateSessionCache();
  return res;
}

export function adminRevokeUserSessions(targetId, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, 'SELECT id, email FROM users WHERE id = ?').get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }
      let info;
      if (actor && target.id === actor.id && actor._session?.hash) {
        info = prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ? AND token != ?').run(
          targetId,
          actor._session.hash
        );
      } else {
        info = prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(targetId);
      }
      const revoked = Number(info?.changes || 0);
      insertAuditLogConn(conn, {
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'admin_revoke_sessions',
        targetId: target.id,
        targetEmail: target.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
        detail: { revoked },
      });
      return { ok: true, statusCode: 200, revoked };
    })
  );
  if (res.ok) invalidateSessionCache();
  return res;
}

export function adminResetUserPassword(targetId, newPassword, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  const keepHash = actor && targetId === actor.id ? actor._session?.hash || '' : '';
  const [ok, err, code] = changeUserPassword(targetId, newPassword, {
    keepSessionHash: keepHash,
    actor,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  if (!ok) {
    return { ok: false, statusCode: code || 400, error: err };
  }
  return { ok: true, statusCode: 200 };
}

export async function adminResetUserPasswordAsync(targetId, newPassword, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  const keepHash = actor && targetId === actor.id ? actor._session?.hash || '' : '';
  const [ok, err, code] = await changeUserPasswordAsync(targetId, newPassword, {
    keepSessionHash: keepHash,
    actor,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  if (!ok) {
    return { ok: false, statusCode: code || 400, error: err };
  }
  return { ok: true, statusCode: 200 };
}

export function adminDeleteUser(targetId, confirmEmail, actor, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }
  if (actor && targetId === actor.id) {
    return { ok: false, statusCode: 400, error: 'Không thể tự xoá tài khoản của chính mình.' };
  }

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, 'SELECT id, email, role, status FROM users WHERE id = ?').get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }
      if (normalizeEmail(confirmEmail) !== normalizeEmail(target.email)) {
        return { ok: false, statusCode: 400, error: 'Email xác nhận không khớp với tài khoản cần xoá.' };
      }
      if (target.role === 'admin' && target.status === 'active') {
        const admins = Number(
          prepareStmt(conn, "SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'").get().c
        );
        if (admins <= 1) {
          return { ok: false, statusCode: 400, error: 'Không thể xoá tài khoản Admin đang hoạt động cuối cùng.' };
        }
      }
      prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(targetId);
      prepareStmt(conn, 'DELETE FROM activation_redemptions WHERE user_id = ?').run(targetId);
      prepareStmt(conn, 'DELETE FROM password_resets WHERE LOWER(email) = LOWER(?)').run(target.email);
      prepareStmt(conn, 'DELETE FROM users WHERE id = ?').run(targetId);
      insertAuditLogConn(conn, {
        actorId: actor.id,
        actorEmail: actor.email,
        action: 'admin_delete_user',
        targetId: target.id,
        targetEmail: target.email,
        ip: meta.ip,
        userAgent: meta.userAgent,
      });
      return { ok: true, statusCode: 200 };
    })
  );
  if (res.ok) invalidateSessionCache();
  return res;
}

export function createOrUpgradeAdminCli(email, password) {
  const cleanEmail = normalizeEmail(email);
  if (!isValidRegisterEmail(cleanEmail)) {
    return [null, 'Email không hợp lệ (3–64 ký tự, chỉ chữ thường, số và . _ % + @ -).'];
  }
  const pwErr = validateNewPassword(String(password || ''), cleanEmail);
  if (pwErr) {
    return [null, pwErr];
  }
  const pwHash = hashPassword(String(password));
  const nowStr = nowLocalStr();

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const existing = prepareStmt(conn, 'SELECT id, email, role FROM users WHERE LOWER(email) = ?').get(cleanEmail);
      if (existing) {
        prepareStmt(
          conn,
          "UPDATE users SET password = ?, role = 'admin', status = 'active', password_changed_at = ?, failed_login_count = 0, locked_until = '', token_version = token_version + 1 WHERE id = ?"
        ).run(pwHash, nowStr, existing.id);
        prepareStmt(conn, 'DELETE FROM sessions WHERE user_id = ?').run(existing.id);
        insertAuditLogConn(conn, {
          actorId: 'cli',
          actorEmail: 'cli:create-admin',
          action: 'cli_upgrade_admin',
          targetId: existing.id,
          targetEmail: existing.email,
          createdAt: nowStr,
        });
        return [{ id: existing.id, email: existing.email, role: 'admin', updated: true }, ''];
      }
      const uid = `usr_${uuidHex().slice(0, 10)}`;
      const canonEmail = canonicalizeEmail(cleanEmail);
      prepareStmt(
        conn,
        `
        INSERT INTO users
        (id, email, canonical_email, password, role, status,
         plan_tier, poster_quota_daily, poster_credits, garena_quota_daily,
         last_login_at, password_changed_at, failed_login_count, locked_until, token_version, created_at)
        VALUES (?, ?, ?, ?, 'admin', 'active', 'vip', -1, 0, -1, '', ?, 0, '', 0, ?)
        `
      ).run(uid, cleanEmail, canonEmail, pwHash, nowStr, nowStr);
      insertAuditLogConn(conn, {
        actorId: 'cli',
        actorEmail: 'cli:create-admin',
        action: 'cli_create_admin',
        targetId: uid,
        targetEmail: cleanEmail,
        createdAt: nowStr,
      });
      return [{ id: uid, email: cleanEmail, role: 'admin', updated: false }, ''];
    })
  );
  if (res[0]) invalidateSessionCache();
  return res;
}
