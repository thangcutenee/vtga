import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DATA_DIR, PROJECT_ROOT, SKINS_DIR } from '../src/config.js';
import { createApp } from '../src/http/app.js';

describe('Phase 1: HTTP scaffold, static files, /data/* security, ETag, thumbnails, EADDRINUSE', () => {
  let server;
  let baseUrl;
  let sampleSkinName;

  before(async () => {
    const skins = fs.readdirSync(SKINS_DIR).filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f));
    assert.ok(skins.length > 0, 'Expected at least 1 skin image in copied data/skins/');
    sampleSkinName = skins[0];

    const fakeUsers = {
      'valid-admin-token': { id: 'u1', email: 'admin@test.local', role: 'admin' },
      'valid-user-token': { id: 'u2', email: 'user@test.local', role: 'user' },
    };
    const app = createApp({
      getSessionUser: (tok) => fakeUsers[tok] || null,
      canAccessSavedPoster: () => true,
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen({ host: '0.0.0.0', port: 0, exclusive: true }, resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('serves public/index.html on / and SPA routes', async () => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
    const html = await res.text();
    assert.ok(html.includes('<!DOCTYPE html') || html.includes('<html'));
  });

  it('serves static /dieu-khoan page and trailing-slash variant', async () => {
    for (const path of ['/dieu-khoan', '/dieu-khoan/']) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/);
      const html = await res.text();
      assert.ok(html.includes('Điều khoản sử dụng'));
    }
  });

  it('blocks /kho-skin for authenticated non-admin user (403)', async () => {
    const res = await fetch(`${baseUrl}/kho-skin`, {
      headers: { Cookie: 'aov_session=valid-user-token' },
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.ok, false);
  });

  it('responds 204 without wildcard CORS headers on OPTIONS (same-origin)', async () => {
    const res = await fetch(`${baseUrl}/api/scan-one`, { method: 'OPTIONS' });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  });

  it('rejects unauthenticated /data/* with 401', async () => {
    const res = await fetch(`${baseUrl}/data/skins/${encodeURIComponent(sampleSkinName)}`);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.ok, false);
  });

  it('blocks non-whitelisted files & path traversal under /data/* with 403', async () => {
    const cookies = { Cookie: 'aov_session=valid-admin-token' };
    for (const badPath of [
      '/data/studio.db',
      '/data/catalog.json',
      '/data/_trash_skins/anything.jpg',
      '/data/skins/../../server.js',
      '/data/skins/%2e%2e/%2e%2e/server.js',
    ]) {
      const res = await fetch(`${baseUrl}${badPath}`, { headers: cookies });
      assert.ok(res.status === 403 || res.status === 404, `Expected 403/404 for ${badPath}, got ${res.status}`);
      if (badPath.startsWith('/data/studio.db') || badPath.startsWith('/data/catalog.json') || badPath.includes('_trash_skins')) {
        assert.equal(res.status, 403, `Expected 403 for ${badPath}`);
      }
    }
  });

  it('serves /data/skins/<file> with ETag and returns 304 on matching If-None-Match', async () => {
    const url = `${baseUrl}/data/skins/${encodeURIComponent(sampleSkinName)}`;
    const cookies = { Cookie: 'aov_session=valid-admin-token' };

    const res1 = await fetch(url, { headers: cookies });
    assert.equal(res1.status, 200);
    const etag = res1.headers.get('etag');
    assert.ok(etag && etag.startsWith('"') && etag.includes('-'), `Unexpected ETag: ${etag}`);
    const bytes = await res1.arrayBuffer();
    assert.ok(bytes.byteLength > 100);

    const res2 = await fetch(url, { headers: { ...cookies, 'If-None-Match': etag } });
    assert.equal(res2.status, 304);
  });

  it('generates and caches thumbnail for /data/skins/<file>?w=128 with ETag 304', async () => {
    const url = `${baseUrl}/data/skins/${encodeURIComponent(sampleSkinName)}?w=128`;
    const cookies = { Cookie: 'aov_session=valid-admin-token' };

    const res1 = await fetch(url, { headers: cookies });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('content-type'), 'image/jpeg');
    const etag = res1.headers.get('etag');
    assert.ok(etag);
    const buf = await res1.arrayBuffer();
    assert.ok(buf.byteLength > 100);

    const res2 = await fetch(url, { headers: { ...cookies, 'If-None-Match': etag } });
    assert.equal(res2.status, 304);
  });

  it('returns 404 JSON for unknown GET and POST routes', async () => {
    const g = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(g.status, 404);
    assert.deepEqual(await g.json(), { ok: false, error: 'Not found' });

    const p = await fetch(`${baseUrl}/api/does-not-exist`, { method: 'POST' });
    assert.equal(p.status, 404);
    assert.deepEqual(await p.json(), { ok: false, error: 'Unknown endpoint' });
  });

  it('exits with code 1 on EADDRINUSE when port is occupied', async () => {
    const occupiedPort = server.address().port;
    const child = spawn(process.execPath, [path.join(PROJECT_ROOT, 'server.js')], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PORT: String(occupiedPort), DATA_DIR },
    });
    let combined = '';
    child.stdout.on('data', (d) => { combined += d.toString(); });
    child.stderr.on('data', (d) => { combined += d.toString(); });
    const exitCode = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(exitCode, 1);
    assert.match(combined, /EADDRINUSE/i);
  });
});
