import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import posixPath from 'node:path/posix';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { THUMB_DIR } from '../config.js';

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const COMPRESSIBLE_STATIC_EXTS = new Set(['.js', '.mjs', '.css', '.svg']);
const MIN_COMPRESS_BYTES = 2048;

const STATIC_COMPRESSED_CACHE_MAX = 48;
const staticCompressedCache = new Map();

export function negotiateEncoding(req) {
  const ae = String(req?.headers?.['accept-encoding'] || '').toLowerCase();
  if (!ae) return null;
  if (/\bbr\b/.test(ae) && !/\bbr\s*;\s*q\s*=\s*0(?:\.0+)?\b/.test(ae)) {
    return 'br';
  }
  if (/\bgzip\b/.test(ae) && !/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?\b/.test(ae)) {
    return 'gzip';
  }
  return null;
}

function compressPayloadSync(buf, encoding) {
  if (encoding === 'br') {
    return zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
      },
    });
  }
  if (encoding === 'gzip') {
    return zlib.gzipSync(buf, { level: 6 });
  }
  return buf;
}

export function guessMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

/**
 * Port of Python _normalize_req_path.
 * Decodes percent-encoding, normalizes backslashes and posix path segments.
 */
export function normalizeReqPath(rawPath) {
  let decoded = rawPath || '/';
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw if malformed percent sequence
  }
  decoded = decoded.replaceAll('\\', '/');
  let norm = posixPath.normalize(decoded);
  if (!norm.startsWith('/')) {
    norm = '/' + norm;
  }
  return norm;
}

/**
 * Port of Python _is_within_dir (case-insensitive on Windows).
 */
export function isWithinDir(targetPath, rootDir) {
  const absTarget = path.resolve(targetPath);
  const absRoot = path.resolve(rootDir);
  const rel = path.relative(absRoot, absTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Port of Python StudioHandler._send_json with automatic Brotli/Gzip compression for payloads > 2048 bytes.
 */
export function sendJson(res, data, status = 200, extraHeaders = null) {
  const rawBody = Buffer.from(JSON.stringify(data), 'utf8');
  let body = rawBody;
  let contentEncoding = null;

  if (rawBody.length > MIN_COMPRESS_BYTES) {
    res.setHeader('Vary', 'Accept-Encoding');
    const pref = negotiateEncoding(res.req);
    if (pref) {
      const compressed = compressPayloadSync(rawBody, pref);
      if (compressed.length < rawBody.length) {
        body = compressed;
        contentEncoding = pref;
      }
    }
  }

  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (contentEncoding) {
    res.setHeader('Content-Encoding', contentEncoding);
  }
  res.setHeader('Content-Length', String(body.length));
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  if (extraHeaders) {
    for (const [k, v] of extraHeaders) {
      res.setHeader(k, v);
    }
  }
  res.end(body);
}

/**
 * Extract `aov_session` cookie token from request headers.
 */
export function getSessionToken(req) {
  const raw = req.headers.cookie || '';
  if (!raw) return '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === 'aov_session') {
      let val = part.slice(idx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      }
      return val;
    }
  }
  return '';
}

export function makeSessionCookie(token, optsOrClear = false) {
  const clear = typeof optsOrClear === 'boolean' ? optsOrClear : Boolean(optsOrClear?.clear);
  const secure = typeof optsOrClear === 'object' && optsOrClear ? Boolean(optsOrClear.secure) : false;
  const secAttr = secure ? '; Secure' : '';
  if (clear) {
    return ['Set-Cookie', `aov_session=; Path=/; HttpOnly; SameSite=Lax${secAttr}; Max-Age=0`];
  }
  return ['Set-Cookie', `aov_session=${token}; Path=/; HttpOnly; SameSite=Lax${secAttr}; Max-Age=2592000`];
}

/**
 * Parse query string like Python urllib.parse.parse_qs (first value helper).
 */
export function getQueryParam(req, name, fallback = '') {
  const raw = req.query?.[name];
  if (Array.isArray(raw)) return raw[0] ?? fallback;
  if (typeof raw === 'string') return raw;
  return fallback;
}

