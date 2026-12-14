import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import {
  ALLOWED_DATA_SUBDIRS,
  DATA_DIR,
  PUBLIC_DIR,
} from '../config.js';
import { closeDb } from '../db/database.js';
import { logger } from '../logger.js';
import { hasDangerousRawPath, isSecureRequest } from './security.js';
import {
  convertImageBytes,
  getQueryParam,
  getSessionToken,
  getThumb,
  isWithinDir,
  makeEtag,
  normalizeReqPath,
  sendJson,
  sendRawBytes,
  serveFile,
} from './utils.js';

const SPA_ROUTES = new Set([
  '/',
  '/index.html',
  '/dashboard',
  '/tai-khoan',
  '/ghep-anh',
  '/anh-da-ghep',
  '/sua-vi-tri',
  '/kho-skin',
  '/train-xep-skin',
  '/cau-hinh',
  '/backup',
]);

const STATIC_PAGE_ROUTES = new Map([
  ['/dieu-khoan', 'dieu-khoan.html'],
]);

const ADMIN_SPA_ROUTES = new Set(['/dashboard', '/kho-skin', '/train-xep-skin', '/backup']);
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const hookedServers = new WeakSet();

// TODO(I-10): Remove 'unsafe-inline' from script-src once remaining static inline scripts/handlers in index.html are moved to external JS.
const CSP_HEADER = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

/**
 * Creates the Express 5 application.
 * Phase 2+ passes `deps` ({ getSessionUser, canAccessSavedPoster, registerApiRoutes, ... }).
 */
