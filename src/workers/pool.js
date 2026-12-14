import { Worker } from 'node:worker_threads';
import { MAX_IMAGE_JOBS } from '../config.js';
import { logger } from '../logger.js';
import { defaultOcrPool } from '../ocr/win-ocr.js';
import { SkinMatcher } from '../processor/matcher.js';

const WORKER_URL = new URL('./image-job.js', import.meta.url);

export class ImageWorkerPool {
  /**
   * @param {number} [size]
   * @param {import('../ocr/win-ocr.js').WinOcrPool} [ocrPool]
   * @param {SkinMatcher | ReturnType<SkinMatcher['exportSharedSnapshot']> | null} [matcherOrSnapshot]
   */
  constructor(size = MAX_IMAGE_JOBS, ocrPool = defaultOcrPool, matcherOrSnapshot = null) {
    this.size = Math.max(1, size);
    this.ocrPool = ocrPool;
    this._matcher =
      matcherOrSnapshot && typeof matcherOrSnapshot.exportSharedSnapshot === 'function'
        ? matcherOrSnapshot
        : null;
    this._sharedSnapshot =
      matcherOrSnapshot && !this._matcher && matcherOrSnapshot.sab ? matcherOrSnapshot : null;
    this._workers = [];
    this._idle = [];
    this._queue = [];
    this._nextJobId = 1;
    this._closed = false;
  }

  _getCurrentSnapshot() {
    if (this._sharedSnapshot) return this._sharedSnapshot;
    if (this._matcher) {
      return this._matcher.exportSharedSnapshot();
    }
    this._matcher = new SkinMatcher();
    this._sharedSnapshot = this._matcher.exportSharedSnapshot();
    return this._sharedSnapshot;
  }

  _spawnWorker() {
    const sharedSnapshot = this._getCurrentSnapshot();
    const worker = new Worker(WORKER_URL, {
      workerData: { sharedSnapshot },
    });
    const entry = { worker, currentJob: null };

    worker.on('message', async (msg) => {
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ocr') {
        try {
          const words = await this.ocrPool.recognizeWordsFromPngBuffer(msg.png);
          worker.postMessage({ type: 'ocrResult', ocrId: msg.ocrId, words });
        } catch (err) {
          worker.postMessage({ type: 'ocrResult', ocrId: msg.ocrId, error: err?.message || String(err) });
        }
        return;
      }

      if (msg.type === 'jobResult') {
        const job = entry.currentJob;
        entry.currentJob = null;
        this._releaseWorker(entry);
        if (job) {
          if (msg.error) job.reject(new Error(msg.error));
          else job.resolve(msg.result);
        }
      }
    });

    worker.on('error', (err) => {
      logger.error('Image worker error', err);
      const job = entry.currentJob;
      entry.currentJob = null;
      this._removeWorker(entry);
      if (job) job.reject(err);
      this._drainQueue();
    });

    worker.on('exit', (code) => {
      const job = entry.currentJob;
      entry.currentJob = null;
      this._removeWorker(entry);
      if (job && !this._closed) {
        job.reject(new Error(`Image worker exited unexpectedly (code ${code})`));
      }
      this._drainQueue();
    });

    this._workers.push(entry);
    return entry;
  }

  _removeWorker(entry) {
    const idx = this._workers.indexOf(entry);
    if (idx !== -1) this._workers.splice(idx, 1);
    const iIdx = this._idle.indexOf(entry);
    if (iIdx !== -1) this._idle.splice(iIdx, 1);
  }

  _releaseWorker(entry) {
    if (this._closed) {
      entry.worker.terminate().catch(() => {});
      return;
    }
    if (this._queue.length > 0) {
      const next = this._queue.shift();
      this._dispatch(entry, next);
    } else {
      this._idle.push(entry);
    }
  }

  _drainQueue() {
    if (this._closed) return;
    while (this._queue.length > 0) {
      let entry = this._idle.pop();
      if (!entry && this._workers.length < this.size) {
        entry = this._spawnWorker();
      }
      if (!entry) break;
      const next = this._queue.shift();
      this._dispatch(entry, next);
    }
  }

  _dispatch(entry, job) {
    entry.currentJob = job;
    if (job.transferList && job.transferList.length > 0) {
      try {
        entry.worker.postMessage(job.message, job.transferList);
        return;
      } catch {
        // fallback to structured clone if buffer is non-transferable
      }
    }
    entry.worker.postMessage(job.message);
  }

  _enqueue(message, transferList = null) {
    if (this._closed) {
      return Promise.reject(new Error('ImageWorkerPool is closed'));
    }
    return new Promise((resolve, reject) => {
      const jobId = this._nextJobId++;
      const job = { jobId, message: { ...message, jobId }, transferList, resolve, reject };
      this._queue.push(job);
      this._drainQueue();
    });
  }

  runScan(rawBytes, mode = 'auto', readCurr = false) {
    const src = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
    const owned = new Uint8Array(src.byteLength);
    owned.set(src);
    return this._enqueue({ type: 'scan', rawBytes: owned, mode, readCurr }, [owned.buffer]);
  }

  runRender(payload) {
    return this._enqueue({ type: 'render', payload });
  }

  broadcastReload(sharedSnapshot = null) {
    const snap =
      sharedSnapshot ||
      (this._matcher ? this._matcher.exportSharedSnapshot() : null);
    if (snap) {
      this._sharedSnapshot = snap;
    }
    for (const entry of this._workers) {
      try {
        entry.worker.postMessage({ type: 'reload', sharedSnapshot: snap });
      } catch {
        // ignore
      }
    }
  }

  async close() {
    this._closed = true;
    while (this._queue.length > 0) {
      this._queue.shift().reject(new Error('ImageWorkerPool closed'));
    }
    const workers = [...this._workers];
    this._workers = [];
    this._idle = [];
    await Promise.allSettled(workers.map((e) => e.worker.terminate()));
  }
}
