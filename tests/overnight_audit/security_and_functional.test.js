import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-overnight-audit-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';
process.env.ALLOW_ADMIN_SELF_RESET = '0';

// Minimal empty catalog.json inside TMP_DATA so matcher & routes work completely isolated from real data/
fs.writeFileSync(
  path.join(TMP_DATA, 'catalog.json'),
  JSON.stringify({ skins: [], effects: [], evo_badges: [], top_badges: [], skin_tags: [] }),
  'utf8'
);

const db = await import('../../src/db/database.js');
const { createApp } = await import('../../src/http/app.js');
const { registerApiRoutes } = await import('../../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../../src/http/security.js');
const {
  isPrivateOrReservedIp,
  isSafeExternalUrlAsync,
  sanitizeTextInput,
  validateImageMagicBytes,
} = await import('../../src/http/upload-guard.js');
const { defaultOcrPool } = await import('../../src/ocr/win-ocr.js');
const { SkinMatcher } = await import('../../src/processor/matcher.js');
const { openCachedLocalAsset } = await import('../../src/renderer/asset-cache.js');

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
            // binary response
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

/**
 * Builds a minimal valid PNG header claiming huge width x height (Pixel Flood / Decompression Bomb test)
 * without allocating gigabytes in the test itself.
 */
function makeFakeHugePngHeader(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // RGB
  const len = Buffer.alloc(4);
  len.writeUInt32BE(13, 0);
  const type = Buffer.from('IHDR', 'ascii');
  const crc = Buffer.alloc(4); // sharp reads metadata header before full CRC
  const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, len, type, ihdrData, crc, iend]);
}

