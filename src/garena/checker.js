import { authenticateGarena, exchangeMsdkSession } from './auth.js';
import { sharedLqCatalog } from './catalog.js';
import {
  CLIENT_APP_VERSION,
  CLIENT_RES_VERSION,
  DEFAULT_LOGIC_WORLD_ID,
  getActiveClientVersions,
  parseVersionInt,
  saveClientVersions,
} from './config.js';
import { ENC_TAES, KEY_SERVER } from './crypto.js';
import { LobbyClient, createAccountState } from './lobby.js';
import { buildSkinReport, classifyReportSkinBuckets, formatSkinPipeLine } from './skin-formatter.js';
import { TConndClient } from './tconnd.js';
import { resolveVnLobbyEndpoint } from './tdir.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function buildVersionCandidates(
  appVersion = CLIENT_APP_VERSION,
  resVersion = CLIENT_RES_VERSION,
  tdirVersions = [],
  { maxResBump = 5 } = {}
) {
  const baseApp = String(appVersion || CLIENT_APP_VERSION).trim();
  const baseRes = String(resVersion || CLIENT_RES_VERSION).trim();
  const seen = new Set();
  const out = [];

  const add = (aV, rV) => {
    const key = `${aV}/${rV}`;
    if (seen.has(key)) return;
    try {
      parseVersionInt(aV);
      parseVersionInt(rV);
    } catch {
      return;
    }
    seen.add(key);
    out.push([aV, rV]);
  };

  add(baseApp, baseRes);
  const parts = baseRes.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length === 4 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    const [a, b, c, d] = parts;
    for (let delta = 1; delta <= maxResBump; delta++) {
      if (d + delta <= 127) add(baseApp, `${a}.${b}.${c}.${d + delta}`);
    }
    if (d > 0) add(baseApp, `${a}.${b}.${c}.${d - 1}`);
    if (d + 1 <= 127) add(`${a}.${b}.${c}.${d + 1}`, `${a}.${b}.${c}.${d + 1}`);
  }

  let baseResInt = 0;
  try {
    baseResInt = parseVersionInt(baseRes);
  } catch {
    baseResInt = 0;
  }
  for (const tv of tdirVersions || []) {
    const cand = String(tv || '').trim();
    if (!cand) continue;
    try {
      if (parseVersionInt(cand) > baseResInt) add(cand, cand);
    } catch {
      // ignore invalid version strings
    }
  }
  return out;
}

/**
 * Full pure-Node.js pipeline:
 * Garena SSO (with ProxyPool retry on DataDome/network errors) -> MSDK v5 -> VN TDir -> TConnd -> Lobby sync.
 * Credentials are used only in RAM and never logged or persisted.
 */
