import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { WinOcrPool } from '../src/ocr/win-ocr.js';

GlobalFonts.registerFromPath('C:\\Windows\\Fonts\\arialbd.ttf', 'ArialBoldTest');

describe('Phase 4: Windows WinRT OCR Pool', () => {
  it('recognizes numbers and text via persistent PowerShell WinRT worker and cleans up cleanly', async () => {
    const pool = new WinOcrPool(2);
    try {
      const canvas = createCanvas(420, 120);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 420, 120);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 54px ArialBoldTest, Arial';
      ctx.fillText('AOV 1234 567', 24, 78);

      const pngBuf = canvas.toBuffer('image/png');
      const words = await pool.recognizeWordsFromPngBuffer(pngBuf);
      const joined = words.map((w) => w[2]).join(' ');
      console.log('[OCR Test] words:', words);

      assert.ok(words.length >= 2, `Expected >=2 OCR words, got: ${JSON.stringify(words)}`);
      assert.match(joined, /1234/);
      assert.match(joined, /567/);

      // Second call reuses warm worker (should be fast!)
      const t0 = Date.now();
      const words2 = await pool.recognizeWordsFromPngBuffer(pngBuf);
      const dt = Date.now() - t0;
      console.log(`[OCR Test] warm call took ${dt}ms`);
      assert.ok(words2.length >= 2);

      const pidsBefore = pool.activePids;
      assert.ok(pidsBefore.length >= 1);

      pool.close();
      await new Promise((r) => setTimeout(r, 300));
      for (const pid of pidsBefore) {
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        assert.equal(alive, false, `Expected PowerShell OCR worker PID ${pid} to be terminated`);
      }
    } finally {
      pool.close();
    }
  });
});
