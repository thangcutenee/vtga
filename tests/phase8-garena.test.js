import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import { sharedLqCatalog } from '../src/garena/catalog.js';
import { buildVersionCandidates } from '../src/garena/checker.js';
import {
  formatVersionInt,
  getActiveClientVersions,
  parseVersionInt,
  saveClientVersions,
} from '../src/garena/config.js';
import {
  ENC_TAES,
  ENC_TAES2,
  HEAD_CMD_ACK,
  HEAD_CMD_DATA,
  HEAD_CMD_SSTOP,
  HEAD_CMD_SYN,
  KEY_SERVER,
  TdrReadBuf,
  TdrWriteBuf,
  dhComputeAesKey,
  dhGenerateKeypair,
  garenaSsoEncryptPassword,
  gopHmacSign,
  msdkBodyDecode,
  msdkBodyEncode,
  msdkUrlSig,
  packAuthReqFrame,
  packCspkg,
  packEncryptedDataFrame,
  packSynFrame,
  packTgcpFrame,
  shopeeDecrypt,
  shopeeEncrypt,
  splitTgcpStream,
  taes2Decrypt,
  taes2Encrypt,
  taesDecrypt,
  taesEncrypt,
  unpackCspkg,
  unpackTgcpFrame,
} from '../src/garena/crypto.js';
import { parseProxyUrl } from '../src/garena/http-client.js';
import {
  CS_COUPONS_PAYTYPE_LOGIN,
  ERR_ERRCLTVERSION,
  LobbyClient,
  SCID_ACNTHEROINFO_NTY,
  SCID_CMD_ACNTCOUPONS,
  SCID_CMD_GAMELOGINRSP,
  SCID_NTF_ERRCODE,
  SCID_NTF_PKGDETAIL,
  createAccountState,
  packAcntCouponsReq,
  packLoginSynRsp,
  unpackScpkgGameVipNtf,
  unpackScpkgNtfErrcode,
} from '../src/garena/lobby.js';
import { TConndClient } from '../src/garena/tconnd.js';
import { GarenaJobQueue } from '../src/garena/job-queue.js';
import { ProxyPool } from '../src/garena/proxy-pool.js';
import { GarenaGuard } from '../src/garena/rate-limit.js';
import { lookupApiPolicy } from '../src/http/policy.js';
import { buildSkinReport, classifyReportSkinBuckets, formatSkinPipeLine } from '../src/garena/skin-formatter.js';
import { createApp } from '../src/http/app.js';
import { registerApiRoutes } from '../src/http/routes/index.js';
import { matchTextSkinList } from '../src/http/routes/scan.js';
import { SkinMatcher } from '../src/processor/matcher.js';

