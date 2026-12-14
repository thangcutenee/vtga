import dns from 'node:dns';
import net from 'node:net';
import posixPath from 'node:path/posix';

export const MAX_UPLOAD_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB
export const UPLOAD_IMAGE_LIMITS = Object.freeze({
  maxPixels: 64_000_000, // e.g. 8000x8000
  maxWidth: 12000,
  maxHeight: 12000,
});

export const RENDER_IMAGE_LIMITS = Object.freeze({
  maxPixels: 180_000_000,
  maxWidth: 14000,
  maxHeight: 32000,
});

const DANGEROUS_TEXT_PREFIXES = [
  '<svg',
  '<?xml',
  '<!doctype',
  '<html',
  '<script',
  '<?php',
  '#!/',
  '<iframe',
  '<object',
];

/**
 * Strictly validates uploaded binary image data via Magic Bytes (rejects SVG/HTML/PHP/JS/empty/oversized).
 * Returns `{ ok: true, format }` or `{ ok: false, status, error }`.
 */
export function validateImageMagicBytes(rawInput, { maxBytes = MAX_UPLOAD_IMAGE_BYTES } = {}) {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput || '');
  if (buf.length < 12) {
    return { ok: false, status: 400, error: 'Tệp ảnh trống hoặc không hợp lệ.' };
  }
  if (buf.length > maxBytes) {
    return { ok: false, status: 413, error: 'Dung lượng ảnh vượt quá giới hạn cho phép.' };
  }

  // Explicitly block text/script/SVG payloads disguised as images
  const headText = buf.subarray(0, Math.min(256, buf.length)).toString('utf8').trimStart().toLowerCase();
  for (const prefix of DANGEROUS_TEXT_PREFIXES) {
    if (headText.startsWith(prefix)) {
      return {
        ok: false,
        status: 400,
        error: 'Định dạng tệp không được phép. Chỉ chấp nhận ảnh PNG, JPG, WEBP, GIF hoặc BMP.',
      };
    }
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ok: true, format: 'jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ok: true, format: 'png' };
  }
  // WebP: RIFF .... WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return { ok: true, format: 'webp' };
  }
  // GIF: GIF87a or GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return { ok: true, format: 'gif' };
  }
  // BMP: 42 4D
  if (buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ok: true, format: 'bmp' };
  }

  return {
    ok: false,
    status: 400,
    error: 'Tệp tải lên không phải ảnh hợp lệ (chỉ hỗ trợ PNG, JPG, WEBP, GIF, BMP).',
  };
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to private, loopback, link-local,
 * CGNAT, multicast, or reserved ranges (SSRF guard).
 */
export function isPrivateOrReservedIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

  const v = net.isIP(ip);
  if (v === 4) {
    const parts = ip.split('.').map((x) => Number.parseInt(x, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / Cloud Metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
    if (a >= 224) return true; // Multicast & Reserved
    return false;
  }

  if (v === 6) {
    if (ip === '::' || ip === '::1') return true;
    // Unique local fc00::/7 (fc.. or fd..), link-local fe80::/10 (fe8..feb), multicast ff00::/8
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(ip)) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

/**
 * Synchronous hostname/scheme check for external URLs (first line of SSRF defense).
 */
export function isSafeExternalUrlSyntax(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '80' && u.port !== '443') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    if (net.isIP(host)) {
      return !isPrivateOrReservedIp(host);
    }
    // Reject purely numeric or hex IP obfuscations like http://2130706433/ or http://0x7f000001/
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Full async SSRF guard: validates URL syntax AND resolves DNS to ensure every
 * resolved IP address is strictly public unicast.
 */
export async function isSafeExternalUrlAsync(rawUrl) {
  if (!isSafeExternalUrlSyntax(rawUrl)) return false;
  try {
    const u = new URL(String(rawUrl || '').trim());
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (net.isIP(host)) {
      return !isPrivateOrReservedIp(host);
    }
    const records = await dns.promises.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) return false;
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Strips HTML tags, angle brackets, and ASCII control characters from user-provided display strings
 * (poster/account names, labels) to prevent stored XSS and filename/header injection.
 */
export function sanitizeTextInput(raw, { maxLen = 120, fallback = '' } = {}) {
  const cleaned = String(raw ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

/**
 * Normalizes a local `/data/...` or `data/...` asset reference to detect traversal/obfuscation.
 * Returns `{ isDataRef, safe, topDir, relUnderData }`.
 */
export function inspectInternalDataPath(rawUrl) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return { isDataRef: false, safe: true, topDir: '', relUnderData: '' };

  const withoutQuery = raw.split('?')[0].split('#')[0];
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return { isDataRef: true, safe: false, topDir: '', relUnderData: '' };
  }

  const lower = decoded.toLowerCase();
  if (
    lower.includes('\0') ||
    /^[a-z][a-z0-9+.-]*:/i.test(lower) ||
    decoded.includes('\\') ||
    withoutQuery.toLowerCase().includes('%5c') ||
    withoutQuery.toLowerCase().includes('%2e')
  ) {
    // External URL or traversal attempt inside a path field
    const looksLikePath = lower.includes('data/') || lower.includes('saved_posters') || lower.includes('..') || lower.includes('\\');
    return { isDataRef: looksLikePath, safe: false, topDir: '', relUnderData: '' };
  }

  const slashNorm = posixPath.normalize('/' + decoded.replaceAll('\\', '/').replace(/^\/+/, ''));
  if (!slashNorm.toLowerCase().startsWith('/data/')) {
    return { isDataRef: false, safe: !decoded.includes('..'), topDir: '', relUnderData: '' };
  }

  const relUnderData = slashNorm.slice('/data/'.length);
  const parts = relUnderData.split('/').filter(Boolean);
  const topDir = (parts[0] || '').toLowerCase();
  const hasDotSegment = parts.some((p) => p === '.' || p === '..' || p.startsWith('.'));
  if (parts.length < 2 || hasDotSegment || decoded.includes('..')) {
    return { isDataRef: true, safe: false, topDir, relUnderData };
  }

  return { isDataRef: true, safe: true, topDir, relUnderData };
}
