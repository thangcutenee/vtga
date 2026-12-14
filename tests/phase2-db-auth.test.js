import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import archiver from 'archiver';

// Isolate DATA_DIR into a temporary directory BEFORE importing config/database
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase2-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');

describe('Phase 2: Database, Auth, Accounts, Backup/Restore & Admin', () => {
  let server;
  let baseUrl;
  let adminCookie = '';
  let userCookie = '';
  let userId = '';

  before(async () => {
    db.initDb({ runAutoBackup: false });
    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  it('verifies legacy Python PBKDF2-120k hashes and creates hardened 600k hashes', () => {
    const pyRoot = 'e:\\aov-poster-studio';
    const pyCmd = fs.existsSync(path.join(pyRoot, 'database.py'))
      ? "import sys; sys.path.insert(0, r'e:\\aov-poster-studio'); import database; print(database._hash_password('MatKhau@123!'))"
      : "import hashlib, secrets; s = secrets.token_hex(16); print('pbkdf2$' + s + '$' + hashlib.pbkdf2_hmac('sha256', 'MatKhau@123!'.encode('utf-8'), s.encode('utf-8'), 120000).hex())";
    const pyHash = execFileSync('python', ['-c', pyCmd], { encoding: 'utf8' }).trim();

    assert.ok(pyHash.startsWith('pbkdf2$'));
    assert.equal(db.verifyPassword('MatKhau@123!', pyHash), true);
    assert.equal(db.verifyPassword('wrong', pyHash), false);
    assert.equal(db.needsPasswordRehash(pyHash), true);

    // New Node hash uses 600,000 PBKDF2 iterations in 4-part format
    const nodeHash = db.hashPassword('TiengViet_123');
    assert.ok(nodeHash.startsWith('pbkdf2$600000$'));
    assert.equal(db.verifyPassword('TiengViet_123', nodeHash), true);
    assert.equal(db.verifyPassword('wrong', nodeHash), false);
    assert.equal(db.needsPasswordRehash(nodeHash), false);

    // Plaintext fallback
    assert.equal(db.verifyPassword('plain123', 'plain123'), true);
    assert.equal(db.verifyPassword('plain124', 'plain123'), false);
    assert.equal(db.isPlaintextStoredPassword('plain123'), true);
  });

  it('reads existing copied Python data/studio.db cleanly', () => {
    const copiedDb = path.resolve('data/studio.db');
    assert.ok(fs.existsSync(copiedDb), 'Expected copied data/studio.db');
    const conn = new DatabaseSync(copiedDb, { readOnly: true, timeout: 15000 });
    try {
      const uRow = conn.prepare('SELECT COUNT(*) AS c FROM users').get();
      const aRow = conn.prepare('SELECT COUNT(*) AS c FROM accounts').get();
      assert.ok(Number(uRow.c) >= 1, 'Expected existing users in copied studio.db');
      assert.ok(Number(aRow.c) >= 0);
    } finally {
      conn.close();
    }
  });

  it('registers first user as admin, second as user, enforces cookie auth & toggle-register', async () => {
    const me0 = await (await fetch(`${baseUrl}/api/auth/me`)).json();
    assert.equal(me0.authenticated, false);
    assert.equal(me0.has_users, false);

    const r1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@studio.vn', password: 'secret123' }),
    });
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.user.role, 'admin');
    adminCookie = (r1.headers.get('set-cookie') || '').split(';')[0];
    assert.match(adminCookie, /^aov_session=/);

    const r2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@studio.vn', password: 'user1234' }),
    });
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.equal(b2.user.role, 'user');
    userId = b2.user.id;
    userCookie = (r2.headers.get('set-cookie') || '').split(';')[0];

    // Admin disables registration
    const tog = await fetch(`${baseUrl}/api/auth/toggle-register`, {
      method: 'POST',
      headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ allow_register: false }),
    });
    assert.equal(tog.status, 200);

    const r3 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'blocked@studio.vn', password: 'user1234' }),
    });
    assert.equal(r3.status, 400);
    assert.match((await r3.json()).error, /tạm khoá/i);
  });

  it('enforces 401/403 role permissions on admin-only endpoints', async () => {
    assert.equal((await fetch(`${baseUrl}/api/accounts`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/auth/users`, { headers: { Cookie: userCookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/backup/download`, { headers: { Cookie: userCookie } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/admin/notifications`, { headers: { Cookie: userCookie } })).status, 403);

    const adminUsers = await fetch(`${baseUrl}/api/auth/users`, { headers: { Cookie: adminCookie } });
    assert.equal(adminUsers.status, 200);
    const body = await adminUsers.json();
    assert.equal(body.users.length, 2);
  });

  it('handles password reset 6-digit code, RESET_CODE.txt, and invalidates old sessions', async () => {
    const reqReset = await fetch(`${baseUrl}/api/auth/request-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@studio.vn' }),
    });
    assert.equal(reqReset.status, 200);

    const resetFile = path.join(TMP_DATA, 'RESET_CODE.txt');
    assert.ok(fs.existsSync(resetFile));
    const txt = fs.readFileSync(resetFile, 'utf8');
    const m = /:\s*(\d{6})/.exec(txt);
    assert.ok(m, 'Expected 6-digit code in RESET_CODE.txt');
    const code = m[1];

    const doReset = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'staff@studio.vn', code, password: 'newpass999' }),
    });
    assert.equal(doReset.status, 200);
    assert.equal(fs.existsSync(resetFile), false, 'RESET_CODE.txt should be deleted after reset');

    // Old session cookie should now be invalid
    const oldMe = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userCookie } })).json();
    assert.equal(oldMe.authenticated, false);

    // Update userCookie from reset response
    userCookie = (doReset.headers.get('set-cookie') || '').split(';')[0];
    const newMe = await (await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: userCookie } })).json();
    assert.equal(newMe.authenticated, true);
  });

  it('manages accounts ownership, rename, delete, and admin notifications', async () => {
    const saved = db.saveOrUpdateAccount(
      '',
      'Acc Test 01',
      { export_url: '/data/exports/nonexistent.jpg', width: 1000, height: 2000, formula: '8x1' },
      { skins: [{ id: 's1', selected: true }] },
      userId,
      'staff@studio.vn'
    );
    assert.ok(saved.id.startsWith('acc_'));

    const listU = await (await fetch(`${baseUrl}/api/accounts`, { headers: { Cookie: userCookie } })).json();
    assert.equal(listU.accounts.length, 1);

    const ren = await fetch(`${baseUrl}/api/accounts/rename`, {
      method: 'POST',
      headers: { Cookie: userCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: saved.id, account_name: 'Acc Renamed' }),
    });
    assert.equal(ren.status, 200);
    assert.equal((await ren.json()).account.account_name, 'Acc Renamed');

    // Report notification as user, list & dismiss as admin
    const rep = await fetch(`${baseUrl}/api/notifications/report`, {
      method: 'POST',
      headers: { Cookie: userCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ kind: 'missing_skin', title: 'Skin Mới Test' }] }),
    });
    assert.equal((await rep.json()).added, 1);

    const notifs = await (await fetch(`${baseUrl}/api/admin/notifications`, { headers: { Cookie: adminCookie } })).json();
    assert.ok(notifs.count >= 1);

    const del = await fetch(`${baseUrl}/api/accounts/delete`, {
      method: 'POST',
      headers: { Cookie: userCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: saved.id }),
    });
    assert.equal(del.status, 200);
  });

  it('creates backup ZIP and restores safely while blocking zip-slip entries', async () => {
    const dl = await fetch(`${baseUrl}/api/backup/download?full=0`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(dl.status, 200);
    assert.match(dl.headers.get('content-disposition') || '', /AoV_Database_Rules_Backup_/);
    const zipBuf = Buffer.from(await dl.arrayBuffer());
    assert.ok(zipBuf.length > 200);

    // Valid restore from the backup ZIP we just downloaded
    const restoreValid = await db.restoreBackupZip(zipBuf);
    assert.ok(restoreValid.restored_files >= 1);

    // Build a malicious ZIP with a zip-slip path — must be rejected or skipped without writing outside DATA_DIR
    const evilZipPath = path.join(TMP_DATA, 'evil.zip');
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(evilZipPath);
      const ar = archiver('zip');
      out.on('close', resolve);
      ar.on('error', reject);
      ar.pipe(out);
      ar.append('evil', { name: 'data/../../pwned.txt' });
      ar.append('good-content', { name: 'data/test_restore.txt' });
      ar.finalize();
    });

    await assert.rejects(
      () => db.restoreBackupZip(fs.readFileSync(evilZipPath)),
      /invalid relative path/i
    );
    assert.equal(fs.existsSync(path.resolve(TMP_DATA, '..', '..', 'pwned.txt')), false);
  });
});
