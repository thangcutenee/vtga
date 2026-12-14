import crypto from 'node:crypto';
import { logger } from '../logger.js';
import { nowLocalStr } from '../py/time.js';
import { prepareStmt, withDbConn } from './connection.js';

export const SESSION_IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;
export const ADMIN_REAUTH_WINDOW_MS = 10 * 60 * 1000;
export const RESET_MAX_ATTEMPTS = 5;

export function uuidHex() {
  return crypto.randomUUID().replaceAll('-', '');
}

export function toPlain(row) {
  if (!row) return null;
  return { ...row };
}

export function parseLocalDateStr(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(str || '').trim());
  if (!m) return 0;
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  ).getTime();
}

const INSERT_AUDIT_SQL = `
  INSERT INTO audit_logs
  (id, actor_id, actor_email, action, target_id, target_email, ip, user_agent, detail_json, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

export function insertAuditLogConn(
  conn,
  {
    actorId = '',
    actorEmail = '',
    action = '',
    targetId = '',
    targetEmail = '',
    ip = '',
    userAgent = '',
    detail = {},
    createdAt = '',
  }
) {
  const id = `aud_${uuidHex().slice(0, 12)}`;
  const ts = createdAt || nowLocalStr();
  let detailStr = '{}';
  try {
    detailStr = JSON.stringify(detail && typeof detail === 'object' ? detail : {}).slice(0, 4096);
  } catch {
    detailStr = '{}';
  }
  prepareStmt(conn, INSERT_AUDIT_SQL).run(
    id,
    String(actorId || ''),
    String(actorEmail || ''),
    String(action || 'unknown'),
    String(targetId || ''),
    String(targetEmail || ''),
    String(ip || '').slice(0, 64),
    String(userAgent || '').slice(0, 200),
    detailStr,
    ts
  );
  return id;
}

export function writeAuditLog(entry) {
  try {
    return withDbConn((conn) => insertAuditLogConn(conn, entry));
  } catch (err) {
    logger.warn('Failed to write audit log', err);
    return '';
  }
}

export function listAuditLogs({ page = 1, limit = 50, action = '' } = {}) {
  const safeLimit = Math.max(1, Math.min(100, Number.parseInt(limit, 10) || 50));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  const offset = (safePage - 1) * safeLimit;
  const cleanAction = String(action || '').trim();

  return withDbConn((conn) => {
    const whereSql = cleanAction ? 'WHERE action = ?' : '';
    const params = cleanAction ? [cleanAction] : [];
    const total = Number(
      prepareStmt(conn, `SELECT COUNT(*) AS c FROM audit_logs ${whereSql}`).get(...params)?.c || 0
    );
    const rows = prepareStmt(
      conn,
      `
      SELECT id, actor_id, actor_email, action, target_id, target_email, ip, user_agent, detail_json, created_at
      FROM audit_logs
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?
      `
    ).all(...params, safeLimit, offset);

    const actions = prepareStmt(conn, 'SELECT DISTINCT action FROM audit_logs ORDER BY action ASC')
      .all()
      .map((r) => r.action);

    return {
      logs: rows.map((r) => {
        const d = toPlain(r);
        try {
          d.detail = JSON.parse(d.detail_json || '{}');
        } catch {
          d.detail = {};
        }
        delete d.detail_json;
        return d;
      }),
      total,
      page: safePage,
      limit: safeLimit,
      total_pages: Math.max(1, Math.ceil(total / safeLimit)),
      actions,
    };
  });
}
