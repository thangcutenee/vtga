import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase12-billing-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { withDbConn, prepareStmt } = await import('../src/db/connection.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../src/http/security.js');
const { newImage } = await import('../src/pil/index.js');
const { SkinMatcher } = await import('../src/processor/matcher.js');
const layout = await import('../frontend/src/utils/posterLayout.js');
const skinRules = await import('../frontend/src/utils/skinRules.js');

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function reqJson(port, method, reqPath, { cookie = '', body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(payload
            ? {
                ...JSON_HEADERS,
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try {
            json = JSON.parse(buf.toString('utf8'));
          } catch {
            // non-JSON
          }
          resolve({ status: res.statusCode, headers: res.headers, buf, json });
        });
      }
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function cookieOf(res) {
  return (res.headers['set-cookie']?.[0] || '').split(';')[0];
}

describe('Phase 12: Per-Skin Pricing, Credit/VND Choice, 1-Edit/24h Policy, Edit Watermark & 100% Exact-Fit Layouts', () => {
  let server;
  let port;
  let matcher;
  let sampleSkin;
  let adminCookie = '';
  let userCookie = '';
  let userId = '';

  before(async () => {
    resetAllRateLimiters();
    fs.mkdirSync(path.join(TMP_DATA, 'skins'), { recursive: true });
    const sampleImgPath = path.join(TMP_DATA, 'skins', 'hayate_test.jpg');
    await newImage('RGB', [120, 170], [90, 60, 180]).save(sampleImgPath, 'JPEG');
    fs.writeFileSync(
      path.join(TMP_DATA, 'catalog.json'),
      JSON.stringify({
        skins: [
          {
            id: 'sk_hayate_1',
            name: 'Hayate Thứ Nguyên Vệ Thần',
            hero: 'Hayate',
            tier: 'SSS',
            image: '/data/skins/hayate_test.jpg',
          },
        ],
        effects: [],
        evo_badges: [],
        top_badges: [],
        items: [],
        skin_tags: [],
      }),
      'utf8'
    );

    db.initDb({ runAutoBackup: false });
    matcher = new SkinMatcher();
    sampleSkin = matcher.catalog.skins[0];

    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
      matcher,
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const admRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'admin@p12.local', password: 'AdminPass#2026' },
    });
    assert.equal(admRes.status, 200);
    adminCookie = cookieOf(admRes);

    // Enable Limit Mode with 200 VND / skin, 1 free edit / 24h, watermark ON
    const cfgRes = await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: {
        enabled: true,
        render_price_vnd: 200,
        default_new_user_poster_daily: 0,
        default_new_user_garena_daily: 0,
        free_edit_max_count: 1,
        free_edit_window_hours: 24,
        edit_watermark_enabled: true,
        edit_watermark_line1: 'VTGA.CLICK',
        edit_watermark_line2: 'CHƯA THANH TOÁN',
      },
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.json.settings.render_price_vnd, 200);
    assert.equal(cfgRes.json.settings.edit_watermark_enabled, true);

    const uRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'buyer@p12.local', password: 'UserPass#2026' },
    });
    assert.equal(uRes.status, 200);
    userCookie = cookieOf(uRes);
    userId = uRes.json.user.id;

    // Top up 20,000 VND and +2 credits
    const walRes = await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: {
        id: userId,
        wallet_action: 'set',
        amount_vnd: 20000,
        credits_action: 'set',
        credits_amount: 2,
        note: 'Nạp test phase12',
      },
    });
    assert.equal(walRes.status, 200);
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.closeDb();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  function makeSkins(n) {
    return Array.from({ length: n }, (_, i) => ({
      uid: `sk_${i + 1}`,
      id: sampleSkin.id,
      name: `${sampleSkin.name} #${i + 1}`,
      image: sampleSkin.image,
      tier: 'SSS',
      selected: true,
    }));
  }

  function makePayload(skinCount, extra = {}) {
    const skins = makeSkins(skinCount);
    return {
      account_name: `Order_${skinCount}`,
      save_db: true,
      base_n: 6,
      frame_shape: 'chu_nhat',
      show_profile: false,
      card_width: 150,
      format: 'jpg',
      skins,
      profile: { rank_full_url: sampleSkin.image },
      full_state: { skins, profile: {}, base_n: 6, frame_shape: 'chu_nhat' },
      ...extra,
    };
  }

  it('blocks regular users without profile screenshot (400 PROFILE_IMAGE_REQUIRED) without deducting quota, while allowing Admin', async () => {
    const before = db.getUserQuotaStatus(userId);

    // Regular user, empty profile => blocked
    const rEmpty = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(4, { profile: {}, show_profile: false, save_db: false }),
    });
    assert.equal(rEmpty.status, 400);
    assert.equal(rEmpty.json.code, 'PROFILE_IMAGE_REQUIRED');

    // Regular user, Garena login with avatar_url only (no profile screenshot) => blocked
    const rAvatarOnly = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(4, {
        profile: { avatar_url: sampleSkin.image },
        show_profile: false,
        save_db: false,
      }),
    });
    assert.equal(rAvatarOnly.status, 400);
    assert.equal(rAvatarOnly.json.code, 'PROFILE_IMAGE_REQUIRED');

    // Quota must remain untouched
    const after = db.getUserQuotaStatus(userId);
    assert.equal(after.balance_vnd, before.balance_vnd);
    assert.equal(after.free_credits, before.free_credits);

    // Admin bypasses the check
    const rAdmin = await reqJson(port, 'POST', '/api/render', {
      cookie: adminCookie,
      body: makePayload(4, { profile: {}, show_profile: false, save_db: false }),
    });
    assert.equal(rAdmin.status, 200);
  });

  it('charges skinCount × unit_price_vnd when choosing wallet, and preserves credits; default auto uses 1 credit', async () => {
    // 1. User has 2 credits & 20,000 VND, explicitly selects payment_method='wallet' for 10 skins (10 × 200 = 2,000đ)
    const rWallet = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(10, { payment_method: 'wallet' }),
    });
    assert.equal(rWallet.status, 200);
    assert.equal(rWallet.json.used_source, 'wallet');
    assert.equal(rWallet.json.charged_vnd, 2000);
    assert.equal(rWallet.json.billable_count, 10);
    assert.equal(rWallet.json.quota.balance_vnd, 18000);
    assert.equal(rWallet.json.quota.poster_credits, 2); // credits preserved!
    assert.equal(rWallet.json.account.paid_image_count, 10);
    assert.equal(rWallet.json.account.unit_price_vnd, 200);
    assert.equal(rWallet.json.account.paid_total_vnd, 2000);
    assert.equal(rWallet.json.account.edit_count, 0);

    // 2. Default payment_method='auto' uses 1 credit (0đ) regardless of skin count (e.g. 20 skins)
    const rAuto = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(20, { payment_method: 'auto' }),
    });
    assert.equal(rAuto.status, 200);
    assert.equal(rAuto.json.used_source, 'credit');
    assert.equal(rAuto.json.used_credit, true);
    assert.equal(rAuto.json.charged_vnd, 0);
    assert.equal(rAuto.json.quota.poster_credits, 1);
    assert.equal(rAuto.json.quota.balance_vnd, 18000);
    assert.equal(rAuto.json.account.paid_image_count, 20);
  });

  it('enforces 1-edit / 24h policy: reducing skins is 0đ (no refund), 2nd edit is blocked', async () => {
    const createRes = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(12, { payment_method: 'wallet' }),
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.charged_vnd, 2400);
    const accId = createRes.json.account.id;
    const balAfterCreate = createRes.json.quota.balance_vnd;

    // Re-edit reducing 12 -> 8 skins: 0đ, no refund, edit_count becomes 1
    const edit1 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(8, { account_id: accId, payment_method: 'auto' }),
    });
    assert.equal(edit1.status, 200);
    assert.equal(edit1.json.used_source, 'free_edit');
    assert.equal(edit1.json.charged_vnd, 0);
    assert.equal(edit1.json.quota.balance_vnd, balAfterCreate);
    assert.equal(edit1.json.quota.poster_credits, 1); // credit untouched!
    assert.equal(edit1.json.account.edit_count, 1);

    // 2nd re-edit attempt blocked with 403 edit_limit_reached
    const edit2 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(8, { account_id: accId }),
    });
    assert.equal(edit2.status, 403);
    assert.equal(edit2.json.edit_limit_reached, true);
  });

  it('charges delta × original unit_price OR 1 credit when increasing skins during edit, and blocks expired orders', async () => {
    // Create order at 200đ/skin (10 skins = 2,000đ)
    const ordA = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(10, { payment_method: 'wallet' }),
    });
    assert.equal(ordA.status, 200);
    const accIdA = ordA.json.account.id;
    const balBeforeDelta = ordA.json.quota.balance_vnd;

    // Admin changes global price to 500đ/skin AFTER order A was created
    await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: { render_price_vnd: 500 },
    });

    // Increase order A from 10 -> 15 skins (+5) using wallet: MUST use original 200đ/skin -> 1,000đ!
    const editDeltaWallet = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(15, { account_id: accIdA, payment_method: 'wallet' }),
    });
    assert.equal(editDeltaWallet.status, 200);
    assert.equal(editDeltaWallet.json.used_source, 'wallet_delta');
    assert.equal(editDeltaWallet.json.delta_images, 5);
    assert.equal(editDeltaWallet.json.charged_vnd, 1000);
    assert.equal(editDeltaWallet.json.quota.balance_vnd, balBeforeDelta - 1000);
    assert.equal(editDeltaWallet.json.account.paid_image_count, 15);
    assert.equal(editDeltaWallet.json.account.edit_count, 1);

    // Create order B (10 skins) at 500đ/skin, then increase 10 -> 18 using 1 credit!
    const ordB = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(10, { payment_method: 'wallet' }),
    });
    assert.equal(ordB.status, 200);
    assert.equal(ordB.json.charged_vnd, 5000);
    const accIdB = ordB.json.account.id;

    const editDeltaCredit = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(18, { account_id: accIdB, payment_method: 'credit' }),
    });
    assert.equal(editDeltaCredit.status, 200);
    assert.equal(editDeltaCredit.json.used_source, 'credit_delta');
    assert.equal(editDeltaCredit.json.used_credit, true);
    assert.equal(editDeltaCredit.json.charged_vnd, 0);
    assert.equal(editDeltaCredit.json.quota.poster_credits, 0);

    // Test expired 24h edit window
    const ordC = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(4, { payment_method: 'wallet' }),
    });
    assert.equal(ordC.status, 200);
    const accIdC = ordC.json.account.id;
    withDbConn((conn) => {
      prepareStmt(conn, 'UPDATE accounts SET edit_expires_at = ? WHERE id = ?').run(
        '2020-01-01 00:00:00',
        accIdC
      );
    });
    const expiredRes = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(4, { account_id: accIdC }),
    });
    assert.equal(expiredRes.status, 403);
    assert.equal(expiredRes.json.edit_expired, true);

    // Test compensating refund for wallet_delta & credit_delta
    const balNow = db.getUserQuotaStatus(userId).balance_vnd;
    const refundedW = db.refundPosterQuota(userId, {
      allowed: true,
      used_source: 'wallet_delta',
      charged_vnd: 1000,
    });
    assert.equal(refundedW, true);
    assert.equal(db.getUserQuotaStatus(userId).balance_vnd, balNow + 1000);

    const credNow = db.getUserQuotaStatus(userId).poster_credits;
    const refundedC = db.refundPosterQuota(userId, {
      allowed: true,
      used_source: 'credit_delta',
      charged_vnd: 0,
    });
    assert.equal(refundedC, true);
    assert.equal(db.getUserQuotaStatus(userId).poster_credits, credNow + 1);
  });

  it('allows Admin to toggle and customize edit watermark text, reflected on /api/auth/me', async () => {
    const offRes = await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: {
        edit_watermark_enabled: false,
        edit_watermark_line1: 'MYSHOP.VN',
        edit_watermark_line2: 'BẢN XEM TRƯỚC',
      },
    });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.json.settings.edit_watermark_enabled, false);
    assert.equal(offRes.json.settings.edit_watermark_line1, 'MYSHOP.VN');
    assert.equal(offRes.json.settings.edit_watermark_line2, 'BẢN XEM TRƯỚC');

    const meRes = await reqJson(port, 'GET', '/api/auth/me', { cookie: userCookie });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.json.quota.edit_watermark_enabled, false);
    assert.equal(meRes.json.quota.edit_watermark_line1, 'MYSHOP.VN');
    assert.equal(meRes.json.quota.edit_watermark_line2, 'BẢN XEM TRƯỚC');
  });

  it('guarantees 100% exact-fit rows (0 empty slots) for Vuông, Chữ nhật, Tự động & lossless Rule 8 visual bijection', () => {
    for (const shape of ['vuong', 'chu_nhat', 'tu_dong']) {
      const cands = layout.generateLayoutCandidates(shape, { showProfile: true });
      assert.ok(cands.length >= 15, `Expected plenty of exact-fit candidates for ${shape}`);
      for (const c of cands) {
        const fit = layout.getLastRowFitInfo({
          activeCount: c.skinSlots,
          eligibleHiddenCount: 0,
          baseN: c.baseN,
          showProfile: true,
          inlineTopCols: c.inlineTopCols,
        });
        assert.equal(
          fit.rem,
          0,
          `Shape ${shape} candidate ${c.skinSlots} (baseN=${c.baseN}, rows=${c.rows}) must have 0 remainder`
        );
        assert.equal(fit.status, 'fit');
      }
    }

    // Verify snapToExactFitLayout ALWAYS produces 0 remainder for arbitrary skin counts
    for (const count of [25, 63, 74, 100, 135, 188, 229, 310]) {
      for (const shape of ['vuong', 'chu_nhat']) {
        const snapped = layout.snapToExactFitLayout(count, shape, { showProfile: true });
        assert.ok(snapped, `Snap failed for ${count} (${shape})`);
        assert.ok(snapped.skinSlots <= count, `Snapped ${snapped.skinSlots} exceeded ${count}`);
        const fit = layout.getLastRowFitInfo({
          activeCount: snapped.skinSlots,
          eligibleHiddenCount: 0,
          baseN: snapped.baseN,
          showProfile: true,
          inlineTopCols: snapped.inlineTopCols,
        });
        assert.equal(fit.rem, 0, `Snapped ${count} (${shape}) must have 0 trailing gap`);
      }
    }

    // Verify lossless Visual <-> Rule 8 bijection
    const baseN = 10;
    const inlineK = 2;
    const skins = Array.from({ length: 65 }, (_, i) => ({ uid: `u_${i + 1}` }));
    const split = layout.splitSkinsForLayout(skins, baseN, true, inlineK);
    const visualFlat = layout.buildVisualSkinRows(split, true).flatMap((r) => r.items);
    assert.equal(visualFlat.length, skins.length);
    const roundTrip = layout.visualOrderToRule8Order(visualFlat, baseN, true, inlineK);
    assert.deepEqual(
      roundTrip.map((x) => x.uid),
      skins.map((x) => x.uid),
      'Visual -> Rule 8 round-trip must be an exact 1-to-1 bijection'
    );
  });

  it('resolves EVO levels accurately across badges, numeric levels, IDs and Vietnamese display names', () => {
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Nakroth Siêu Việt (Bậc I)' }), 1);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Nakroth Siêu Việt (Bậc II)' }), 2);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Valhein Xạ Thần Kagutsuchi (Bậc III)' }), 3);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Butterfly Bình Minh Tận Thế (Bậc IV)' }), 4);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Ngộ Không Nhóc Tì Bá Đạo (Bậc V)' }), 5);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', name: 'Nakroth Siêu Việt (Bậc MAX)' }), 6);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', evo_level: 2, evo_badge: 'evo_4' }), 4);
    assert.equal(skinRules.resolveSkinEvoLevel({ tier: 'EVO', evo_level: 6, evo_badge: 'evo_max' }), 6);
    assert.equal(skinRules.isEvoSkin({ tier: 'EVO' }), true);
    assert.equal(skinRules.isEvoSkin({ tier: 'SS', evo_level: 0, evo_badge: '' }), false);
  });

  it('uses ONLY Lượt lẻ (credit) and Ví VNĐ (wallet) even if legacy DB row has poster_quota_daily > 0', async () => {
    // Even if a legacy user row still has poster_quota_daily=5, daily poster unit is retired
    const qRes = await reqJson(port, 'POST', '/api/admin/users/set-quota', {
      cookie: adminCookie,
      body: { id: userId, poster_quota_daily: 5, garena_quota_daily: 0 },
    });
    assert.equal(qRes.status, 200);
    const wRes = await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: {
        id: userId,
        wallet_action: 'set',
        amount_vnd: 10000,
        credits_action: 'set',
        credits_amount: 2,
        note: 'Test 2-unit billing (Lượt lẻ + Ví VNĐ)',
      },
    });
    assert.equal(wRes.status, 200);

    const beforeQuota = db.getUserQuotaStatus(userId);
    assert.equal(beforeQuota.poster_remaining_daily, 0);
    assert.equal(beforeQuota.poster_credits, 2);
    assert.equal(beforeQuota.next_render_source, 'credit');

    // 1. Default 'auto' uses 1 lượt lẻ (credit), NOT daily quota
    const rAuto = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(6, { payment_method: 'auto' }),
    });
    assert.equal(rAuto.status, 200);
    assert.equal(rAuto.json.used_source, 'credit');
    assert.equal(rAuto.json.used_credit, true);
    assert.equal(rAuto.json.charged_vnd, 0);
    assert.equal(rAuto.json.quota.poster_credits, 1);
    assert.equal(rAuto.json.quota.balance_vnd, 10000);

    // 2. Explicit 'wallet' charges VND and preserves remaining lượt lẻ
    const rWallet = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makePayload(4, { payment_method: 'wallet' }),
    });
    assert.equal(rWallet.status, 200);
    assert.equal(rWallet.json.used_source, 'wallet');
    assert.equal(rWallet.json.charged_vnd, 2000);
    assert.equal(rWallet.json.quota.poster_credits, 1);
    assert.equal(rWallet.json.quota.balance_vnd, 8000);
  });

  it('renders fast 50%-scale preview with baked watermark and exact skin_boxes without charging quota or writing exports', async () => {
    // Enable edit watermark for non-admin preview test
    await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: {
        edit_watermark_enabled: true,
        edit_watermark_line1: 'VTGA.CLICK',
        edit_watermark_line2: 'CHƯA THANH TOÁN',
      },
    });

    const quotaBefore = db.getUserQuotaStatus(userId);
    const exportsDir = path.join(TMP_DATA, 'exports');
    const exportsBefore = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).length : 0;

    const prevRes = await reqJson(port, 'POST', '/api/render/preview', {
      cookie: userCookie,
      body: makePayload(10, { card_width: 220 }),
    });
    assert.equal(prevRes.status, 200);
    assert.equal(prevRes.json.ok, true);
    assert.equal(prevRes.json.watermarked, true);
    assert.ok(String(prevRes.json.preview_data_url || '').startsWith('data:image/jpeg;base64,'));
    assert.equal(prevRes.json.skin_boxes.length, 10);
    for (const box of prevRes.json.skin_boxes) {
      assert.ok(box.uid.startsWith('sk_'));
      assert.ok(box.xPct >= 0 && box.xPct < 100);
      assert.ok(box.yPct >= 0 && box.yPct < 100);
      assert.ok(box.wPct > 0 && box.hPct > 0);
    }

    // 50% width check: base_n=6 -> fullCols=10, cardW=110 -> width ~ 1120 (half of ~2240)
    assert.ok(prevRes.json.width < 1300, `Expected 50%-scale width < 1300, got ${prevRes.json.width}`);

    // Zero quota deducted and zero files written to exports/
    const quotaAfter = db.getUserQuotaStatus(userId);
    assert.equal(quotaAfter.balance_vnd, quotaBefore.balance_vnd);
    assert.equal(quotaAfter.poster_credits, quotaBefore.poster_credits);
    const exportsAfter = fs.existsSync(exportsDir) ? fs.readdirSync(exportsDir).length : 0;
    assert.equal(exportsAfter, exportsBefore);
  });

  it('computeKeepFormLastRowPlan trims or fills keeping Form unchanged and respects paidCap + 40% threshold', () => {
    // 1. Exact reported bug scenario: 251 skins, Form 20-23-24, inlineTopCols=0 -> topCap=43, rem=16, miss=8 (<= 9)
    // Paid order cap = 251 -> MUST NOT exceed paidCap -> trims 16 skins down to 235 (10 exact rows)
    const paidTrim = layout.computeKeepFormLastRowPlan({
      activeCount: 251,
      eligibleHiddenCount: 30,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: 251,
    });
    assert.equal(paidTrim.action, 'trim');
    assert.equal(paidTrim.targetCount, 235);
    assert.equal(paidTrim.delta, 16);

    // 2. Unpaid order (paidCap = Infinity) with >= 8 hidden reserve skins -> fills 8 skins up to 259 (11 exact rows)
    const unpaidFill = layout.computeKeepFormLastRowPlan({
      activeCount: 251,
      eligibleHiddenCount: 12,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: Infinity,
    });
    assert.equal(unpaidFill.action, 'fill');
    assert.equal(unpaidFill.targetCount, 259);
    assert.equal(unpaidFill.delta, 8);

    // 3. Unpaid order with insufficient hidden reserve skins (< 8) -> trims 16 skins down to 235
    const lowPoolTrim = layout.computeKeepFormLastRowPlan({
      activeCount: 251,
      eligibleHiddenCount: 5,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: Infinity,
    });
    assert.equal(lowPoolTrim.action, 'trim');
    assert.equal(lowPoolTrim.targetCount, 235);

    // 4. Small spillover (2 skins onto new row -> rem=2, miss=22 > 40% threshold 9) -> trims 2 skins even with huge pool
    const smallSpill = layout.computeKeepFormLastRowPlan({
      activeCount: 237,
      eligibleHiddenCount: 50,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: Infinity,
    });
    assert.equal(smallSpill.action, 'trim');
    assert.equal(smallSpill.targetCount, 235);
    assert.equal(smallSpill.delta, 2);

    // 5. Already exact-fit (235 skins, Form 20-23-24, inlineTopCols=0) -> no-op
    const exact = layout.computeKeepFormLastRowPlan({
      activeCount: 235,
      eligibleHiddenCount: 20,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: 251,
    });
    assert.equal(exact.action, 'none');
    assert.equal(exact.alreadyFit, true);
    assert.equal(exact.targetCount, 235);

    // 6. Paid order where user had fewer than paidCap and filling stays <= paidCap -> fills cleanly
    const paidFillWithinCap = layout.computeKeepFormLastRowPlan({
      activeCount: 230,
      eligibleHiddenCount: 10,
      baseN: 20,
      showProfile: true,
      inlineTopCols: 0,
      paidCap: 251,
    });
    assert.equal(paidFillWithinCap.action, 'fill');
    assert.equal(paidFillWithinCap.targetCount, 235);
    assert.equal(paidFillWithinCap.delta, 5);
  });
});
