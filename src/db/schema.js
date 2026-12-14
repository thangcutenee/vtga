import fs from 'node:fs';
import {
  AUTO_BACKUPS_DIR,
  DATA_DIR,
  SAVED_ASSETS_DIR,
  SAVED_POSTERS_DIR,
} from '../config.js';
import { runTx, withDbConn } from './connection.js';
import { DEFAULT_LIMIT_SETTINGS, LIMIT_SETTINGS_KEY, canonicalizeEmail } from './quota.js';
import { invalidateSessionCache } from './session-cache.js';

for (const d of [DATA_DIR, SAVED_ASSETS_DIR, SAVED_POSTERS_DIR, AUTO_BACKUPS_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

function getTableColumns(conn, tableName) {
  return new Set(conn.prepare(`PRAGMA table_info(${tableName})`).all().map((r) => r.name));
}

export function initDbSchema() {
  withDbConn((conn) => {
    runTx(conn, () => {
      conn.exec(`
        CREATE TABLE IF NOT EXISTS accounts (
          id TEXT PRIMARY KEY,
          account_name TEXT NOT NULL,
          skin_count INTEGER DEFAULT 0,
          formula TEXT DEFAULT '',
          width INTEGER DEFAULT 0,
          height INTEGER DEFAULT 0,
          export_url TEXT DEFAULT '',
          state_json TEXT NOT NULL,
          owner_user_id TEXT DEFAULT '',
          owner_email TEXT DEFAULT '',
          paid_image_count INTEGER DEFAULT 0,
          unit_price_vnd INTEGER DEFAULT 0,
          paid_total_vnd INTEGER DEFAULT 0,
          edit_count INTEGER DEFAULT 0,
          edit_expires_at TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      const accCols = getTableColumns(conn, 'accounts');
      if (!accCols.has('owner_user_id')) {
        conn.exec("ALTER TABLE accounts ADD COLUMN owner_user_id TEXT DEFAULT ''");
      }
      if (!accCols.has('owner_email')) {
        conn.exec("ALTER TABLE accounts ADD COLUMN owner_email TEXT DEFAULT ''");
      }
      if (!accCols.has('paid_image_count')) {
        conn.exec('ALTER TABLE accounts ADD COLUMN paid_image_count INTEGER DEFAULT 0');
      }
      if (!accCols.has('unit_price_vnd')) {
        conn.exec('ALTER TABLE accounts ADD COLUMN unit_price_vnd INTEGER DEFAULT 0');
      }
      if (!accCols.has('paid_total_vnd')) {
        conn.exec('ALTER TABLE accounts ADD COLUMN paid_total_vnd INTEGER DEFAULT 0');
      }
      if (!accCols.has('edit_count')) {
        conn.exec('ALTER TABLE accounts ADD COLUMN edit_count INTEGER DEFAULT 0');
      }
      if (!accCols.has('edit_expires_at')) {
        conn.exec("ALTER TABLE accounts ADD COLUMN edit_expires_at TEXT DEFAULT ''");
      }

      conn.exec('CREATE INDEX IF NOT EXISTS idx_acc_updated ON accounts(updated_at DESC);');
      conn.exec('CREATE INDEX IF NOT EXISTS idx_acc_owner ON accounts(owner_user_id, updated_at DESC);');

      conn.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          canonical_email TEXT DEFAULT '',
          recovery_email TEXT DEFAULT '',
          google_sub TEXT DEFAULT '',
          password TEXT NOT NULL,
          role TEXT DEFAULT 'user',
          status TEXT DEFAULT 'active',
          plan_tier TEXT DEFAULT 'trial',
          poster_quota_daily INTEGER DEFAULT 0,
          poster_credits INTEGER DEFAULT 0,
          garena_quota_daily INTEGER DEFAULT 0,
          plan_expires_at TEXT DEFAULT '',
          usage_date TEXT DEFAULT '',
          posters_used_today INTEGER DEFAULT 0,
          trial_used_today INTEGER DEFAULT 0,
          garena_used_today INTEGER DEFAULT 0,
          plan_note TEXT DEFAULT '',
          balance_vnd INTEGER DEFAULT 0,
          discount_code TEXT DEFAULT '',
          discount_type TEXT DEFAULT '',
          discount_value INTEGER DEFAULT 0,
          discount_mode TEXT DEFAULT '',
          discount_uses_left INTEGER DEFAULT 0,
          discount_expires_at TEXT DEFAULT '',
          last_login_at TEXT DEFAULT '',
          password_changed_at TEXT DEFAULT '',
          failed_login_count INTEGER DEFAULT 0,
          locked_until TEXT DEFAULT '',
          token_version INTEGER DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          last_seen_at TEXT DEFAULT '',
          user_agent TEXT DEFAULT '',
          ip TEXT DEFAULT '',
          reauth_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        INSERT OR IGNORE INTO app_settings (key, value) VALUES ('allow_register', '1');
        INSERT OR IGNORE INTO app_settings (key, value) VALUES ('max_users', '0');
        CREATE TABLE IF NOT EXISTS activation_codes (
          code TEXT PRIMARY KEY,
          tier TEXT NOT NULL DEFAULT 'member',
          code_kind TEXT NOT NULL DEFAULT 'gift',
          poster_quota_daily INTEGER NOT NULL DEFAULT 0,
          poster_credits INTEGER NOT NULL DEFAULT 0,
          bonus_vnd INTEGER NOT NULL DEFAULT 0,
          garena_quota_daily INTEGER NOT NULL DEFAULT 0,
          discount_type TEXT NOT NULL DEFAULT '',
          discount_value INTEGER NOT NULL DEFAULT 0,
          discount_mode TEXT NOT NULL DEFAULT '',
          discount_uses INTEGER NOT NULL DEFAULT 0,
          duration_days INTEGER NOT NULL DEFAULT 0,
          max_uses INTEGER NOT NULL DEFAULT 1,
          used_count INTEGER NOT NULL DEFAULT 0,
          note TEXT DEFAULT '',
          expires_at TEXT DEFAULT '',
          created_by TEXT DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_act_codes_created ON activation_codes(created_at DESC);
        CREATE TABLE IF NOT EXISTS wallet_transactions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          user_email TEXT DEFAULT '',
          amount_vnd INTEGER NOT NULL DEFAULT 0,
          balance_after INTEGER NOT NULL DEFAULT 0,
          type TEXT NOT NULL,
          ref_code TEXT DEFAULT '',
          note TEXT DEFAULT '',
          actor_email TEXT DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON wallet_transactions(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_wallet_tx_created ON wallet_transactions(created_at DESC);
        CREATE TABLE IF NOT EXISTS activation_redemptions (
          id TEXT PRIMARY KEY,
          code TEXT NOT NULL,
          user_id TEXT NOT NULL,
          user_email TEXT DEFAULT '',
          redeemed_at TEXT NOT NULL,
          UNIQUE(code, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_act_red_user ON activation_redemptions(user_id, redeemed_at DESC);
        CREATE TABLE IF NOT EXISTS admin_notifications (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          detail_json TEXT DEFAULT '{}',
          image_url TEXT DEFAULT '',
          reported_by TEXT DEFAULT '',
          status TEXT DEFAULT 'pending',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notif_created ON admin_notifications(created_at DESC);
        CREATE TABLE IF NOT EXISTS password_resets (
          email TEXT PRIMARY KEY,
          code TEXT NOT NULL DEFAULT '',
          code_hash TEXT DEFAULT '',
          attempts INTEGER DEFAULT 0,
          expires_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit_logs (
          id TEXT PRIMARY KEY,
          actor_id TEXT DEFAULT '',
          actor_email TEXT DEFAULT '',
          action TEXT NOT NULL,
          target_id TEXT DEFAULT '',
          target_email TEXT DEFAULT '',
          ip TEXT DEFAULT '',
          user_agent TEXT DEFAULT '',
          detail_json TEXT DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action, created_at DESC);
        CREATE TABLE IF NOT EXISTS render_jobs (
          id TEXT PRIMARY KEY,
          order_code TEXT NOT NULL,
          user_id TEXT NOT NULL,
          user_email TEXT DEFAULT '',
          account_id TEXT DEFAULT '',
          account_name TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'queued',
          priority INTEGER NOT NULL DEFAULT 0,
          billable_count INTEGER NOT NULL DEFAULT 1,
          payload_json TEXT DEFAULT '',
          billing_meta_json TEXT DEFAULT '{}',
          result_json TEXT DEFAULT '',
          error_message TEXT DEFAULT '',
          retry_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          started_at TEXT DEFAULT '',
          finished_at TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_rjobs_status_prio ON render_jobs(status, priority DESC, created_at ASC);
        CREATE INDEX IF NOT EXISTS idx_rjobs_user_created ON render_jobs(user_id, created_at DESC);
      `);

      const userCols = getTableColumns(conn, 'users');
      if (!userCols.has('status')) {
        conn.exec("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'");
      }
      if (!userCols.has('last_login_at')) {
        conn.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT DEFAULT ''");
      }
      if (!userCols.has('password_changed_at')) {
        conn.exec("ALTER TABLE users ADD COLUMN password_changed_at TEXT DEFAULT ''");
      }
      if (!userCols.has('failed_login_count')) {
        conn.exec('ALTER TABLE users ADD COLUMN failed_login_count INTEGER DEFAULT 0');
      }
      if (!userCols.has('locked_until')) {
        conn.exec("ALTER TABLE users ADD COLUMN locked_until TEXT DEFAULT ''");
      }
      if (!userCols.has('token_version')) {
        conn.exec('ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 0');
      }
      if (!userCols.has('canonical_email')) {
        conn.exec("ALTER TABLE users ADD COLUMN canonical_email TEXT DEFAULT ''");
      }
      if (!userCols.has('recovery_email')) {
        conn.exec("ALTER TABLE users ADD COLUMN recovery_email TEXT DEFAULT ''");
      }
      if (!userCols.has('google_sub')) {
        conn.exec("ALTER TABLE users ADD COLUMN google_sub TEXT DEFAULT ''");
      }
      conn.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub <> ''");
      if (!userCols.has('plan_tier')) {
        conn.exec("ALTER TABLE users ADD COLUMN plan_tier TEXT DEFAULT 'trial'");
      }
      if (!userCols.has('poster_quota_daily')) {
        conn.exec('ALTER TABLE users ADD COLUMN poster_quota_daily INTEGER DEFAULT 0');
      }
      if (!userCols.has('poster_credits')) {
        conn.exec('ALTER TABLE users ADD COLUMN poster_credits INTEGER DEFAULT 0');
      }
      if (!userCols.has('garena_quota_daily')) {
        conn.exec('ALTER TABLE users ADD COLUMN garena_quota_daily INTEGER DEFAULT 0');
      }
      if (!userCols.has('plan_expires_at')) {
        conn.exec("ALTER TABLE users ADD COLUMN plan_expires_at TEXT DEFAULT ''");
      }
      if (!userCols.has('usage_date')) {
        conn.exec("ALTER TABLE users ADD COLUMN usage_date TEXT DEFAULT ''");
      }
      if (!userCols.has('posters_used_today')) {
        conn.exec('ALTER TABLE users ADD COLUMN posters_used_today INTEGER DEFAULT 0');
      }
      if (!userCols.has('trial_used_today')) {
        conn.exec('ALTER TABLE users ADD COLUMN trial_used_today INTEGER DEFAULT 0');
      }
      if (!userCols.has('garena_used_today')) {
        conn.exec('ALTER TABLE users ADD COLUMN garena_used_today INTEGER DEFAULT 0');
      }
      if (!userCols.has('plan_note')) {
        conn.exec("ALTER TABLE users ADD COLUMN plan_note TEXT DEFAULT ''");
      }
      if (!userCols.has('balance_vnd')) {
        conn.exec('ALTER TABLE users ADD COLUMN balance_vnd INTEGER DEFAULT 0');
      }
      if (!userCols.has('discount_code')) {
        conn.exec("ALTER TABLE users ADD COLUMN discount_code TEXT DEFAULT ''");
      }
      if (!userCols.has('discount_type')) {
        conn.exec("ALTER TABLE users ADD COLUMN discount_type TEXT DEFAULT ''");
      }
      if (!userCols.has('discount_value')) {
        conn.exec('ALTER TABLE users ADD COLUMN discount_value INTEGER DEFAULT 0');
      }
      if (!userCols.has('discount_mode')) {
        conn.exec("ALTER TABLE users ADD COLUMN discount_mode TEXT DEFAULT ''");
      }
      if (!userCols.has('discount_uses_left')) {
        conn.exec('ALTER TABLE users ADD COLUMN discount_uses_left INTEGER DEFAULT 0');
      }
      if (!userCols.has('discount_expires_at')) {
        conn.exec("ALTER TABLE users ADD COLUMN discount_expires_at TEXT DEFAULT ''");
      }

      const codeCols = getTableColumns(conn, 'activation_codes');
      if (!codeCols.has('code_kind')) {
        conn.exec("ALTER TABLE activation_codes ADD COLUMN code_kind TEXT NOT NULL DEFAULT 'gift'");
      }
      if (!codeCols.has('bonus_vnd')) {
        conn.exec('ALTER TABLE activation_codes ADD COLUMN bonus_vnd INTEGER NOT NULL DEFAULT 0');
      }
      if (!codeCols.has('discount_type')) {
        conn.exec("ALTER TABLE activation_codes ADD COLUMN discount_type TEXT NOT NULL DEFAULT ''");
      }
      if (!codeCols.has('discount_value')) {
        conn.exec('ALTER TABLE activation_codes ADD COLUMN discount_value INTEGER NOT NULL DEFAULT 0');
      }
      if (!codeCols.has('discount_mode')) {
        conn.exec("ALTER TABLE activation_codes ADD COLUMN discount_mode TEXT NOT NULL DEFAULT ''");
      }
      if (!codeCols.has('discount_uses')) {
        conn.exec('ALTER TABLE activation_codes ADD COLUMN discount_uses INTEGER NOT NULL DEFAULT 0');
      }
      conn.exec("UPDATE users SET status = 'active' WHERE status IS NULL OR status = '';");
      conn.exec("UPDATE users SET plan_tier = 'trial' WHERE plan_tier IS NULL OR plan_tier = '';");
      conn.exec('CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email));');
      conn.exec('CREATE INDEX IF NOT EXISTS idx_users_canonical_email ON users(canonical_email);');

      const missingCanonRows = conn
        .prepare("SELECT id, email FROM users WHERE canonical_email IS NULL OR canonical_email = ''")
        .all();
      if (missingCanonRows.length > 0) {
        const updCanon = conn.prepare('UPDATE users SET canonical_email = ? WHERE id = ?');
        for (const r of missingCanonRows) {
          updCanon.run(canonicalizeEmail(r.email), r.id);
        }
      }

      conn
        .prepare('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)')
        .run(LIMIT_SETTINGS_KEY, JSON.stringify(DEFAULT_LIMIT_SETTINGS));

      const sessCols = getTableColumns(conn, 'sessions');
      if (!sessCols.has('last_seen_at')) {
        conn.exec("ALTER TABLE sessions ADD COLUMN last_seen_at TEXT DEFAULT ''");
      }
      if (!sessCols.has('user_agent')) {
        conn.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT DEFAULT ''");
      }
      if (!sessCols.has('ip')) {
        conn.exec("ALTER TABLE sessions ADD COLUMN ip TEXT DEFAULT ''");
      }
      if (!sessCols.has('reauth_at')) {
        conn.exec("ALTER TABLE sessions ADD COLUMN reauth_at TEXT DEFAULT ''");
      }
      conn.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);');

      const sessMigrated = conn
        .prepare("SELECT value FROM app_settings WHERE key = 'sessions_hashed_v1'")
        .get();
      if (!sessMigrated || sessMigrated.value !== '1') {
        conn.exec('DELETE FROM sessions;');
        conn
          .prepare(
            "INSERT INTO app_settings (key, value) VALUES ('sessions_hashed_v1', '1') ON CONFLICT(key) DO UPDATE SET value='1'"
          )
          .run();
      }

      const resetCols = getTableColumns(conn, 'password_resets');
      if (!resetCols.has('code_hash')) {
        conn.exec("ALTER TABLE password_resets ADD COLUMN code_hash TEXT DEFAULT ''");
      }
      if (!resetCols.has('attempts')) {
        conn.exec('ALTER TABLE password_resets ADD COLUMN attempts INTEGER DEFAULT 0');
      }
      conn.exec("DELETE FROM password_resets WHERE code_hash IS NULL OR code_hash = '';");
    });
  });
  invalidateSessionCache();
}
