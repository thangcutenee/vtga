import crypto from 'node:crypto';
import {
  CLIENT_APP_VERSION,
  DATADOME_SDK_KEY,
  DATADOME_SDK_URL,
  GARENA_PROFILE_URL,
  GOP_APP_ID,
  GOP_BASE_URL,
  GOP_CLIENT_KEY,
  GOP_REDIRECT_URI,
  MSDK_BASE_URL,
  MSDK_GAME_ID,
  MSDK_GARENA_CHANNEL_ID,
  MSDK_SDK_KEY,
  MSDK_SDK_VERSION,
  MSDK_USER_AGENT,
  SHOPEE_CAPTCHA_GEN_URL,
  SHOPEE_CAPTCHA_VER_URL,
  SSO_AUTH_BASE,
  SSO_LOGIN_URL,
  SSO_OAUTH_APP_ID,
  SSO_OAUTH_GRANT_URL,
  SSO_PRELOGIN_URL,
  SSO_USER_AGENT,
} from './config.js';
import {
  garenaSsoEncryptPassword,
  gopHmacSign,
  msdkBodyDecode,
  msdkBodyEncode,
  msdkUrlSig,
  shopeeDecrypt,
  shopeeEncrypt,
} from './crypto.js';
import { httpRequest } from './http-client.js';

export function buildAuthorizeUrl({ locale = 'vi_VN', state = '' } = {}) {
  const qs = new URLSearchParams({
    client_id: String(GOP_APP_ID),
    redirect_uri: GOP_REDIRECT_URI,
    response_type: 'code',
    display: 'embedded',
    locale,
    platform: '1',
  });
  if (state) qs.set('state', state);
  return `${GOP_BASE_URL}/universal/oauth?${qs.toString()}`;
}

export function extractOauthCode(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.includes('://') || raw.includes('code=') || raw.includes('?')) {
    try {
      const u = new URL(raw.includes('://') ? raw : `https://dummy.local/?${raw.replace(/^\?/, '')}`);
      const code = u.searchParams.get('code');
      if (code) return code.trim();
      if (u.hash && u.hash.includes('code=')) {
        const frag = new URLSearchParams(u.hash.replace(/^#/, ''));
        const fCode = frag.get('code');
        if (fCode) return fCode.trim();
      }
    } catch {
      const m = /[?&#]code=([^&#\s]+)/.exec(raw);
      if (m) return decodeURIComponent(m[1]).trim();
    }
    return '';
  }
  return raw;
}

export function parseDatadomeCookie(datadomeCookie) {
  let dd = String(datadomeCookie || '').trim();
  if (dd.toLowerCase().startsWith('datadome=')) {
    dd = dd.slice('datadome='.length).trim();
  }
  const semi = dd.indexOf(';');
  if (semi !== -1) dd = dd.slice(0, semi).trim();
  return dd;
}

function buildCookieHeader(datadomeVal = '', ssoKey = '', extra = null) {
  const parts = [];
  if (datadomeVal) parts.push(`datadome=${datadomeVal}`);
  if (ssoKey) parts.push(`sso_key=${ssoKey}`);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (k !== 'datadome' && k !== 'sso_key' && v) {
        parts.push(`${k}=${v}`);
      }
    }
  }
  return parts.join('; ');
}

