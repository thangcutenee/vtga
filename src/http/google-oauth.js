import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSecureRequest } from './security.js';

/**
 * Load simple KEY=VALUE pairs from a .env file (best-effort, no external deps).
 * Returns an object of parsed values (empty on any failure).
 */
function loadDotEnvFile() {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return {};
    const raw = fs.readFileSync(envPath, 'utf8');
    const result = {};
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let value = line.slice(eqIdx + 1).trim();
      if (!key) continue;
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (result[key] === undefined) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

let dotEnvCache = null;
function getDotEnv() {
  if (dotEnvCache === null) dotEnvCache = loadDotEnvFile();
  return dotEnvCache;
}

function readEnv(key) {
  const fromProcess = process.env[key];
  if (typeof fromProcess === 'string' && fromProcess.trim() !== '') {
    return fromProcess.trim();
  }
  const fromFile = getDotEnv()[key];
  if (typeof fromFile === 'string' && fromFile.trim() !== '') {
    return fromFile.trim();
  }
  return '';
}

const COOKIE_NAME = 'aov_oauth_state';
const COOKIE_PATH = '/api/auth/google';
const STATE_TTL_MS = 10 * 60 * 1000;

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(String(str), 'base64url');
}

function deriveRedirectUri(req) {
  const configured = readEnv('GOOGLE_REDIRECT_URI');
  if (configured) return configured;
  if (!req) return '';
  const proto = isSecureRequest(req) ? 'https' : 'http';
  const host = (req.headers && (req.headers.host || req.headers[':authority'])) || '';
  if (!host) return '';
  return `${proto}://${host}/api/auth/google/callback`;
}

export function getGoogleOAuthConfig(req = null) {
  const clientId = readEnv('GOOGLE_CLIENT_ID');
  const clientSecret = readEnv('GOOGLE_CLIENT_SECRET');
  const redirectUri = deriveRedirectUri(req);
  const enabled = Boolean(clientId && clientSecret);
  return { clientId, clientSecret, redirectUri, enabled };
}

export function isGoogleLoginEnabled() {
  const { clientId, clientSecret } = getGoogleOAuthConfig(null);
  return Boolean(clientId && clientSecret);
}

export function generateOAuthPkceState() {
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto
    .createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

function signOAuthStatePayload(payloadB64, clientSecret) {
  return crypto
    .createHmac('sha256', String(clientSecret))
    .update(payloadB64)
    .digest('base64url');
}

export function makeOAuthStateCookie({
  state,
  codeVerifier,
  clientSecret,
  secure = false,
}) {
  const payloadObj = {
    s: String(state || ''),
    v: String(codeVerifier || ''),
    exp: Date.now() + STATE_TTL_MS,
  };
  const payloadB64 = base64UrlEncode(JSON.stringify(payloadObj));
  const sig = signOAuthStatePayload(payloadB64, clientSecret);
  const cookieValue = `${payloadB64}.${sig}`;
  const attrs = [
    `${COOKIE_NAME}=${cookieValue}`,
    `Path=${COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) attrs.push('Secure');
  attrs.push(`Max-Age=${Math.floor(STATE_TTL_MS / 1000)}`);
  return ['Set-Cookie', attrs.join('; ')];
}

export function makeClearOAuthStateCookie(secure = false) {
  const attrs = [
    `${COOKIE_NAME}=`,
    `Path=${COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) attrs.push('Secure');
  attrs.push('Max-Age=0');
  return ['Set-Cookie', attrs.join('; ')];
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!name) continue;
    if (out[name] === undefined) out[name] = value;
  }
  return out;
}

export function readAndVerifyOAuthStateCookie(req, clientSecret) {
  try {
    if (!req || !req.headers) return null;
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[COOKIE_NAME];
    if (!raw || typeof raw !== 'string') return null;

    const dotIdx = raw.lastIndexOf('.');
    if (dotIdx <= 0) return null;

    const payloadB64 = raw.slice(0, dotIdx);
    const sig = raw.slice(dotIdx + 1);
    if (!payloadB64 || !sig) return null;

    const expectedSig = signOAuthStatePayload(payloadB64, clientSecret);
    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expectedBuf.length) return null;
    if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

    const payloadJson = base64UrlDecode(payloadB64).toString('utf8');
    const obj = JSON.parse(payloadJson);
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.exp !== 'number' || Date.now() > obj.exp) return null;
    if (typeof obj.s !== 'string' || typeof obj.v !== 'string') return null;

    return { state: obj.s, codeVerifier: obj.v };
  } catch {
    return null;
  }
}

export function buildGoogleAuthorizeUrl({
  clientId,
  redirectUri,
  state,
  codeChallenge,
}) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', String(clientId || ''));
  url.searchParams.set('redirect_uri', String(redirectUri || ''));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', String(state || ''));
  url.searchParams.set('code_challenge', String(codeChallenge || ''));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export async function exchangeGoogleCodeForProfile({
  code,
  codeVerifier,
  clientId,
  clientSecret,
  redirectUri,
  timeoutMs = 15000,
}) {
  const tokenBody = new URLSearchParams({
    code: String(code || ''),
    client_id: String(clientId || ''),
    client_secret: String(clientSecret || ''),
    redirect_uri: String(redirectUri || ''),
    grant_type: 'authorization_code',
    code_verifier: String(codeVerifier || ''),
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!tokenRes.ok) {
    const errBody = await tokenRes.text().catch(() => '');
    let detail = '';
    try {
      const parsed = errBody ? JSON.parse(errBody) : null;
      if (parsed && typeof parsed === 'object') {
        if (parsed.error) detail = String(parsed.error);
        if (parsed.error_description) {
          detail = detail ? `${detail}: ${parsed.error_description}` : String(parsed.error_description);
        }
      }
    } catch {
      detail = '';
    }
    throw new Error(
      detail
        ? `Google token exchange failed (status ${tokenRes.status}: ${detail})`
        : `Google token exchange failed (status ${tokenRes.status})`,
    );
  }

  const tokenJson = await tokenRes.json().catch(() => null);
  const accessToken = tokenJson && tokenJson.access_token;
  if (!accessToken || typeof accessToken !== 'string') {
    throw new Error('Google token exchange returned no access_token');
  }

  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!infoRes.ok) {
    const errBody = await infoRes.text().catch(() => '');
    let detail = '';
    try {
      const parsed = errBody ? JSON.parse(errBody) : null;
      if (parsed && typeof parsed === 'object') {
        if (parsed.error) detail = String(parsed.error);
        if (parsed.error_description) {
          detail = detail ? `${detail}: ${parsed.error_description}` : String(parsed.error_description);
        }
      }
    } catch {
      detail = '';
    }
    throw new Error(
      detail
        ? `Google userinfo request failed (status ${infoRes.status}: ${detail})`
        : `Google userinfo request failed (status ${infoRes.status})`,
    );
  }

  const info = await infoRes.json().catch(() => null);
  if (!info || typeof info !== 'object') {
    throw new Error('Google userinfo returned invalid payload');
  }

  const googleSub = String(info.sub || '').trim();
  const email = String(info.email || '').trim().toLowerCase();
  if (!googleSub || !email) {
    throw new Error('Google userinfo missing sub or email');
  }

  const emailVerified =
    info.email_verified === true || info.email_verified === 'true';
  const name = String(info.name || '').trim();

  return { googleSub, email, emailVerified, name };
}