export function createApp(deps = {}) {
  const {
    getSessionUser = () => null,
    canAccessSavedPoster = () => true,
    canAccessSavedAsset = () => true,
    registerApiRoutes = null,
    withImageSlot = async (fn) => fn(),
  } = deps;

  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('case sensitive routing', true);

  // Release persistent SQLite WAL file handles synchronously on server.close() (Windows NTFS EBUSY guard)
  // and attach security headers on every response (I-10)
  app.use((req, res, next) => {
    const srv = req.socket?.server;
    if (srv && !hookedServers.has(srv)) {
      hookedServers.add(srv);
      srv.once('close', () => {
        try {
          closeDb();
        } catch {
          // ignore
        }
      });
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CSP_HEADER);
    if (isSecureRequest(req)) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Slow request logger (> 2000ms)
  app.use((req, res, next) => {
    const t0 = Date.now();
    res.on('finish', () => {
      const dt = Date.now() - t0;
      if (dt > 2000) {
        logger.warn(`Slow request (${dt}ms): ${req.method} ${req.originalUrl} -> ${res.statusCode}`);
      }
    });
    next();
  });

  // Validate raw path & normalize once for all routes (I-1, I-8)
  app.use((req, res, next) => {
    const qIdx = req.url.indexOf('?');
    const rawPath = qIdx === -1 ? req.url : req.url.slice(0, qIdx);
    req.rawPathOnly = rawPath;
    if (hasDangerousRawPath(rawPath)) {
      sendJson(res, { ok: false, error: 'Đường dẫn không hợp lệ' }, 400);
      return;
    }
    req.normPath = normalizeReqPath(rawPath);
    next();
  });

  // OPTIONS -> 204 with NO Access-Control-Allow-* headers (same-origin app, I-6)
  app.use((req, res, next) => {
    if (req.method === 'OPTIONS') {
      res.status(204);
      res.end();
      return;
    }
    next();
  });

  // Attach currentUser helper (reads latest role/status per request)
  app.use((req, _res, next) => {
    req.getCurrentUser = () => {
      if (req._cachedUser === undefined) {
        req._cachedUser = getSessionUser(getSessionToken(req));
      }
      return req._cachedUser;
    };
    next();
  });

  // Register modular API routes with centralized policy guard
  if (typeof registerApiRoutes === 'function') {
    registerApiRoutes(app, { ...deps, withImageSlot });
  }

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    sendJson(res, { ok: true, status: 'running' });
  });

  // GET SPA pages, /data/*, and static files
  app.get(/.*/, async (req, res, next) => {
    const normPath = req.normPath;
    const normLower =
      normPath.length > 1 && normPath.endsWith('/')
        ? normPath.replace(/\/+$/, '').toLowerCase()
        : normPath.toLowerCase();

    const staticPageFile = STATIC_PAGE_ROUTES.get(normLower);
    if (staticPageFile) {
      await serveFile(res, path.join(PUBLIC_DIR, staticPageFile), { noCache: true });
      return;
    }

    if (SPA_ROUTES.has(normLower)) {
      if (ADMIN_SPA_ROUTES.has(normLower)) {
        const pageU = req.getCurrentUser();
        if (pageU && pageU.role !== 'admin') {
          sendJson(res, { ok: false, error: 'Chức năng này chỉ dành cho tài khoản Admin' }, 403);
          return;
        }
      }
      // Reject non-canonical case on admin SPA routes (e.g. /KHO-SKIN, /BACKUP, /DASHBOARD)
      if (normPath !== normLower && ADMIN_SPA_ROUTES.has(normLower)) {
        sendJson(res, { ok: false, error: 'Not found' }, 404);
        return;
      }
      await serveFile(res, path.join(PUBLIC_DIR, 'index.html'), { noCache: true });
      return;
    }

    // GET /data/* static files with auth, whitelist, path traversal protection, ETag, thumbnail, format conversion
    if (normLower === '/data' || normLower.startsWith('/data/')) {
      const reqUser = req.getCurrentUser();
      if (!reqUser) {
        sendJson(res, { ok: false, error: 'Vui lòng đăng nhập để tiếp tục' }, 401);
        return;
      }

      // Block encoded/raw traversal patterns in raw path (I-8)
      const rawLower = String(req.rawPathOnly || '').toLowerCase();
      if (
        rawLower.includes('..') ||
        rawLower.includes('%2e') ||
        rawLower.includes('\\') ||
        rawLower.includes('%5c')
      ) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập tệp này' }, 403);
        return;
      }

      const rel = normPath.slice('/data/'.length).replace(/^\/+/, '');
      const parts = rel.split('/').filter(Boolean);
      const topDir = (parts[0] || '').toLowerCase();
      if (
        parts.length < 2 ||
        !ALLOWED_DATA_SUBDIRS.has(topDir) ||
        parts.some((p) => p.startsWith('.') || p.includes('\\'))
      ) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập tệp này' }, 403);
        return;
      }

      if (topDir === 'saved_posters' && !canAccessSavedPoster(rel, reqUser)) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập ảnh ghép này' }, 403);
        return;
      }

      if (topDir === 'saved_assets' && !canAccessSavedAsset(rel, reqUser)) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập tài nguyên này' }, 403);
        return;
      }

      let target = path.resolve(DATA_DIR, rel);
      if (!isWithinDir(target, DATA_DIR)) {
        sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập tệp này' }, 403);
        return;
      }

      const isFile = (p) => {
        try {
          return fs.statSync(p).isFile();
        } catch {
          return false;
        }
      };

      if (!isFile(target)) {
        const parsed = path.parse(target);
        for (const altExt of ['.jpg', '.jpeg', '.png', '.webp']) {
          const alt = path.join(parsed.dir, parsed.name + altExt);
          if (isFile(alt) && isWithinDir(alt, DATA_DIR)) {
            target = alt;
            break;
          }
        }
      }

      if (isFile(target)) {
        const dlName = getQueryParam(req, 'dl', '').trim() || null;
        let reqFmt = getQueryParam(req, 'fmt', '').toLowerCase().trim();
        if (!reqFmt && dlName) {
          const suf = path.extname(dlName).toLowerCase().replace(/^\./, '');
          if (['png', 'jpg', 'jpeg', 'webp'].includes(suf)) {
            reqFmt = suf === 'jpeg' ? 'jpg' : suf;
          }
        }

        const curExt = path.extname(target).toLowerCase().replace(/^\./, '');
        if (['png', 'jpg', 'webp'].includes(reqFmt) && curExt !== reqFmt) {
          const data = await withImageSlot(() => convertImageBytes(target, reqFmt));
          const ctype = reqFmt === 'png' ? 'image/png' : (reqFmt === 'webp' ? 'image/webp' : 'image/jpeg');
          sendRawBytes(res, data, ctype, { noCache: true, downloadName: dlName });
          return;
        }

        const tw = getQueryParam(req, 'w', '').trim();
        if (/^\d+$/.test(tw) && !dlName) {
          const clampedW = Math.max(64, Math.min(Number.parseInt(tw, 10), 1600));
          const tpath = await withImageSlot(() => getThumb(target, clampedW));
          if (tpath) {
            const tst = await fs.promises.stat(tpath, { bigint: true });
            const tetag = makeEtag(tst);
            if (req.headers['if-none-match'] === tetag) {
              res.status(304);
              res.setHeader('ETag', tetag);
              res.setHeader('Cache-Control', 'no-cache');
              res.setHeader('Content-Length', '0');
              res.end();
              return;
            }
            await serveFile(res, tpath, { noCache: false, etag: tetag });
            return;
          }
        }

        const st = await fs.promises.stat(target, { bigint: true });
        const etag = makeEtag(st);
        if (!dlName && req.headers['if-none-match'] === etag) {
          res.status(304);
          res.setHeader('ETag', etag);
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Content-Length', '0');
          res.end();
          return;
        }
        await serveFile(res, target, {
          noCache: Boolean(dlName),
          downloadName: dlName,
          etag: dlName ? null : etag,
        });
        return;
      }

      sendJson(res, { ok: false, error: 'Not found' }, 404);
      return;
    }

    // Public static files fallback (Vite hashed /assets/* & /webfonts/* served immutable + ETag + Br/Gzip)
    const relPub = normPath.replace(/^\/+/, '');
    const pubTarget = path.resolve(PUBLIC_DIR, relPub);
    if (isWithinDir(pubTarget, PUBLIC_DIR)) {
      let pubStat = null;
      try {
        const st = await fs.promises.stat(pubTarget, { bigint: true });
        if (st.isFile()) pubStat = st;
      } catch {
        // fall through to 404
      }
      if (pubStat) {
        const isImmutableBundle =
          normLower.startsWith('/assets/') ||
          normLower.startsWith('/bundle/') ||
          normLower.startsWith('/webfonts/');
        if (isImmutableBundle) {
          const etag = makeEtag(pubStat);
          if (req.headers['if-none-match'] === etag) {
            res.status(304);
            res.setHeader('ETag', etag);
            res.setHeader('Cache-Control', IMMUTABLE_CACHE_CONTROL);
            res.setHeader('Content-Length', '0');
            res.end();
            return;
          }
          await serveFile(res, pubTarget, {
            noCache: false,
            etag,
            cacheControl: IMMUTABLE_CACHE_CONTROL,
            compress: true,
          });
          return;
        }

        const ext = path.extname(pubTarget).toLowerCase();
        const isHtml = ext === '.html' || ext === '.htm';
        const etag = isHtml ? null : makeEtag(pubStat);
        if (etag && req.headers['if-none-match'] === etag) {
          res.status(304);
          res.setHeader('ETag', etag);
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Content-Length', '0');
          res.end();
          return;
        }
        await serveFile(res, pubTarget, {
          noCache: isHtml,
          etag,
          compress: !isHtml,
        });
        return;
      }
    }

    next();
  });

  // Fallback 404 (matching Python: GET -> "Not found", POST -> "Unknown endpoint")
  app.use((req, res) => {
    const msg = req.method === 'POST' ? 'Unknown endpoint' : 'Not found';
    sendJson(res, { ok: false, error: msg }, 404);
  });

  // Global error handler -> never leak internal err.message or stack (I-10)
  app.use((err, req, res, _next) => {
    if (res.headersSent) return;
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      sendJson(res, { ok: false, error: 'Dữ liệu gửi lên quá lớn' }, 413);
      return;
    }
    if (err instanceof SyntaxError || err?.type === 'entity.parse.failed' || err?.status === 400) {
      sendJson(res, { ok: false, error: 'Dữ liệu không hợp lệ' }, 400);
      return;
    }
    const requestId = crypto.randomBytes(6).toString('hex');
    logger.error(`[req:${requestId}] Unhandled error on ${req.method} ${req.originalUrl}`, err);
    sendJson(
      res,
      {
        ok: false,
        error: 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.',
        request_id: requestId,
      },
      500
    );
  });

  return app;
}
