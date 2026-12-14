import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { MAX_IMAGE_JOBS, PROJECT_ROOT } from '../src/config.js';
import { defaultOcrPool } from '../src/ocr/win-ocr.js';
import { ImageWorkerPool } from '../src/workers/pool.js';

const FIXTURES_DIR = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'screens');

describe('Phase 7: Worker Threads Pool, OCR Bridge & Event Loop Responsiveness', () => {
  const pool = new ImageWorkerPool(Math.min(4, Math.max(2, MAX_IMAGE_JOBS)), defaultOcrPool);

  after(async () => {
    await pool.close();
    defaultOcrPool.close();
  });

  it('runs concurrent scans in worker_threads without blocking main event loop', async () => {
    const shopBuf = fs.readFileSync(path.join(FIXTURES_DIR, 'shop_grid.jpg'));
    const profBuf = fs.readFileSync(path.join(FIXTURES_DIR, 'profile.jpg'));
    const bagBuf = fs.readFileSync(path.join(FIXTURES_DIR, 'bag_items.jpg'));

    // Measure main-thread event loop lag while heavy scans run in workers
    let maxLagMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 20;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 20);

    const t0 = performance.now();
    const results = await Promise.all([
      pool.runScan(shopBuf, 'auto', false),
      pool.runScan(profBuf, 'auto', false),
      pool.runScan(bagBuf, 'auto', false),
      pool.runScan(shopBuf, 'auto', false),
      pool.runScan(profBuf, 'auto', false),
      pool.runScan(bagBuf, 'auto', false),
    ]);
    const elapsedMs = performance.now() - t0;
    clearInterval(timer);

    console.log(
      `[Worker Perf] 6 concurrent scans (workers=${pool.size}): total=${elapsedMs.toFixed(0)}ms (${(elapsedMs / 6).toFixed(0)}ms/img), main-thread maxLag=${maxLagMs.toFixed(1)}ms`
    );

    assert.equal(results[0].type, 'shop_grid');
    assert.equal(results[1].type, 'profile');
    assert.equal(results[2].type, 'bag_items');
    assert.ok(Array.isArray(results[0].skins));
    assert.ok(results[1].profile && typeof results[1].profile.full_screen_url === 'string');
    assert.ok(results[2].bag_items && typeof results[2].bag_items.da_quy === 'number');
    assert.ok(maxLagMs < 200, `Main event loop blocked too long: ${maxLagMs.toFixed(1)}ms`);
  });
});
