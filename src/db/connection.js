import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from '../config.js';
import { invalidateSessionCache } from './session-cache.js';

/** @type {Map<string, DatabaseSync>} */
const connPool = new Map();

/** @type {WeakMap<DatabaseSync, Map<string, import('node:sqlite').StatementSync>>} */
const stmtCache = new WeakMap();

const INIT_PRAGMAS = `
  PRAGMA busy_timeout = 15000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA cache_size = -32000;
  PRAGMA temp_store = MEMORY;
  PRAGMA wal_autocheckpoint = 1000;
`;

let activeDbPath = DB_PATH;

export function getActiveDbPath() {
  return activeDbPath;
}

export function setActiveDbPath(customPath) {
  closeDb();
  activeDbPath = customPath ? path.resolve(customPath) : DB_PATH;
}

export function isSqliteConstraintError(err) {
  if (!err) return false;
  const code = Number(err.errcode ?? 0);
  const msg = String(err.errstr || err.message || '');
  return (
    code === 19 ||
    (code >= 275 && code <= 3091 && (code & 0xff) === 19) ||
    /constraint failed|UNIQUE constraint/i.test(msg)
  );
}

export function isSqliteBusyError(err) {
  if (!err) return false;
  const code = Number(err.errcode ?? 0);
  const msg = String(err.errstr || err.message || '');
  return (
    code === 5 ||
    code === 6 ||
    (code & 0xff) === 5 ||
    (code & 0xff) === 6 ||
    /database is locked|database table is locked/i.test(msg)
  );
}

export function getConn(dbPath = activeDbPath) {
  const key = path.resolve(dbPath);
  let conn = connPool.get(key);
  if (conn) return conn;

  fs.mkdirSync(path.dirname(key), { recursive: true });
  conn = new DatabaseSync(key, { timeout: 15000 });
  try {
    conn.exec(INIT_PRAGMAS);
  } catch (err) {
    try {
      conn.close();
    } catch {
      // ignore close errors on failed init
    }
    throw err;
  }
  connPool.set(key, conn);
  return conn;
}

export function hasOpenConn(dbPath = activeDbPath) {
  return connPool.has(path.resolve(dbPath));
}

export function prepareStmt(conn, sql) {
  let map = stmtCache.get(conn);
  if (!map) {
    map = new Map();
    stmtCache.set(conn, map);
  }
  let stmt = map.get(sql);
  if (!stmt) {
    stmt = conn.prepare(sql);
    map.set(sql, stmt);
  }
  return stmt;
}

export function withDbConn(fn, dbPath = activeDbPath) {
  return fn(getConn(dbPath));
}

export function withConn(fn, dbPath = activeDbPath) {
  const key = path.resolve(dbPath);
  const conn = getConn(key);
  const totalChangesStmt = prepareStmt(conn, 'SELECT total_changes() AS c');
  const before = totalChangesStmt.get().c;
  const res = fn(conn);
  if (connPool.get(key) === conn) {
    try {
      const after = totalChangesStmt.get().c;
      if (after !== before) {
        invalidateSessionCache();
      }
    } catch {
      invalidateSessionCache();
    }
  }
  return res;
}

export function runTx(conn, fn) {
  conn.exec('BEGIN IMMEDIATE;');
  try {
    const res = fn(conn);
    conn.exec('COMMIT;');
    return res;
  } catch (err) {
    try {
      conn.exec('ROLLBACK;');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function closeDb(dbPath) {
  invalidateSessionCache();
  if (dbPath) {
    const key = path.resolve(dbPath);
    const conn = connPool.get(key);
    if (conn) {
      connPool.delete(key);
      stmtCache.delete(conn);
      try {
        conn.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // ignore checkpoint errors on closing
      }
      try {
        conn.close();
      } catch {
        // ignore close errors
      }
    }
    return;
  }

  for (const [key, conn] of [...connPool.entries()]) {
    connPool.delete(key);
    stmtCache.delete(conn);
    try {
      conn.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore checkpoint errors on closing
    }
    try {
      conn.close();
    } catch {
      // ignore close errors
    }
  }
}

process.on('exit', () => {
  closeDb();
});