function applyFileHeaders(
  res,
  ctype,
  size,
  {
    noCache = false,
    downloadName = null,
    etag = null,
    cacheControl = null,
    contentEncoding = null,
    varyAcceptEncoding = false,
  } = {}
) {
  let effectiveNoCache = noCache;
  let etagMode = false;
  if (etag) {
    res.setHeader('ETag', etag);
    if (!cacheControl && !noCache) {
      res.setHeader('Cache-Control', 'no-cache');
      etagMode = true;
    }
    if (cacheControl) {
      effectiveNoCache = false;
    }
  }
  if (varyAcceptEncoding) {
    res.setHeader('Vary', 'Accept-Encoding');
  }
  if (contentEncoding) {
    res.setHeader('Content-Encoding', contentEncoding);
  }
  res.setHeader('Content-Type', ctype);
  res.setHeader('Content-Length', String(size));
  if (downloadName) {
    const safeDl = encodeURIComponent(downloadName);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeDl}`);
  }
  if (effectiveNoCache) {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  } else if (cacheControl) {
    res.setHeader('Cache-Control', cacheControl);
  } else if (!etagMode) {
    res.setHeader('Cache-Control', 'public, max-age=86400');
  }
}

export function sendRawBytes(res, data, ctype, opts = {}) {
  res.status(200);
  applyFileHeaders(res, ctype, data.length, opts);
  res.end(data);
}

/**
 * Port of Python StudioHandler._serve_file.
 * Streams files > 8 MB; retries small reads up to 3 times if briefly locked;
 * compresses compressible text static assets (.js, .mjs, .css, .svg) > 2 KB via Brotli/Gzip.
 */
export async function serveFile(res, filePath, opts = {}) {
  const ctype = guessMimeType(filePath);
  let st;
  try {
    st = await fs.promises.stat(filePath);
  } catch {
    sendJson(res, { ok: false, error: 'Read failed' }, 503);
    return;
  }

  if (st.size > 8 * 1024 * 1024) {
    res.status(200);
    applyFileHeaders(res, ctype, st.size, opts);
    try {
      await pipeline(fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 }), res);
    } catch {
      // client aborted stream
    }
    return;
  }

  let data = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      data = await fs.promises.readFile(filePath);
      break;
    } catch {
      if (attempt === 2) {
        sendJson(res, { ok: false, error: 'Read failed' }, 503);
        return;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const canCompress =
    Boolean(opts.compress) &&
    !opts.downloadName &&
    COMPRESSIBLE_STATIC_EXTS.has(ext);

  if (canCompress && data.length > MIN_COMPRESS_BYTES) {
    const pref = negotiateEncoding(res.req);
    if (pref) {
      const cKey = `${filePath}|${st.mtimeMs}|${st.size}|${pref}`;
      let compressed = staticCompressedCache.get(cKey);
      if (compressed) {
        staticCompressedCache.delete(cKey);
        staticCompressedCache.set(cKey, compressed);
      } else {
        compressed = compressPayloadSync(data, pref);
        if (compressed.length < 4 * 1024 * 1024) {
          staticCompressedCache.set(cKey, compressed);
          while (staticCompressedCache.size > STATIC_COMPRESSED_CACHE_MAX) {
            const oldestKey = staticCompressedCache.keys().next().value;
            staticCompressedCache.delete(oldestKey);
          }
        }
      }
      if (compressed.length < data.length) {
        sendRawBytes(res, compressed, ctype, {
          ...opts,
          varyAcceptEncoding: true,
          contentEncoding: pref,
        });
        return;
      }
    }
    sendRawBytes(res, data, ctype, { ...opts, varyAcceptEncoding: true });
    return;
  }

  sendRawBytes(res, data, ctype, opts);
}

/**
 * Compute ETag matching Python: `"<mtime_ns hex>-<size hex>"`.
 */
export function makeEtag(statBigInt) {
  return `"${statBigInt.mtimeNs.toString(16)}-${statBigInt.size.toString(16)}"`;
}

/**
 * Port of Python _convert_image_bytes using sharp.
 */
export async function convertImageBytes(srcPath, fmt) {
  const img = sharp(srcPath, { limitInputPixels: 200_000_000 }).removeAlpha();
  if (fmt === 'png') {
    return img.png({ compressionLevel: 9 }).toBuffer();
  }
  if (fmt === 'webp') {
    return img.webp({ quality: 95 }).toBuffer();
  }
  return img.jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toBuffer();
}

// Single-flight thumbnail lock (1 thumbnail decode at a time, matching Python _THUMB_LOCK)
let thumbQueue = Promise.resolve();

function runThumbLocked(fn) {
  const next = thumbQueue.then(fn, fn);
  thumbQueue = next.catch(() => {});
  return next;
}

/**
 * Port of Python _get_thumb using sharp + .thumb_cache.
 */
export async function getThumb(srcPath, width) {
  try {
    const st = await fs.promises.stat(srcPath, { bigint: true });
    const key = crypto
      .createHash('md5')
      .update(`${srcPath}|${st.mtimeNs.toString()}|${st.size.toString()}|${width}`, 'utf8')
      .digest('hex');
    const out = path.join(THUMB_DIR, `${key}.jpg`);
    if (fs.existsSync(out)) return out;

    return await runThumbLocked(async () => {
      if (fs.existsSync(out)) return out;
      await fs.promises.mkdir(THUMB_DIR, { recursive: true });
      const tmp = path.join(THUMB_DIR, `${key}.tmp`);
      await sharp(srcPath, { limitInputPixels: 200_000_000 })
        .resize({
          width,
          height: width * 4,
          fit: 'inside',
          withoutEnlargement: true,
          kernel: sharp.kernel.lanczos3,
        })
        .flatten({ background: { r: 0, g: 0, b: 0 } })
        .jpeg({ quality: 82, mozjpeg: false })
        .toFile(tmp);
      await fs.promises.rename(tmp, out);
      return out;
    });
  } catch {
    return null;
  }
}

/**
 * Port of Python get_lan_ip().
 */
export function getLanIp() {
  const nets = os.networkInterfaces();
  let fallback = '127.0.0.1';
  for (const ifaces of Object.values(nets)) {
    if (!ifaces) continue;
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) {
        if (iface.address.startsWith('192.168.') || iface.address.startsWith('10.')) {
          return iface.address;
        }
        fallback = iface.address;
      }
    }
  }
  return fallback;
}