test('Garena crypto primitives (TDR, TAES, TAES2, RawDH, TGCP, CSPkg, MSDK, Shopee)', () => {
  // 1. TDR roundtrip
  const w = new TdrWriteBuf();
  w.writeU8(0xab);
  w.writeI8(-5);
  w.writeU16(0x1234);
  w.writeI32(-987654);
  w.writeU64(10939749183587441n); // > Number.MAX_SAFE_INTEGER
  w.writeLen32Cstr('TN_Quang');
  const r = new TdrReadBuf(w.toBuffer());
  assert.equal(r.readU8(), 0xab);
  assert.equal(r.readI8(), -5);
  assert.equal(r.readU16(), 0x1234);
  assert.equal(r.readI32(), -987654);
  assert.equal(r.readU64BigInt(), 10939749183587441n);
  assert.equal(r.readLen32Cstr(), 'TN_Quang');
  assert.equal(r.remaining, 0);

  // 2. TAES & TAES2 across edge lengths
  const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  for (const len of [0, 1, 5, 10, 11, 15, 16, 17, 31, 32, 129]) {
    const pt = Buffer.alloc(len, len & 0xff);
    assert.deepEqual(taesDecrypt(taesEncrypt(pt, key), key), pt);
    assert.deepEqual(taes2Decrypt(taes2Encrypt(pt, key), key), pt);
  }

  // 3. RawDH symmetry
  const alice = dhGenerateKeypair();
  const bob = dhGenerateKeypair();
  const kA = dhComputeAesKey(bob.pubBytes, alice.priv, alice.prime);
  const kB = dhComputeAesKey(alice.pubBytes, bob.priv, bob.prime);
  assert.equal(kA.length, 16);
  assert.deepEqual(kA, kB);

  // 4. TGCP stream splitting & encrypted DATA frame roundtrip
  const syn = packSynFrame({ seq: 1, openId: 'test_openid_123', encMethod: ENC_TAES, keyMode: KEY_SERVER, cutVer: 8, wCmd: 8 });
  const auth = packAuthReqFrame({ seq: 2, appIdStr: '1137', accessToken: 'Jtoken123', sessionKey: key, encMethod: ENC_TAES });
  const cspkg = packCspkg(1002, Buffer.from('hello-lobby'), { iVersion: 5510, dwSvrPkgSeq: 7, dwReserve: 3 });
  const dataFr = packEncryptedDataFrame({ seq: 3, payload: cspkg, sessionKey: key, encMethod: ENC_TAES2, cutVer: 11, wCmd: 12 });
  const joined = Buffer.concat([syn, auth, dataFr, Buffer.from([0x33, 0x66, 0x00])]);
  const { frames, remaining } = splitTgcpStream(joined);
  assert.equal(frames.length, 3);
  assert.equal(remaining.length, 3);

  const uSyn = unpackTgcpFrame(frames[0]);
  assert.equal(uSyn.wHeadCmd, HEAD_CMD_SYN);
  const uData = unpackTgcpFrame(frames[2], { sessionKey: key, encMethod: ENC_TAES2 });
  assert.equal(uData.wHeadCmd, HEAD_CMD_DATA);
  const parsedPkg = unpackCspkg(uData.body);
  assert.equal(parsedPkg.head.dwMsgId, 1002);
  assert.equal(parsedPkg.payload.toString('utf8'), 'hello-lobby');

  // Zlib-compressed CSPkg unpack
  const zPkg = zlib.deflateSync(cspkg);
  const parsedZ = unpackCspkg(zPkg);
  assert.equal(parsedZ.head.dwMsgId, 1002);

  // 5. Garena SSO, GOP HMAC, MSDK & Shopee Captcha crypto
  assert.equal(garenaSsoEncryptPassword('test1234', 'v1key', 'v2key').length, 32);
  assert.equal(gopHmacSign('a=1&b=2', 'secret').length, 64);
  const sig = msdkUrlSig('/v2/auth/login', 'channelid=10', '{"a":1}', 'sdkkey', { encrypt: true });
  assert.ok(sig.endsWith('1') && sig.length === 33);
  const encBody = msdkBodyEncode('{"hello":"vn"}', 'sdkkey', sig);
  assert.equal(msdkBodyDecode(encBody, 'sdkkey', sig), '{"hello":"vn"}');
  const sEnc = shopeeEncrypt('{"app_key":"Garena.PC"}');
  assert.equal(shopeeDecrypt(sEnc), '{"app_key":"Garena.PC"}');
});