function safeJsonDict(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function ssoHeaders(referer = '') {
  return {
    'User-Agent': SSO_USER_AGENT,
    Accept: 'application/json, text/plain, */*',
    Origin: SSO_AUTH_BASE,
    Referer: referer || `${SSO_AUTH_BASE}/universal/oauth?client_id=${GOP_APP_ID}`,
  };
}

function msdkHeaders() {
  return {
    'User-Agent': MSDK_USER_AGENT,
    Accept: 'application/json, text/html;q=0.9',
  };
}

export function buildDatadomeSdkPayload(cid = '', requestUrl = '') {
  const nowMs = Date.now();
  const events = [
    { id: 3, message: 'touch down', source: '{"x":195, "y":412}', date: nowMs - 1800 },
    { id: 3, message: 'touch move', source: '{"x":210, "y":410}', date: nowMs - 1500 },
    { id: 3, message: 'touch up', source: '{"x":225, "y":409}', date: nowMs - 1200 },
    { id: 3, message: 'touch down', source: '{"x":188, "y":501}', date: nowMs - 700 },
    { id: 3, message: 'touch up', source: '{"x":188, "y":501}', date: nowMs - 400 },
    { id: 1, message: 'response validation', source: 'sdk', date: nowMs - 100 },
  ];
  return new URLSearchParams({
    cid,
    ddv: '3.6.1',
    ddvc: '1.64.11789525',
    ddk: DATADOME_SDK_KEY,
    request: requestUrl || `${SSO_AUTH_BASE}/universal/oauth?client_id=${GOP_APP_ID}`,
    os: 'ios',
    osr: '17.6.1',
    osn: 'iOS',
    osv: '17.6',
    mdl: 'iPhone14,2',
    ua: SSO_USER_AGENT,
    inte: 'nsurlsession',
    screen_x: '1170.0',
    screen_y: '2532.0',
    screen_d: '3.0',
    events: JSON.stringify(events),
    camera: '{"auth":false, "info":""}',
  }).toString();
}

export async function fetchIosDatadomeSdkCookie({ proxyUrl = null, timeoutMs = 8000 } = {}) {
  try {
    const resp = await httpRequest(DATADOME_SDK_URL, {
      method: 'POST',
      headers: {
        'User-Agent': SSO_USER_AGENT,
        Accept: '*/*',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: buildDatadomeSdkPayload(),
      timeoutMs,
      proxyUrl,
    });
    if (resp.status !== 200) return '';
    const body = safeJsonDict(resp.text);
    return parseDatadomeCookie(body.cookie || '');
  } catch {
    return '';
  }
}

function parseSlideGenResponse(status, headers, bodyText) {
  const res = safeJsonDict(bodyText);
  if (status === 403 || !res.encrypted_data) {
    return {
      ok: false,
      status: status === 403 ? 'challenge_required' : 'error',
      captcha_url: String(res.url || headers.location || ''),
      message: `Không tải được SlideCaptcha (http_${status}).`,
    };
  }
  const dec = JSON.parse(shopeeDecrypt(String(res.encrypted_data)));
  const data = dec.data || {};
  const cb = data.captcha_body || {};
  return {
    ok: true,
    captcha_id: String(data.captcha_id || ''),
    y_coordinate: Number.parseInt(cb.y_coordinate || 0, 10) || 0,
    bg_b64: String(cb.bg_img || '').split(',').pop() || '',
    puzzle_b64: String(cb.puzzle_img || '').split(',').pop() || '',
  };
}

export async function generateSlideCaptcha({ datadomeCookie = '', proxyUrl = null, timeoutMs = 10000 } = {}) {
  const body = JSON.stringify({
    encrypted_data: shopeeEncrypt(JSON.stringify({ app_key: 'Garena.PC', scene: 'login' })),
  });
  const hdrs = {
    ...ssoHeaders('https://auth.garena.com/universal/oauth/login'),
    'Content-Type': 'application/json',
  };
  const dd = parseDatadomeCookie(datadomeCookie);
  if (dd) hdrs.Cookie = buildCookieHeader(dd);
  try {
    const resp = await httpRequest(SHOPEE_CAPTCHA_GEN_URL, {
      method: 'POST',
      headers: hdrs,
      body,
      timeoutMs,
      proxyUrl,
    });
    return parseSlideGenResponse(resp.status, resp.headers, resp.text);
  } catch (err) {
    return { ok: false, status: 'error', captcha_url: '', message: `Lỗi tải SlideCaptcha: ${err.message}` };
  }
}

export async function verifySlideCaptcha({
  captchaId,
  xPixels,
  startMs,
  endMs,
  datadomeCookie = '',
  proxyUrl = null,
  timeoutMs = 10000,
}) {
  const payload = {
    app_key: 'Garena.PC',
    scene: 'login',
    captcha_type: 3,
    captcha_answer: { captcha_id: String(captchaId), slider: { x_pixels: Math.round(Number(xPixels) || 0) } },
    user_action: JSON.stringify({
      captcha: {
        slider_start_timestamp: Math.round(Number(startMs) || Date.now() - 1200),
        slider_end_timestamp: Math.round(Number(endMs) || Date.now()),
      },
    }),
  };
  const body = JSON.stringify({ encrypted_data: shopeeEncrypt(JSON.stringify(payload)) });
  const hdrs = {
    ...ssoHeaders('https://auth.garena.com/universal/oauth/login'),
    'Content-Type': 'application/json',
  };
  const dd = parseDatadomeCookie(datadomeCookie);
  if (dd) hdrs.Cookie = buildCookieHeader(dd);

  try {
    const resp = await httpRequest(SHOPEE_CAPTCHA_VER_URL, {
      method: 'POST',
      headers: hdrs,
      body,
      timeoutMs,
      proxyUrl,
    });
    const res = safeJsonDict(resp.text);
    if (resp.status === 403) {
      return {
        ok: false,
        status: 'challenge_required',
        captcha_url: String(res.url || resp.headers.location || ''),
        message: 'DataDome HTTP 403.',
      };
    }
    const dec = res.encrypted_data ? JSON.parse(shopeeDecrypt(String(res.encrypted_data))) : res;
    if (dec.error === 0) {
      const data = dec.data || {};
      const tok = String(data.signature || data.captcha_token || '');
      if (tok) return { ok: true, captcha_token: tok };
    }
    return {
      ok: false,
      status: 'mismatch',
      message: `Vị trí kéo chưa khớp (${dec.error ?? resp.status}). Vui lòng kéo lại.`,
    };
  } catch (err) {
    return { ok: false, status: 'error', message: `Lỗi xác thực SlideCaptcha: ${err.message}` };
  }
}

export async function exchangeOauthCode(code, { proxyUrl = null, timeoutMs = 12000 } = {}) {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: String(code),
    client_id: String(GOP_APP_ID),
    client_secret: GOP_CLIENT_KEY,
    redirect_uri: GOP_REDIRECT_URI,
  }).toString();
  const sig = gopHmacSign(form, GOP_CLIENT_KEY);
  const resp = await httpRequest(`${GOP_BASE_URL}/oauth/token`, {
    method: 'POST',
    headers: {
      ...msdkHeaders(),
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Signature ${sig}`,
    },
    body: form,
    timeoutMs,
    proxyUrl,
  });
  if (resp.status >= 400) {
    throw new Error(`GOP oauth/token HTTP ${resp.status}`);
  }
  const data = safeJsonDict(resp.text);
  if (data.error) {
    throw new Error(`GOP oauth/token error: ${JSON.stringify(data)}`);
  }
  return {
    openId: String(data.open_id || ''),
    accessToken: String(data.access_token || ''),
    refreshToken: String(data.refresh_token || ''),
    uid: Number.parseInt(data.uid || 0, 10) || 0,
    expiresAt: Date.now() / 1000 + (Number(data.expires_in) || 3600),
    extra: data,
    garenaProfile: null,
  };
}

export async function exchangeMsdkSession({
  gopOpenId,
  gopAccessToken,
  gopRefreshToken = '',
  proxyUrl = null,
  timeoutMs = 10000,
}) {
  const reqPath = '/v2/auth/login';
  const ts = String(Math.floor(Date.now() / 1000));
  const seq = `${ts}-${crypto.randomBytes(4).toString('hex')}`;
  const payloadObj = {
    device_info: {
      os_system: 'iOS',
      os_version: '17.6.1',
      device_model: 'iPhone14,2',
      device_type: 2,
      udid: '00000000-0000-0000-0000-000000000000',
      app_version: CLIENT_APP_VERSION,
    },
    channel_dis: '1001',
    scenes: 1,
    scenes_version: 2,
    channel_info: {
      uid: gopOpenId,
      token: gopAccessToken,
      refresh_token: gopRefreshToken,
      platform: 1,
      login_type: 0,
    },
  };
  const rawJson = JSON.stringify(payloadObj);
  const queryNoSig = new URLSearchParams([
    ['channelid', MSDK_GARENA_CHANNEL_ID],
    ['encrypt', '1'],
    ['gameid', MSDK_GAME_ID],
    ['lang', 'vi'],
    ['os', '2'],
    ['seq', seq],
    ['ts', ts],
    ['version', MSDK_SDK_VERSION],
  ]).toString();
  const sig = msdkUrlSig(reqPath, queryNoSig, rawJson, MSDK_SDK_KEY, { encrypt: true });
  const wireBody = msdkBodyEncode(rawJson, MSDK_SDK_KEY, sig);
  const url = `${MSDK_BASE_URL}${reqPath}?${queryNoSig}&sig=${sig}`;

  const resp = await httpRequest(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: wireBody,
    timeoutMs,
    proxyUrl,
  });
  if (resp.status >= 400) {
    throw new Error(`MSDK /v2/auth/login HTTP ${resp.status}`);
  }
  const rawTrimmed = resp.buffer.toString('utf8').trim();
  const decodedText = rawTrimmed.startsWith('{') ? rawTrimmed : msdkBodyDecode(resp.buffer, MSDK_SDK_KEY, sig);
  const data = JSON.parse(decodedText);

  const rawToken = String(data.token || '');
  const chId = Number.parseInt(data.channelid || MSDK_GARENA_CHANNEL_ID, 10) || 10;
  const prefix = chId > 0 && chId < 60 ? String.fromCharCode(chId + 0x40) : 'J';
  const tconndTok = rawToken && !rawToken.startsWith(prefix) ? `${prefix}${rawToken}` : rawToken;

  return {
    ret: Number.parseInt(data.ret ?? -1, 10),
    msg: String(data.msg || ''),
    openid: String(data.openid || ''),
    token: tconndTok,
    rawToken,
    uid: String(data.uid || ''),
    pf: String(data.pf || ''),
    pfKey: String(data.pf_key || ''),
    raw: data,
  };
}

/**
 * Pure Node.js Garena Universal SSO flow:
 * warmup (DataDome SDK) -> prelogin -> login -> profile/OAuth grant -> GOP token exchange.
 */
export async function authenticateGarena({
  username = '',
  password = '',
  oauthRedirectOrCode = '',
  datadomeCookie = '',
  captchaToken = '',
  proxyUrl = null,
  timeoutMs = 12000,
}) {
  const authUrl = buildAuthorizeUrl();

  if (oauthRedirectOrCode) {
    const code = extractOauthCode(oauthRedirectOrCode);
    if (!code) {
      return {
        ok: false,
        status: 'error',
        authorizeUrl: authUrl,
        message: 'Link OAuth không chứa tham số code=... hợp lệ.',
      };
    }
    try {
      const session = await exchangeOauthCode(code, { proxyUrl, timeoutMs });
      return { ok: true, status: 'authenticated', session, authorizeUrl: authUrl };
    } catch (err) {
      return {
        ok: false,
        status: 'error',
        authorizeUrl: authUrl,
        message: `Đổi mã OAuth thất bại: ${err.message}`,
      };
    }
  }

  if (!username || !password) {
    return {
      ok: false,
      status: 'missing_credentials',
      authorizeUrl: authUrl,
      message: 'Vui lòng nhập đầy đủ Tài khoản và Mật khẩu Garena.',
    };
  }

  const oauthParams = {
    client_id: String(GOP_APP_ID),
    redirect_uri: GOP_REDIRECT_URI,
    response_type: 'code',
    display: 'embedded',
    locale: 'vi_VN',
    platform: '1',
  };
  const ssoOauthUrl = `${SSO_AUTH_BASE}/universal/oauth?${new URLSearchParams(oauthParams).toString()}`;
  const hdrs = ssoHeaders(ssoOauthUrl);

  try {
    let ddVal = parseDatadomeCookie(datadomeCookie);
    if (!ddVal) {
      ddVal = await fetchIosDatadomeSdkCookie({ proxyUrl, timeoutMs: Math.min(8000, timeoutMs) });
    }
    if (ddVal) {
      hdrs.Cookie = buildCookieHeader(ddVal);
    }

    // 1. Prelogin
    const preQs = new URLSearchParams({
      app_id: SSO_OAUTH_APP_ID,
      account: username,
      format: 'json',
      id: String(Date.now()),
    }).toString();
    const preResp = await httpRequest(`${SSO_PRELOGIN_URL}?${preQs}`, {
      method: 'GET',
      headers: hdrs,
      timeoutMs,
      proxyUrl,
    });
    if (preResp.cookies.datadome) {
      ddVal = parseDatadomeCookie(preResp.cookies.datadome) || ddVal;
      if (ddVal) hdrs.Cookie = buildCookieHeader(ddVal);
    }
    const preJson = safeJsonDict(preResp.text);
    if (preJson.error === 'error_no_account') {
      return {
        ok: false,
        status: 'auth_failed',
        errorCode: 'error_no_account',
        authorizeUrl: authUrl,
        message: 'Tài khoản Garena không tồn tại.',
      };
    }
    if (preResp.status === 403 || preJson.error || !preJson.v1 || !preJson.v2) {
      const capUrl = String(preJson.url || preResp.headers.location || '').trim();
      return {
        ok: false,
        status: 'challenge_required',
        stage: 'prelogin',
        errorCode: String(preJson.error || `http_${preResp.status}`),
        authorizeUrl: authUrl,
        captchaUrl: capUrl,
        datadomeCookie: ddVal,
        message:
          'Garena/DataDome đang tạm chặn bước kiểm tra tài khoản (403). Hãy thử lại sau hoặc dán cookie datadome / link OAuth.',
      };
    }

    // 2. Login
    const encPw = garenaSsoEncryptPassword(password, String(preJson.v1), String(preJson.v2));
    const loginParams = new URLSearchParams({
      app_id: SSO_OAUTH_APP_ID,
      account: username,
      password: encPw,
      format: 'json',
      id: String(Date.now()),
    });
    if (captchaToken && captchaToken.trim()) {
      const ctok = captchaToken.trim();
      loginParams.set('shopee_captcha_token', ctok);
      loginParams.set('captcha_token', ctok);
    }

    const loginResp = await httpRequest(`${SSO_LOGIN_URL}?${loginParams.toString()}`, {
      method: 'GET',
      headers: hdrs,
      timeoutMs,
      proxyUrl,
    });
    if (loginResp.cookies.datadome) {
      ddVal = parseDatadomeCookie(loginResp.cookies.datadome) || ddVal;
    }
    const lg = safeJsonDict(loginResp.text);
    const err = String(lg.error || '');

    if (err === 'error_auth' || err === 'error_password_invalid' || err === 'error_params') {
      return {
        ok: false,
        status: 'auth_failed',
        errorCode: err,
        authorizeUrl: authUrl,
        message: 'Sai tài khoản hoặc mật khẩu Garena.',
      };
    }

    if (err === 'error_captcha' || err === 'error_security_ban') {
      const slide = await generateSlideCaptcha({ datadomeCookie: ddVal, proxyUrl, timeoutMs });
      if (slide.ok) {
        return {
          ok: false,
          status: 'slide_captcha_required',
          errorCode: err,
          authorizeUrl: authUrl,
          datadomeCookie: ddVal,
          slideCaptcha: slide,
          message: 'Garena yêu cầu kéo mảnh ghép xác thực (SlideCaptcha).',
        };
      }
      return {
        ok: false,
        status: 'challenge_required',
        stage: 'login',
        errorCode: err,
        authorizeUrl: authUrl,
        captchaUrl: slide.captcha_url || '',
        datadomeCookie: ddVal,
        message: 'Garena yêu cầu xác thực bổ sung nhưng bị DataDome chặn tải mảnh ghép.',
      };
    }

    if (loginResp.status === 403 || err || (!lg.session_key && !lg.code)) {
      const capUrl = String(lg.url || loginResp.headers.location || '').trim();
      return {
        ok: false,
        status: 'challenge_required',
        stage: 'login',
        errorCode: err || `http_${loginResp.status}`,
        authorizeUrl: authUrl,
        captchaUrl: capUrl,
        datadomeCookie: ddVal,
        message: `Garena tạm chặn đăng nhập (${err || `http_${loginResp.status}`}).`,
      };
    }

    // 3. Extract session cookies & optional profile
    const ssoKey = String(loginResp.cookies.sso_key || lg.session_key || '');
    const extraCk = {};
    for (const [k, v] of Object.entries(loginResp.cookies)) {
      if (k !== 'datadome' && k !== 'sso_key' && v) extraCk[k] = v;
    }
    const grantCookieHdr = buildCookieHeader(ddVal, ssoKey, extraCk);

    let garenaProfile = null;
    try {
      const profHdrs = {
        'User-Agent': SSO_USER_AGENT,
        Referer: 'https://account.garena.com/',
        Accept: 'application/json, text/plain, */*',
      };
      if (grantCookieHdr) profHdrs.Cookie = grantCookieHdr;
      const profResp = await httpRequest(GARENA_PROFILE_URL, {
        method: 'GET',
        headers: profHdrs,
        timeoutMs: Math.min(8000, timeoutMs),
        proxyUrl,
      });
      if (profResp.status === 200) {
        const parsedProf = safeJsonDict(profResp.text);
        if (Object.keys(parsedProf).length > 0) garenaProfile = parsedProf;
      }
    } catch {
      garenaProfile = null;
    }

    // 4. Obtain GOP OAuth code
    let code = String(lg.code || '').trim();
    let capUrl = '';
    const grantHdrs = ssoHeaders(ssoOauthUrl);
    if (grantCookieHdr) grantHdrs.Cookie = grantCookieHdr;

    if (!code) {
      const grantForm = new URLSearchParams({
        ...oauthParams,
        all_platforms: '1',
        format: 'json',
        id: String(Date.now()),
      }).toString();
      for (const grantUrl of [SSO_OAUTH_GRANT_URL, `${GOP_BASE_URL}/oauth/token/grant`]) {
        const r = await httpRequest(grantUrl, {
          method: 'POST',
          headers: { ...grantHdrs, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: grantForm,
          timeoutMs,
          proxyUrl,
        });
        const loc = String(r.headers.location || '').trim();
        const j = safeJsonDict(r.text);
        code = String(j.code || '').trim() || extractOauthCode(String(j.redirect_uri || loc));
        if (code) break;
        if (r.status === 403 || j.url || loc.toLowerCase().includes('captcha')) {
          capUrl = String(j.url || loc).trim();
          break;
        }
      }
    }

    if (!code && !capUrl) {
      const oauthQs = new URLSearchParams(oauthParams).toString();
      for (const apiUrl of [
        `${GOP_BASE_URL}/api/universal/oauth?${oauthQs}`,
        `${SSO_AUTH_BASE}/api/universal/oauth?${oauthQs}`,
      ]) {
        const r = await httpRequest(apiUrl, {
          method: 'GET',
          headers: grantHdrs,
          timeoutMs,
          proxyUrl,
        });
        const loc = String(r.headers.location || '').trim();
        const j = safeJsonDict(r.text);
        code = extractOauthCode(String(j.redirect_uri || j.code || loc));
        if (code) break;
        if (r.status === 403 || j.url || loc.toLowerCase().includes('captcha')) {
          capUrl = String(j.url || loc).trim();
          break;
        }
      }
    }

    if (!code && !capUrl) {
      for (const startUrl of [ssoOauthUrl, authUrl]) {
        let curUrl = startUrl;
        for (let hop = 0; hop < 4; hop++) {
          const r = await httpRequest(curUrl, {
            method: 'GET',
            headers: {
              'User-Agent': SSO_USER_AGENT,
              Accept: 'text/html,application/xhtml+xml,application/json,*/*;q=0.8',
              ...(grantCookieHdr ? { Cookie: grantCookieHdr } : {}),
            },
            timeoutMs,
            proxyUrl,
          });
          const loc = String(r.headers.location || '').trim();
          code = extractOauthCode(loc);
          if (!code && r.text) {
            const m = /gop100054:\/\/[^\s"'<>]+/.exec(r.text);
            if (m) code = extractOauthCode(m[0]);
          }
          if (code) break;
          const capJ = safeJsonDict(r.text);
          if (r.status === 403 || capJ.url || loc.toLowerCase().includes('captcha')) {
            capUrl = String(capJ.url || loc).trim();
            break;
          }
          if (loc.startsWith('https://')) {
            curUrl = loc;
            continue;
          }
          break;
        }
        if (code || capUrl) break;
      }
    }

    if (!code) {
      return {
        ok: false,
        status: 'challenge_required',
        stage: 'oauth',
        errorCode: 'missing_oauth_code',
        authorizeUrl: authUrl,
        captchaUrl: capUrl,
        datadomeCookie: ddVal,
        message:
          'Đăng nhập Garena thành công nhưng bước cấp OAuth bị chặn. Hãy thử lại hoặc dán link gop100054://?code=...',
      };
    }

    // 5. Exchange code -> GOP access token
    const session = await exchangeOauthCode(code, { proxyUrl, timeoutMs });
    session.garenaProfile = garenaProfile;
    if (!session.uid && garenaProfile?.user_info?.uid) {
      session.uid = Number.parseInt(garenaProfile.user_info.uid, 10) || 0;
    }
    return { ok: true, status: 'authenticated', session, authorizeUrl: authUrl };
  } catch (err) {
    return {
      ok: false,
      status: 'network_error',
      authorizeUrl: authUrl,
      message: `Lỗi kết nối Garena SSO: ${err.message}`,
    };
  }
}
