import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase10-dash-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../src/http/security.js');

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function rawRequest(port, method, reqPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            // ignore
          }
          resolve({ status: res.statusCode, headers: res.headers, json, text: buf.toString('utf8') });
        });
      }
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function cookieOf(res) {
  return (res.headers['set-cookie']?.[0] || '').split(';')[0];
}

describe('Phase 10: Account Page API, Admin Dashboard API, Re-Auth & Legacy DB Migration', () => {
  let server;
  let port;
  let adminCookie = '';
  let user1Cookie = '';
  let user1Id = '';
  let user2Id = '';

  before(async () => {
    resetAllRateLimiters();
    db.initDb({ runAutoBackup: false });
    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const rAdm = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'boss@studio.local', password: 'BossPassword#1' }),
    });
    assert.equal(rAdm.status, 200);
    adminCookie = cookieOf(rAdm);

    const rU1 = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'alpha_100%@studio.local', password: 'AlphaPass#2026' }),
    });
    assert.equal(rU1.status, 200);
    user1Id = rU1.json.user.id;
    user1Cookie = cookieOf(rU1);

    const rU2 = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'beta@studio.local', password: 'BetaPass#2026' }),
    });
    assert.equal(rU2.status, 200);
    user2Id = rU2.json.user.id;

    // Seed posters for user1 so poster_count & KPI match
    db.saveOrUpdateAccount(
      '',
      'Poster A1',
      { export_url: '/data/exports/none1.jpg', width: 500, height: 500, formula: '8x1' },
      { skins: [{ id: 's1', selected: true }] },
      user1Id,
      'alpha_100%@studio.local'
    );
    db.saveOrUpdateAccount(
      '',
      'Poster A2',
      { export_url: '/data/exports/none2.jpg', width: 500, height: 500, formula: '8x1' },
      { skins: [{ id: 's2', selected: true }] },
      user1Id,
      'alpha_100%@studio.local'
    );
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  it('Account API: /api/account/me, /sessions, change-password (wrong/right + rotate + logout-others)', async () => {
    resetAllRateLimiters();
    // Create a second session for user1
    const rDev2 = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { ...JSON_HEADERS, 'User-Agent': 'MobileSafari/17' },
      body: JSON.stringify({ email: 'alpha_100%@studio.local', password: 'AlphaPass#2026' }),
    });
    assert.equal(rDev2.status, 200);
    const dev2Cookie = cookieOf(rDev2);

    const me = await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: user1Cookie } });
    assert.equal(me.status, 200);
    assert.equal(me.json.email, 'alpha_100%@studio.local');
    assert.equal(me.json.poster_count, 2);
    assert.equal(me.json.active_sessions, 2);
    assert.equal(me.json.password, undefined);

    const sess = await rawRequest(port, 'GET', '/api/account/sessions', { headers: { Cookie: user1Cookie } });
    assert.equal(sess.status, 200);
    assert.equal(sess.json.sessions.length, 2);
    assert.ok(sess.json.sessions.every((s) => s.sid.length === 8 && s.ip.endsWith('***')));
    assert.equal(sess.json.sessions.filter((s) => s.is_current).length, 1);

    // Wrong current password -> 400
    const rBad = await rawRequest(port, 'POST', '/api/account/change-password', {
      headers: { Cookie: user1Cookie, ...JSON_HEADERS },
      body: JSON.stringify({ current_password: 'WrongOldPassword', new_password: 'NewAlpha#2026', logout_others: true }),
    });
    assert.equal(rBad.status, 400);

    // Valid password change rotates current cookie & logs out device 2
    const oldCookie = user1Cookie;
    const rOk = await rawRequest(port, 'POST', '/api/account/change-password', {
      headers: { Cookie: user1Cookie, ...JSON_HEADERS },
      body: JSON.stringify({ current_password: 'AlphaPass#2026', new_password: 'NewAlpha#2026', logout_others: true }),
    });
    assert.equal(rOk.status, 200);
    const rotatedCookie = cookieOf(rOk);
    assert.ok(rotatedCookie && rotatedCookie !== oldCookie);

    // Old cookie & dev2Cookie both invalid immediately; rotatedCookie works
    assert.equal((await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: oldCookie } })).status, 401);
    assert.equal((await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: dev2Cookie } })).status, 401);
    assert.equal((await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: rotatedCookie } })).status, 200);
    user1Cookie = rotatedCookie;

    // Create another session and test /api/account/logout-others
    const rDev3 = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'alpha_100%@studio.local', password: 'NewAlpha#2026' }),
    });
    const dev3Cookie = cookieOf(rDev3);
    const rLO = await rawRequest(port, 'POST', '/api/account/logout-others', {
      headers: { Cookie: user1Cookie, ...JSON_HEADERS },
      body: '{}',
    });
    assert.equal(rLO.status, 200);
    assert.equal(rLO.json.revoked, 1);
    assert.equal((await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: dev3Cookie } })).status, 401);
    assert.equal((await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: user1Cookie } })).status, 200);
  });

  it('Admin Dashboard API: KPI accuracy, 30-day series, user search/filter/sort/pagination & LIKE escaping', async () => {
    const statsRes = await rawRequest(port, 'GET', '/api/admin/dashboard/stats', {
      headers: { Cookie: adminCookie },
    });
    assert.equal(statsRes.status, 200);
    assert.equal(statsRes.json.total_users, 3);
    assert.equal(statsRes.json.admin_count, 1);
    assert.equal(statsRes.json.member_count, 2);
    assert.equal(statsRes.json.locked_users, 0);
    assert.equal(statsRes.json.total_posters, 2);
    assert.equal(statsRes.json.posters_today, 2);
    assert.equal(statsRes.json.daily_signups.length, 30);
    assert.equal(statsRes.json.daily_posters.length, 30);
    assert.equal(statsRes.json.daily_signups[29].count, 3);
    assert.equal(statsRes.json.daily_posters[29].count, 2);

    // Search with literal '%' and '_' (must NOT act as wildcard matching all emails!)
    const searchPct = await rawRequest(port, 'GET', '/api/admin/users?q=' + encodeURIComponent('100%'), {
      headers: { Cookie: adminCookie },
    });
    assert.equal(searchPct.status, 200);
    assert.equal(searchPct.json.total, 1);
    assert.equal(searchPct.json.users[0].email, 'alpha_100%@studio.local');
    assert.equal(searchPct.json.users[0].poster_count, 2);
    assert.equal(searchPct.json.users[0].password, undefined);

    // Filter by role=user & pagination limit=1
    const page1 = await rawRequest(port, 'GET', '/api/admin/users?role=user&sort=posters_desc&page=1&limit=1', {
      headers: { Cookie: adminCookie },
    });
    assert.equal(page1.status, 200);
    assert.equal(page1.json.total, 2);
    assert.equal(page1.json.users.length, 1);
    assert.equal(page1.json.users[0].email, 'alpha_100%@studio.local');

    const page2 = await rawRequest(port, 'GET', '/api/admin/users?role=user&sort=posters_desc&page=2&limit=1', {
      headers: { Cookie: adminCookie },
    });
    assert.equal(page2.json.total, 2);
    assert.equal(page2.json.users.length, 1);
    assert.equal(page2.json.users[0].email, 'beta@studio.local');
  });

  it('Admin Re-Auth (>10 min), delete confirmation email check, and audit logs never contain passwords', async () => {
    // Expire admin session's reauth_at to 15 minutes ago
    db.withConn((c) => c.prepare("UPDATE sessions SET reauth_at = '2000-01-01 00:00:00'").run());

    // Attempting delete without re_auth_password -> 403 need_reauth: true
    const rNeed = await rawRequest(port, 'POST', '/api/admin/users/delete', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: user2Id, confirm_email: 'beta@studio.local' }),
    });
    assert.equal(rNeed.status, 403);
    assert.equal(rNeed.json.need_reauth, true);

    // Wrong confirm_email even with valid re_auth_password -> 400
    const rWrongEmail = await rawRequest(port, 'POST', '/api/admin/users/delete', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({
        id: user2Id,
        confirm_email: 'wrong@studio.local',
        re_auth_password: 'BossPassword#1',
      }),
    });
    assert.equal(rWrongEmail.status, 400);

    // Now reauth_at is refreshed -> delete with matching confirm_email succeeds 200
    const rDel = await rawRequest(port, 'POST', '/api/admin/users/delete', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: user2Id, confirm_email: 'beta@studio.local' }),
    });
    assert.equal(rDel.status, 200);

    // Check audit logs recorded actions and NEVER leaked any password
    const logsRes = await rawRequest(port, 'GET', '/api/admin/audit-logs?page=1&limit=50', {
      headers: { Cookie: adminCookie },
    });
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.json.logs.some((l) => l.action === 'admin_delete_user'));
    assert.equal(logsRes.text.includes('BossPassword#1'), false);
    assert.equal(logsRes.text.includes('NewAlpha#2026'), false);
  });

  it('Migration runs cleanly and idempotently on a copy of legacy data/studio.db without losing data', async () => {
    const legacySrc = path.resolve('data/studio.db');
    assert.ok(fs.existsSync(legacySrc));
    const migDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-mig-copy-'));
    const migDb = path.join(migDir, 'studio.db');
    fs.copyFileSync(legacySrc, migDb);

    try {
      const beforeConn = new DatabaseSync(migDb, { readOnly: true });
      const origUsers = Number(beforeConn.prepare('SELECT COUNT(*) AS c FROM users').get().c);
      const origAccounts = Number(beforeConn.prepare('SELECT COUNT(*) AS c FROM accounts').get().c);
      beforeConn.close();

      const script = `
        import * as db from './src/db/database.js';
        db.initDb({ runAutoBackup: false });
        db.initDb({ runAutoBackup: false });
      `;
      const { spawn } = await import('node:child_process');
      await new Promise((resolve, reject) => {
        const ch = spawn(process.execPath, ['--input-type=module', '-e', script], {
          env: { ...process.env, DATA_DIR: migDir },
        });
        let errOut = '';
        ch.stderr.on('data', (d) => (errOut += d.toString()));
        ch.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(errOut || `exit ${code}`))));
      });

      const afterConn = new DatabaseSync(migDb, { readOnly: true });
      try {
        assert.equal(Number(afterConn.prepare('SELECT COUNT(*) AS c FROM users').get().c), origUsers);
        assert.equal(Number(afterConn.prepare('SELECT COUNT(*) AS c FROM accounts').get().c), origAccounts);
        const uCols = new Set(afterConn.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
        for (const col of ['status', 'last_login_at', 'password_changed_at', 'failed_login_count', 'locked_until', 'token_version']) {
          assert.ok(uCols.has(col), `Missing migrated users.${col}`);
        }
        const sCols = new Set(afterConn.prepare('PRAGMA table_info(sessions)').all().map((r) => r.name));
        for (const col of ['last_seen_at', 'user_agent', 'ip', 'reauth_at']) {
          assert.ok(sCols.has(col), `Missing migrated sessions.${col}`);
        }
        const auditTbl = afterConn
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='audit_logs'")
          .get();
        assert.ok(auditTbl, 'Missing audit_logs table');
      } finally {
        afterConn.close();
      }
    } finally {
      fs.rmSync(migDir, { recursive: true, force: true });
    }
  });
});
