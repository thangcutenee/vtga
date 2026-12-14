import fs from 'node:fs';
import http from 'node:http';
import {
  DATA_DIR,
  MAX_IMAGE_JOBS,
  PORT,
  PUBLIC_DIR,
} from './src/config.js';
import {
  canAccessSavedAsset,
  canAccessSavedPoster,
  cleanupServerStorage,
  closeDb,
  getSessionUser,
  initDb,
  migrateSavedAssetsByOwner,
  runDailyAutoBackup,
} from './src/db/database.js';
import { createApp } from './src/http/app.js';
import { registerApiRoutes } from './src/http/routes/index.js';
import { getLanIp } from './src/http/utils.js';
import { logger } from './src/logger.js';
import { defaultOcrPool } from './src/ocr/win-ocr.js';
import { SkinMatcher } from './src/processor/matcher.js';
import { AdaptiveRenderQueue } from './src/queue/render-queue.js';
import { StorageMaintenanceScheduler } from './src/queue/storage-scheduler.js';
import { clearAssetCache } from './src/renderer/asset-cache.js';
import { ImageWorkerPool } from './src/workers/pool.js';

// Ensure base directories exist
fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

// Simple async semaphore matching Python IMAGE_JOB_SEMAPHORE
let activeImageJobs = 0;
const imageJobWaiters = [];

async function withImageSlot(fn) {
  if (activeImageJobs >= MAX_IMAGE_JOBS) {
    await new Promise((resolve) => imageJobWaiters.push(resolve));
  }
  activeImageJobs++;
  try {
    return await fn();
  } finally {
    activeImageJobs--;
    const next = imageJobWaiters.shift();
    if (next) next();
  }
}

const matcher = new SkinMatcher();

// Fast incremental startup (<150ms when signatures already match catalog)
initDb();
migrateSavedAssetsByOwner();
await matcher.ensureSignaturesReady();
cleanupServerStorage(matcher.catalog.skins || [], 1800, { vacuum: false });

const workerPool = new ImageWorkerPool(MAX_IMAGE_JOBS, defaultOcrPool, matcher);
const renderQueue = new AdaptiveRenderQueue({
  runRenderJob: (payload) => workerPool.runRender(payload),
  autoStartMonitor: true,
});
renderQueue.recoverOnStartup();

const storageScheduler = new StorageMaintenanceScheduler({
  getCatalogSkins: () => matcher.catalog.skins || [],
  isRenderIdle: () => renderQueue.getAdminStatus().queue.active_count === 0,
  autoStart: true,
});

const shutdownHooks = [
  () => storageScheduler.stop(),
  () => renderQueue.close(),
  () => workerPool.close(),
  () => defaultOcrPool.close(),
  () => closeDb(),
];
export function registerShutdownHook(fn) {
  shutdownHooks.push(fn);
}

// Schedule daily auto backup check every 6 hours (creates 1 zip/day, keeps 15)
const backupTimer = setInterval(() => {
  runDailyAutoBackup().catch(() => {});
}, 6 * 60 * 60 * 1000);
backupTimer.unref();

const app = createApp({
  getSessionUser,
  canAccessSavedPoster,
  canAccessSavedAsset,
  registerApiRoutes,
  withImageSlot,
  matcher,
  getCatalogSkins: () => matcher.catalog.skins || [],
  standardizeAllSkins: async () => {
    const res = await matcher.standardizeAllSkins();
    clearAssetCache();
    workerPool.broadcastReload(matcher.exportSharedSnapshot());
    return res;
  },
  onAfterRestore: () => {
    matcher.reload();
    clearAssetCache();
    workerPool.broadcastReload(matcher.exportSharedSnapshot());
  },
  onLibraryMutated: () => {
    clearAssetCache();
    workerPool.broadcastReload(matcher.exportSharedSnapshot());
  },
  runScanJob: (rawBytes, mode, readCurr) => workerPool.runScan(rawBytes, mode, readCurr),
  runRenderJob: (payload) => workerPool.runRender(payload),
  renderQueue,
  storageScheduler,
});
const server = http.createServer(app);
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    logger.error(
      `Cong ${PORT} dang bi chuong trinh khac su dung (EADDRINUSE). Hay tat server cu (7_DUNG_SERVER.bat) hoac doi PORT trong file .env.`
    );
    process.exit(1);
  }
  logger.error('HTTP server error', err);
  process.exit(1);
});

let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Nhan tin hieu ${signal} - dang tat server...`);
  clearInterval(backupTimer);

  const forceTimer = setTimeout(() => {
    logger.warn('Force exit sau 5s timeout shutdown.');
    process.exit(1);
  }, 5000);
  forceTimer.unref();

  await new Promise((resolve) => {
    server.close(() => resolve());
  });

  for (const hook of shutdownHooks) {
    try {
      await hook();
    } catch (err) {
      logger.error('Shutdown hook error', err);
    }
  }

  logger.info('Server da dung an toan.');
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGBREAK', () => gracefulShutdown('SIGBREAK'));

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason);
  process.exit(1);
});

server.listen({ host: '0.0.0.0', port: PORT, backlog: 512, exclusive: true }, () => {
  const lanIp = getLanIp();
  console.log(` -> Gioi han xu ly anh dong thoi: MAX_IMAGE_JOBS = ${MAX_IMAGE_JOBS}`);
  console.log('=========================================================');
  console.log(' AOV STUDIO PRO - SERVER DANG CHAY (Node.js v2026-12-06)');
  console.log(` -> Truy cap tren may nay:        http://localhost:${PORT}`);
  console.log(` -> Truy cap tu DT / May khac:    http://${lanIp}:${PORT}`);
  console.log(` -> Gioi han xu ly anh dong thoi: MAX_IMAGE_JOBS = ${MAX_IMAGE_JOBS}`);
  console.log('=========================================================');
  logger.info(
    `Server started on http://0.0.0.0:${PORT} (LAN http://${lanIp}:${PORT}, MAX_IMAGE_JOBS=${MAX_IMAGE_JOBS})`
  );
});
