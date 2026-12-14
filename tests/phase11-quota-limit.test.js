import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase11-quota-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';

const db = await import('../src/db/database.js');
const { createApp } = await import('../src/http/app.js');
const { registerApiRoutes } = await import('../src/http/routes/index.js');
const { resetAllRateLimiters } = await import('../src/http/security.js');
const { newImage } = await import('../src/pil/index.js');
const { SkinMatcher } = await import('../src/processor/matcher.js');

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
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buf,
            json,
          });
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

describe('Phase 11: Daily Limits, VND Wallet, Giftcode & Discount Voucher System', () => {
  let server;
  let port;
  let matcher;
  let sampleSkin;
  let adminCookie = '';
  let userCookie = '';
  let userId = '';
  let garenaCalls = 0;

  before(async () => {
    resetAllRateLimiters();
    fs.mkdirSync(path.join(TMP_DATA, 'skins'), { recursive: true });
    const sampleImgPath = path.join(TMP_DATA, 'skins', 'nakroth_test.jpg');
    await newImage('RGB', [120, 170], [70, 110, 210]).save(sampleImgPath, 'JPEG');
    fs.writeFileSync(
      path.join(TMP_DATA, 'catalog.json'),
      JSON.stringify({
        skins: [
          {
            id: 'sk_test_1',
            name: 'Nakroth Thứ Nguyên Vệ Thần',
            hero: 'Nakroth',
            tier: 'SSS',
            image: '/data/skins/nakroth_test.jpg',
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
    assert.ok(sampleSkin, 'Catalog must contain at least 1 skin');

    const app = createApp({
      getSessionUser: db.getSessionUser,
      canAccessSavedPoster: db.canAccessSavedPoster,
      registerApiRoutes,
      matcher,
      checkSkinsFn: async ({ username }) => {
        garenaCalls++;
        return {
          ok: true,
          status: 'ok',
          account: { role_name: 'QuotaHero', uid: '888999', garena_username: username },
          currency: { gold: 1200, gold_text: '1200', ruby: 10, coupons: 25, limit_coupons: 0, total_save_coupons: 0 },
          bag_items: { da_quy: 0, the_doi_ten: 1, gts_xanh: 0, gts_hong: 0 },
          counts: { heroes: 30, permanent_skins: 1, limit_skins: 0, evo_skins: 0 },
          buckets: { all: [sampleSkin.name], ss: [], sss: [], anime_vip: [], anime_total: [] },
          match_text: sampleSkin.name,
          pipe_line_no_pass: `${username}|||888999||TẤT CẢ SKIN: ${sampleSkin.name}`,
          evo_skins: [],
        };
      },
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    const admRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'admin@quota.local', password: 'AdminPass#2026' },
    });
    assert.equal(admRes.status, 200);
    assert.equal(admRes.json.user.role, 'admin');
    adminCookie = cookieOf(admRes);
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.closeDb();
    fs.rmSync(TMP_DATA, { recursive: true, force: true });
  });

  function makeRenderPayload() {
    return {
      account_name: 'TestQuotaPoster',
      save_db: false,
      base_n: 8,
      frame_shape: 'chu_nhat',
      show_profile: false,
      profile: { rank_full_url: sampleSkin.image },
      card_width: 150,
      format: 'jpg',
      skins: [{ id: sampleSkin.id, name: sampleSkin.name, image: sampleSkin.image, tier: sampleSkin.tier || 'S' }],
    };
  }

  it('defaults Limit Mode to OFF so normal users render freely without watermark', async () => {
    const uRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'freeuser@gmail.com', password: 'UserPass#2026' },
    });
    assert.equal(uRes.status, 200);
    const freeCookie = cookieOf(uRes);
    assert.equal(uRes.json.quota.limit_enabled, false);
    assert.equal(uRes.json.quota.can_render, true);

    const renRes = await reqJson(port, 'POST', '/api/render', {
      cookie: freeCookie,
      body: makeRenderPayload(),
    });
    assert.equal(renRes.status, 200);
    assert.equal(renRes.json.ok, true);
    assert.equal(renRes.json.watermarked, false);
    assert.equal(renRes.json.charged_vnd, 0);
  });

  it('applies Admin default new-user rules & anti-clone guards when Limit Mode is ON (no watermark trial)', async () => {
    const setRes = await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: {
        enabled: true,
        default_new_user_poster_daily: 0,
        default_new_user_poster_credits: 1,
        default_new_user_garena_daily: 1,
        render_price_vnd: 2000,
        normalize_gmail_aliases: true,
        block_disposable_emails: true,
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.settings.enabled, true);
    assert.equal(setRes.json.settings.default_new_user_poster_credits, 1);
    assert.equal(setRes.json.settings.default_new_user_garena_daily, 1);
    assert.equal(setRes.json.settings.render_price_vnd, 2000);

    // Disposable email rejected with 400
    const dispRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'clone99@yopmail.com', password: 'UserPass#2026' },
    });
    assert.equal(dispRes.status, 400);

    // Gmail dot + plus alias rejected with 409
    const aliasRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'f.r.e.e.u.s.e.r+clone1@gmail.com', password: 'UserPass#2026' },
    });
    assert.equal(aliasRes.status, 409);

    // New user gets Admin's default rules: 1 lượt lẻ (poster_credits), 1 Garena/day, 0 VND
    const cRes = await reqJson(port, 'POST', '/api/auth/register', {
      body: { email: 'newuser@outlook.com', password: 'UserPass#2026' },
    });
    assert.equal(cRes.status, 200);
    userCookie = cookieOf(cRes);
    userId = cRes.json.user.id;
    assert.equal(cRes.json.quota.poster_credits, 1);
    assert.equal(cRes.json.quota.garena_quota_daily, 1);
    assert.equal(cRes.json.quota.balance_vnd, 0);
    assert.equal(cRes.json.quota.will_watermark, false);
    assert.equal(cRes.json.quota.next_render_source, 'credit');

    // 1st render uses 1 lượt lẻ (0đ, no watermark)
    const r1 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.used_source, 'credit');
    assert.equal(r1.json.used_credit, true);
    assert.equal(r1.json.charged_vnd, 0);
    assert.equal(r1.json.watermarked, false);
    assert.equal(r1.json.quota.poster_credits, 0);

    // 2nd render blocked (0 credits, 0 VND < 2000đ) — no watermark fallback!
    const r2 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(r2.status, 403);
    assert.equal(r2.json.quota_blocked, true);

    // 1st Garena check succeeds, 2nd Garena check blocked (1/day)
    const g1 = await reqJson(port, 'POST', '/api/garena/check-skins', {
      cookie: userCookie,
      body: { username: 'garena_acc1', password: 'secret' },
    });
    assert.equal(g1.status, 200);
    assert.equal(garenaCalls, 1);

    const g2 = await reqJson(port, 'POST', '/api/garena/check-skins', {
      cookie: userCookie,
      body: { username: 'garena_acc2', password: 'secret' },
    });
    assert.equal(g2.status, 403);
    assert.equal(g2.json.quota_blocked, true);
    assert.equal(garenaCalls, 1);
  });

  it('prioritizes extra credits (0đ) before VND wallet, then charges VND with Discount Voucher (uses & days)', async () => {
    // 1. Giftcode grants +1 extra credit (0đ) and +4000đ VND topup
    const giftRes = await reqJson(port, 'POST', '/api/admin/codes/create', {
      cookie: adminCookie,
      body: {
        code_kind: 'gift',
        poster_quota_daily: 0,
        garena_quota_daily: 0,
        poster_credits: 1,
        bonus_vnd: 4000,
        duration_days: 0,
        max_uses: 1,
        count: 1,
      },
    });
    assert.equal(giftRes.status, 200);
    const giftCode = giftRes.json.codes[0];

    const redGift = await reqJson(port, 'POST', '/api/account/redeem-code', {
      cookie: userCookie,
      body: { code: giftCode },
    });
    assert.equal(redGift.status, 200);
    assert.equal(redGift.json.quota.poster_credits, 1);
    assert.equal(redGift.json.quota.balance_vnd, 4000);
    assert.equal(redGift.json.quota.next_render_source, 'credit');

    // 2. Discount Voucher: 50% off for 2 paid renders (2000đ -> 1000đ)
    const discRes = await reqJson(port, 'POST', '/api/admin/codes/create', {
      cookie: adminCookie,
      body: {
        code_kind: 'discount',
        discount_type: 'percent',
        discount_value: 50,
        discount_mode: 'uses',
        discount_uses: 2,
        max_uses: 5,
        custom_code: 'SALE50TEST',
      },
    });
    assert.equal(discRes.status, 200);
    assert.equal(discRes.json.codes[0], 'SALE50TEST');

    const redDisc = await reqJson(port, 'POST', '/api/account/redeem-code', {
      cookie: userCookie,
      body: { code: 'sale50test' },
    });
    assert.equal(redDisc.status, 200);
    assert.equal(redDisc.json.code_kind, 'discount');
    assert.equal(redDisc.json.quota.effective_render_price_vnd, 1000);
    assert.equal(redDisc.json.quota.active_discount.uses_left, 2);

    // 3. Next render uses the 1 free credit (0đ) FIRST — wallet untouched (4000đ) & voucher still has 2 uses!
    const rCredit = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(rCredit.status, 200);
    assert.equal(rCredit.json.used_source, 'credit');
    assert.equal(rCredit.json.used_credit, true);
    assert.equal(rCredit.json.charged_vnd, 0);
    assert.equal(rCredit.json.quota.poster_credits, 0);
    assert.equal(rCredit.json.quota.balance_vnd, 4000);
    assert.equal(rCredit.json.quota.active_discount.uses_left, 2);

    // 4. Paid render #1: charges 1000đ (50% off 2000đ), balance 3000đ, voucher 1 use left
    const rPaid1 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(rPaid1.status, 200);
    assert.equal(rPaid1.json.used_source, 'wallet');
    assert.equal(rPaid1.json.charged_vnd, 1000);
    assert.equal(rPaid1.json.quota.balance_vnd, 3000);
    assert.equal(rPaid1.json.quota.active_discount.uses_left, 1);

    // 5. Paid render #2: charges 1000đ, balance 2000đ, voucher exhausted & auto-cleared!
    const rPaid2 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(rPaid2.status, 200);
    assert.equal(rPaid2.json.charged_vnd, 1000);
    assert.equal(rPaid2.json.quota.balance_vnd, 2000);
    assert.equal(rPaid2.json.quota.active_discount, null);
    assert.equal(rPaid2.json.quota.effective_render_price_vnd, 2000);

    // 6. Paid render #3: full price 2000đ -> balance 0đ
    const rPaid3 = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(rPaid3.status, 200);
    assert.equal(rPaid3.json.charged_vnd, 2000);
    assert.equal(rPaid3.json.quota.balance_vnd, 0);

    // 7. Paid render #4: blocked because balance 0đ < 2000đ
    const rBlocked = await reqJson(port, 'POST', '/api/render', {
      cookie: userCookie,
      body: makeRenderPayload(),
    });
    assert.equal(rBlocked.status, 403);
    assert.equal(rBlocked.json.quota_blocked, true);

    // 8. Days-based fixed VND discount voucher (-500đ for 7 days)
    const daysVoucher = await reqJson(port, 'POST', '/api/admin/codes/create', {
      cookie: adminCookie,
      body: {
        code_kind: 'discount',
        discount_type: 'fixed',
        discount_value: 500,
        discount_mode: 'days',
        duration_days: 7,
        max_uses: 5,
        custom_code: 'GIAM500WEEK',
      },
    });
    assert.equal(daysVoucher.status, 200);

    const redDays = await reqJson(port, 'POST', '/api/account/redeem-code', {
      cookie: userCookie,
      body: { code: 'GIAM500WEEK' },
    });
    assert.equal(redDays.status, 200);
    assert.equal(redDays.json.quota.active_discount.mode, 'days');
    assert.equal(redDays.json.quota.effective_render_price_vnd, 1500);
  });

  it('supports Admin 2-field daily quota update without wiping wallet/credits, plus Wallet adjust & history APIs', async () => {
    // Admin tops up 5000đ and +2 credits via Wallet Modal API
    const walRes = await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: {
        id: userId,
        wallet_action: 'add',
        amount_vnd: 5000,
        credits_action: 'add',
        credits_amount: 2,
        note: 'Nạp test thủ công',
      },
    });
    assert.equal(walRes.status, 200);
    assert.equal(walRes.json.balance_vnd, 5000);
    assert.equal(walRes.json.poster_credits, 2);

    // Admin updates ONLY 2 daily limits -> must preserve balance_vnd (5000) and poster_credits (2)
    const limRes = await reqJson(port, 'POST', '/api/admin/users/set-quota', {
      cookie: adminCookie,
      body: {
        id: userId,
        poster_quota_daily: 0,
        garena_quota_daily: 5,
      },
    });
    assert.equal(limRes.status, 200);
    assert.equal(limRes.json.quota.poster_quota_daily, 0);
    assert.equal(limRes.json.quota.garena_quota_daily, 5);
    assert.equal(limRes.json.quota.balance_vnd, 5000);
    assert.equal(limRes.json.quota.poster_credits, 2);

    // Check wallet history APIs (both user self and admin)
    const userHist = await reqJson(port, 'GET', '/api/account/wallet-history?limit=10', {
      cookie: userCookie,
    });
    assert.equal(userHist.status, 200);
    assert.ok(userHist.json.transactions.length >= 5);
    assert.equal(userHist.json.transactions[0].amount_vnd, 5000);

    const adminHist = await reqJson(port, 'GET', `/api/admin/users/wallet-history?id=${userId}&limit=10`, {
      cookie: adminCookie,
    });
    assert.equal(adminHist.status, 200);
    assert.equal(adminHist.json.transactions.length, userHist.json.transactions.length);

    // Verify automatic refund compensation when render crashes after deducting VND
    await reqJson(port, 'POST', '/api/admin/users/adjust-wallet', {
      cookie: adminCookie,
      body: { id: userId, wallet_action: 'set', amount_vnd: 2000, credits_action: 'set', credits_amount: 0, clear_discount: true },
    });
    const consumed = db.consumePosterQuota(userId);
    assert.equal(consumed.allowed, true);
    assert.equal(consumed.used_source, 'wallet');
    assert.equal(consumed.charged_vnd, 2000);
    assert.equal(db.getUserQuotaStatus(userId).balance_vnd, 0);

    const refunded = db.refundPosterQuota(userId, consumed);
    assert.equal(refunded, true);
    assert.equal(db.getUserQuotaStatus(userId).balance_vnd, 2000);

    // Toggle Limit Mode OFF -> free rendering again
    const offRes = await reqJson(port, 'POST', '/api/admin/limit/settings', {
      cookie: adminCookie,
      body: { enabled: false },
    });
    assert.equal(offRes.status, 200);
    assert.equal(offRes.json.settings.enabled, false);
  });
});