export async function checkGarenaSkins({
  username = '',
  password = '',
  oauthRedirectOrCode = '',
  datadomeCookie = '',
  captchaToken = '',
  proxyPool = null,
  proxyMode = 'direct_fallback',
  proxyMaxRetries = 2,
  proxyDatadomeCooldownSec = 300,
  preferredWorldId = DEFAULT_LOGIC_WORLD_ID,
  catalog = sharedLqCatalog,
}) {
  catalog.ensureLoaded();

  const attemptPlan = proxyPool
    ? proxyPool.buildAttemptPlan({ mode: proxyMode, maxRetries: proxyMaxRetries })
    : [null];

  if (attemptPlan.length === 0) {
    return {
      ok: false,
      status: 'proxy_unavailable',
      message: 'Tất cả proxy hiện đang tạm nghỉ hoặc chưa cấu hình proxy (chế độ proxy_only).',
    };
  }

  let authRes = null;
  let usedProxy = null;

  for (let i = 0; i < attemptPlan.length; i++) {
    const proxyUrl = attemptPlan[i];
    usedProxy = proxyUrl;
    authRes = await authenticateGarena({
      username,
      password,
      oauthRedirectOrCode,
      datadomeCookie: i === 0 ? datadomeCookie : '',
      captchaToken: i === 0 ? captchaToken : '',
      proxyUrl,
      timeoutMs: 12000,
    });

    if (authRes.ok) {
      if (proxyPool && proxyUrl) proxyPool.reportSuccess(proxyUrl);
      break;
    }

    if (authRes.status === 'auth_failed' || authRes.status === 'missing_credentials' || authRes.status === 'slide_captcha_required') {
      // Definitive user-facing status — do not burn another proxy
      break;
    }

    if (authRes.status === 'challenge_required') {
      if (proxyPool && proxyUrl) proxyPool.reportDataDome(proxyUrl, proxyDatadomeCooldownSec);
      continue;
    }

    if (authRes.status === 'network_error') {
      if (proxyPool && proxyUrl) proxyPool.reportFailure(proxyUrl, authRes.message, 60);
      continue;
    }

    break;
  }

  if (!authRes || !authRes.ok || !authRes.session) {
    return {
      ok: false,
      status: authRes?.status || 'error',
      error_code: authRes?.errorCode || '',
      message: authRes?.message || 'Đăng nhập Garena thất bại.',
      authorize_url: authRes?.authorizeUrl || '',
      captcha_url: authRes?.captchaUrl || '',
      datadome_cookie: authRes?.datadomeCookie || '',
      slide_captcha: authRes?.slideCaptcha || null,
      proxy_used: Boolean(usedProxy),
    };
  }

  const sess = authRes.session;
  const gp = sess.garenaProfile && typeof sess.garenaProfile === 'object' ? sess.garenaProfile : {};
  const ui = gp.user_info && typeof gp.user_info === 'object' ? gp.user_info : gp;

  // 2. Exchange GOP session -> MSDK v5 (1137)
  let msdkInfo;
  try {
    msdkInfo = await exchangeMsdkSession({
      gopOpenId: sess.openId,
      gopAccessToken: sess.accessToken,
      gopRefreshToken: sess.refreshToken,
      proxyUrl: usedProxy,
      timeoutMs: 12000,
    });
    if (!msdkInfo.openid || !msdkInfo.token) {
      return {
        ok: false,
        status: 'msdk_error',
        message: `MSDK v5 từ chối phiên đăng nhập (ret=${msdkInfo.ret}: ${msdkInfo.msg || 'unknown'}).`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      status: 'msdk_error',
      message: `Lỗi trao đổi phiên MSDK v5: ${err.message}`,
    };
  }

  // 3. Resolve VN TDir lobby endpoint (cached for 5 minutes across users)
  const endpoint = await resolveVnLobbyEndpoint({
    preferredWorldId,
    openId: msdkInfo.openid,
    timeoutMs: 8000,
  });

  // 4. Connect TConnd & run Lobby login + sync
  const state = createAccountState(endpoint.worldId);
  const rawAvatar = String(ui.icon || ui.avatar || gp.icon || gp.avatar || '').trim();
  state.garena_profile = {
    username: String(ui.username || username || ''),
    uid: Number.parseInt(ui.uid || sess.uid || 0, 10) || 0,
    avatar_url: /^https?:\/\//i.test(rawAvatar) ? rawAvatar : '',
  };
  state.lobby_endpoint = `${endpoint.host}:${endpoint.port} (${endpoint.connectIp}, world=${endpoint.worldId})`;

  const tconnd = new TConndClient({ encMethod: ENC_TAES, keyMode: KEY_SERVER });
  const lobby = new LobbyClient(tconnd, catalog, state);

  const activeVers = getActiveClientVersions();
  const versionCandidates = buildVersionCandidates(
    activeVers.appVersion,
    activeVers.resVersion,
    endpoint.checkSvrVersions || []
  );
  const versionAttemptPlan = [];
  if (versionCandidates.length > 0) {
    const [pApp, pRes] = versionCandidates[0];
    versionAttemptPlan.push([pApp, pRes, false]);
    versionAttemptPlan.push([pApp, pRes, true]);
    for (const [cApp, cRes] of versionCandidates.slice(1)) {
      versionAttemptPlan.push([cApp, cRes, false]);
    }
  }
  const triedVersions = [];
  const gatewayEndpoint = state.lobby_endpoint;

  try {
    let loginInfo = {};

    for (let candIdx = 0; candIdx < versionAttemptPlan.length; candIdx++) {
      const [candApp, candRes] = versionAttemptPlan[candIdx];
      const verTag = `${candApp}/${candRes}`;
      if (!triedVersions.includes(verTag)) triedVersions.push(verTag);

      state.uid = '0';
      state.client_type = 2;
      state.lobby_endpoint = gatewayEndpoint;

      if (candIdx > 0) {
        await tconnd.close();
        await sleep(350);
      }

      await tconnd.connect(endpoint.connectIp, endpoint.port, {
        openId: msdkInfo.openid,
        accessToken: msdkInfo.token,
        timeoutMs: 10000,
      });

      loginInfo = await lobby.loginGame({
        openId: msdkInfo.openid,
        uid: 0n,
        worldId: endpoint.worldId,
        taccZoneId: endpoint.worldId,
        clientType: 2,
        appVersion: candApp,
        resVersion: candRes,
        timeoutMs: 12000,
      });

      for (let hop = 0; hop < 4; hop++) {
        if (loginInfo.status !== 'redirect') break;
        const redHost = String(loginInfo.host || endpoint.connectIp);
        const redPort = Number(loginInfo.port || endpoint.port);
        const srvUid = BigInt(loginInfo.uid || state.uid || sess.uid || 0);
        const srvCltType = Number(loginInfo.client_type ?? state.client_type ?? 2);
        await tconnd.close();
        state.lobby_endpoint = `${redHost}:${redPort} (world=${endpoint.worldId})`;
        await tconnd.connect(redHost, redPort, {
          openId: msdkInfo.openid,
          accessToken: msdkInfo.token,
          timeoutMs: 10000,
        });
        try {
          loginInfo = await lobby.loginGame({
            openId: msdkInfo.openid,
            uid: srvUid,
            worldId: endpoint.worldId,
            taccZoneId: endpoint.worldId,
            clientType: srvCltType,
            appVersion: candApp,
            resVersion: candRes,
            timeoutMs: 12000,
          });
        } catch (err) {
          if (state.ban_info) {
            const until = state.ban_info.ban_until_text ? ` (Hết hạn: ${state.ban_info.ban_until_text})` : '';
            return {
              ok: false,
              status: 'banned',
              message: `Tài khoản bị khóa (1042): ${state.ban_info.message}${until}`,
            };
          }
          throw err;
        }
      }

      if (loginInfo.status !== 'version_mismatch') {
        if (candApp !== activeVers.appVersion || candRes !== activeVers.resVersion) {
          saveClientVersions(candApp, candRes);
        }
        break;
      }
    }

    if (loginInfo.status === 'version_mismatch') {
      return {
        ok: false,
        status: 'lobby_error',
        message: `Lỗi phiên bản client (1190 Err_Errcltversion=91121): server từ chối tất cả phiên bản đã thử (${triedVersions.join(', ')}).`,
      };
    }

    if (loginInfo.status === 'banned') {
      const until = loginInfo.ban_until_text ? ` (Hết hạn: ${loginInfo.ban_until_text})` : '';
      return {
        ok: false,
        status: 'banned',
        message: `Tài khoản bị khóa (1042): ${loginInfo.message || ''}${until}`,
      };
    }

    if (loginInfo.status === 'need_register') {
      return {
        ok: false,
        status: 'no_role',
        message: 'Tài khoản này chưa tạo nhân vật Liên Quân tại máy chủ Việt Nam.',
      };
    }

    await lobby.waitLobbySync(4000);
    await lobby.fetchCoupons(3500, {
      openKey: msdkInfo.rawToken || msdkInfo.token || '',
      pf: msdkInfo.pf || '',
    });

    const report = buildSkinReport(state, catalog);
    const { buckets, matchTokens } = classifyReportSkinBuckets(report);
    // Keep password empty on server side; frontend optionally fills password locally when copying/downloading
    const pipeLineTemplate = formatSkinPipeLine(report, {
      username: username || report.account.garena_username,
      password: '',
    });

    return {
      ok: true,
      status: 'ok',
      account: report.account,
      currency: report.currency,
      vip: report.vip,
      bag_items: report.bag_items,
      counts: report.counts,
      stats: report.stats,
      buckets,
      match_text: matchTokens.join(', '),
      pipe_line_no_pass: pipeLineTemplate,
      skins_raw: report.skins.map((s) => ({
        uni_id: s.uni_id,
        hero_id: s.hero_id,
        skin_id: s.skin_id,
        display_name: s.display_name,
        tier: s.tier,
        wake_level: s.wake_level,
      })),
      evo_skins: report.evo_skins,
      warnings: report.warnings,
    };
  } catch (err) {
    if (state.ban_info) {
      const until = state.ban_info.ban_until_text ? ` (Hết hạn: ${state.ban_info.ban_until_text})` : '';
      return {
        ok: false,
        status: 'banned',
        message: `Tài khoản bị khóa (1042): ${state.ban_info.message}${until}`,
      };
    }
    return {
      ok: false,
      status: 'lobby_error',
      message: `Lỗi đồng bộ sảnh Liên Quân: ${err.message}`,
    };
  } finally {
    await tconnd.close().catch(() => {});
  }
}