test('Lobby 1802/1109/1151 decode, Image 1 pipe format & EVO catalog matching', () => {
  sharedLqCatalog.ensureLoaded();
  const state = createAccountState(1011);
  state.role_exists = true;
  state.role_name = 'TN_Quang';
  state.uid = '10939749183587441';
  state.garena_profile = { username: 'testuser01', uid: 123456 };
  const lobby = new LobbyClient(null, sharedLqCatalog, state);

  // Build synthetic 1802 packet with Nakroth (150: skin 9, 12, 5), Violet (111: skin 7, 2 trial), Ngộ Không (167: EVO skin 7 wake=5)
  const w = new TdrWriteBuf();
  w.writeU32(106);
  w.writeU16(0);
  w.writeU8(0);
  w.writeU32(3); // 3 heroes with skin bits
  w.writeU32(150);
  w.writeU64((1n << 0n) | (1n << 9n) | (1n << 12n));
  w.writeU32(111);
  w.writeU64((1n << 0n) | (1n << 7n) | (1n << 2n));
  w.writeU32(167);
  w.writeU64((1n << 0n) | (1n << 7n)); // Ngộ Không Nhóc Tì Bá Đạo (uni_id 16707)
  w.writeU32(0); // battle list
  w.writeU32(0); // hero list
  w.writeU32(1); // limit skin: Violet 11102 is trial
  w.writeU32(11102);
  w.writeU32(1800000000);
  w.writeU32(0);
  w.writeU32(0);
  // stSelfDefineEquipInfo
  w.writeU32(0);
  w.writeU16(0);
  w.writeU32(0);
  // stSkinWakeInfo (1 EVO skin: Ngộ Không 16707 wake_level=5)
  w.writeI32(1);
  w.writeU32(167);
  w.writeI8(1);
  w.writeU32(100);
  w.writeI32(0);
  w.writeI8(0);
  w.writeU32(16707);
  w.writeU8(5);
  w.writeU64(0n);
  w.writeU8(5);
  w.writeU64(0n);
  w.writeI32(0); // ach
  w.writeI32(0); // comp hold
  w.writeI32(0); // comp use
  w.writeI32(0); // motion

  lobby._onAcntHeroInfo(w.toBuffer());
  assert.ok(state.hero_info_synced);
  assert.ok(state.skins.length >= 3);
  assert.equal(state.limit_skins.length, 1);

  // Build synthetic 1109 bag packet with Đá quý (13020 x2), Thẻ đổi tên (10033 x1 + 11017386 x1), Giấy S xanh (11001396 x5), Tuyệt sắc đỏ (11005180 x3)
  const wb = new TdrWriteBuf();
  wb.writeU8(1); // bType
  wb.writeU16(5); // 5 items
  const bagRows = [
    [1n, 2, 13020, 2],
    [2n, 2, 10033, 1],
    [3n, 2, 11017386, 1],
    [4n, 2, 11001396, 5],
    [5n, 2, 11005180, 3],
  ];
  for (const [uidItem, itype, iid, cnt] of bagRows) {
    wb.writeU64(uidItem);
    wb.writeU16(itype);
    wb.writeU32(iid);
    wb.writeI32(1794693600);
    wb.writeI32(cnt);
    wb.writeU32(0);
  }
  lobby._onPkgDetail(wb.toBuffer());
  assert.ok(state.bag_synced);

  // Synthetic 1151 coupons + 4600 VIP + gold
  state.gold = 400943;
  const wc = new TdrWriteBuf();
  wc.writeI64(250n);
  wc.writeI64(11000n);
  wc.writeI64(50n);
  lobby._onCouponsRsp(wc.toBuffer());

  const wv = new TdrWriteBuf();
  wv.writeU32(1); // dwNtfType
  wv.writeU32(10469); // dwScore
  wv.writeU32(7); // dwCurLevel
  wv.writeU32(0); // dwHeadIconId
  wv.writeU32(0); // dwPendantId
  wv.writeI32(2); // iPrivNum
  wv.writeBytes(Buffer.from([1, 2]));
  wv.writeU32(8); // dwMaxLevel
  wv.writeU32(1700000000); // dwLastRechargeTime
  const parsedVip = unpackScpkgGameVipNtf(wv.toBuffer());
  assert.deepEqual(parsedVip, {
    vip_score: 10469,
    vip_level: 7,
    vip_max_level: 8,
    last_recharge_ts: 1700000000,
  });
  lobby._onGameVipNtf(wv.toBuffer());

  const synBuf = packLoginSynRsp({ openKey: 'raw_key_40', pf: 'garena_pf' });
  const rSyn = new TdrReadBuf(synBuf);
  assert.equal(rSyn.readLen32Cstr(), 'raw_key_40');
  assert.equal(rSyn.readLen32Cstr(), 'garena_pf');
  assert.deepEqual(packAcntCouponsReq(), Buffer.from([CS_COUPONS_PAYTYPE_LOGIN]));

  const report = buildSkinReport(state, sharedLqCatalog);
  assert.equal(report.currency.gold, 400943);
  assert.equal(report.currency.gold_text, '400K');
  assert.equal(report.currency.coupons, 250);
  assert.equal(report.currency.qh_text, '250');
  assert.equal(report.currency.total_save_coupons, 11000);
  assert.equal(report.currency.coupons_synced, true);
  assert.deepEqual(report.vip, {
    vip_level: 7,
    vip_max_level: 8,
    vip_score: 10469,
    last_recharge_ts: 1700000000,
  });
  assert.deepEqual(report.bag_items, { da_quy: 2, the_doi_ten: 2, gts_xanh: 5, gts_hong: 3 });
  const { buckets, matchTokens } = classifyReportSkinBuckets(report);
  const pipe = formatSkinPipeLine(report, { username: 'testuser01', password: '' });

  assert.ok(pipe.startsWith('testuser01|||10939749183587441||TẤT CẢ SKIN: '));
  assert.ok(pipe.includes('|CÁC SKIN SS: '));
  assert.ok(pipe.includes('|CÁC SKIN SSS: '));
  assert.ok(pipe.includes('|CÁC SKIN ANIME VIP: '));
  assert.ok(pipe.includes('|ANIME TỔNG: '));
  assert.ok(pipe.includes('|QUÂN HUY HIỆN TẠI: 250|QUÂN HUY ĐÃ NẠP: 10469'));
  assert.ok(buckets.all.length >= 3);
  assert.ok(matchTokens.some((t) => /Bậc 5/.test(t)));

  // Verify EVO skin matches catalog.json properly
  const matcher = new SkinMatcher();
  const matched = matchTextSkinList(matchTokens.join(', '), matcher);
  const pipeMatched = matchTextSkinList(pipe, matcher);
  assert.equal(pipeMatched.ok, true);
  assert.equal(pipeMatched.account_name, 'testuser01');
  assert.equal(pipeMatched.currency.coupons, 250);
  assert.equal(pipeMatched.currency.recharged_coupons, 10469);
  assert.ok(!pipeMatched.unmatched.includes('testuser01'));
  assert.ok(!pipeMatched.unmatched.includes('10939749183587441'));
  assert.ok(pipeMatched.skins.length >= 1);
  const manualMatched = matchTextSkinList('QH: 350, QH đã nạp: 15,5k\nFlorentino Tinh Hệ', matcher);
  assert.equal(manualMatched.currency.coupons, 350);
  assert.equal(manualMatched.currency.recharged_coupons, 15500);
  const manualMatched2 = matchTextSkinList('Quân huy hiện tại: 150 | Đã nạp: 15,000 QH | Florentino Tinh Hệ', matcher);
  assert.equal(manualMatched2.currency.coupons, 150);
  assert.equal(manualMatched2.currency.recharged_coupons, 15000);
  assert.ok(matched.ok);
  assert.ok(matched.skins.length >= 1, 'Expected at least 1 skin matched in catalog.json');
  const evoHit = matched.skins.find((s) => s.tier === 'EVO' && s.evo_level === 5);
  assert.ok(evoHit, 'Expected EVO level 5 skin to match accurately from wake_level');
});

