import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';

export const LQ_CATALOG_DIR = path.join(DATA_DIR, 'lq_catalog');
export const VERSION_CACHE_PATH = path.join(DATA_DIR, 'garena_version_cache.json');

/** Encode dotted `a.b.c.d` version using `CVersion.GetVersionNumber` weights `[1<<25, 1<<18, 1<<7, 1]`. */
export function parseVersionInt(verStr) {
  const parts = String(verStr || '')
    .trim()
    .split('.')
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`Invalid 4-part version string: ${JSON.stringify(verStr)}`);
  }
  const [a, b, c, d] = parts;
  return (((a & 0x7f) << 25) | ((b & 0x7f) << 18) | ((c & 0x7ff) << 7) | (d & 0x7f)) | 0;
}

/** Decode a `CVersion.GetVersionNumber` integer back into `a.b.c.d`. */
export function formatVersionInt(verInt) {
  const v = Number(verInt) >>> 0;
  const a = (v >>> 25) & 0x7f;
  const b = (v >>> 18) & 0x7f;
  const c = (v >>> 7) & 0x7ff;
  const d = v & 0x7f;
  return `${a}.${b}.${c}.${d}`;
}

function safeParseVersionInt(verStr, fallback = 0) {
  try {
    return parseVersionInt(verStr);
  } catch {
    return fallback;
  }
}

// Static app configuration matching com.garena.game.kgvn v1.64.1.14 / live res v1.64.1.15
export const BUNDLE_ID = 'com.garena.game.kgvn';
export const CLIENT_APP_VERSION = '1.64.1.14';
export const CLIENT_RES_VERSION = '1.64.1.15';
export const CLIENT_APP_VER_INT = parseVersionInt(CLIENT_APP_VERSION); // 50331790
export const CLIENT_RES_VER_INT = parseVersionInt(CLIENT_RES_VERSION); // 50331791
export const CSPKG_CURRENT_VERSION = 5510;

let cachedClientVersions = null;

export function getActiveClientVersions({ cachePath = VERSION_CACHE_PATH } = {}) {
  const envApp = String(process.env.CLIENT_APP_VERSION || '').trim();
  const envRes = String(process.env.CLIENT_RES_VERSION || '').trim();

  if (!cachedClientVersions && cachePath === VERSION_CACHE_PATH) {
    try {
      if (fs.existsSync(cachePath)) {
        const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          cachedClientVersions = {
            appVersion: String(parsed.client_app_version || '').trim(),
            resVersion: String(parsed.client_res_version || '').trim(),
          };
        }
      }
    } catch {
      // ignore corrupted cache
    }
  }

  let diskCache = cachedClientVersions;
  if (cachePath !== VERSION_CACHE_PATH) {
    diskCache = null;
    try {
      if (fs.existsSync(cachePath)) {
        const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          diskCache = {
            appVersion: String(parsed.client_app_version || '').trim(),
            resVersion: String(parsed.client_res_version || '').trim(),
          };
        }
      }
    } catch {
      // ignore
    }
  }

  let appVersion = CLIENT_APP_VERSION;
  if (envApp && safeParseVersionInt(envApp) > 0) {
    appVersion = envApp;
  } else if (diskCache?.appVersion && safeParseVersionInt(diskCache.appVersion) >= CLIENT_APP_VER_INT) {
    appVersion = diskCache.appVersion;
  }

  let resVersion = CLIENT_RES_VERSION;
  if (envRes && safeParseVersionInt(envRes) > 0) {
    resVersion = envRes;
  } else if (diskCache?.resVersion && safeParseVersionInt(diskCache.resVersion) >= CLIENT_RES_VER_INT) {
    resVersion = diskCache.resVersion;
  }

  return { appVersion, resVersion };
}

