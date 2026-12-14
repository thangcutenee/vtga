import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase14-storage-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { withDbConn, prepareStmt } = await import('../src/db/connection.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../src/http/security.js');
const { newImage } = await import('../src/pil/index.js');
const { SkinMatcher } = await import('../src/processor/matcher.js');

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function reqJson(port, method, reqPath, { cookie = '', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(payload
            ? {
                ...JSON_HEADERS,
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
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
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function cookieOf(res) {
  return (res.headers['set-cookie']?.[0] || '').split(';')[0];
}

function backdateFile(fp, ageSeconds) {
  const past = new Date(Date.now() - ageSeconds * 1000);
  fs.utimesSync(fp, past, past);
}

describe('Phase 14: Server-wide Poster Defaults, Poster Auto-Retention (Skip Admin) & Scheduled Junk Cleanup', () => {
  let server;
  let port;
  let matcher;
  let sampleSkin;
  let adminCookie = '';
  let userCookie = '';
  let userId = '';

  before(async () => {
    resetAllRateLimiters();
    fs.mkdirSync(path.join(TMP_DATA, 'skins'), { recursive: true });
    const sampleImgPath = path.join(TMP_DATA, 'skins', 'hayate_s.jpg');
    await newImage('RGB', [120, 170], [80, 120, 210]).save(sampleImgPath, 'JPEG');
    fs.writeFileSync(
      path.join(TMP_DATA, 'catalog.json'),
      JSON.stringify({
        skins: [
          {
            id: 'sk_hayate_s',
            name: 'Hayate Thứ Nguyên Vệ Thần',
            hero: 'Hayate',
            tier: 'SSS',
            image: '/data/skins/hayate_s.jpg',
          },
        ],
        effects: [],
        evo_badges: [],
        top_badges: [],
        items: [],
        skin_tags: [],
      }),
      'utf8'
    );

    db.initDb({ runAutoBackup: false });
    matcher = new SkinMatcher();
    sampleSkin = matcher.catalog.skins[0];

    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
      matcher,
      getCatalogSkins: () => matcher.catalog.skins || [],
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const admRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'admin@p14.local', password: 'AdminPass#2026' },
    });
    assert.equal(admRes.status, 200);
    adminCookie = cookieOf(admRes);

    await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: { enabled: true, render_price_vnd: 500 },
    });

    const uRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'member@p14.local', password: 'UserPass#2026' },
    });
    assert.equal(uRes.status, 200);
    userCookie = cookieOf(uRes);
    userId = uRes.json.user.id;

    await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: {
        id: userId,
        wallet_action: 'set',
        amount_vnd: 20000,
        credits_action: 'set',
        credits_amount: 0,
        note: 'Seed p14',
      },
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.closeDb();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  it('guards all new poster-defaults & storage endpoints (401/403) and propagates server poster defaults via /api/auth/me', async () => {
    assert.equal((await reqJson(port, 'GET', '/api/admin/poster-defaults')).status, 401);
    assert.equal((await reqJson(port, 'GET', '/api/admin/poster-defaults', { cookie: userCookie })).status, 403);
    assert.equal((await reqJson(port, 'GET', '/api/admin/storage/status', { cookie: userCookie })).status, 403);
    assert.equal(
      (await reqJson(port, 'POST', '/api/admin/storage/cleanup-now', { cookie: userCookie, body: {} })).status,
      403
    );

    const saveRes = await reqJson(port, 'POST', '/api/admin/poster-defaults', {
      cookie: adminCookie,
      body: {
        row_gap_px: 18,
        block_gap_px: 6,
        tlt_gap_px: 20,
        outer_margin_px: 10,
        top_badge_scale: 58,
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.defaults.row_gap_px, 18);
    assert.equal(saveRes.json.defaults.top_badge_scale, 58);
    assert.ok(saveRes.json.defaults.version >= 2);

    const meRes = await reqJson(port, 'GET', '/api/auth/me', { cookie: userCookie });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.json.poster_defaults.row_gap_px, 18);
    assert.equal(meRes.json.poster_defaults.top_badge_scale, 58);
    assert.equal(meRes.json.poster_defaults.version, saveRes.json.defaults.version);
  });

  it('purges expired user posters while skipping Admin posters and strictly preserving wallet billing history', async () => {
    const renderBody = (name) => ({
      account_name: name,
      save_db: true,
      payment_method: 'wallet',
      skins: [{ uid: 'sk_1', id: sampleSkin.id, name: sampleSkin.name, tier: 'SSS', image: sampleSkin.image }],
      full_state: {
        profile: {},
        skins: [{ uid: 'sk_1', id: sampleSkin.id, name: sampleSkin.name, tier: 'SSS', image: sampleSkin.image }],
      },
    });

    // 1. Member renders a poster (pays 500 VND -> wallet_transactions recorded)
    const rUser = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: renderBody('Member_Old_Poster'),
    });
    assert.equal(rUser.status, 200);
    const userAccId = rUser.json.account.id;
    const userPosterRel = rUser.json.account.export_url.replace(/^\/+/, '');
    const userPosterDisk = path.join(TMP_DATA, userPosterRel.replace(/^data\//, ''));
    assert.ok(fs.existsSync(userPosterDisk));

    // 2. Admin renders a poster
    const rAdm = await reqJson(port, 'POST', '/api/render', {
      cookie: adminCookie,
      body: renderBody('Admin_Old_Poster'),
    });
    assert.equal(rAdm.status, 200);
    const adminAccId = rAdm.json.account.id;
    const adminPosterRel = rAdm.json.account.export_url.replace(/^\/+/, '');
    const adminPosterDisk = path.join(TMP_DATA, adminPosterRel.replace(/^data\//, ''));
    assert.ok(fs.existsSync(adminPosterDisk));

    // Backdate BOTH accounts to 10 days ago
    withDbConn((conn) => {
      prepareStmt(conn, 'UPDATE accounts SET updated_at = ? WHERE id IN (?, ?)').run(
        '2020-01-01 00:00:00',
        userAccId,
        adminAccId
      );
    });

    const txBefore = db.listWalletTransactions({ userId }).length;
    const balBefore = db.getUserQuotaStatus(userId).balance_vnd;

    // Enable auto-delete after 24 hours WITH skip_admin_posters = true
    const cfgRes = await reqJson(port, 'POST', '/api/admin/storage/settings', {
      cookie: adminCookie,
      body: {
        poster_retention_enabled: true,
        poster_retention_value: 24,
        poster_retention_unit: 'hours',
        skip_admin_posters: true,
      },
    });
    assert.equal(cfgRes.status, 200);

    // Run cleanup-now
    const cleanRes = await reqJson(port, 'POST', '/api/admin/storage/cleanup-now', {
      cookie: adminCookie,
      body: {},
    });
    assert.equal(cleanRes.status, 200);
    assert.equal(cleanRes.json.summary.purged_posters, 1);

    // Member's old poster + file are GONE
    assert.equal(db.getAccount(userAccId, false), null);
    assert.equal(fs.existsSync(userPosterDisk), false);

    // Admin's old poster + file are PRESERVED!
    assert.ok(db.getAccount(adminAccId, false));
    assert.equal(fs.existsSync(adminPosterDisk), true);

    // Member's wallet billing history & balance are 100% PRESERVED!
    assert.equal(db.listWalletTransactions({ userId }).length, txBefore);
    assert.equal(db.getUserQuotaStatus(userId).balance_vnd, balBefore);
  });

  it('cleans stale session_crops, trash skins, excess backups & old audit_logs while protecting crops used by queued render_jobs', async () => {
    const cropsDir = path.join(TMP_DATA, 'session_crops');
    const trashDir = path.join(TMP_DATA, '_trash_skins');
    const backupsDir = path.join(TMP_DATA, 'auto_backups');
    fs.mkdirSync(cropsDir, { recursive: true });
    fs.mkdirSync(trashDir, { recursive: true });
    fs.mkdirSync(backupsDir, { recursive: true });

    const staleCrop = path.join(cropsDir, 'stale_orphan.jpg');
    const queuedCrop = path.join(cropsDir, 'queued_protected.jpg');
    fs.writeFileSync(staleCrop, 'stale-crop-bytes');
    fs.writeFileSync(queuedCrop, 'protected-crop-bytes');
    backdateFile(staleCrop, 7200);
    backdateFile(queuedCrop, 7200);

    // Register a queued render_job referencing queued_protected.jpg
    db.createRenderJob({
      user_id: userId,
      user_email: 'member@p14.local',
      account_name: 'Queued_Protected',
      payload: {
        renderPayload: {
          profile: { avatar_url: '/data/session_crops/queued_protected.jpg' },
        },
      },
    });

    // Old trash file (> 10 days)
    const oldTrash = path.join(trashDir, 'deleted_skin.jpg');
    fs.writeFileSync(oldTrash, 'old-trash');
    backdateFile(oldTrash, 10 * 86400);

    // 7 auto-backup zips while keep count = 3
    for (let i = 1; i <= 7; i++) {
      fs.writeFileSync(path.join(backupsDir, `auto_backup_2026-01-0${i}.zip`), `zip-${i}`);
    }

    // Old audit log (> 200 days ago)
    withDbConn((conn) => {
      prepareStmt(
        conn,
        `INSERT INTO audit_logs (id, actor_id, actor_email, action, created_at)
         VALUES ('aud_old_test', 'adm', 'admin@p14.local', 'old_event', '2020-01-01 00:00:00')`
      ).run();
    });

    await reqJson(port, 'POST', '/api/admin/storage/settings', {
      cookie: adminCookie,
      body: {
        poster_retention_enabled: false,
        session_crop_max_age_min: 30,
        trash_skin_retention_days: 7,
        audit_log_retention_days: 90,
        auto_backup_keep_count: 3,
      },
    });

    const cleanRes = await reqJson(port, 'POST', '/api/admin/storage/cleanup-now', {
      cookie: adminCookie,
      body: {},
    });
    assert.equal(cleanRes.status, 200);
    assert.equal(fs.existsSync(staleCrop), false);
    assert.equal(fs.existsSync(queuedCrop), true, 'Active queued render_job crop MUST NOT be deleted');
    assert.equal(fs.existsSync(oldTrash), false);
    assert.equal(cleanRes.json.summary.pruned_backups, 4);
    assert.equal(fs.readdirSync(backupsDir).filter((f) => f.endsWith('.zip')).length, 3);

    const oldAud = withDbConn((conn) =>
      prepareStmt(conn, "SELECT id FROM audit_logs WHERE id = 'aud_old_test'").get()
    );
    assert.equal(oldAud, undefined);
  });
});