describe('Overnight Audit: Core Functional & Security Verification Suite', () => {
  let server;
  let port;
  let adminCookie = '';
  let userACookie = '';
  let userBCookie = '';
  let validPngBuf;
  let posterB = null;

  before(async () => {
    resetAllRateLimiters();
    db.initDb({ runAutoBackup: false });
    const matcher = new SkinMatcher();
    const app = createApp({
      matcher,
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    validPngBuf = await sharp({
      create: { width: 128, height: 128, channels: 3, background: { r: 42, g: 54, b: 99 } },
    })
      .png()
      .toBuffer();

    const rAdmin = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'admin@audit.local', password: 'AdminAudit#2026' }),
    });
    assert.equal(rAdmin.status, 200);
    adminCookie = cookieOf(rAdmin);

    const rA = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'usera@audit.local', password: 'UserAAudit#2026' }),
    });
    assert.equal(rA.status, 200);
    userACookie = cookieOf(rA);

    const rB = await rawRequest(port, 'POST', '/api/auth/register', {
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: 'userb@audit.local', password: 'UserBAudit#2026' }),
    });
    assert.equal(rB.status, 200);
    userBCookie = cookieOf(rB);
  });

  after(async () => {
    defaultOcrPool.close();
    if (server) await new Promise((resolve) => server.close(resolve));
    db.closeDb();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  it('Core Functional: uploads valid image, renders poster, saves to DB, and exports valid image', async () => {
    // 1. Upload valid image (custom avatar scan)
    const upRes = await rawRequest(port, 'POST', '/api/scan-one?mode=custom_avatar', {
      headers: { Cookie: userBCookie, 'Content-Type': 'application/octet-stream' },
      body: validPngBuf,
    });
    assert.equal(upRes.status, 200, `Upload failed: ${upRes.text}`);
    assert.equal(upRes.json.ok, true);
    assert.ok(upRes.json.profile?.avatar_url?.startsWith('/data/session_crops/'));

    // 2. Render & save poster to DB as User B
    const renderPayload = {
      account_name: 'Acc VIP User B',
      save_db: true,
      show_profile: true,
      base_n: 8,
      card_width: 160,
      format: 'jpg',
      profile: {
        avatar_url: upRes.json.profile.avatar_url,
        heroes_count: '115',
        skins_count: '260',
      },
      skins: [],
      full_state: {
        profile: { avatar_url: upRes.json.profile.avatar_url },
        skins: [],
      },
    };
    const rRes = await rawRequest(port, 'POST', '/api/render', {
      headers: { Cookie: userBCookie, ...JSON_HEADERS },
      body: JSON.stringify(renderPayload),
    });
    assert.equal(rRes.status, 200, `Render failed: ${rRes.text}`);
    assert.equal(rRes.json.ok, true);
    assert.ok(rRes.json.account?.id);
    assert.ok(rRes.json.export_url?.startsWith('/data/saved_posters/'));
    posterB = rRes.json.account;

    // 3. Export / download rendered poster image
    const imgRes = await rawRequest(port, 'GET', rRes.json.export_url, {
      headers: { Cookie: userBCookie },
    });
    assert.equal(imgRes.status, 200);
    assert.equal(validateImageMagicBytes(imgRes.buf).ok, true);
  });

  it('Security — Malicious Upload Guard: rejects SVG XSS, PHP, HTML, and JS payloads disguised as images', async () => {
    const payloads = [
      ['svg_xss', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['php_shell', Buffer.from('<?php system($_GET["c"]); ?>')],
      ['html_xss', Buffer.from('<!DOCTYPE html><html><body><script>alert(1)</script></body></html>')],
      ['js_file', Buffer.from('console.log("pwned"); function x() { return 1; }')],
      ['empty', Buffer.alloc(0)],
    ];

    for (const [label, buf] of payloads) {
      const rScan = await rawRequest(port, 'POST', '/api/scan-one', {
        headers: { Cookie: userACookie, 'Content-Type': 'image/png' },
        body: buf,
      });
      assert.equal(rScan.status, 400, `Expected 400 for ${label} on /api/scan-one, got ${rScan.status}`);

      const rLib = await rawRequest(port, 'POST', '/api/library/upload-asset?kind=skin&name=Bad', {
        headers: { Cookie: adminCookie, 'Content-Type': 'image/png' },
        body: buf,
      });
      assert.equal(rLib.status, 400, `Expected 400 for ${label} on /api/library/upload-asset, got ${rLib.status}`);

      const rRep = await rawRequest(port, 'POST', '/api/library/replace-skin-image?id=skin_1', {
        headers: { Cookie: adminCookie, 'Content-Type': 'image/png' },
        body: buf,
      });
      assert.equal(rRep.status, 400, `Expected 400 for ${label} on /api/library/replace-skin-image, got ${rRep.status}`);
    }
  });

  it('Security — Pixel Flood / Decompression Bomb & Canvas DoS Guard', async () => {
    const bombPng = makeFakeHugePngHeader(20000, 20000);
    const rBomb = await rawRequest(port, 'POST', '/api/scan-one?mode=custom_avatar', {
      headers: { Cookie: userACookie, 'Content-Type': 'image/png' },
      body: bombPng,
    });
    assert.equal(rBomb.status, 400, `Expected 400 for 20000x20000 pixel-flood PNG, got ${rBomb.status}`);

    // Excessive skin list DoS on /api/render/preview
    const hugeSkins = Array.from({ length: 650 }, (_, i) => ({ uid: `s_${i}`, image: '' }));
    const rPreview = await rawRequest(port, 'POST', '/api/render/preview', {
      headers: { Cookie: userACookie, ...JSON_HEADERS },
      body: JSON.stringify({ skins: hugeSkins }),
    });
    assert.equal(rPreview.status, 400, `Expected 400 for oversized render list, got ${rPreview.status}`);
  });

  it('Security — IDOR & Path Traversal Defense (including slashless & .. bypasses in /api/render/preview)', async () => {
    assert.ok(posterB?.export_url, 'Expected posterB from functional test');
    const relNoLeadingSlash = posterB.export_url.replace(/^\/+/, ''); // "data/saved_posters/..."
    const traversalVariant = `/data/skins/../${relNoLeadingSlash.slice('data/'.length)}`;
    const backslashVariant = `\\${relNoLeadingSlash.replaceAll('/', '\\')}`;

    for (const evilRef of [posterB.export_url, relNoLeadingSlash, traversalVariant, backslashVariant]) {
      const r = await rawRequest(port, 'POST', '/api/render/preview', {
        headers: { Cookie: userACookie, ...JSON_HEADERS },
        body: JSON.stringify({
          show_profile: true,
          profile: { avatar_url: evilRef },
          skins: [],
        }),
      });
      assert.equal(r.status, 403, `IDOR bypass on /api/render/preview for "${evilRef}": got ${r.status}`);
    }

    // User A cannot rename or delete User B's poster
    const rRen = await rawRequest(port, 'POST', '/api/accounts/rename', {
      headers: { Cookie: userACookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: posterB.id, account_name: 'Stolen' }),
    });
    assert.equal(rRen.status, 403);

    const rDel = await rawRequest(port, 'POST', '/api/accounts/delete', {
      headers: { Cookie: userACookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: posterB.id }),
    });
    assert.equal(rDel.status, 403);

    // Asset cache blocks sensitive internal files outside allowed image subdirs
    assert.equal(await openCachedLocalAsset('/data/studio.db'), null);
    assert.equal(await openCachedLocalAsset('data/studio.db'), null);
    assert.equal(await openCachedLocalAsset('/data/skins/../studio.db'), null);
    assert.equal(await openCachedLocalAsset('/data/../.env'), null);
  });

  it('Security — XSS & SQL Injection Sanitization on Poster / Account Name', async () => {
    const sqliXss = `<script>alert(1)</script>Poster' OR '1'='1; DROP TABLE accounts;--`;
    const rRen = await rawRequest(port, 'POST', '/api/accounts/rename', {
      headers: { Cookie: userBCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: posterB.id, account_name: sqliXss }),
    });
    assert.equal(rRen.status, 200);
    assert.ok(!rRen.json.account.account_name.includes('<script>'));
    assert.ok(!rRen.json.account.account_name.includes('<'));
    assert.ok(!rRen.json.account.account_name.includes('>'));

    // Verify accounts table is completely intact (no SQLi)
    const listB = await rawRequest(port, 'GET', '/api/accounts', { headers: { Cookie: userBCookie } });
    assert.equal(listB.status, 200);
    assert.equal(listB.json.accounts.length, 1);

    // Pure HTML tag payload is rejected as empty after sanitization
    const rEmpty = await rawRequest(port, 'POST', '/api/accounts/rename', {
      headers: { Cookie: userBCookie, ...JSON_HEADERS },
      body: JSON.stringify({ id: posterB.id, account_name: '<img src=x onerror=alert(1)>' }),
    });
    assert.equal(rEmpty.status, 400);
    assert.equal(sanitizeTextInput('<b>Hello</b>'), 'Hello');
  });

  it('Security — SSRF Guard rejects loopback, private, metadata, CGNAT, IPv6, and obfuscated IPs', async () => {
    const blockedUrls = [
      'http://127.0.0.1/avatar.png',
      'http://localhost/avatar.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/a.png',
      'http://172.16.0.5/a.png',
      'http://192.168.1.1/a.png',
      'http://100.64.0.1/a.png',
      'http://[::1]/a.png',
      'http://2130706433/a.png',
      'http://0x7f000001/a.png',
      'file:///etc/passwd',
      'http://user:pass@example.com/a.png',
      'http://example.com:8686/api/health',
    ];
    for (const u of blockedUrls) {
      assert.equal(await isSafeExternalUrlAsync(u), false, `SSRF URL should be blocked: ${u}`);
    }
    assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('fe80::1'), true);
    assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  });
});