export function saveClientVersions(appVersion, resVersion, { cachePath = VERSION_CACHE_PATH } = {}) {
  parseVersionInt(appVersion);
  parseVersionInt(resVersion);
  const cleanApp = String(appVersion).trim();
  const cleanRes = String(resVersion).trim();
  if (cachePath === VERSION_CACHE_PATH) {
    cachedClientVersions = { appVersion: cleanApp, resVersion: cleanRes };
  }
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(
      cachePath,
      JSON.stringify({ client_app_version: cleanApp, client_res_version: cleanRes }, null, 2),
      'utf8'
    );
  } catch {
    // non-fatal if filesystem is read-only
  }
  return { appVersion: cleanApp, resVersion: cleanRes };
}

export const GOP_APP_ID = Number.parseInt(process.env.GARENA_GOP_APP_ID || '100054', 10) || 100054;
export const GOP_CLIENT_KEY =
  process.env.GARENA_GOP_CLIENT_KEY || '027709b12673a3e18de16bf9b85723a2d55e9bffd3364aea67f176e533f69515';
export const GOP_REDIRECT_URI = `gop${GOP_APP_ID}://`;
export const GOP_BASE_URL = `https://${GOP_APP_ID}.connect.garena.com`;

export const MSDK_BASE_URL = 'https://itop.kg.garena.vn';
export const MSDK_GAME_ID = process.env.GARENA_MSDK_GAME_ID || '1137';
export const MSDK_SDK_KEY =
  process.env.GARENA_MSDK_SDK_KEY || '4dfd535a3a2ef92644301c3e3ce87c9f';
export const MSDK_SDK_VERSION = '5.36.000.9136';
export const MSDK_GARENA_CHANNEL_ID = '10';

export const GCLOUD_GAME_ID = 1945015797;
export const GCLOUD_GAME_KEY =
  process.env.GARENA_GCLOUD_GAME_KEY || 'ddbd82394b636414da85b59aa167f681';
export const DEFAULT_TDIR_HOST = 'dir.4.1945015797.kgvn.gcloud.garena.vn';
export const DEFAULT_TDIR_PORT = 8085;
export const DEFAULT_TDIR_DIR_HOST = 'vn-gclouddir.aovmoba.com';
export const DEFAULT_TDIR_DIR_PORT = 10000;
export const DEFAULT_LOBBY_HOST = 'vn-dirsvr.aovmoba.com';
export const DEFAULT_LOBBY_PORT = 6670;
export const DEFAULT_LOGIC_WORLD_ID = 1011;

export const SSO_AUTH_BASE = 'https://auth.garena.com';
export const SSO_PRELOGIN_URL = `${SSO_AUTH_BASE}/api/prelogin`;
export const SSO_LOGIN_URL = `${SSO_AUTH_BASE}/api/login`;
export const SSO_OAUTH_GRANT_URL = `${SSO_AUTH_BASE}/oauth/token/grant`;
export const SSO_OAUTH_APP_ID = '10100';
export const GARENA_PROFILE_URL = 'https://account.garena.com/api/account/init';
export const DATADOME_SDK_URL = 'https://api-sdk.datadome.co/sdk/';
export const DATADOME_SDK_KEY =
  process.env.GARENA_DATADOME_SDK_KEY || 'AE3F04AD3F0D3A462481A337485081';
export const SSO_USER_AGENT = 'ArenaofValor/1.64.11789525 CFNetwork/1498.700.2 Darwin/23.6.0';
export const MSDK_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148 GarenaMSDK/4.0.29';
export const SHOPEE_CAPTCHA_GEN_URL = `${SSO_AUTH_BASE}/shopee_captcha/api/v4/anti_fraud/captcha/generate`;
export const SHOPEE_CAPTCHA_VER_URL = `${SSO_AUTH_BASE}/shopee_captcha/api/v4/anti_fraud/captcha/verify`;
export const SHOPEE_CAPTCHA_KEY =
  process.env.GARENA_SHOPEE_CAPTCHA_KEY || 'dRgUkXp2r5u8x/A?D(G+KbPeShVmYq3t';

