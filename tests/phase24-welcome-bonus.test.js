import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

// Isolate DATA_DIR into a temporary directory BEFORE importing config/database
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'aov-phase24-'));
process.env.DATA_DIR = TMP_DATA;
process.env.SKIP_DESKTOP_RESET_FILE = '1';
process.env.DISABLE_SMTP = '1';

const db = await import('../src/db/database.js');

describe('Phase 24: Welcome bonus (VNĐ balance + poster credits) on new user registration', () => {
  before(() => {
    db.initDb({ runAutoBackup: false });
  });

  after(() => {
    try { db.closeDb?.(); } catch {}
    try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch {}
  });

  it('defaults default_new_user_balance_vnd to 0 and clamps settings within [0, 100_000_000]', () => {
    assert.equal(db.DEFAULT_LIMIT_SETTINGS.default_new_user_balance_vnd, 0);

    const low = db.sanitizeLimitSettings({ default_new_user_balance_vnd: -12345 });
    assert.equal(low.default_new_user_balance_vnd, 0);

    const high = db.sanitizeLimitSettings({ default_new_user_balance_vnd: 999_999_999 });
    assert.equal(high.default_new_user_balance_vnd, 100_000_000);

    const mid = db.sanitizeLimitSettings({ default_new_user_balance_vnd: 15000 });
    assert.equal(mid.default_new_user_balance_vnd, 15000);

    const bad = db.sanitizeLimitSettings({ default_new_user_balance_vnd: 'not-a-number' });
    assert.equal(bad.default_new_user_balance_vnd, 0);

    const creditLow = db.sanitizeLimitSettings({ default_new_user_poster_credits: -5 });
    assert.equal(creditLow.default_new_user_poster_credits, 0);
  });

  it('registers the first user as admin without error (no welcome bonus required)', async () => {
    const [admin] = await db.registerUserAsync('admin24@example.com', 'StrongPass123!');
    assert.ok(admin && admin.id);
    assert.equal(admin.role, 'admin');
  });

  it('persists welcome bonus settings via saveLimitSettings/getLimitSettings', () => {
    const current = db.getLimitSettings();
    db.saveLimitSettings({
      ...current,
      default_new_user_poster_credits: 3,
      default_new_user_balance_vnd: 15000,
    });

    const updated = db.getLimitSettings();
    assert.equal(updated.default_new_user_poster_credits, 3);
    assert.equal(updated.default_new_user_balance_vnd, 15000);
  });

  it('credits poster credits + VNĐ balance and logs a welcome_bonus wallet transaction for a new user', async () => {
    const [user] = await db.registerUserAsync('newbie@example.com', 'StrongPass123!');
    assert.ok(user && user.id);
    assert.equal(user.role, 'user');

    const status = db.getUserQuotaStatus(user.id);
    assert.equal(status.poster_credits, 3);
    assert.equal(status.balance_vnd, 15000);

    const txs = db.listWalletTransactions({ userId: user.id });
    assert.equal(txs.length, 1);
    assert.equal(txs[0].type, 'welcome_bonus');
    assert.equal(txs[0].amount_vnd, 15000);
    assert.equal(txs[0].balance_after, 15000);
  });

  it('does not credit anything when bonus settings are zero', async () => {
    const current = db.getLimitSettings();
    db.saveLimitSettings({
      ...current,
      default_new_user_poster_credits: 0,
      default_new_user_balance_vnd: 0,
    });

    const [user3] = await db.registerUserAsync('zero@example.com', 'StrongPass123!');
    assert.ok(user3 && user3.id);

    const status3 = db.getUserQuotaStatus(user3.id);
    assert.equal(status3.poster_credits, 0);
    assert.equal(status3.balance_vnd, 0);
    assert.equal(db.listWalletTransactions({ userId: user3.id }).length, 0);
  });
});
