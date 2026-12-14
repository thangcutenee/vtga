/**
 * AoV Poster Studio v2 — End-to-End Backend Performance Benchmark Suite
 *
 * Measures:
 *   (a) 1,000 SQLite WAL session & account lookups (prepared-stmt WAL vs RAM session cache)
 *   (b) 100 SharedArrayBuffer 780-skin L1 matches (8x-unrolled early-exit kernel)
 *   (c) In-memory WinRT OCR call latency (zero disk I/O)
 *   (d) 6 concurrent screenshot scans via ImageWorkerPool (+ main-thread event-loop lag)
 *   (e) 24-skin Poster Render cold vs warm LRU asset-cache latency & memory delta
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import {
  CATALOG_PATH,
  EXPORTS_DIR,
  MAX_IMAGE_JOBS,
  PROJECT_ROOT,
  SESSION_CROPS_DIR,
} from '../src/config.js';
import {
  closeDb,
  createSession,
  getSessionUser,
  initDb,
  invalidateSessionCache,
  listAccounts,
  registerUserAsync,
  saveOrUpdateAccount,
  setActiveDbPath,
} from '../src/db/database.js';
import { defaultOcrPool } from '../src/ocr/win-ocr.js';
import { openImage } from '../src/pil/index.js';
import { SkinMatcher } from '../src/processor/matcher.js';
import { clearAssetCache } from '../src/renderer/asset-cache.js';
import { renderPoster } from '../src/renderer/render.js';
import { ImageWorkerPool } from '../src/workers/pool.js';

try {
  GlobalFonts.registerFromPath('C:\\Windows\\Fonts\\arialbd.ttf', 'BenchArialBold');
} catch {
  // ignore if font missing
}

function fmtMs(ms) {
  return ms < 10 ? `${ms.toFixed(2)} ms` : `${ms.toFixed(1)} ms`;
}

function fmtMB(bytes) {
  const sign = bytes >= 0 ? '+' : '';
  return `${sign}${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function snapshotDirFiles(dir) {
  if (!fs.existsSync(dir)) return new Set();
  return new Set(fs.readdirSync(dir));
}

function cleanupNewFiles(dir, beforeSet) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (!beforeSet.has(name)) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
  }
}

async function runBenchmarks() {
  console.log('======================================================================');
  console.log(' AoV Poster Studio v2 — Backend Performance Benchmark Suite');
  console.log('======================================================================');

  const tmpBenchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-bench-'));
  const beforeCrops = snapshotDirFiles(SESSION_CROPS_DIR);
  const beforeExports = snapshotDirFiles(EXPORTS_DIR);
  let workerPool = null;

  try {
    // -----------------------------------------------------------------------
    // (a) 1,000 SQLite WAL session & account lookups (isolated temp WAL DB)
    // -----------------------------------------------------------------------
    setActiveDbPath(path.join(tmpBenchDir, 'bench_studio.db'));
    initDb({ runAutoBackup: false });

    const [benchUser] = await registerUserAsync('bench@studio.local', 'BenchPass#2026');
    const sessionTok = createSession(benchUser.id, { ip: '127.0.0.1', userAgent: 'Bench/2.0' });
    for (let i = 0; i < 12; i++) {
      saveOrUpdateAccount(
        '',
        `Bench Poster ${i + 1}`,
        { export_url: `/data/exports/nonexistent_${i}.jpg`, width: 2200, height: 1400, formula: '12-15-16' },
        { skins: [{ id: 'skin_0001', selected: true }] },
        benchUser.id,
        benchUser.email
      );
    }

    // Warm up statements once
    invalidateSessionCache();
    getSessionUser(sessionTok);
    listAccounts(benchUser.id);

    // 1,000 uncached SQLite WAL prepared-statement session JOIN lookups
    const tWalSess0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      invalidateSessionCache();
      const u = getSessionUser(sessionTok);
      if (!u) throw new Error('Expected valid session user');
    }
    const walSessMs = performance.now() - tWalSess0;

    // 1,000 RAM session-cache lookups
    getSessionUser(sessionTok);
    const tRamSess0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      const u = getSessionUser(sessionTok);
      if (!u) throw new Error('Expected cached session user');
    }
    const ramSessMs = performance.now() - tRamSess0;

    // 1,000 SQLite WAL prepared-statement account list queries (12 rows each)
    const tAcc0 = performance.now();
    for (let i = 0; i < 1000; i++) {
      const accs = listAccounts(benchUser.id);
      if (accs.length !== 12) throw new Error('Expected 12 accounts');
    }
    const walAccMs = performance.now() - tAcc0;

    console.log(
      `[a] SQLite WAL 1,000 lookups:` +
        `\n    - 1,000 WAL prepared-stmt session JOINs : ${fmtMs(walSessMs)} (${((walSessMs * 1000) / 1000).toFixed(1)} µs/op)` +
        `\n    - 1,000 RAM session-cache hits          : ${fmtMs(ramSessMs)} (${((ramSessMs * 1000) / 1000).toFixed(2)} µs/op)` +
        `\n    - 1,000 WAL prepared-stmt listAccounts  : ${fmtMs(walAccMs)} (${((walAccMs * 1000) / 1000).toFixed(1)} µs/op)`
    );

    // -----------------------------------------------------------------------
    // (b) 100 SharedArrayBuffer 780-skin L1 matches
    // -----------------------------------------------------------------------
    const mainMatcher = new SkinMatcher();
    const sharedSnap = mainMatcher.exportSharedSnapshot();
    const sabMatcher = new SkinMatcher({ sharedSnapshot: sharedSnap });
    const skinCount = sabMatcher.catalog.skins.length;

    const sampleSkin = sabMatcher.catalog.skins[Math.min(250, skinCount - 1)];
    const sampleSkinPath = path.join(PROJECT_ROOT, sampleSkin.image.replace(/^\/+/, ''));
    const sampleCardIm = (await openImage(sampleSkinPath)).convert('RGB');

    // Warm up JIT
    await sabMatcher.matchCard(sampleCardIm);

    const tMatch0 = performance.now();
    for (let i = 0; i < 100; i++) {
      const [m] = await sabMatcher.matchCard(sampleCardIm);
      if (!m || m.id !== sampleSkin.id) {
        throw new Error(`Match mismatch: expected ${sampleSkin.id}, got ${m?.id}`);
      }
    }
    const match100Ms = performance.now() - tMatch0;
    console.log(
      `[b] SharedArrayBuffer L1 Matcher (${skinCount} skins, SAB ${(sharedSnap.sab.byteLength / 1024).toFixed(0)} KB):` +
        `\n    - 100 full card matches (crop+resize+grade+L1) : ${fmtMs(match100Ms)} (${fmtMs(match100Ms / 100)}/card)`
    );

    // -----------------------------------------------------------------------
    // (c) In-memory WinRT OCR call latency (zero disk I/O)
    // -----------------------------------------------------------------------
    const ocrCanvas = createCanvas(420, 110);
    const ocrCtx = ocrCanvas.getContext('2d');
    ocrCtx.fillStyle = '#000000';
    ocrCtx.fillRect(0, 0, 420, 110);
    ocrCtx.fillStyle = '#FFFFFF';
    ocrCtx.font = 'bold 52px BenchArialBold, Arial';
    ocrCtx.fillText('TOP 184 520 END', 20, 74);
    const ocrPng = ocrCanvas.toBuffer('image/png');

    // Cold spawn + first call
    const tOcrCold0 = performance.now();
    const coldWords = await defaultOcrPool.recognizeWordsFromPngBuffer(ocrPng);
    const ocrColdMs = performance.now() - tOcrCold0;
    if (coldWords.length < 2) throw new Error('Expected OCR words');

    // Warm calls average over 5 runs
    const warmRuns = 5;
    const tOcrWarm0 = performance.now();
    for (let i = 0; i < warmRuns; i++) {
      await defaultOcrPool.recognizeWordsFromPngBuffer(ocrPng);
    }
    const ocrWarmAvgMs = (performance.now() - tOcrWarm0) / warmRuns;
    console.log(
      `[c] Zero-Disk In-Memory WinRT OCR:` +
        `\n    - Cold worker startup + 1st OCR : ${fmtMs(ocrColdMs)}` +
        `\n    - Warm in-memory B64 OCR (avg)  : ${fmtMs(ocrWarmAvgMs)}/call (0 temp files)`
    );

    // -----------------------------------------------------------------------
    // (d) 6 concurrent screenshot scans via ImageWorkerPool
    // -----------------------------------------------------------------------
    const fixturesDir = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'screens');
    const shopBuf = fs.readFileSync(path.join(fixturesDir, 'shop_grid.jpg'));
    const profBuf = fs.readFileSync(path.join(fixturesDir, 'profile.jpg'));
    const bagBuf = fs.readFileSync(path.join(fixturesDir, 'bag_items.jpg'));

    const poolSize = Math.min(4, Math.max(2, MAX_IMAGE_JOBS));
    workerPool = new ImageWorkerPool(poolSize, defaultOcrPool, mainMatcher);

    let maxLagMs = 0;
    let lastTick = performance.now();
    const lagTimer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 20;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 20);

    const tScan0 = performance.now();
    const scanResults = await Promise.all([
      workerPool.runScan(shopBuf, 'auto', false),
      workerPool.runScan(profBuf, 'auto', false),
      workerPool.runScan(bagBuf, 'auto', false),
      workerPool.runScan(shopBuf, 'auto', false),
      workerPool.runScan(profBuf, 'auto', false),
      workerPool.runScan(bagBuf, 'auto', false),
    ]);
    const scan6Ms = performance.now() - tScan0;
    clearInterval(lagTimer);
    if (scanResults.length !== 6) throw new Error('Expected 6 scan results');

    console.log(
      `[d] 6 Concurrent Screenshot Scans (workers=${poolSize}, SharedArrayBuffer zero-JSON spawn):` +
        `\n    - Total wall time               : ${fmtMs(scan6Ms)} (${fmtMs(scan6Ms / 6)}/screenshot)` +
        `\n    - Main event-loop max lag       : ${fmtMs(maxLagMs)}`
    );

    // -----------------------------------------------------------------------
    // (e) 24-skin Poster Render cold vs warm LRU asset-cache latency & RSS delta
    // -----------------------------------------------------------------------
    const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    const skins24 = (catalog.skins || []).slice(0, 24);
    const effects2 = (catalog.effects || []).slice(0, 2);
    const renderPayload = {
      skins: skins24,
      effects: effects2,
      items: [
        { image: '/data/items/da_quy.png', qty: '3' },
        { image: '/data/items/the_doi_ten.png', qty: '12' },
      ],
      profile: {
        heroes_count: '118',
        skins_count: '420',
        gold_text: '184K',
        qh_text: '2500',
      },
      evo_badges_by_id: Object.fromEntries((catalog.evo_badges || []).map((b) => [b.id, b.image])),
      top_badges_by_id: Object.fromEntries((catalog.top_badges || []).map((b) => [b.id, b.image])),
      show_profile: true,
      base_n: 8,
      card_width: 220,
      lightroom_enabled: true,
      print_memo: true,
      memo_text: 'BENCHMARK VIP #24',
      format: 'jpg',
    };

    clearAssetCache();
    const rssBeforeCold = process.memoryUsage().rss;
    const tRenderCold0 = performance.now();
    const coldRender = await renderPoster(renderPayload);
    const renderColdMs = performance.now() - tRenderCold0;
    const rssAfterCold = process.memoryUsage().rss;

    const rssBeforeWarm = process.memoryUsage().rss;
    const tRenderWarm0 = performance.now();
    const warmRender = await renderPoster(renderPayload);
    const renderWarmMs = performance.now() - tRenderWarm0;
    const rssAfterWarm = process.memoryUsage().rss;

    console.log(
      `[e] 24-Skin Poster Render (${coldRender.width}x${coldRender.height}, formula ${coldRender.formula}):` +
        `\n    - Cold asset-cache render       : ${fmtMs(renderColdMs)} (RSS delta ${fmtMB(rssAfterCold - rssBeforeCold)})` +
        `\n    - Warm LRU asset-cache render   : ${fmtMs(renderWarmMs)} (${(renderColdMs / Math.max(renderWarmMs, 0.1)).toFixed(2)}x speedup, RSS delta ${fmtMB(rssAfterWarm - rssBeforeWarm)})`
    );

    for (const r of [coldRender, warmRender]) {
      const p = path.join(PROJECT_ROOT, r.export_url.replace(/^\/+/, ''));
      fs.rmSync(p, { force: true });
    }
    console.log('======================================================================');
  } finally {
    if (workerPool) await workerPool.close();
    defaultOcrPool.close();
    closeDb();
    setActiveDbPath(null);
    cleanupNewFiles(SESSION_CROPS_DIR, beforeCrops);
    cleanupNewFiles(EXPORTS_DIR, beforeExports);
    fs.rmSync(tmpBenchDir, { recursive: true, force: true });
  }
}

runBenchmarks().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