/** Default Garena checker, proxy & anti-spam configuration (persisted in SQLite app_settings). */
export const DEFAULT_GARENA_SETTINGS = {
  enabled: true,
  max_concurrent: 6,
  max_queue: 30,
  user_cooldown_sec: 15,
  user_hourly_limit: 10,
  user_daily_limit: 40,
  ip_hourly_limit: 15,
  ip_daily_limit: 60,
  max_consecutive_auth_fails: 5,
  auth_fail_lockout_sec: 600,
  same_account_cooldown_sec: 45,
  admin_bypass_limits: true,
  proxy_mode: 'direct_fallback', // 'direct_only' | 'proxy_only' | 'direct_fallback' | 'proxy_first'
  proxy_datadome_cooldown_sec: 300,
  proxy_max_retries: 2,
  proxies: [], // Array of proxy URLs: http://user:pass@host:port or socks5://...
};

export function sanitizeGarenaSettings(raw = {}) {
  const num = (v, def, min, max) => {
    const n = Number.parseInt(v, 10);
    if (!Number.isFinite(n)) return def;
    return Math.max(min, Math.min(max, n));
  };
  const validModes = new Set(['direct_only', 'proxy_only', 'direct_fallback', 'proxy_first']);
  const mode = validModes.has(String(raw.proxy_mode || ''))
    ? String(raw.proxy_mode)
    : DEFAULT_GARENA_SETTINGS.proxy_mode;

  let proxies = [];
  if (Array.isArray(raw.proxies)) {
    proxies = raw.proxies.map((p) => String(p || '').trim()).filter(Boolean);
  } else if (typeof raw.proxies === 'string') {
    proxies = raw.proxies
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter((p) => p && !p.startsWith('#'));
  }
  // Deduplicate proxies while preserving order
  proxies = [...new Set(proxies)].slice(0, 500);

  return {
    enabled: raw.enabled === undefined ? DEFAULT_GARENA_SETTINGS.enabled : Boolean(raw.enabled),
    max_concurrent: num(raw.max_concurrent, DEFAULT_GARENA_SETTINGS.max_concurrent, 1, 50),
    max_queue: num(raw.max_queue, DEFAULT_GARENA_SETTINGS.max_queue, 0, 200),
    user_cooldown_sec: num(raw.user_cooldown_sec, DEFAULT_GARENA_SETTINGS.user_cooldown_sec, 0, 3600),
    user_hourly_limit: num(raw.user_hourly_limit, DEFAULT_GARENA_SETTINGS.user_hourly_limit, 1, 5000),
    user_daily_limit: num(raw.user_daily_limit, DEFAULT_GARENA_SETTINGS.user_daily_limit, 1, 20000),
    ip_hourly_limit: num(raw.ip_hourly_limit, DEFAULT_GARENA_SETTINGS.ip_hourly_limit, 1, 5000),
    ip_daily_limit: num(raw.ip_daily_limit, DEFAULT_GARENA_SETTINGS.ip_daily_limit, 1, 20000),
    max_consecutive_auth_fails: num(
      raw.max_consecutive_auth_fails,
      DEFAULT_GARENA_SETTINGS.max_consecutive_auth_fails,
      2,
      50
    ),
    auth_fail_lockout_sec: num(raw.auth_fail_lockout_sec, DEFAULT_GARENA_SETTINGS.auth_fail_lockout_sec, 30, 86400),
    same_account_cooldown_sec: num(
      raw.same_account_cooldown_sec,
      DEFAULT_GARENA_SETTINGS.same_account_cooldown_sec,
      0,
      3600
    ),
    admin_bypass_limits:
      raw.admin_bypass_limits === undefined
        ? DEFAULT_GARENA_SETTINGS.admin_bypass_limits
        : Boolean(raw.admin_bypass_limits),
    proxy_mode: mode,
    proxy_datadome_cooldown_sec: num(
      raw.proxy_datadome_cooldown_sec,
      DEFAULT_GARENA_SETTINGS.proxy_datadome_cooldown_sec,
      10,
      86400
    ),
    proxy_max_retries: num(raw.proxy_max_retries, DEFAULT_GARENA_SETTINGS.proxy_max_retries, 0, 10),
    proxies,
  };
}