test('GarenaGuard anti-spam layers & ProxyPool rotation', async () => {
  const pool = new ProxyPool();
  pool.configure(['http://u:p@1.2.3.4:8080', '5.6.7.8:9090:user2:pass2', 'socks5://9.9.9.9:1080']);
  assert.equal(pool.size(), 3);
  assert.equal(parseProxyUrl('5.6.7.8:9090:user2:pass2').username, 'user2');

  const plan = pool.buildAttemptPlan({ mode: 'direct_fallback', maxRetries: 2 });
  assert.equal(plan.length, 3);
  assert.equal(plan[0], null);
  pool.reportDataDome(plan[1], 300);
  const sum = pool.getSummary();
  assert.equal(sum.cooling, 1);
  assert.equal(sum.healthy, 2);

  const guard = new GarenaGuard({
    enabled: true,
    max_concurrent: 1,
    max_queue: 1,
    user_cooldown_sec: 10,
    user_hourly_limit: 3,
    user_daily_limit: 5,
    ip_hourly_limit: 4,
    ip_daily_limit: 10,
    max_consecutive_auth_fails: 2,
    auth_fail_lockout_sec: 120,
    same_account_cooldown_sec: 30,
    admin_bypass_limits: true,
  });

  // Disabled blocks normal user, allows admin
  guard.updateSettings({ ...guard.settings, enabled: false });
  assert.equal(guard.checkBeforeAcquire({ userId: 'u1', ip: '1.1.1.1', isAdmin: false }).allowed, false);
  assert.equal(guard.checkBeforeAcquire({ userId: 'adm', ip: '1.1.1.1', isAdmin: true }).allowed, true);
  guard.updateSettings({ ...guard.settings, enabled: true });

  // Single active job per user
  const release1 = await guard.acquireSlot('u1');
  assert.equal(guard.checkBeforeAcquire({ userId: 'u1', ip: '1.1.1.1' }).allowed, false);
  release1();

  // Brute-force lockout after 2 consecutive auth failures
  guard.recordAttempt({ userId: 'u2', ip: '2.2.2.2', garenaUsername: 'accA', outcome: 'auth_failed' });
  guard.recordAttempt({ userId: 'u2', ip: '2.2.2.2', garenaUsername: 'accA', outcome: 'auth_failed' });
  const locked = guard.checkBeforeAcquire({ userId: 'u2', ip: '2.2.2.2', isCaptchaRetry: true });
  assert.equal(locked.allowed, false);
  assert.ok(locked.error.includes('Tạm khóa'));

  guard.clearLockouts();
  assert.equal(guard.checkBeforeAcquire({ userId: 'u2', ip: '2.2.2.2', isCaptchaRetry: true }).allowed, true);

  // Hourly quota enforcement after 3rd attempt
  guard.recordAttempt({ userId: 'u2', ip: '2.2.2.2', garenaUsername: 'accB', outcome: 'ok' });
  const overQuota = guard.checkBeforeAcquire({ userId: 'u2', ip: '2.2.2.2', garenaUsername: 'accC', isCaptchaRetry: true });
  assert.equal(overQuota.allowed, false);
  assert.ok(overQuota.error.includes('giới hạn'));
});

