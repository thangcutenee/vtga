import { parentPort, workerData } from 'node:worker_threads';
import { UPLOAD_IMAGE_LIMITS } from '../http/upload-guard.js';
import { openImage } from '../pil/index.js';
import { SkinMatcher } from '../processor/matcher.js';
import { scanScreenshotOne } from '../processor/scan.js';
import { clearAssetCache } from '../renderer/asset-cache.js';
import { renderPoster } from '../renderer/render.js';

const matcher = workerData?.sharedSnapshot
  ? new SkinMatcher({ sharedSnapshot: workerData.sharedSnapshot })
  : new SkinMatcher();

let nextOcrId = 1;
const pendingOcr = new Map();

/**
 * Proxy OCR pool that forwards PNG buffers to the main thread's centralized WinOcrPool
 * by transferring the underlying ArrayBuffer zero-copy across postMessage.
 */
const mainThreadOcrProxy = {
  recognizeWordsFromPngBuffer(pngBuffer) {
    return new Promise((resolve, reject) => {
      const ocrId = nextOcrId++;
      pendingOcr.set(ocrId, { resolve, reject });
      let u8;
      if (
        !Buffer.isBuffer(pngBuffer) &&
        pngBuffer instanceof Uint8Array &&
        pngBuffer.byteOffset === 0 &&
        pngBuffer.byteLength === pngBuffer.buffer.byteLength &&
        !(pngBuffer.buffer instanceof SharedArrayBuffer)
      ) {
        u8 = pngBuffer;
      } else {
        const src =
          pngBuffer instanceof Uint8Array
            ? pngBuffer
            : new Uint8Array(pngBuffer);
        u8 = new Uint8Array(src.byteLength);
        u8.set(src);
      }
      try {
        parentPort.postMessage({ type: 'ocr', ocrId, png: u8 }, [u8.buffer]);
      } catch {
        parentPort.postMessage({ type: 'ocr', ocrId, png: u8 });
      }
    });
  },
};

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'ocrResult') {
    const p = pendingOcr.get(msg.ocrId);
    if (p) {
      pendingOcr.delete(msg.ocrId);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.words || []);
    }
    return;
  }

  if (msg.type === 'reload') {
    try {
      clearAssetCache();
      if (msg.sharedSnapshot) {
        matcher.applySharedSnapshot(msg.sharedSnapshot);
      } else {
        matcher.reload();
      }
    } catch {
      // ignore reload errors
    }
    return;
  }

  if (msg.type === 'scan') {
    const { jobId, rawBytes, mode, readCurr } = msg;
    try {
      const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
      const im = await openImage(buf, UPLOAD_IMAGE_LIMITS);
      const result = await scanScreenshotOne(im, matcher, mode, readCurr, mainThreadOcrProxy);
      parentPort.postMessage({ type: 'jobResult', jobId, result });
    } catch (err) {
      parentPort.postMessage({ type: 'jobResult', jobId, error: err?.message || String(err) });
    }
    return;
  }

  if (msg.type === 'render') {
    const { jobId, payload } = msg;
    try {
      const result = await renderPoster(payload);
      parentPort.postMessage({ type: 'jobResult', jobId, result });
    } catch (err) {
      parentPort.postMessage({ type: 'jobResult', jobId, error: err?.message || String(err) });
    }
  }
});
