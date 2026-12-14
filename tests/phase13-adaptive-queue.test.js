import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase13-queue-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../src/http/security.js');
const { newImage } = await import('../src/pil/index.js');
const { SkinMatcher } = await import('../src/processor/matcher.js');
const { AdaptiveRenderQueue } = await import('../src/queue/render-queue.js');
const { SystemLoadMonitor } = await import('../src/queue/system-monitor.js');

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

async function waitForJobTerminal(port, cookie, jobId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await reqJson(port, 'GET', `/api/render/jobs/get?id=${encodeURIComponent(jobId)}`, {
      cookie,
    });
    if (res.status === 200 && res.json?.job) {
      const st = res.json.job.status;
      if (st === 'done' || st === 'failed' || st === 'cancelled') {
        return res.json;
      }
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

describe('Phase 13: Adaptive FIFO Render Queue, CPU/Latency Throttling, SQLite Recovery & Security', () => {
  let server;
  let port;
  let matcher;
  let sampleSkin;
  let adminCookie = '';
  let userACookie = '';
  let userAId = '';
  let userBCookie = '';
  let monitor;
  let renderQueue;

  // Controllable mock render barrier for concurrency/queue tests
  let mockRenderHandler = null;

  before(async () => {
    resetAllRateLimiters();
    fs.mkdirSync(path.join(TMP_DATA, 'skins'), { recursive: true });
    const sampleImgPath = path.join(TMP_DATA, 'skins', 'hayate_q.jpg');
    await newImage('RGB', [120, 170], [70, 110, 200]).save(sampleImgPath, 'JPEG');
    fs.writeFileSync(
      path.join(TMP_DATA, 'catalog.json'),
      JSON.stringify({
        skins: [
          {
            id: 'sk_hayate_q',
            name: 'Hayate Thứ Nguyên Vệ Thần',
            hero: 'Hayate',
            tier: 'SSS',
            image: '/data/skins/hayate_q.jpg',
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

    monitor = new SystemLoadMonitor({ autoStart: false });
    renderQueue = new AdaptiveRenderQueue({
      monitor,
      autoStartMonitor: false,
      runRenderJob: async (renderPayload) => {
        if (typeof mockRenderHandler === 'function') {
          return mockRenderHandler(renderPayload);
        }
        return {
          export_url: '/data/exports/mock_poster.jpg',
          filename: 'mock_poster.jpg',
          width: 1200,
          height: 800,
          formula: '6-9-10',
          skin_count: Array.isArray(renderPayload.skins) ? renderPayload.skins.length : 1,
        };
      },
    });

    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
      matcher,
      renderQueue,
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const admRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'admin@p13.local', password: 'AdminPass#2026' },
    });
    assert.equal(admRes.status, 200);
    adminCookie = cookieOf(admRes);

    // Turn Limit Mode ON with 500 VND/skin + give users credits & balance
    await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: {
        enabled: true,
        render_price_vnd: 500,
        default_new_user_poster_credits: 0,
        default_new_user_garena_daily: 0,
        free_edit_max_count: 1,
        free_edit_window_hours: 24,
      },
    });

    const uARes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'usera@p13.local', password: 'UserPass#2026' },
    });
    assert.equal(uARes.status, 200);
    userACookie = cookieOf(uARes);
    userAId = uARes.json.user.id;

    const uBRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'userb@p13.local', password: 'UserPass#2026' },
    });
    assert.equal(uBRes.status, 200);
    userBCookie = cookieOf(uBRes);

    await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: {
        id: userAId,
        wallet_action: 'set',
        amount_vnd: 50000,
        credits_action: 'set',
        credits_amount: 5,
        note: 'Seed p13 userA',
      },
    });
  });

  after(async () => {
    renderQueue.close();
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.closeDb();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  function makePayload(name, extra = {}) {
    return {
      account_name: name,
      save_db: false,
      payment_method: 'credit',
      skins: [{ uid: 'sk_1', id: sampleSkin.id, name: sampleSkin.name, tier: 'SSS', image: sampleSkin.image }],
      profile: { rank_full_url: sampleSkin.image },
      ...extra,
    };
  }

  it('blocks regular users on /api/render/enqueue without profile screenshot (400 PROFILE_IMAGE_REQUIRED)', async () => {
    const rBlock = await reqJson(port, 'POST', '/api/render/enqueue', {
      cookie: userACookie,
      body: makePayload('No_Profile_Blocked', { profile: {} }),
    });
    assert.equal(rBlock.status, 400);
    assert.equal(rBlock.json.ok, false);
    assert.equal(rBlock.json.code, 'PROFILE_IMAGE_REQUIRED');
  });

  it('enforces Admin-only queue endpoints, saves thresholds, and prevents cross-user IDOR on jobs', async () => {
    const rUnauth = await reqJson(port, 'GET', '/api/admin/queue/status');
    assert.equal(rUnauth.status, 401);

    const rUserDeny = await reqJson(port, 'GET', '/api/admin/queue/status', { cookie: userACookie });
    assert.equal(rUserDeny.status, 403);

    const rSet = await reqJson(port, 'POST', '/api/admin/queue/settings', {
      cookie: adminCookie,
      body: {
        max_concurrent_normal: 2,
        max_concurrent_throttled: 1,
        cpu_high_pct: 85,
        cpu_sustain_sec: 5,
        slow_render_sec: 6,
        max_pending_per_user: 3,
        admin_priority: true,
        scan_queue_on_high_cpu: true,
      },
    });
    assert.equal(rSet.status, 200);
    assert.equal(rSet.json.settings.max_concurrent_normal, 2);
    assert.equal(rSet.json.settings.max_pending_per_user, 3);

    // Enqueue a job as userA -> userB cannot view or cancel it
    mockRenderHandler = null;
    const enq = await reqJson(port, 'POST', '/api/render/enqueue', {
      cookie: userACookie,
      body: makePayload('Acc_IDOR_Check'),
    });
    assert.equal(enq.status, 200);
    assert.ok(enq.json.job.order_code.startsWith('Order_'));
    const jobId = enq.json.job.id;

    const rIdorView = await reqJson(port, 'GET', `/api/render/jobs/get?id=${encodeURIComponent(jobId)}`, {
      cookie: userBCookie,
    });
    assert.equal(rIdorView.status, 403);

    const rIdorCancel = await reqJson(port, 'POST', '/api/render/jobs/cancel', {
      cookie: userBCookie,
      body: { id: jobId },
    });
    assert.equal(rIdorCancel.status, 403);

    const doneData = await waitForJobTerminal(port, userACookie, jobId);
    assert.equal(doneData.job.status, 'done');
    assert.equal(doneData.job.step, 4);
  });

  it('runs 2 jobs concurrently in normal mode, caps user at 3 active jobs, prioritizes Admin, and refunds 100% on cancel', async () => {
    monitor.setTestOverride({ cpuPct: 25, sustainedHighSec: 0, avgRenderMs: 1200 });
    const releases = [];
    const startedNames = [];

    mockRenderHandler = async (rp) => {
      startedNames.push(rp.account_name);
      await new Promise((resolve) => releases.push(resolve));
      return {
        export_url: '/data/exports/mock_ok.jpg',
        filename: `${rp.account_name}.jpg`,
        width: 1000,
        height: 700,
        formula: '6-9-10',
        skin_count: 1,
      };
    };

    const creditsBefore = db.getUserQuotaStatus(userAId).poster_credits;

    // Enqueue 3 jobs for userA (cap = 3)
    const j1 = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: userACookie, body: makePayload('U1') });
    const j2 = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: userACookie, body: makePayload('U2') });
    const j3 = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: userACookie, body: makePayload('U3') });
    assert.equal(j1.status, 200);
    assert.equal(j2.status, 200);
    assert.equal(j3.status, 200);

    // 4th job for userA is rejected with 429 (cap = 3)
    const j4 = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: userACookie, body: makePayload('U4_Blocked') });
    assert.equal(j4.status, 429);
    assert.equal(j4.json.queue_full, true);

    // Wait briefly so U1 & U2 enter processing while U3 waits in FIFO queue
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(startedNames, ['U1', 'U2']);

    // Admin enqueues while U3 is queued -> Admin job gets priority ahead of U3
    const jAdm = await reqJson(port, 'POST', '/api/render/enqueue', {
      cookie: adminCookie,
      body: makePayload('ADM_PRIO'),
    });
    assert.equal(jAdm.status, 200);

    // UserA cancels queued job U3 -> must refund 1 credit immediately!
    const creditsBeforeCancel = db.getUserQuotaStatus(userAId).poster_credits;
    assert.equal(creditsBeforeCancel, creditsBefore - 3);

    const cancelRes = await reqJson(port, 'POST', '/api/render/jobs/cancel', {
      cookie: userACookie,
      body: { id: j3.json.job.id },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.refunded, true);
    assert.equal(cancelRes.json.quota.poster_credits, creditsBefore - 2);

    // Release U1, U2, then ADM_PRIO
    while (releases.length > 0) releases.shift()();
    await new Promise((r) => setTimeout(r, 60));
    while (releases.length > 0) releases.shift()();

    const admDone = await waitForJobTerminal(port, adminCookie, jAdm.json.job.id);
    assert.equal(admDone.job.status, 'done');
    assert.ok(startedNames.includes('ADM_PRIO'));
    assert.ok(!startedNames.includes('U3'));
  });

  it('auto-throttles to 1 concurrent render & queues scans FIFO when CPU >= 85% > 5s or render latency > 6s', async () => {
    // 1. Simulate sustained high CPU (92% for 6s) -> effective concurrency drops from 2 to 1
    monitor.setTestOverride({ cpuPct: 92, sustainedHighSec: 6, avgRenderMs: 1500 });
    assert.equal(renderQueue.getEffectiveConcurrency(), 1);

    const releases = [];
    const started = [];
    mockRenderHandler = async (rp) => {
      started.push(rp.account_name);
      await new Promise((resolve) => releases.push(resolve));
      return { export_url: '/data/exports/t.jpg', filename: 't.jpg', width: 800, height: 600, formula: '6-9-10' };
    };

    const a = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: adminCookie, body: makePayload('T1') });
    const b = await reqJson(port, 'POST', '/api/render/enqueue', { cookie: adminCookie, body: makePayload('T2') });
    await new Promise((r) => setTimeout(r, 60));
    // Only 1 job may run concurrently under high CPU!
    assert.deepEqual(started, ['T1']);

    // Verify scan gate also serializes 1-by-1 under high CPU
    const scanOrder = [];
    let releaseScan1;
    const pScan1 = renderQueue.withScanGate(async () => {
      scanOrder.push('scan1-start');
      await new Promise((r) => {
        releaseScan1 = r;
      });
      scanOrder.push('scan1-end');
    });
    const pScan2 = renderQueue.withScanGate(async () => {
      scanOrder.push('scan2-start');
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(scanOrder, ['scan1-start']);
    releaseScan1();
    await Promise.all([pScan1, pScan2]);
    assert.deepEqual(scanOrder, ['scan1-start', 'scan1-end', 'scan2-start']);

    // Release T1 and T2
    while (releases.length > 0) releases.shift()();
    await new Promise((r) => setTimeout(r, 60));
    while (releases.length > 0) releases.shift()();
    await waitForJobTerminal(port, adminCookie, a.json.job.id);
    await waitForJobTerminal(port, adminCookie, b.json.job.id);

    // 2. Simulate normal CPU (30%) but slow average render latency (7500ms > 6000ms) -> still throttled to 1!
    monitor.setTestOverride({ cpuPct: 30, sustainedHighSec: 0, avgRenderMs: 7500 });
    assert.equal(renderQueue.getEffectiveConcurrency(), 1);

    // 3. Back to healthy CPU (30%) & fast latency (1800ms) -> restores normal 2 concurrency!
    monitor.setTestOverride({ cpuPct: 30, sustainedHighSec: 0, avgRenderMs: 1800 });
    assert.equal(renderQueue.getEffectiveConcurrency(), 2);
  });

  it('recovers unfinished SQLite jobs automatically after simulated server restart without double-charging', async () => {
    monitor.setTestOverride({ cpuPct: 20, sustainedHighSec: 0, avgRenderMs: 1000 });
    // Simulate a job persisted in SQLite that was interrupted mid-processing before restart
    const orphanJob = db.createRenderJob({
      user_id: userAId,
      user_email: 'usera@p13.local',
      account_name: 'Recovered_After_Restart',
      priority: 0,
      billable_count: 1,
      payload: {
        renderPayload: makePayload('Recovered_After_Restart'),
        save_db: false,
        account_name: 'Recovered_After_Restart',
      },
      billing_meta: { used_source: 'credit', used_credit: true, charged_vnd: 0 },
    });
    db.claimRenderJobForProcessing(orphanJob.id);

    // Simulate new server instance booting up and calling recoverOnStartup()
    const recoveredRunOrder = [];
    const rebootedQueue = new AdaptiveRenderQueue({
      monitor,
      autoStartMonitor: false,
      runRenderJob: async (rp) => {
        recoveredRunOrder.push(rp.account_name);
        return { export_url: '/data/exports/rec.jpg', filename: 'rec.jpg', width: 900, height: 600, formula: '6-9-10' };
      },
    });

    try {
      const recStats = rebootedQueue.recoverOnStartup();
      assert.equal(recStats.resumed, 1);
      assert.equal(recStats.refunded, 0);

      // Wait for recovered job to complete
      const deadline = Date.now() + 3000;
      let finalJob = db.getRenderJob(orphanJob.id);
      while (finalJob.status !== 'done' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 30));
        finalJob = db.getRenderJob(orphanJob.id);
      }
      assert.equal(finalJob.status, 'done');
      assert.deepEqual(recoveredRunOrder, ['Recovered_After_Restart']);
    } finally {
      rebootedQueue.close();
    }
  });

  it('refunds 100% VND wallet automatically when a queued render job throws an error', async () => {
    monitor.setTestOverride({ cpuPct: 20, sustainedHighSec: 0, avgRenderMs: 1000 });
    mockRenderHandler = async () => {
      throw new Error('Simulated renderer crash');
    };

    const beforeVnd = db.getUserQuotaStatus(userAId).balance_vnd;
    const enq = await reqJson(port, 'POST', '/api/render/enqueue', {
      cookie: userACookie,
      body: makePayload('Fail_Refund_Test', { payment_method: 'wallet' }),
    });
    assert.equal(enq.status, 200);
    // Deducted 500 VND immediately on enqueue
    assert.equal(enq.json.quota.balance_vnd, beforeVnd - 500);

    const failedData = await waitForJobTerminal(port, userACookie, enq.json.job.id);
    assert.equal(failedData.job.status, 'failed');
    // Refunded 100% back to beforeVnd!
    assert.equal(failedData.quota.balance_vnd, beforeVnd);
  });
});
