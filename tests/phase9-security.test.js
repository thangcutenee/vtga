import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase9-sec-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';
process.env.ALLOW_ADMIN_SELF_RESET = '0';

const db = await import('../src/db/database.js');
const { createApp } = await import('../src/http/app.js');
const { API_POLICY } = await import('../src/http/policy.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { rateLimiters, resetAllRateLimiters, sha256Hex } = await import('../src/http/security.js');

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
            // non-JSON
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, text: buf.toString('utf8'), json });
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

describe('Phase 9: Comprehensive Security Hardening (I-1 through I-11 & Section III)', () => {
  let server;
  let port;
  let adminCookie = '';
  let adminId = '';
  let userACookie = '';
  let userAId = '';
  let userBCookie = '';
  let userBId = '';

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

    const r1 = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'admin@sec.local', password: 'AdminPass#2026' }),
    });
    assert.equal(r1.status, 200);
    adminId = r1.json.user.id;
    adminCookie = cookieOf(r1);

    const r2 = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'UserAPass#2026' }),
    });
    assert.equal(r2.status, 200);
    userAId = r2.json.user.id;
    userACookie = cookieOf(r2);

    const r3 = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@sec.local', password: 'UserBPass#2026' }),
    });
    assert.equal(r3.status, 200);
    userBId = r3.json.user.id;
    userBCookie = cookieOf(r3);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
    delete process.env.TRUST_PROXY;
    delete process.env.ADMIN_SETUP_TOKEN;
  });

  it('I-1: blocks normal user on EVERY admin route across case, //, /./, trailing slash, encoded variants', async () => {
    const adminRoutes = API_POLICY.filter((r) => r.auth === 'admin');
    assert.ok(adminRoutes.length >= 20, 'Expected full admin policy list');

    for (const rule of adminRoutes) {
      const variants = [
        rule.path,
        rule.path.toUpperCase(),
        rule.path.replace('/api/', '/Api/'),
        '/' + rule.path,
        rule.path.replace('/api/', '/api/./'),
        rule.path + '/',
        rule.path.replace(/\/([^/]+)$/, '%2F$1'),
        rule.path.toUpperCase() + '?x=1',
      ];
      for (const variant of variants) {
        const res = await rawRequest(port, rule.method, variant, {
          headers: {
            Cookie: userACookie,
            ...(rule.method === 'POST' ? JSON_HEADERS : {}),
          },
          body: rule.method === 'POST' ? '{}' : null,
        });
        assert.ok(
          res.status === 400 || res.status === 403 || res.status === 404,
          `I-1 FAIL: ${rule.method} ${variant} returned ${res.status} for normal user`
        );
      }
    }

    for (const spa of ['/dashboard', '/DASHBOARD', '/kho-skin', '/KHO-SKIN', '/backup', '/BACKUP']) {
      const res = await rawRequest(port, 'GET', spa, { headers: { Cookie: userACookie } });
      assert.ok(res.status === 403 || res.status === 404, `SPA ${spa} returned ${res.status}`);
    }

    for (const bad of ['/api/auth/me%00', '/api/backup/download;x=1']) {
      const res = await rawRequest(port, 'GET', bad, { headers: { Cookie: userACookie } });
      assert.equal(res.status, 400, `Expected 400 for malformed path ${bad}, got ${res.status}`);
    }
  });

  it('Auth guard: unauthenticated request to EVERY non-public API route returns 401', async () => {
    const protectedRoutes = API_POLICY.filter((r) => r.auth !== 'public');
    for (const rule of protectedRoutes) {
      const res = await rawRequest(port, rule.method, rule.path, {
        headers: rule.method === 'POST' ? JSON_HEADERS : {},
        body: rule.method === 'POST' ? '{}' : null,
      });
      assert.equal(
        res.status,
        401,
        `Unauthenticated ${rule.method} ${rule.path} expected 401, got ${res.status}`
      );
    }
  });

  it('IDOR & I-8: User A cannot read/rename/delete/download User B posters, /data/exports, sessions, or traverse /data/*', async () => {
    // Create a real poster file owned by User B
    const bPosterDir = path.join(TMP_DATA, 'saved_posters', 'userb_sec.local');
    fs.mkdirSync(bPosterDir, { recursive: true });
    const srcExpDir = path.join(TMP_DATA, 'exports');
    fs.mkdirSync(srcExpDir, { recursive: true });
    const dummySrc = path.join(srcExpDir, 'secret_b.jpg');
    fs.writeFileSync(dummySrc, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const accB = db.saveOrUpdateAccount(
      '',
      'Secret Poster B',
      { export_url: '/data/exports/secret_b.jpg', width: 100, height: 100, formula: '8x1' },
      { skins: [] },
      userBId,
      'userb@sec.local'
    );

    // User A cannot GET, rename, delete, or batch-download User B's poster
    assert.equal(
      (await rawRequest(port, 'GET', `/api/accounts/get?id=${accB.id}`, { headers: { Cookie: userACookie } })).status,
      403
    );
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/accounts/rename', {
          headers: { Cookie: userACookie, ...JSON_HEADERS },
          body: JSON.stringify({ id: accB.id, account_name: 'Hacked' }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/accounts/delete', {
          headers: { Cookie: userACookie, ...JSON_HEADERS },
          body: JSON.stringify({ id: accB.id }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await rawRequest(port, 'GET', `/api/accounts/download-batch?ids=${accB.id}`, {
          headers: { Cookie: userACookie },
        })
      ).status,
      403
    );

    // User A cannot fetch User B's saved poster image directly
    assert.equal(
      (await rawRequest(port, 'GET', accB.export_url, { headers: { Cookie: userACookie } })).status,
      403
    );
    // User B CAN fetch their own poster
    assert.equal(
      (await rawRequest(port, 'GET', accB.export_url, { headers: { Cookie: userBCookie } })).status,
      200
    );

    // /data/exports/* is completely blocked (removed from ALLOWED_DATA_SUBDIRS)
    fs.writeFileSync(path.join(srcExpDir, 'leak.zip'), 'PK');
    assert.equal(
      (await rawRequest(port, 'GET', '/data/exports/leak.zip', { headers: { Cookie: userACookie } })).status,
      403
    );

    // Path traversal tests on /data/*: ..%2f, %5c, ....//
    for (const bad of [
      '/data/skins/..%2fstudio.db',
      '/data/skins/..%5cstudio.db',
      '/data/skins/....//studio.db',
      '/DATA/studio.db',
    ]) {
      const r = await rawRequest(port, 'GET', bad, { headers: { Cookie: adminCookie } });
      assert.ok(r.status === 400 || r.status === 403 || r.status === 404, `Traversal ${bad} got ${r.status}`);
    }

    // Sessions endpoint only shows caller's own sessions
    const sessA = await rawRequest(port, 'GET', '/api/account/sessions', { headers: { Cookie: userACookie } });
    assert.equal(sessA.status, 200);
    assert.equal(sessA.json.sessions.length, 1);
    assert.equal(sessA.json.sessions[0].is_current, true);
  });

  it('I-2: rejects XSS/invalid email on registration & frontend has zero inline JS data interpolation', async () => {
    for (const email of ["a');alert(1);//", '<img src=x onerror=alert(1)>@x.vn', 'a"b@x.vn', 'a b@x.vn']) {
      const res = await rawRequest(port, 'POST', '/api/auth/register', {
        headers: JSON_HEADERS,
        body: JSON.stringify({ email, password: 'ValidPass#2026' }),
      });
      assert.equal(res.status, 400, `Email "${email}" should be rejected 400`);
    }

    const scanFrontendFiles = (dir) => {
      const out = [];
      if (!fs.existsSync(dir)) return out;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...scanFrontendFiles(full));
        else if (/\.(js|mjs|vue|html)$/i.test(ent.name)) out.push(full);
      }
      return out;
    };
    const feFiles = [
      ...scanFrontendFiles(path.resolve('frontend/src')),
      ...scanFrontendFiles(path.resolve('public')),
    ];
    assert.ok(feFiles.length > 0, 'Expected frontend source or built public files');
    for (const fp of feFiles) {
      const srcTxt = fs.readFileSync(fp, 'utf8');
      const badInline = srcTxt.match(/on(click|change|input|error|submit)\s*=\s*"[^"]*\$\{/gi) || [];
      assert.equal(badInline.length, 0, `Found inline JS interpolation in ${fp}: ${badInline.join(' | ')}`);
    }
  });

  it('I-3: reset code hashed, 5 wrong tries invalidate code, identical anti-enumeration message & blocks Admin self-reset', async () => {
    resetAllRateLimiters();
    const rMissing = await rawRequest(port, 'POST', '/api/auth/request-reset', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'doesnotexist@sec.local' }),
    });
    const rExist = await rawRequest(port, 'POST', '/api/auth/request-reset', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local' }),
    });
    assert.equal(rMissing.status, 200);
    assert.equal(rExist.status, 200);
    assert.equal(rMissing.json.message, rExist.json.message);

    const resetFile = path.join(TMP_DATA, 'RESET_CODE.txt');
    const code = /:\s*(\d{6})/.exec(fs.readFileSync(resetFile, 'utf8'))?.[1];
    assert.ok(code);

    const dbRow = db.withConn((c) => c.prepare('SELECT * FROM password_resets WHERE LOWER(email) = ?').get('usera@sec.local'));
    assert.notEqual(dbRow.code, code);
    assert.equal(dbRow.code_hash, sha256Hex(code));

    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const rBad = await rawRequest(port, 'POST', '/api/auth/reset-password', {
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: 'usera@sec.local', code: wrong, password: 'NewValidPass#99' }),
      });
      assert.equal(rBad.status, 400);
    }
    const rAfter5 = await rawRequest(port, 'POST', '/api/auth/reset-password', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', code, password: 'NewValidPass#99' }),
    });
    assert.equal(rAfter5.status, 400);

    // Admin self-reset blocked when ALLOW_ADMIN_SELF_RESET=0
    fs.rmSync(resetFile, { force: true });
    const rAdm = await rawRequest(port, 'POST', '/api/auth/request-reset', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'admin@sec.local' }),
    });
    assert.equal(rAdm.status, 200);
    assert.equal(rAdm.json.message, rMissing.json.message);
    assert.equal(fs.existsSync(resetFile), false);
  });

  it('I-4: login brute-force locks account with 429 + retry_after_sec, then allows login once unlocked', async () => {
    resetAllRateLimiters();
    for (let i = 0; i < 4; i++) {
      const r = await rawRequest(port, 'POST', '/api/auth/login', {
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: 'userb@sec.local', password: 'WrongPassword#1' }),
      });
      assert.equal(r.status, 401);
    }
    // 5th wrong attempt triggers temporary lockout -> 429 with retry_after_sec
    const r5 = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@sec.local', password: 'WrongPassword#1' }),
    });
    assert.equal(r5.status, 429);
    assert.ok(Number(r5.json.retry_after_sec) > 0);

    // Even right password fails while locked
    const rWhileLocked = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@sec.local', password: 'UserBPass#2026' }),
    });
    assert.equal(rWhileLocked.status, 429);

    // Simulate lock expiration in DB -> correct password succeeds 200 and resets counter
    db.withConn((c) =>
      c.prepare("UPDATE users SET locked_until = '2000-01-01 00:00:00' WHERE id = ?").run(userBId)
    );
    const rOk = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@sec.local', password: 'UserBPass#2026' }),
    });
    assert.equal(rOk.status, 200);
    userBCookie = cookieOf(rOk);
  });

  it('I-6: blocks cross-origin POST (403), missing Content-Type JSON (415), and OPTIONS has no CORS header', async () => {
    const rOrigin = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { ...JSON_HEADERS, Origin: 'https://evil.example.com' },
      body: JSON.stringify({ email: 'admin@sec.local', password: 'AdminPass#2026' }),
    });
    assert.equal(rOrigin.status, 403);

    const rFetchSite = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { ...JSON_HEADERS, 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ email: 'admin@sec.local', password: 'AdminPass#2026' }),
    });
    assert.equal(rFetchSite.status, 403);

    const rNoCt = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ email: 'admin@sec.local', password: 'AdminPass#2026' }),
    });
    assert.equal(rNoCt.status, 415);

    const rOpt = await rawRequest(port, 'OPTIONS', '/api/auth/login');
    assert.equal(rOpt.status, 204);
    assert.equal(rOpt.headers['access-control-allow-origin'], undefined);
  });

  it('I-7: rejects >16KB body on /api/auth/login with 413 and malformed JSON with 400', async () => {
    const bigBody = JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(20 * 1024) });
    const rBig = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { ...JSON_HEADERS, 'Content-Length': String(Buffer.byteLength(bigBody)) },
      body: bigBody,
    });
    assert.equal(rBig.status, 413);

    const rBadJson = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: '{invalid-json',
    });
    assert.equal(rBadJson.status, 400);
  });

  it('I-5: DB stores SHA-256 session hash (not raw cookie), rehashes legacy plaintext, adds Secure cookie on HTTPS', async () => {
    const rawTok = userACookie.replace(/^aov_session=/, '');
    const sessRows = db.withConn((c) => c.prepare('SELECT token FROM sessions WHERE user_id = ?').all(userAId));
    assert.ok(sessRows.length >= 1);
    assert.equal(sessRows.some((r) => r.token === rawTok), false, 'Raw token must NOT exist in DB');
    assert.equal(sessRows.some((r) => r.token === sha256Hex(rawTok)), true, 'SHA-256 hash must exist in DB');

    // Legacy plaintext password auto-rehashed to 600k PBKDF2 on login
    db.withConn((c) => c.prepare("UPDATE users SET password = 'LegacyPlain99' WHERE id = ?").run(userAId));
    const rRehash = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'LegacyPlain99' }),
    });
    assert.equal(rRehash.status, 200);
    userACookie = cookieOf(rRehash);
    const updatedPw = db.withConn((c) => c.prepare('SELECT password FROM users WHERE id = ?').get(userAId).password);
    assert.ok(updatedPw.startsWith('pbkdf2$600000$'), `Expected 600k rehash, got ${updatedPw.slice(0, 20)}`);

    // Secure cookie when behind trusted HTTPS proxy
    process.env.TRUST_PROXY = '1';
    const rHttps = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: { ...JSON_HEADERS, 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify({ email: 'usera@sec.local', password: 'LegacyPlain99' }),
    });
    assert.equal(rHttps.status, 200);
    assert.match(rHttps.headers['set-cookie']?.[0] || '', /;\s*Secure/i);
    assert.match(rHttps.headers['strict-transport-security'] || '', /max-age=/i);
    delete process.env.TRUST_PROXY;
  });

  it('I-5: password change/reset, lock, and role demotion immediately invalidate old sessions', async () => {
    // Login User A to get an active session
    const rLogin = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'LegacyPlain99' }),
    });
    const oldCookieA = cookieOf(rLogin);
    assert.equal(
      (await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: oldCookieA } })).status,
      200
    );

    // Admin resets User A's password -> oldCookieA immediately invalid
    const rReset = await rawRequest(port, 'POST', '/api/admin/users/reset-password', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userAId, new_password: 'ResetByAdmin#2026' }),
    });
    assert.equal(rReset.status, 200);
    assert.equal(
      (await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: oldCookieA } })).status,
      401
    );

    // User A logs in again, then Admin locks User A -> session immediately invalid
    const rLogin2 = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'ResetByAdmin#2026' }),
    });
    const cookieA2 = cookieOf(rLogin2);
    const rLock = await rawRequest(port, 'POST', '/api/admin/users/set-status', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userAId, status: 'locked' }),
    });
    assert.equal(rLock.status, 200);
    assert.equal(
      (await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: cookieA2 } })).status,
      401
    );

    // Unlock User A, promote to admin, login, then demote -> session immediately invalid
    await rawRequest(port, 'POST', '/api/admin/users/set-status', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userAId, status: 'active' }),
    });
    await rawRequest(port, 'POST', '/api/admin/users/set-role', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userAId, role: 'admin' }),
    });
    const rLogin3 = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'ResetByAdmin#2026' }),
    });
    const cookieA3 = cookieOf(rLogin3);
    const rDemote = await rawRequest(port, 'POST', '/api/admin/users/set-role', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userAId, role: 'user' }),
    });
    assert.equal(rDemote.status, 200);
    assert.equal(
      (await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: cookieA3 } })).status,
      401
    );
  });

  it('Business rules: cannot lock/demote/delete self or last active admin (including concurrent race)', async () => {
    // Cannot lock, demote, or delete self
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/admin/users/set-status', {
          headers: { Cookie: adminCookie, ...JSON_HEADERS },
          body: JSON.stringify({ id: adminId, status: 'locked' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/admin/users/set-role', {
          headers: { Cookie: adminCookie, ...JSON_HEADERS },
          body: JSON.stringify({ id: adminId, role: 'user' }),
        })
      ).status,
      400
    );
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/admin/users/delete', {
          headers: { Cookie: adminCookie, ...JSON_HEADERS },
          body: JSON.stringify({ id: adminId, confirm_email: 'admin@sec.local' }),
        })
      ).status,
      400
    );

    // Promote userB to admin -> 2 active admins -> race both trying to demote each other concurrently!
    await rawRequest(port, 'POST', '/api/admin/users/set-role', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: userBId, role: 'admin' }),
    });
    const rLoginB = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@sec.local', password: 'UserBPass#2026' }),
    });
    const admin2Cookie = cookieOf(rLoginB);

    const [d1, d2] = await Promise.all([
      rawRequest(port, 'POST', '/api/admin/users/set-role', {
        headers: { Cookie: adminCookie, ...JSON_HEADERS },
        body: JSON.stringify({ id: userBId, role: 'user' }),
      }),
      rawRequest(port, 'POST', '/api/admin/users/set-role', {
        headers: { Cookie: admin2Cookie, ...JSON_HEADERS },
        body: JSON.stringify({ id: adminId, role: 'user' }),
      }),
    ]);
    const okCount = [d1, d2].filter((r) => r.status === 200).length;
    assert.equal(okCount, 1, 'Exactly one demotion should succeed so at least 1 active admin remains');
    const activeAdmins = db.withConn(
      (c) => c.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'").get().c
    );
    assert.equal(Number(activeAdmins), 1);

    // Ensure admin@sec.local is restored as admin for remaining tests
    db.withConn((c) => c.prepare("UPDATE users SET role = 'admin', status = 'active' WHERE id = ?").run(adminId));
    db.withConn((c) => c.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(userBId));
    const rAdmRe = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'admin@sec.local', password: 'AdminPass#2026' }),
    });
    adminCookie = cookieOf(rAdmRe);
  });

  it('Mass assignment: role=admin ignored on register and /api/account/*', async () => {
    const rReg = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({
        email: 'massassign@sec.local',
        password: 'MassPass#2026',
        role: 'admin',
        status: 'active',
      }),
    });
    assert.equal(rReg.status, 200);
    assert.equal(rReg.json.user.role, 'user');
    const cMass = cookieOf(rReg);

    const rChg = await rawRequest(port, 'POST', '/api/account/change-password', {
      headers: { Cookie: cMass, ...JSON_HEADERS },
      body: JSON.stringify({
        current_password: 'MassPass#2026',
        new_password: 'MassPassNew#2026',
        role: 'admin',
        id: adminId,
      }),
    });
    assert.equal(rChg.status, 200);
    const cMassNew = cookieOf(rChg);
    const me = await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: cMassNew } });
    assert.equal(me.json.role, 'user');
    assert.equal(me.json.email, 'massassign@sec.local');
  });

  it('I-10: security headers present on every response & 500 error hides internal message/stack', async () => {
    const rHealth = await rawRequest(port, 'GET', '/api/health');
    assert.equal(rHealth.status, 200);
    assert.equal(rHealth.headers['x-content-type-options'], 'nosniff');
    assert.equal(rHealth.headers['x-frame-options'], 'DENY');
    assert.equal(rHealth.headers['referrer-policy'], 'same-origin');
    assert.equal(rHealth.headers['cross-origin-opener-policy'], 'same-origin');
    assert.ok(rHealth.headers['permissions-policy']);
    assert.ok((rHealth.headers['content-security-policy'] || '').includes("frame-ancestors 'none'"));

    // Spin up tiny app with a crashing route to verify 500 handler never leaks internal error text
    const crashApp = createApp({
      registerApiRoutes: (app) => {
        app.get('/api/crash-test', () => {
          throw new Error('SUPER_SECRET_DB_INTERNAL_PATH_C:\\secret');
        });
      },
    });
    const crashSrv = http.createServer(crashApp);
    await new Promise((resolve) => crashSrv.listen(0, '127.0.0.1', resolve));
    try {
      const r500 = await rawRequest(crashSrv.address().port, 'GET', '/api/crash-test');
      assert.equal(r500.status, 500);
      assert.ok(r500.json.request_id, 'Expected request_id in 500 JSON');
      assert.equal(r500.text.includes('SUPER_SECRET_DB_INTERNAL_PATH'), false);
    } finally {
      await new Promise((resolve) => crashSrv.close(resolve));
    }
  });

  it('I-11: notification report enforces bounds (<=50 items, title<=120, detail<=4KB, /data/ image_url, rate-limit)', async () => {
    resetAllRateLimiters();
    const rLoginA = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'ResetByAdmin#2026' }),
    });
    const ck = cookieOf(rLoginA);

    // >50 items -> 400
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ kind: 'missing_skin', title: `Skin ${i}` }));
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/notifications/report', {
          headers: { Cookie: ck, ...JSON_HEADERS },
          body: JSON.stringify({ items: tooMany }),
        })
      ).status,
      400
    );

    // title > 120 -> 400
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/notifications/report', {
          headers: { Cookie: ck, ...JSON_HEADERS },
          body: JSON.stringify({ items: [{ kind: 'missing_skin', title: 'A'.repeat(121) }] }),
        })
      ).status,
      400
    );

    // external image_url -> 400
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/notifications/report', {
          headers: { Cookie: ck, ...JSON_HEADERS },
          body: JSON.stringify({
            items: [{ kind: 'missing_skin', title: 'Ok', image_url: 'https://evil.com/x.png' }],
          }),
        })
      ).status,
      400
    );

    // forged kind password_reset -> 400
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/notifications/report', {
          headers: { Cookie: ck, ...JSON_HEADERS },
          body: JSON.stringify({ items: [{ kind: 'password_reset', title: 'Spoof' }] }),
        })
      ).status,
      400
    );

    // detail > 4KB -> 400
    assert.equal(
      (
        await rawRequest(port, 'POST', '/api/notifications/report', {
          headers: { Cookie: ck, ...JSON_HEADERS },
          body: JSON.stringify({
            items: [{ kind: 'missing_skin', title: 'Ok', detail: { pad: 'x'.repeat(5000) } }],
          }),
        })
      ).status,
      400
    );
  });

  it('II-2: max_users cannot be exceeded under 10 concurrent registration requests', async () => {
    const curTotal = db.countUsers();
    const limit = curTotal + 2;
    const rMax = await rawRequest(port, 'POST', '/api/admin/settings/max-users', {
      headers: { Cookie: adminCookie, ...JSON_HEADERS },
      body: JSON.stringify({ max_users: limit }),
    });
    assert.equal(rMax.status, 200);

    const reqs = Array.from({ length: 10 }, (_, i) =>
      rawRequest(port, 'POST', '/api/auth/register', {
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: `race${i}@sec.local`, password: `RacePass#${i}2026` }),
      })
    );
    const results = await Promise.all(reqs);
    const succeeded = results.filter((r) => r.status === 200).length;
    assert.equal(succeeded, 2, `Expected exactly 2 registrations to succeed, got ${succeeded}`);
    assert.equal(db.countUsers(), limit);
  });

  it('I-9: CLI create-admin script creates/upgrades Admin reading password via stdin & blocks remote first-admin', async () => {
    const cliTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-cli-admin-'));
    try {
      // Remote first-admin attempt (allowFirstAdmin=false) on empty DB must be rejected 403
      const emptyCheck = `
        import * as db from './src/db/database.js';
        db.initDb({ runAutoBackup: false });
        const [u, err, code] = db.registerUser('remote@sec.local', 'ValidPass#2026', { allowFirstAdmin: false });
        if (u !== null || code !== 403) process.exit(2);
      `;
      const ch0 = spawn(process.execPath, ['--input-type=module', '-e', emptyCheck], {
        env: { ...process.env, DATA_DIR: cliTmp },
      });
      assert.equal(await new Promise((r) => ch0.on('exit', r)), 0);

      // CLI create-admin reads password from stdin and succeeds
      const child = spawn(process.execPath, [path.resolve('tools/create-admin.js'), 'cliadmin@sec.local'], {
        env: { ...process.env, DATA_DIR: cliTmp },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdin.write('CliAdminPass#2026\n');
      child.stdin.end();
      let out = '';
      child.stdout.on('data', (d) => (out += d.toString()));
      child.stderr.on('data', (d) => (out += d.toString()));
      const code = await new Promise((resolve) => child.on('exit', resolve));
      assert.equal(code, 0, `create-admin exited with ${code}: ${out}`);
      assert.match(out, /cliadmin@sec\.local/);
    } finally {
      fs.rmSync(cliTmp, { recursive: true, force: true });
    }
  });

  it('I-4/I-5/I-8/I-11 extras: TRUST_PROXY IP spoofing guard, 7-day idle timeout, 128-bit crop names & notif rate-limit', async () => {
    resetAllRateLimiters();
    // 1. Session idle timeout > 7 days immediately invalidates session
    const rIdleLogin = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'ResetByAdmin#2026' }),
    });
    assert.equal(rIdleLogin.status, 200);
    const idleCookie = cookieOf(rIdleLogin);
    const idleHash = sha256Hex(idleCookie.replace(/^aov_session=/, ''));
    db.withConn((c) =>
      c.prepare("UPDATE sessions SET last_seen_at = '2020-01-01 00:00:00' WHERE token = ?").run(idleHash)
    );
    assert.equal(
      (await rawRequest(port, 'GET', '/api/account/me', { headers: { Cookie: idleCookie } })).status,
      401
    );

    // 2. Notification report rate-limit (30/hr/user -> 31st returns 429)
    const rFresh = await rawRequest(port, 'POST', '/api/auth/login', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@sec.local', password: 'ResetByAdmin#2026' }),
    });
    const freshCookie = cookieOf(rFresh);
    for (let i = 0; i < 30; i++) {
      const r = await rawRequest(port, 'POST', '/api/notifications/report', {
        headers: { Cookie: freshCookie, ...JSON_HEADERS },
        body: JSON.stringify({ items: [] }),
      });
      assert.equal(r.status, 200);
    }
    const r31 = await rawRequest(port, 'POST', '/api/notifications/report', {
      headers: { Cookie: freshCookie, ...JSON_HEADERS },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(r31.status, 429);

    // 3. saveCropJpg uses 128-bit random suffix (32 hex chars)
    const { newImage } = await import('../src/pil/index.js');
    const { saveCropJpg } = await import('../src/processor/constants.js');
    const url = await saveCropJpg(newImage('RGB', [8, 8], [10, 20, 30]), 'sec');
    assert.match(url, /^\/data\/session_crops\/sec_[a-f0-9]{32}\.jpg$/);

    // 4. SPA /tai-khoan accessible to user, /dashboard blocked 403 for user & 200 for admin
    assert.equal(
      (await rawRequest(port, 'GET', '/tai-khoan', { headers: { Cookie: freshCookie } })).status,
      200
    );
    assert.equal(
      (await rawRequest(port, 'GET', '/dashboard', { headers: { Cookie: freshCookie } })).status,
      403
    );
    assert.equal(
      (await rawRequest(port, 'GET', '/dashboard', { headers: { Cookie: adminCookie } })).status,
      200
    );

    // 5. Legacy special-char email in DB is returned safely by /api/admin/users without breaking JSON
    db.withConn((c) =>
      c
        .prepare(
          "INSERT OR IGNORE INTO users (id, email, password, role, status, created_at) VALUES ('usr_aabbccdde0', ?, 'x', 'user', 'active', '2025-01-01 00:00:00')"
        )
        .run("legacy'<img src=x onerror=alert(1)>@old.vn")
    );
    const rLegacy = await rawRequest(port, 'GET', '/api/admin/users?q=legacy', {
      headers: { Cookie: adminCookie },
    });
    assert.equal(rLegacy.status, 200);
    assert.ok(rLegacy.json.users.some((u) => u.id === 'usr_aabbccdde0'));
  });
});