test('HTTP routes /api/garena/* auth, check-skins & admin settings guard', async () => {
  const matcher = new SkinMatcher();
  const users = {
    tok_user: { id: 'usr_1', email: 'user@test.local', role: 'user' },
    tok_admin: { id: 'adm_1', email: 'admin@test.local', role: 'admin' },
  };
  let mockCheckCalled = 0;

  const testGuard = new GarenaGuard({ enabled: true, admin_bypass_limits: true });
  const testPool = new ProxyPool();
  const isolatedGarenaService = {
    guard: testGuard,
    proxyPool: testPool,
    getSettings: () => testGuard.settings,
    reloadFromDb: () => testGuard.settings,
    saveSettings: (next) => {
      testGuard.updateSettings({ ...testGuard.settings, ...next });
      return testGuard.settings;
    },
  };

  const app = createApp({
    getSessionUser: (tok) => users[tok] || null,
    registerApiRoutes,
    matcher,
    garenaService: isolatedGarenaService,
    checkSkinsFn: async ({ username }) => {
      mockCheckCalled++;
      if (username === 'failacc') {
        return { ok: false, status: 'lobby_error', message: 'Lỗi đồng bộ sảnh Liên Quân: SSTOP reason=7 (phase=data)' };
      }
      return {
        ok: true,
        status: 'ok',
        account: { role_name: 'MockPlayer', uid: '10939749183587441', garena_username: username },
        currency: { gold: 46883, gold_text: '46883', ruby: 100, coupons: 50, limit_coupons: 0, total_save_coupons: 0 },
        bag_items: { da_quy: 1, the_doi_ten: 2, gts_xanh: 4, gts_hong: 2 },
        counts: { heroes: 50, permanent_skins: 2, limit_skins: 0, evo_skins: 0 },
        buckets: {
          all: ['Florentino Tà long kiếm sĩ', 'Nakroth Bboy công nghệ'],
          ss: [],
          sss: [],
          anime_vip: [],
          anime_total: [],
        },
        match_text: 'Florentino Tà long kiếm sĩ, Nakroth Bboy công nghệ',
        pipe_line_no_pass: `${username}|||10939749183587441||TẤT CẢ SKIN: Florentino Tà long kiếm sĩ, Nakroth Bboy công nghệ|CÁC SKIN SS: |CÁC SKIN SSS: |CÁC SKIN ANIME VIP: |ANIME TỔNG: `,
        evo_skins: [],
      };
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const reqJson = (method, p, { token = '', body = null } = {}) =>
    new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const r = http.request(
        {
          host: '127.0.0.1',
          port,
          path: p,
          method,
          headers: {
            ...(token ? { Cookie: `aov_session=${token}` } : {}),
            ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
        }
      );
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });

  try {
    // 1. Unauthenticated -> 401
    const r0 = await reqJson('GET', '/api/garena/status');
    assert.equal(r0.status, 401);

    // 2. Non-admin cannot access admin garena settings -> 403
    const r1 = await reqJson('GET', '/api/admin/garena/settings', { token: 'tok_user' });
    assert.equal(r1.status, 403);

    // 3. Admin can read admin garena settings -> 200
    const r2 = await reqJson('GET', '/api/admin/garena/settings', { token: 'tok_admin' });
    assert.equal(r2.status, 200);
    assert.equal(r2.json.ok, true);

    // 4. User checks skins -> returns matched skins & NEVER echoes password
    const r3 = await reqJson('POST', '/api/garena/check-skins', {
      token: 'tok_user',
      body: { username: 'demoacc', password: 'SuperSecretPassword999' },
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.json.ok, true);
    assert.equal(mockCheckCalled, 1);
    assert.equal(r3.json.account.role_name, 'MockPlayer');
    assert.equal(r3.json.currency.gold_text, '46883');
    assert.deepEqual(r3.json.bag_items, { da_quy: 1, the_doi_ten: 2, gts_xanh: 4, gts_hong: 2 });
    assert.ok(r3.json.matched_skins.length >= 1);
    assert.ok(!JSON.stringify(r3.json).includes('SuperSecretPassword999'));

    // 5. Non-admin gets generic error message on failures; Admin gets detailed message
    const r4 = await reqJson('POST', '/api/garena/check-skins', {
      token: 'tok_admin',
      body: { username: 'failacc', password: 'pw' },
    });
    assert.equal(r4.json.ok, false);
    assert.ok(r4.json.error.includes('SSTOP reason=7'));

    const r5 = await reqJson('POST', '/api/garena/check-skins', {
      token: 'tok_user',
      body: { username: 'failacc', password: 'pw' },
    });
    assert.equal(r5.json.ok, false);
    assert.equal(r5.json.error, 'Lỗi vui lòng thử lại sau');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Client version bitfield, 1190 Err_Errcltversion (91121) decoder & loopback recovery', async () => {
  assert.equal(parseVersionInt('1.64.1.14'), 50331790);
  assert.equal(parseVersionInt('1.64.1.15'), 50331791);
  assert.equal(formatVersionInt(50331790), '1.64.1.14');
  assert.equal(formatVersionInt(50331791), '1.64.1.15');

  const cands = buildVersionCandidates('1.64.1.14', '1.64.1.14', ['1.65.1.14'], { maxResBump: 2 });
  assert.deepEqual(cands, [
    ['1.64.1.14', '1.64.1.14'],
    ['1.64.1.14', '1.64.1.15'],
    ['1.64.1.14', '1.64.1.16'],
    ['1.64.1.14', '1.64.1.13'],
    ['1.64.1.15', '1.64.1.15'],
    ['1.65.1.14', '1.65.1.14'],
  ]);

  const parsedErr = unpackScpkgNtfErrcode(Buffer.from('000163f1000000000000', 'hex'));
  assert.equal(parsedErr.err_code, ERR_ERRCLTVERSION);
  assert.equal(parsedErr.name, 'Err_Errcltversion');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-ver-'));
  try {
    const cachePath = path.join(tmpDir, 'garena_version_cache.json');
    saveClientVersions('1.64.1.14', '1.64.1.16', { cachePath });
    const loaded = getActiveClientVersions({ cachePath });
    assert.equal(loaded.resVersion, '1.64.1.16');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Loopback mock TCP server rejecting res=1.64.1.14 with 1190(91121)+SSTOP(7) and accepting 1.64.1.15
  const sessionKey = crypto.randomBytes(16);
  const seenResVers = [];
  const srvSockets = new Set();
  const srv = net.createServer((socket) => {
    srvSockets.add(socket);
    socket.on('close', () => srvSockets.delete(socket));
    let rx = Buffer.alloc(0);
    let srvSeq = 1;
    socket.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      const { frames, remaining } = splitTgcpStream(rx);
      rx = remaining;
      for (const raw of frames) {
        const f = unpackTgcpFrame(raw, { sessionKey, encMethod: ENC_TAES });
        if (f.wHeadCmd === HEAD_CMD_SYN) {
          const wExt = new TdrWriteBuf();
          wExt.writeU8(KEY_SERVER);
          wExt.writeU8(sessionKey.length);
          wExt.writeBytes(sessionKey);
          wExt.writeU8(0);
          wExt.writeU32(1024);
          wExt.writeU32(0);
          socket.write(
            packTgcpFrame({
              wHeadCmd: HEAD_CMD_ACK,
              seq: f.iSeq,
              extHead: wExt.toBuffer(),
              body: Buffer.from([0, 0]),
            })
          );
        } else if (f.wHeadCmd === HEAD_CMD_DATA && f.body.length >= 16) {
          const csRaw = f.wVersion === 8 && f.body.length >= 20 ? f.body.subarray(4) : f.body;
          const { head, payload } = unpackCspkg(csRaw);
          if (head.dwMsgId === 1002 && payload.length >= 8) {
            const resVer = payload.readInt32BE(4);
            seenResVers.push(resVer);
            srvSeq += 1;
            if (resVer < parseVersionInt('1.64.1.15')) {
              const errPkg = packCspkg(SCID_NTF_ERRCODE, Buffer.from('000163f1000000000000', 'hex'), {
                iVersion: 5510,
                dwSvrPkgSeq: srvSeq,
              });
              socket.write(
                packEncryptedDataFrame({ seq: srvSeq, payload: errPkg, sessionKey, encMethod: ENC_TAES })
              );
              const sstopBody = Buffer.alloc(4);
              sstopBody.writeInt32BE(7, 0);
              socket.write(
                packTgcpFrame({ wHeadCmd: HEAD_CMD_SSTOP, seq: srvSeq + 1, body: sstopBody, cutVer: 8, wCmd: 8 })
              );
              socket.end();
              return;
            }
            const wRsp = new TdrWriteBuf();
            wRsp.writeI32(0);
            wRsp.writeU32(88);
            wRsp.writeU64(5194450620187761n);
            wRsp.writeU32(30);
            wRsp.writeU32(0);
            wRsp.writeU32(30);
            wRsp.writeU32(0);
            wRsp.writeU32(0);
            wRsp.writeU32(0);
            wRsp.writeU32(0);
            wRsp.writeU32(1);
            wRsp.writeU32(0);
            wRsp.writeLen32Cstr('NodeVerHero');
            const rspPkg = packCspkg(SCID_CMD_GAMELOGINRSP, wRsp.toBuffer(), { iVersion: 5510, dwSvrPkgSeq: srvSeq });
            socket.write(packEncryptedDataFrame({ seq: srvSeq, payload: rspPkg, sessionKey, encMethod: ENC_TAES }));
          }
        }
      }
    });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const tc = new TConndClient({ encMethod: ENC_TAES, keyMode: KEY_SERVER });
  try {
    const lobby = new LobbyClient(tc, sharedLqCatalog);
    await tc.connect('127.0.0.1', port, { openId: 'oid_node_ver', timeoutMs: 4000 });
    const r1 = await lobby.loginGame({
      openId: 'oid_node_ver',
      appVersion: '1.64.1.14',
      resVersion: '1.64.1.14',
      timeoutMs: 4000,
    });
    assert.equal(r1.status, 'version_mismatch');
    assert.equal(r1.err_code, 91121);
    await tc.close();

    await tc.connect('127.0.0.1', port, { openId: 'oid_node_ver', timeoutMs: 4000 });
    const r2 = await lobby.loginGame({
      openId: 'oid_node_ver',
      appVersion: '1.64.1.14',
      resVersion: '1.64.1.15',
      timeoutMs: 4000,
    });
    assert.equal(r2.status, 'logged_in');
    assert.equal(r2.role_name, 'NodeVerHero');
    assert.deepEqual(seenResVers, [50331790, 50331791]);
  } finally {
    await tc.close();
    for (const s of srvSockets) s.destroy();
    await new Promise((resolve) => srv.close(resolve));
  }
});

test('GarenaJobQueue async concurrency, queue cancellation, owner isolation & guard TTL sweep', async () => {
  assert.ok(lookupApiPolicy('POST', '/api/garena/check-jobs/enqueue'));
  assert.ok(lookupApiPolicy('GET', '/api/garena/check-jobs/get'));
  assert.ok(lookupApiPolicy('POST', '/api/garena/check-jobs/cancel'));

  const guard = new GarenaGuard({
    enabled: true,
    max_concurrent: 2,
    max_queue: 5,
    user_cooldown_sec: 1,
    same_account_cooldown_sec: 1,
  });
  const jq = new GarenaJobQueue(guard, { resultTtlMs: 60_000, queueTimeoutMs: 5_000 });

  try {
    let releaseTask1;
    let releaseTask2;
    const p1 = new Promise((r) => { releaseTask1 = r; });
    const p2 = new Promise((r) => { releaseTask2 = r; });

    const j1 = jq.enqueue({
      userId: 'u1',
      runTask: async () => {
        await p1;
        return { ok: true, account: { role_name: 'Acc1' } };
      },
    });
    const j2 = jq.enqueue({
      userId: 'u2',
      runTask: async () => {
        await p2;
        return { ok: true, account: { role_name: 'Acc2' } };
      },
    });
    const j3 = jq.enqueue({
      userId: 'u3',
      runTask: async () => ({ ok: true, account: { role_name: 'Acc3' } }),
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(jq.getJob(j1.job_id, { userId: 'u1' }).status, 'running');
    assert.equal(jq.getJob(j2.job_id, { userId: 'u2' }).status, 'running');
    const j3Snap = jq.getJob(j3.job_id, { userId: 'u3' });
    assert.equal(j3Snap.status, 'queued');
    assert.equal(j3Snap.queue_position, 1);

    // Owner isolation
    assert.equal(jq.getJob(j1.job_id, { userId: 'u2' }).forbidden, true);
    assert.equal(jq.getJob(j1.job_id, { userId: 'adm', isAdmin: true }).status, 'running');

    // Cancel queued job j3 -> removes from guard queue & activeUsers immediately
    const c3 = jq.cancelJob(j3.job_id, { userId: 'u3' });
    assert.equal(c3.cancelled, true);
    assert.equal(c3.job.status, 'cancelled');
    assert.equal(guard.getQueuePosition('u3'), 0);
    assert.equal(guard.getStats().queued_jobs, 0);

    // Complete running jobs j1 & j2
    releaseTask1();
    releaseTask2();
    await new Promise((r) => setTimeout(r, 30));

    const done1 = jq.getJob(j1.job_id, { userId: 'u1' });
    const done2 = jq.getJob(j2.job_id, { userId: 'u2' });
    assert.equal(done1.status, 'completed');
    assert.equal(done1.result.account.role_name, 'Acc1');
    assert.equal(done2.status, 'completed');
    assert.equal(done2.result.account.role_name, 'Acc2');
    assert.equal(guard.getStats().active_jobs, 0);

    // Guard TTL sweep cleans stale timestamps
    guard.recordAttempt({ userId: 'stale_u', ip: '9.9.9.9', garenaUsername: 'stale_acc', outcome: 'ok' });
    guard.pruneStaleEntries(Date.now() + 26 * 60 * 60 * 1000);
    assert.equal(guard._userChecks.has('stale_u'), false);
    assert.equal(guard._ipChecks.has('9.9.9.9'), false);
    assert.equal(guard._accountLastChecked.has('stale_acc'), false);
  } finally {
    jq.dispose();
    guard.dispose();
  }
});
