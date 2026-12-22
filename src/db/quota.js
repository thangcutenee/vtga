import crypto from 'node:crypto';
import { isValidUserId, normalizeEmail } from '../http/security.js';
import { logger } from '../logger.js';
import { addDaysLocalStr, nowLocalStr, strftimeLocal } from '../py/time.js';
import { insertAuditLogConn, toPlain, uuidHex } from './audit.js';
import {
  isSqliteBusyError,
  isSqliteConstraintError,
  prepareStmt,
  runTx,
  withDbConn,
} from './connection.js';
import { invalidateSessionCache } from './session-cache.js';

export const LIMIT_SETTINGS_KEY = 'limit_settings';

export const DEFAULT_LIMIT_SETTINGS = Object.freeze({
  enabled: false,
  render_price_vnd: 0,
  default_new_user_poster_daily: 0,
  default_new_user_poster_credits: 0,
  default_new_user_balance_vnd: 0,
  default_new_user_garena_daily: 0,
  normalize_gmail_aliases: true,
  block_disposable_emails: true,
  edit_watermark_enabled: true,
  edit_watermark_line1: 'VTGA.CLICK',
  edit_watermark_line2: 'CHƯA THANH TOÁN',
  free_edit_max_count: 1,
  free_edit_window_hours: 24,
});

export const SELECT_USER_QUOTA_ROW_SQL = `
  SELECT id, email, role, status,
         poster_quota_daily, poster_credits, garena_quota_daily,
         plan_expires_at, usage_date, posters_used_today,
         garena_used_today, balance_vnd,
         discount_code, discount_type, discount_value,
         discount_mode, discount_uses_left, discount_expires_at
  FROM users WHERE id = ?
`;

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'burnermail.io',
  'dispostable.com',
  'fakeinbox.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'maildrop.cc',
  'mailinator.com',
  'mailnesia.com',
  'mohmal.com',
  'sharklasers.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

const PLUS_ALIAS_DOMAINS = new Set([
  'hotmail.com',
  'icloud.com',
  'live.com',
  'msn.com',
  'outlook.com',
  'proton.me',
  'protonmail.com',
  'yahoo.com',
]);

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function clampInt(val, min, max, fallback) {
  const n = typeof val === 'number' ? Math.trunc(val) : Number.parseInt(String(val ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function formatVndPlain(amount) {
  return `${Math.round(Number(amount || 0)).toLocaleString('vi-VN')}đ`;
}

function isMissingSchemaError(err) {
  return /no such table|no such column/i.test(String(err?.errstr || err?.message || ''));
}

export function canonicalizeEmail(rawEmail) {
  const clean = normalizeEmail(rawEmail);
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) {
    return clean;
  }
  let local = clean.slice(0, atIdx);
  let domain = clean.slice(atIdx + 1);
  if (domain === 'googlemail.com') {
    domain = 'gmail.com';
  }
  if (domain === 'gmail.com') {
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
    local = local.replace(/\./g, '');
    return local ? `${local}@gmail.com` : clean;
  }
  if (PLUS_ALIAS_DOMAINS.has(domain)) {
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
    return local ? `${local}@${domain}` : clean;
  }
  return `${local}@${domain}`;
}

export function isDisposableEmailDomain(rawEmail) {
  const clean = normalizeEmail(rawEmail);
  const atIdx = clean.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === clean.length - 1) return false;
  const domain = clean.slice(atIdx + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  for (const d of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith(`.${d}`)) return true;
  }
  return false;
}

export function sanitizeLimitSettings(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};

  const line1 =
    src.edit_watermark_line1 === undefined
      ? DEFAULT_LIMIT_SETTINGS.edit_watermark_line1
      : String(src.edit_watermark_line1 ?? '')
          .replace(/[\r\n]+/g, ' ')
          .trim()
          .slice(0, 40);
  const line2 =
    src.edit_watermark_line2 === undefined
      ? DEFAULT_LIMIT_SETTINGS.edit_watermark_line2
      : String(src.edit_watermark_line2 ?? '')
          .replace(/[\r\n]+/g, ' ')
          .trim()
          .slice(0, 40);

  return {
    enabled: Boolean(src.enabled),
    render_price_vnd: clampInt(
      src.render_price_vnd,
      0,
      10_000_000,
      DEFAULT_LIMIT_SETTINGS.render_price_vnd
    ),
    default_new_user_poster_daily: clampInt(
      src.default_new_user_poster_daily,
      -1,
      10000,
      DEFAULT_LIMIT_SETTINGS.default_new_user_poster_daily
    ),
    default_new_user_poster_credits: clampInt(
      src.default_new_user_poster_credits,
      0,
      100000,
      DEFAULT_LIMIT_SETTINGS.default_new_user_poster_credits
    ),
    default_new_user_balance_vnd: clampInt(
      src.default_new_user_balance_vnd,
      0,
      100_000_000,
      DEFAULT_LIMIT_SETTINGS.default_new_user_balance_vnd
    ),
    default_new_user_garena_daily: clampInt(
      src.default_new_user_garena_daily,
      -1,
      1000,
      DEFAULT_LIMIT_SETTINGS.default_new_user_garena_daily
    ),
    normalize_gmail_aliases:
      src.normalize_gmail_aliases === undefined ? true : Boolean(src.normalize_gmail_aliases),
    block_disposable_emails:
      src.block_disposable_emails === undefined ? true : Boolean(src.block_disposable_emails),
    edit_watermark_enabled:
      src.edit_watermark_enabled === undefined
        ? DEFAULT_LIMIT_SETTINGS.edit_watermark_enabled
        : Boolean(src.edit_watermark_enabled),
    edit_watermark_line1: line1,
    edit_watermark_line2: line2,
    free_edit_max_count: clampInt(
      src.free_edit_max_count,
      0,
      10,
      DEFAULT_LIMIT_SETTINGS.free_edit_max_count
    ),
    free_edit_window_hours: clampInt(
      src.free_edit_window_hours,
      1,
      168,
      DEFAULT_LIMIT_SETTINGS.free_edit_window_hours
    ),
  };
}

export function getLimitSettingsConn(conn) {
  try {
    const row = prepareStmt(conn, 'SELECT value FROM app_settings WHERE key = ?').get(LIMIT_SETTINGS_KEY);
    if (!row || !row.value) return { ...DEFAULT_LIMIT_SETTINGS };
    return sanitizeLimitSettings(JSON.parse(row.value));
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      logger.warn('Failed to parse limit_settings; falling back to defaults', err);
    }
    return { ...DEFAULT_LIMIT_SETTINGS };
  }
}

export function getLimitSettings() {
  try {
    return withDbConn((conn) => getLimitSettingsConn(conn));
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      logger.warn('Failed to read limit_settings from DB; falling back to defaults', err);
    }
    return { ...DEFAULT_LIMIT_SETTINGS };
  }
}

export function saveLimitSettings(rawSettings, actor = null, meta = {}) {
  const clean = sanitizeLimitSettings(rawSettings);
  withDbConn((conn) =>
    runTx(conn, () => {
      prepareStmt(
        conn,
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      ).run(LIMIT_SETTINGS_KEY, JSON.stringify(clean));
      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_update_limit_settings',
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: clean,
        });
      }
    })
  );
  invalidateSessionCache();
  return clean;
}

export function computeActiveDiscount(u, nowStr) {
  if (!u) return null;
  const code = String(u.discount_code || '').trim();
  const type = String(u.discount_type || '').trim();
  const value = Math.max(0, Number(u.discount_value || 0));
  const mode = String(u.discount_mode || '').trim();
  const usesLeft = Math.max(0, Number(u.discount_uses_left || 0));
  const expiresAt = String(u.discount_expires_at || '').trim();

  if (!code || value <= 0 || (type !== 'percent' && type !== 'fixed')) {
    return null;
  }

  if (mode === 'uses') {
    if (usesLeft <= 0) return null;
    return { code, type, value, mode: 'uses', uses_left: usesLeft, expires_at: '' };
  }

  if (mode === 'days') {
    if (!expiresAt || expiresAt < nowStr) return null;
    return { code, type, value, mode: 'days', uses_left: 0, expires_at: expiresAt };
  }

  return null;
}

export function calculateDiscountedPrice(basePriceVnd, discount) {
  const base = Math.max(0, Math.trunc(Number(basePriceVnd || 0)));
  if (base <= 0 || !discount) return base;
  if (discount.type === 'percent') {
    const pct = Math.max(0, Math.min(100, Number(discount.value || 0)));
    return Math.max(0, Math.round((base * (100 - pct)) / 100));
  }
  if (discount.type === 'fixed') {
    return Math.max(0, base - Math.max(0, Math.trunc(Number(discount.value || 0))));
  }
  return base;
}

export function insertWalletTxConn(conn, {
  userId,
  userEmail = '',
  amountVnd = 0,
  balanceAfter = 0,
  type = 'admin_adjust',
  refCode = '',
  note = '',
  actorEmail = '',
  createdAt = nowLocalStr(),
}) {
  prepareStmt(
    conn,
    `
    INSERT INTO wallet_transactions
      (id, user_id, user_email, amount_vnd, balance_after, type, ref_code, note, actor_email, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
  ).run(
    `wtx_${uuidHex().slice(0, 14)}`,
    String(userId || ''),
    String(userEmail || ''),
    Math.trunc(Number(amountVnd || 0)),
    Math.max(0, Math.trunc(Number(balanceAfter || 0))),
    String(type || 'admin_adjust'),
    String(refCode || '').slice(0, 40),
    String(note || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160),
    String(actorEmail || ''),
    createdAt
  );
}

export function computeQuotaSnapshotFromRow(u, limitSettings, now = new Date()) {
  if (!u) return null;
  const settings = limitSettings || DEFAULT_LIMIT_SETTINGS;
  const todayStr = strftimeLocal(now, '%Y-%m-%d');
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');

  const isAdmin = u.role === 'admin';
  const limitEnabled = Boolean(settings.enabled);
  const renderPriceVnd = Math.max(0, Math.trunc(Number(settings.render_price_vnd || 0)));
  const expiresAt = String(u.plan_expires_at || '').trim();
  const isExpired = Boolean(!isAdmin && expiresAt && expiresAt < nowStr);

  const isToday = u.usage_date === todayStr;
  const postersUsedToday = isToday ? Math.max(0, Number(u.posters_used_today || 0)) : 0;
  const garenaUsedToday = isToday ? Math.max(0, Number(u.garena_used_today || 0)) : 0;
  const posterCredits = Math.max(0, Number(u.poster_credits || 0));
  const balanceVnd = Math.max(0, Math.trunc(Number(u.balance_vnd || 0)));

  const storedPosterDaily = Number(u.poster_quota_daily ?? 0);
  const storedGarenaDaily = Number(u.garena_quota_daily ?? 0);
  const activeDiscount = isAdmin ? null : computeActiveDiscount(u, nowStr);
  const effectiveRenderPriceVnd = calculateDiscountedPrice(renderPriceVnd, activeDiscount);

  const editWatermarkEnabled =
    settings.edit_watermark_enabled === undefined
      ? DEFAULT_LIMIT_SETTINGS.edit_watermark_enabled
      : Boolean(settings.edit_watermark_enabled);
  const editWatermarkLine1 =
    settings.edit_watermark_line1 === undefined
      ? DEFAULT_LIMIT_SETTINGS.edit_watermark_line1
      : String(settings.edit_watermark_line1 || '');
  const editWatermarkLine2 =
    settings.edit_watermark_line2 === undefined
      ? DEFAULT_LIMIT_SETTINGS.edit_watermark_line2
      : String(settings.edit_watermark_line2 || '');
  const freeEditMaxCount = clampInt(
    settings.free_edit_max_count,
    0,
    10,
    DEFAULT_LIMIT_SETTINGS.free_edit_max_count
  );
  const freeEditWindowHours = clampInt(
    settings.free_edit_window_hours,
    1,
    168,
    DEFAULT_LIMIT_SETTINGS.free_edit_window_hours
  );

  if (isAdmin) {
    return {
      limit_enabled: limitEnabled,
      is_admin: true,
      is_expired: false,
      plan_expires_at: '',
      poster_quota_daily: -1,
      posters_used_today: postersUsedToday,
      poster_remaining_daily: -1,
      poster_credits: posterCredits,
      garena_quota_daily: -1,
      garena_used_today: garenaUsedToday,
      garena_remaining_daily: -1,
      balance_vnd: balanceVnd,
      render_price_vnd: renderPriceVnd,
      unit_price_vnd: renderPriceVnd,
      effective_render_price_vnd: 0,
      active_discount: null,
      next_render_source: 'admin',
      next_render_cost_vnd: 0,
      has_any_access: true,
      can_render: true,
      can_render_clean: true,
      can_render_any: true,
      will_watermark: false,
      can_use_garena: true,
      edit_watermark_enabled: editWatermarkEnabled,
      edit_watermark_line1: editWatermarkLine1,
      edit_watermark_line2: editWatermarkLine2,
      free_edit_max_count: freeEditMaxCount,
      free_edit_window_hours: freeEditWindowHours,
    };
  }

  const effectivePosterDaily = 0;
  const effectiveGarenaDaily = isExpired ? 0 : storedGarenaDaily;

  const posterRemainingDaily = 0;
  const hasDailyFree = false;

  let garenaRemainingDaily = 0;
  let canUseGarenaQuota = false;
  if (effectiveGarenaDaily === -1) {
    garenaRemainingDaily = -1;
    canUseGarenaQuota = true;
  } else if (effectiveGarenaDaily > 0) {
    garenaRemainingDaily = Math.max(0, effectiveGarenaDaily - garenaUsedToday);
    canUseGarenaQuota = garenaRemainingDaily > 0;
  }

  const canAffordWallet = renderPriceVnd > 0 && balanceVnd >= effectiveRenderPriceVnd;

  let nextRenderSource = 'blocked';
  let nextRenderCostVnd = 0;
  if (!limitEnabled) {
    nextRenderSource = 'free_mode';
    nextRenderCostVnd = 0;
  } else if (posterCredits > 0) {
    nextRenderSource = 'credit';
    nextRenderCostVnd = 0;
  } else if (canAffordWallet) {
    nextRenderSource = 'wallet';
    nextRenderCostVnd = effectiveRenderPriceVnd;
  }

  const canRender = !limitEnabled || nextRenderSource !== 'blocked';
  const hasAnyAccess =
    posterCredits > 0 ||
    canUseGarenaQuota ||
    (renderPriceVnd > 0 && balanceVnd >= effectiveRenderPriceVnd);

  return {
    limit_enabled: limitEnabled,
    is_admin: false,
    is_expired: isExpired,
    plan_expires_at: expiresAt,
    poster_quota_daily: effectivePosterDaily,
    posters_used_today: postersUsedToday,
    poster_remaining_daily: posterRemainingDaily,
    poster_credits: posterCredits,
    garena_quota_daily: effectiveGarenaDaily,
    garena_used_today: garenaUsedToday,
    garena_remaining_daily: garenaRemainingDaily,
    balance_vnd: balanceVnd,
    render_price_vnd: renderPriceVnd,
    unit_price_vnd: renderPriceVnd,
    effective_render_price_vnd: effectiveRenderPriceVnd,
    active_discount: activeDiscount,
    next_render_source: nextRenderSource,
    next_render_cost_vnd: nextRenderCostVnd,
    has_any_access: hasAnyAccess,
    can_render: canRender,
    can_render_clean: canRender,
    can_render_any: canRender,
    will_watermark: false,
    can_use_garena: !limitEnabled || canUseGarenaQuota,
    edit_watermark_enabled: editWatermarkEnabled,
    edit_watermark_line1: editWatermarkLine1,
    edit_watermark_line2: editWatermarkLine2,
    free_edit_max_count: freeEditMaxCount,
    free_edit_window_hours: freeEditWindowHours,
  };
}

export function getUserQuotaStatus(userId) {
  if (!userId) return null;
  try {
    return withDbConn((conn) => {
      const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
      if (!u) return null;
      const settings = getLimitSettingsConn(conn);
      return computeQuotaSnapshotFromRow(u, settings);
    });
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      logger.warn(`getUserQuotaStatus failed for user ${userId}`, err);
    }
    return null;
  }
}

function resetDailyCountersIfNeeded(conn, u, todayStr) {
  if (u.usage_date === todayStr) return u;
  prepareStmt(
    conn,
    'UPDATE users SET usage_date = ?, posters_used_today = 0, trial_used_today = 0, garena_used_today = 0 WHERE id = ?'
  ).run(todayStr, u.id);
  return {
    ...u,
    usage_date: todayStr,
    posters_used_today: 0,
    garena_used_today: 0,
  };
}

function chargeWalletForRenderTx(
  conn,
  u,
  snap,
  settings,
  now,
  nowStr,
  {
    imageCount = 1,
    unitPriceVnd = null,
    applyDiscount = true,
    usedSource = 'wallet',
    noteOverride = '',
    incrementDailyCounter = true,
  } = {}
) {
  const count = Math.max(1, Math.trunc(Number(imageCount || 1)));
  const unitPrice = Math.max(
    0,
    Math.trunc(Number(unitPriceVnd !== null && unitPriceVnd !== undefined ? unitPriceVnd : snap.render_price_vnd || 0))
  );
  const baseTotalVnd = count * unitPrice;
  const discount = applyDiscount ? snap.active_discount : null;
  const costVnd = discount ? calculateDiscountedPrice(baseTotalVnd, discount) : baseTotalVnd;

  if (snap.balance_vnd < costVnd) {
    return {
      allowed: false,
      statusCode: 403,
      quota_blocked: true,
      error: `Số dư ví không đủ để ghép ảnh (cần ${formatVndPlain(costVnd)} cho ${count} tấm, hiện có ${formatVndPlain(
        snap.balance_vnd
      )}). Vui lòng nạp thêm VNĐ hoặc nhập Giftcode / Mã giảm giá.`,
      quota: snap,
    };
  }

  const newBalance = Math.max(0, snap.balance_vnd - costVnd);
  const dailyBumpSql = incrementDailyCounter ? ', posters_used_today = posters_used_today + 1' : '';
  if (discount && discount.mode === 'uses') {
    const nextUses = Math.max(0, Number(discount.uses_left || 0) - 1);
    if (nextUses <= 0) {
      prepareStmt(
        conn,
        `
        UPDATE users
        SET balance_vnd = ?${dailyBumpSql},
            discount_code = '', discount_type = '', discount_value = 0,
            discount_mode = '', discount_uses_left = 0, discount_expires_at = ''
        WHERE id = ?
        `
      ).run(newBalance, u.id);
    } else {
      prepareStmt(
        conn,
        `
        UPDATE users
        SET balance_vnd = ?${dailyBumpSql},
            discount_uses_left = ?
        WHERE id = ?
        `
      ).run(newBalance, nextUses, u.id);
    }
  } else {
    prepareStmt(conn, `UPDATE users SET balance_vnd = ?${dailyBumpSql} WHERE id = ?`).run(newBalance, u.id);
  }

  const baseNote =
    noteOverride ||
    (count > 1
      ? `Ghép ảnh (${count} tấm × ${formatVndPlain(unitPrice)})`
      : 'Ghép ảnh');
  const discountNote = discount
    ? `${baseNote} (áp mã ${discount.code}, giảm từ ${formatVndPlain(baseTotalVnd)})`
    : baseNote;
  insertWalletTxConn(conn, {
    userId: u.id,
    userEmail: u.email,
    amountVnd: -costVnd,
    balanceAfter: newBalance,
    type: 'render_charge',
    refCode: discount ? discount.code : '',
    note: discountNote,
    actorEmail: u.email,
    createdAt: nowStr,
  });

  const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(u.id);
  return {
    allowed: true,
    used_source: usedSource,
    charged_vnd: costVnd,
    unit_price_vnd: unitPrice,
    billable_count: count,
    used_credit: false,
    discount_applied: discount,
    watermark: '',
    quota: computeQuotaSnapshotFromRow(updated, settings, now),
  };
}

/**
 * Atomically checks and consumes poster quota inside a BEGIN IMMEDIATE transaction.
 * Supports:
 *   - New orders: imageCount (skin cards) × render_price_vnd, OR 1 credit (user selectable via paymentMethod),
 *     with daily free quota prioritized first.
 *   - Re-editing existing orders (within free_edit_window_hours & free_edit_max_count):
 *     * Same or fewer skins -> free_edit (0đ, no refund)
 *     * Increased skins (+delta) -> 1 credit OR delta × original unit_price_vnd (selectable via paymentMethod)
 */
function deductOneCreditTx(conn, userId, settings, now) {
  prepareStmt(conn, 'UPDATE users SET poster_credits = MAX(0, poster_credits - 1) WHERE id = ?').run(userId);
  const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
  return computeQuotaSnapshotFromRow(updated, settings, now);
}

function consumeReeditQuotaTx(conn, freshUser, existingAccount, snap, settings, imageCount, paymentMethod, now, nowStr) {
  const maxEdits = Math.max(0, Number(settings.free_edit_max_count ?? 1));
  const usedEdits = Math.max(0, Number(existingAccount.edit_count || 0));
  if (usedEdits >= maxEdits) {
    return {
      allowed: false,
      statusCode: 403,
      quota_blocked: true,
      edit_limit_reached: true,
      error: `Đơn này đã dùng hết ${maxEdits} lần chỉnh sửa miễn phí. Vui lòng tạo đơn ghép mới.`,
      quota: snap,
    };
  }

  const expiresAt = String(existingAccount.edit_expires_at || '').trim();
  if (expiresAt && expiresAt < nowStr) {
    return {
      allowed: false,
      statusCode: 403,
      quota_blocked: true,
      edit_expired: true,
      error: `Đơn này đã quá thời hạn ${settings.free_edit_window_hours || 24} giờ chỉnh sửa. Vui lòng tạo đơn ghép mới.`,
      quota: snap,
    };
  }

  const paidBaseline = Math.max(0, Number(existingAccount.paid_image_count || existingAccount.skin_count || 0));
  const deltaImages = Math.max(0, imageCount - paidBaseline);
  const origUnitPrice = Math.max(
    0,
    Number(existingAccount.unit_price_vnd > 0 ? existingAccount.unit_price_vnd : settings.render_price_vnd || 0)
  );

  // Same/fewer skins (no refund) OR free baseline order with no credits needed
  if (deltaImages === 0 || (origUnitPrice === 0 && snap.poster_credits === 0)) {
    return {
      allowed: true,
      used_source: 'free_edit',
      charged_vnd: 0,
      unit_price_vnd: origUnitPrice,
      billable_count: imageCount,
      delta_images: deltaImages,
      is_reedit: true,
      used_credit: false,
      discount_applied: null,
      watermark: '',
      quota: snap,
    };
  }

  const wantCredit = paymentMethod === 'credit' || (paymentMethod === 'auto' && snap.poster_credits > 0);
  if (wantCredit) {
    if (snap.poster_credits <= 0) {
      return {
        allowed: false,
        statusCode: 403,
        quota_blocked: true,
        error: 'Bạn đã hết lượt ghép. Vui lòng chọn thanh toán bằng Ví VNĐ.',
        quota: snap,
      };
    }
    return {
      allowed: true,
      used_source: 'credit_delta',
      charged_vnd: 0,
      unit_price_vnd: origUnitPrice,
      billable_count: imageCount,
      delta_images: deltaImages,
      is_reedit: true,
      used_credit: true,
      discount_applied: null,
      watermark: '',
      quota: deductOneCreditTx(conn, freshUser.id, settings, now),
    };
  }

  if (origUnitPrice > 0) {
    const wRes = chargeWalletForRenderTx(conn, freshUser, snap, settings, now, nowStr, {
      imageCount: deltaImages,
      unitPriceVnd: origUnitPrice,
      applyDiscount: false,
      usedSource: 'wallet_delta',
      noteOverride: `Chỉnh sửa thêm +${deltaImages} tấm (${deltaImages} × ${formatVndPlain(origUnitPrice)})`,
      incrementDailyCounter: false,
    });
    return {
      ...wRes,
      billable_count: imageCount,
      delta_images: deltaImages,
      is_reedit: true,
    };
  }

  return {
    allowed: false,
    statusCode: 403,
    quota_blocked: true,
    error: 'Không đủ lượt ghép hoặc chưa cấu hình đơn giá VNĐ để tăng thêm tấm.',
    quota: snap,
  };
}

function consumeNewOrderQuotaTx(conn, freshUser, snap, settings, imageCount, paymentMethod, now, nowStr) {
  const useCredit = paymentMethod === 'credit' || (paymentMethod === 'auto' && snap.poster_credits > 0);
  if (useCredit) {
    if (snap.poster_credits <= 0) {
      return {
        allowed: false,
        statusCode: 403,
        quota_blocked: true,
        error: 'Tài khoản đã hết lượt ghép. Vui lòng chọn thanh toán bằng Ví VNĐ hoặc nhập Giftcode.',
        quota: snap,
      };
    }
    return {
      allowed: true,
      used_source: 'credit',
      charged_vnd: 0,
      unit_price_vnd: snap.render_price_vnd,
      billable_count: imageCount,
      delta_images: 0,
      is_reedit: false,
      used_credit: true,
      discount_applied: null,
      watermark: '',
      quota: deductOneCreditTx(conn, freshUser.id, settings, now),
    };
  }

  if (snap.render_price_vnd > 0) {
    const wRes = chargeWalletForRenderTx(conn, freshUser, snap, settings, now, nowStr, {
      imageCount,
      unitPriceVnd: snap.render_price_vnd,
      applyDiscount: true,
      usedSource: 'wallet',
      incrementDailyCounter: false,
    });
    return {
      ...wRes,
      delta_images: 0,
      is_reedit: false,
    };
  }

  return {
    allowed: false,
    statusCode: 403,
    quota_blocked: true,
    error: 'Tài khoản đã hết lượt ghép và chưa có đơn giá Ví VNĐ. Vui lòng nhập Giftcode hoặc liên hệ Admin cấp lượt.',
    quota: snap,
  };
}

export function consumePosterQuota(userId, opts = {}) {
  const now = new Date();
  const todayStr = strftimeLocal(now, '%Y-%m-%d');
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');

  const imageCount = Math.max(1, Math.trunc(Number(opts?.imageCount || 1)));
  const existingAccount = opts?.existingAccount && typeof opts.existingAccount === 'object' ? opts.existingAccount : null;
  const rawMethod = String(opts?.paymentMethod || 'auto').trim().toLowerCase();
  const paymentMethod = rawMethod === 'credit' || rawMethod === 'wallet' ? rawMethod : 'auto';

  try {
    return withDbConn((conn) =>
      runTx(conn, () => {
        const settings = getLimitSettingsConn(conn);
        const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (!u) {
          if (!settings.enabled) {
            return {
              allowed: true,
              used_source: 'free_mode',
              charged_vnd: 0,
              unit_price_vnd: 0,
              billable_count: imageCount,
              delta_images: 0,
              is_reedit: Boolean(existingAccount),
              used_credit: false,
              discount_applied: null,
              watermark: '',
              quota: null,
            };
          }
          return { allowed: false, statusCode: 401, error: 'Không tìm thấy tài khoản.' };
        }

        const freshUser = resetDailyCountersIfNeeded(conn, u, todayStr);

        // Admin or Limit Mode OFF -> free render (no edit-count/window lock)
        if (freshUser.role === 'admin' || !settings.enabled) {
          if (!existingAccount) {
            prepareStmt(conn, 'UPDATE users SET posters_used_today = posters_used_today + 1 WHERE id = ?').run(
              freshUser.id
            );
          }
          const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(freshUser.id);
          const prevPaid = existingAccount
            ? Math.max(0, Number(existingAccount.paid_image_count || existingAccount.skin_count || 0))
            : 0;
          return {
            allowed: true,
            used_source: freshUser.role === 'admin' ? 'admin' : 'free_mode',
            charged_vnd: 0,
            unit_price_vnd: 0,
            billable_count: imageCount,
            delta_images: existingAccount ? Math.max(0, imageCount - prevPaid) : 0,
            is_reedit: Boolean(existingAccount),
            used_credit: false,
            discount_applied: null,
            watermark: '',
            quota: computeQuotaSnapshotFromRow(updated, settings, now),
          };
        }

        const snap = computeQuotaSnapshotFromRow(freshUser, settings, now);
        if (existingAccount) {
          return consumeReeditQuotaTx(
            conn,
            freshUser,
            existingAccount,
            snap,
            settings,
            imageCount,
            paymentMethod,
            now,
            nowStr
          );
        }
        return consumeNewOrderQuotaTx(conn, freshUser, snap, settings, imageCount, paymentMethod, now, nowStr);
      })
    );
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return {
        allowed: true,
        used_source: 'free_mode',
        charged_vnd: 0,
        unit_price_vnd: 0,
        billable_count: imageCount,
        delta_images: 0,
        is_reedit: Boolean(existingAccount),
        used_credit: false,
        discount_applied: null,
        watermark: '',
        quota: null,
      };
    }
    logger.error(`consumePosterQuota DB error for user ${userId}`, err);
    return {
      allowed: false,
      statusCode: isSqliteBusyError(err) ? 503 : 500,
      error: isSqliteBusyError(err)
        ? 'Hệ thống đang bận xử lý dữ liệu, vui lòng thử lại sau vài giây.'
        : 'Không thể kiểm tra hạn mức tài khoản lúc này. Vui lòng thử lại sau.',
      quota: null,
    };
  }
}

/**
 * Compensating refund if poster rendering crashes AFTER consumePosterQuota succeeded.
 */
export function refundPosterQuota(userId, consumption) {
  if (!userId || !consumption || !consumption.allowed) return false;
  const source = consumption.used_source;
  if (
    source !== 'daily' &&
    source !== 'credit' &&
    source !== 'credit_delta' &&
    source !== 'wallet' &&
    source !== 'wallet_delta'
  ) {
    return false;
  }

  const nowStr = nowLocalStr();
  try {
    return withDbConn((conn) =>
      runTx(conn, () => {
        const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (!u) return false;

        if (source === 'daily') {
          prepareStmt(
            conn,
            'UPDATE users SET posters_used_today = MAX(0, posters_used_today - 1) WHERE id = ?'
          ).run(userId);
          return true;
        }

        if (source === 'credit' || source === 'credit_delta') {
          prepareStmt(conn, 'UPDATE users SET poster_credits = poster_credits + 1 WHERE id = ?').run(userId);
          return true;
        }

        const refundVnd = Math.max(0, Math.trunc(Number(consumption.charged_vnd || 0)));
        const nextBalance = Math.max(0, Math.trunc(Number(u.balance_vnd || 0))) + refundVnd;
        const disc = consumption.discount_applied;

        if (disc && disc.mode === 'uses') {
          const restoredUses = u.discount_code === disc.code ? Math.max(0, Number(u.discount_uses_left || 0)) + 1 : 1;
          prepareStmt(
            conn,
            `
            UPDATE users
            SET balance_vnd = ?,
                discount_code = ?, discount_type = ?, discount_value = ?,
                discount_mode = 'uses', discount_uses_left = ?, discount_expires_at = ''
            WHERE id = ?
            `
          ).run(nextBalance, disc.code, disc.type, disc.value, restoredUses, userId);
        } else {
          prepareStmt(conn, 'UPDATE users SET balance_vnd = ? WHERE id = ?').run(nextBalance, userId);
        }

        if (refundVnd > 0) {
          insertWalletTxConn(conn, {
            userId: u.id,
            userEmail: u.email,
            amountVnd: refundVnd,
            balanceAfter: nextBalance,
            type: 'render_refund',
            refCode: disc ? disc.code : '',
            note: 'Hoàn tiền tự động do lỗi xuất ảnh',
            actorEmail: 'system',
            createdAt: nowStr,
          });
        }
        return true;
      })
    );
  } catch (err) {
    logger.error(`refundPosterQuota failed for user ${userId}`, err);
    return false;
  }
}

/**
 * Checks whether user is allowed to perform a Garena skin check BEFORE contacting Garena SSO.
 */
export function checkGarenaPlanQuota(userId) {
  const now = new Date();
  const todayStr = strftimeLocal(now, '%Y-%m-%d');

  try {
    return withDbConn((conn) =>
      runTx(conn, () => {
        const settings = getLimitSettingsConn(conn);
        const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (!u) {
          if (!settings.enabled) return { allowed: true, quota: null };
          return { allowed: false, statusCode: 401, error: 'Không tìm thấy tài khoản.' };
        }
        const freshUser = resetDailyCountersIfNeeded(conn, u, todayStr);
        const snap = computeQuotaSnapshotFromRow(freshUser, settings, now);

        if (freshUser.role === 'admin' || !settings.enabled || snap.can_use_garena) {
          return { allowed: true, quota: snap };
        }

        const msg = snap.is_expired
          ? 'Hạn mức login Garena từ Giftcode đã hết hạn. Vui lòng nhập Giftcode mới hoặc liên hệ Admin.'
          : snap.garena_quota_daily === 0
            ? 'Tài khoản chưa có lượt login Garena. Vui lòng nhập Giftcode hoặc liên hệ Admin cấp lượt.'
            : `Bạn đã dùng hết ${snap.garena_quota_daily} lượt login Garena trong ngày hôm nay.`;

        return {
          allowed: false,
          statusCode: 403,
          quota_blocked: true,
          error: msg,
          quota: snap,
        };
      })
    );
  } catch (err) {
    if (isMissingSchemaError(err)) {
      return { allowed: true, quota: null };
    }
    logger.error(`checkGarenaPlanQuota DB error for user ${userId}`, err);
    return {
      allowed: false,
      statusCode: isSqliteBusyError(err) ? 503 : 500,
      error: 'Không thể kiểm tra hạn mức Garena lúc này. Vui lòng thử lại sau.',
      quota: null,
    };
  }
}

/**
 * Consumes 1 daily Garena check count ONLY after a successful Garena skin check.
 */
export function consumeGarenaPlanQuota(userId) {
  const now = new Date();
  const todayStr = strftimeLocal(now, '%Y-%m-%d');

  try {
    return withDbConn((conn) =>
      runTx(conn, () => {
        const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (!u) return null;
        const settings = getLimitSettingsConn(conn);
        const freshUser = resetDailyCountersIfNeeded(conn, u, todayStr);
        prepareStmt(conn, 'UPDATE users SET garena_used_today = garena_used_today + 1 WHERE id = ?').run(
          freshUser.id
        );
        const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(freshUser.id);
        return computeQuotaSnapshotFromRow(updated, settings, now);
      })
    );
  } catch (err) {
    if (!isMissingSchemaError(err)) {
      logger.warn(`consumeGarenaPlanQuota DB error for user ${userId}`, err);
    }
    return null;
  }
}

/**
 * Admin sets daily limits ONLY (poster_quota_daily & garena_quota_daily).
 * Preserves existing poster_credits, balance_vnd, and active discount voucher.
 * Clears plan_expires_at so the manually configured daily limits take immediate permanent effect.
 */
export function adminSetUserQuota(targetId, payload = {}, actor = null, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }

  const posterDaily = clampInt(payload.poster_quota_daily, -1, 10000, 0);
  const garenaDaily = clampInt(payload.garena_quota_daily, -1, 1000, 0);

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }

      prepareStmt(
        conn,
        `
        UPDATE users
        SET poster_quota_daily = ?, garena_quota_daily = ?, plan_expires_at = ''
        WHERE id = ?
        `
      ).run(posterDaily, garenaDaily, targetId);

      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_set_user_quota',
          targetId: target.id,
          targetEmail: target.email,
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: {
            poster_quota_daily: posterDaily,
            garena_quota_daily: garenaDaily,
          },
        });
      }

      const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(targetId);
      const settings = getLimitSettingsConn(conn);
      return {
        ok: true,
        statusCode: 200,
        quota: computeQuotaSnapshotFromRow(updated, settings),
      };
    })
  );

  if (res.ok) invalidateSessionCache();
  return res;
}

/**
 * Atomic VND wallet & extra credits adjustment (used by Admin modal and ready for future top-up APIs).
 */
export function adminAdjustUserWallet(targetId, payload = {}, actor = null, meta = {}) {
  if (!isValidUserId(targetId)) {
    return { ok: false, statusCode: 400, error: 'ID tài khoản không hợp lệ.' };
  }

  const walletAction = String(payload.wallet_action || 'keep').trim().toLowerCase();
  if (!['keep', 'add', 'subtract', 'set'].includes(walletAction)) {
    return { ok: false, statusCode: 400, error: 'Thao tác ví VNĐ không hợp lệ (add / subtract / set / keep).' };
  }
  const amountVnd = clampInt(payload.amount_vnd, 0, 1_000_000_000, 0);

  const creditsAction = String(payload.credits_action || 'keep').trim().toLowerCase();
  if (!['keep', 'add', 'subtract', 'set'].includes(creditsAction)) {
    return { ok: false, statusCode: 400, error: 'Thao tác lượt ghép không hợp lệ (add / subtract / set / keep).' };
  }
  const creditsAmount = clampInt(payload.credits_amount, 0, 100_000, 0);
  const clearDiscount = Boolean(payload.clear_discount);
  const note = String(payload.note || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
  const txType = String(payload.tx_type || 'admin_adjust').trim().slice(0, 40) || 'admin_adjust';
  const refCode = String(payload.ref_code || '').trim().slice(0, 40);

  const nowStr = nowLocalStr();

  const res = withDbConn((conn) =>
    runTx(conn, () => {
      const target = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(targetId);
      if (!target) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
      }

      const curBalance = Math.max(0, Math.trunc(Number(target.balance_vnd || 0)));
      const curCredits = Math.max(0, Math.trunc(Number(target.poster_credits || 0)));

      let nextBalance = curBalance;
      if (walletAction === 'add') {
        nextBalance = Math.min(2_000_000_000, curBalance + amountVnd);
      } else if (walletAction === 'subtract') {
        if (amountVnd > curBalance) {
          return {
            ok: false,
            statusCode: 400,
            error: `Không thể trừ ${formatVndPlain(amountVnd)} khi số dư hiện tại chỉ có ${formatVndPlain(curBalance)}.`,
          };
        }
        nextBalance = curBalance - amountVnd;
      } else if (walletAction === 'set') {
        nextBalance = amountVnd;
      }

      let nextCredits = curCredits;
      if (creditsAction === 'add') {
        nextCredits = Math.min(1_000_000, curCredits + creditsAmount);
      } else if (creditsAction === 'subtract') {
        nextCredits = Math.max(0, curCredits - creditsAmount);
      } else if (creditsAction === 'set') {
        nextCredits = creditsAmount;
      }

      const deltaVnd = nextBalance - curBalance;
      const deltaCredits = nextCredits - curCredits;

      if (clearDiscount) {
        prepareStmt(
          conn,
          `
          UPDATE users
          SET balance_vnd = ?, poster_credits = ?,
              discount_code = '', discount_type = '', discount_value = 0,
              discount_mode = '', discount_uses_left = 0, discount_expires_at = ''
          WHERE id = ?
          `
        ).run(nextBalance, nextCredits, targetId);
      } else {
        prepareStmt(
          conn,
          'UPDATE users SET balance_vnd = ?, poster_credits = ? WHERE id = ?'
        ).run(nextBalance, nextCredits, targetId);
      }

      if (deltaVnd !== 0) {
        const defaultNote =
          deltaVnd > 0
            ? `Admin cộng ${formatVndPlain(deltaVnd)}`
            : `Admin trừ ${formatVndPlain(Math.abs(deltaVnd))}`;
        insertWalletTxConn(conn, {
          userId: target.id,
          userEmail: target.email,
          amountVnd: deltaVnd,
          balanceAfter: nextBalance,
          type: txType,
          refCode,
          note: note || defaultNote,
          actorEmail: actor?.email || '',
          createdAt: nowStr,
        });
      }

      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_adjust_wallet',
          targetId: target.id,
          targetEmail: target.email,
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: {
            delta_vnd: deltaVnd,
            balance_after: nextBalance,
            delta_credits: deltaCredits,
            credits_after: nextCredits,
            clear_discount: clearDiscount,
            note,
          },
          createdAt: nowStr,
        });
      }

      const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(targetId);
      const settings = getLimitSettingsConn(conn);
      return {
        ok: true,
        statusCode: 200,
        balance_vnd: nextBalance,
        poster_credits: nextCredits,
        quota: computeQuotaSnapshotFromRow(updated, settings),
      };
    })
  );

  if (res.ok) invalidateSessionCache();
  return res;
}

export function listWalletTransactions({ userId = '', limit = 30 } = {}) {
  const safeLimit = clampInt(limit, 1, 200, 30);
  return withDbConn((conn) => {
    if (userId) {
      return prepareStmt(
        conn,
        `
        SELECT id, user_id, user_email, amount_vnd, balance_after, type, ref_code, note, actor_email, created_at
        FROM wallet_transactions
        WHERE user_id = ?
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
        `
      )
        .all(userId, safeLimit)
        .map(toPlain);
    }
    return prepareStmt(
      conn,
      `
      SELECT id, user_id, user_email, amount_vnd, balance_after, type, ref_code, note, actor_email, created_at
      FROM wallet_transactions
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
      `
    )
      .all(safeLimit)
      .map(toPlain);
  });
}

function generateRandomCode(prefix = 'AOV') {
  const cleanPrefix =
    String(prefix || 'AOV')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6) || 'AOV';
  const bytes = crypto.randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    part2 += CODE_ALPHABET[bytes[i + 4] % CODE_ALPHABET.length];
  }
  return `${cleanPrefix}-${part1}-${part2}`;
}

function parseGiftCodePayload(payload) {
  const posterDaily = clampInt(payload.poster_quota_daily, -1, 10000, 0);
  const posterCredits = clampInt(payload.poster_credits, 0, 100000, 0);
  const bonusVnd = clampInt(payload.bonus_vnd, 0, 100_000_000, 0);
  const garenaDaily = clampInt(payload.garena_quota_daily, -1, 1000, 0);
  const durationDays = clampInt(payload.duration_days, 0, 3650, 0);

  if (posterDaily === 0 && garenaDaily === 0 && posterCredits <= 0 && bonusVnd <= 0) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Giftcode phải cấp ít nhất 1 quyền lợi (Ảnh/ngày, Login Garena/ngày, Lượt ghép hoặc VNĐ).',
    };
  }
  return {
    ok: true,
    posterDaily,
    posterCredits,
    bonusVnd,
    garenaDaily,
    durationDays,
    discountType: '',
    discountValue: 0,
    discountMode: '',
    discountUses: 0,
  };
}

function parseDiscountCodePayload(payload) {
  const discountType = String(payload.discount_type || 'percent').trim().toLowerCase();
  if (!['percent', 'fixed'].includes(discountType)) {
    return { ok: false, statusCode: 400, error: 'Kiểu giảm giá không hợp lệ (percent / fixed).' };
  }
  const discountValue =
    discountType === 'percent'
      ? clampInt(payload.discount_value, 1, 100, 0)
      : clampInt(payload.discount_value, 100, 10_000_000, 0);
  if (discountValue <= 0) {
    return {
      ok: false,
      statusCode: 400,
      error:
        discountType === 'percent'
          ? 'Phần trăm giảm giá phải từ 1% đến 100%.'
          : 'Số tiền giảm giá phải từ 100đ trở lên.',
    };
  }

  const discountMode = String(payload.discount_mode || 'uses').trim().toLowerCase();
  if (!['uses', 'days'].includes(discountMode)) {
    return { ok: false, statusCode: 400, error: 'Hình thức hiệu lực voucher không hợp lệ (uses / days).' };
  }

  let discountUses = 0;
  let durationDays = 0;
  if (discountMode === 'uses') {
    discountUses = clampInt(payload.discount_uses, 1, 10000, 0);
    if (discountUses <= 0) {
      return { ok: false, statusCode: 400, error: 'Số lần ghép được giảm giá phải từ 1 trở lên.' };
    }
  } else {
    durationDays = clampInt(payload.duration_days, 1, 3650, 0);
    if (durationDays <= 0) {
      return { ok: false, statusCode: 400, error: 'Số ngày hiệu lực voucher phải từ 1 ngày trở lên.' };
    }
  }

  return {
    ok: true,
    posterDaily: 0,
    posterCredits: 0,
    bonusVnd: 0,
    garenaDaily: 0,
    durationDays,
    discountType,
    discountValue,
    discountMode,
    discountUses,
  };
}

export function adminCreateActivationCodes(payload = {}, actor = null, meta = {}) {
  const codeKindRaw = String(payload.code_kind || 'gift').trim().toLowerCase();
  if (!['gift', 'discount'].includes(codeKindRaw)) {
    return { ok: false, statusCode: 400, error: 'Loại mã không hợp lệ (gift / discount).' };
  }

  const spec = codeKindRaw === 'gift' ? parseGiftCodePayload(payload) : parseDiscountCodePayload(payload);
  if (!spec.ok) return spec;

  const count = clampInt(payload.count, 1, 50, 1);
  const maxUses = clampInt(payload.max_uses, 1, 10000, 1);
  const codeValidDays = clampInt(payload.code_valid_days, 0, 3650, 0);
  const note = String(payload.note ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  const customCode = String(payload.custom_code ?? '').trim().toUpperCase();
  const prefix = String(payload.prefix ?? (codeKindRaw === 'discount' ? 'SALE' : 'AOV'))
    .trim()
    .toUpperCase();

  if (customCode) {
    if (count > 1) {
      return { ok: false, statusCode: 400, error: 'Chỉ đặt mã tự chọn khi tạo số lượng 1 mã.' };
    }
    if (!/^[A-Z0-9_-]{4,32}$/.test(customCode)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Mã tự chọn phải từ 4–32 ký tự chữ in hoa, số, gạch ngang (-) hoặc gạch dưới (_).',
      };
    }
  }

  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  const codeExpiresAt = codeValidDays > 0 ? addDaysLocalStr(now, codeValidDays) : '';
  const createdBy = actor?.email || '';

  return withDbConn((conn) =>
    runTx(conn, () => {
      const createdCodes = [];
      const insertStmt = prepareStmt(
        conn,
        `
        INSERT INTO activation_codes
          (code, tier, code_kind, poster_quota_daily, poster_credits, bonus_vnd, garena_quota_daily,
           discount_type, discount_value, discount_mode, discount_uses,
           duration_days, max_uses, used_count, note, expires_at, created_by, created_at)
        VALUES (?, 'member', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
        `
      );
      const checkStmt = prepareStmt(conn, 'SELECT code FROM activation_codes WHERE code = ?');

      const insertOne = (codeStr) => {
        insertStmt.run(
          codeStr,
          codeKindRaw,
          spec.posterDaily,
          spec.posterCredits,
          spec.bonusVnd,
          spec.garenaDaily,
          spec.discountType,
          spec.discountValue,
          spec.discountMode,
          spec.discountUses,
          spec.durationDays,
          maxUses,
          note,
          codeExpiresAt,
          createdBy,
          nowStr
        );
        createdCodes.push(codeStr);
      };

      if (customCode) {
        if (checkStmt.get(customCode)) {
          return { ok: false, statusCode: 409, error: `Mã "${customCode}" đã tồn tại trên hệ thống.` };
        }
        try {
          insertOne(customCode);
        } catch (err) {
          if (isSqliteConstraintError(err)) {
            return { ok: false, statusCode: 409, error: `Mã "${customCode}" đã tồn tại trên hệ thống.` };
          }
          throw err;
        }
      } else {
        for (let i = 0; i < count; i++) {
          let candidate = '';
          for (let tries = 0; tries < 20; tries++) {
            const c = generateRandomCode(prefix);
            if (!checkStmt.get(c)) {
              candidate = c;
              break;
            }
          }
          if (!candidate) {
            return { ok: false, statusCode: 500, error: 'Không thể sinh mã ngẫu nhiên duy nhất.' };
          }
          insertOne(candidate);
        }
      }

      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_create_codes',
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: {
            count: createdCodes.length,
            code_kind: codeKindRaw,
            poster_quota_daily: spec.posterDaily,
            poster_credits: spec.posterCredits,
            bonus_vnd: spec.bonusVnd,
            garena_quota_daily: spec.garenaDaily,
            discount_type: spec.discountType,
            discount_value: spec.discountValue,
            discount_mode: spec.discountMode,
            discount_uses: spec.discountUses,
            duration_days: spec.durationDays,
            max_uses: maxUses,
            sample: createdCodes.slice(0, 5),
          },
          createdAt: nowStr,
        });
      }

      return { ok: true, statusCode: 200, codes: createdCodes };
    })
  );
}

export function adminListActivationCodes({ limit = 100 } = {}) {
  const safeLimit = clampInt(limit, 1, 500, 100);
  const nowStr = nowLocalStr();
  return withDbConn((conn) =>
    prepareStmt(
      conn,
      `
      SELECT code, code_kind, poster_quota_daily, poster_credits, bonus_vnd, garena_quota_daily,
             discount_type, discount_value, discount_mode, discount_uses,
             duration_days, max_uses, used_count, note, expires_at, created_by, created_at
      FROM activation_codes
      ORDER BY created_at DESC, code ASC
      LIMIT ?
      `
    )
      .all(safeLimit)
      .map((r) => {
        const plain = toPlain(r);
        const isExpired = Boolean(plain.expires_at && plain.expires_at < nowStr);
        const isExhausted = plain.max_uses > 0 && plain.used_count >= plain.max_uses;
        return {
          ...plain,
          code_kind: plain.code_kind || 'gift',
          is_expired: isExpired,
          is_exhausted: isExhausted,
          is_active: !isExpired && !isExhausted,
        };
      })
  );
}

export function adminDeleteActivationCode(rawCode, actor = null, meta = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || code.length > 40) {
    return { ok: false, statusCode: 400, error: 'Mã không hợp lệ.' };
  }
  return withDbConn((conn) =>
    runTx(conn, () => {
      const existing = prepareStmt(conn, 'SELECT code FROM activation_codes WHERE code = ?').get(code);
      if (!existing) {
        return { ok: false, statusCode: 404, error: 'Không tìm thấy mã.' };
      }
      prepareStmt(conn, 'DELETE FROM activation_codes WHERE code = ?').run(code);
      if (actor) {
        insertAuditLogConn(conn, {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'admin_delete_code',
          ip: meta.ip,
          userAgent: meta.userAgent,
          detail: { code },
        });
      }
      return { ok: true, statusCode: 200 };
    })
  );
}

function pickBetterDailyQuota(a, b) {
  if (a === -1 || b === -1) return -1;
  return Math.max(Number(a || 0), Number(b || 0));
}

function redeemDiscountCodeTx(conn, u, codeRow, code, now, nowStr, meta) {
  const dType = codeRow.discount_type === 'fixed' ? 'fixed' : 'percent';
  const dValue = Math.max(0, Number(codeRow.discount_value || 0));
  const dMode = codeRow.discount_mode === 'days' ? 'days' : 'uses';
  const dUses = dMode === 'uses' ? Math.max(1, Number(codeRow.discount_uses || 1)) : 0;
  const dExpires = dMode === 'days' ? addDaysLocalStr(now, Math.max(1, Number(codeRow.duration_days || 1))) : '';

  prepareStmt(
    conn,
    `
    UPDATE users
    SET discount_code = ?, discount_type = ?, discount_value = ?,
        discount_mode = ?, discount_uses_left = ?, discount_expires_at = ?
    WHERE id = ?
    `
  ).run(code, dType, dValue, dMode, dUses, dExpires, u.id);

  prepareStmt(conn, 'UPDATE activation_codes SET used_count = used_count + 1 WHERE code = ?').run(code);
  prepareStmt(
    conn,
    'INSERT INTO activation_redemptions (id, code, user_id, user_email, redeemed_at) VALUES (?, ?, ?, ?, ?)'
  ).run(`red_${uuidHex().slice(0, 12)}`, code, u.id, u.email, nowStr);

  insertAuditLogConn(conn, {
    actorId: u.id,
    actorEmail: u.email,
    action: 'user_redeem_code',
    targetId: u.id,
    targetEmail: u.email,
    ip: meta.ip,
    userAgent: meta.userAgent,
    detail: {
      code,
      code_kind: 'discount',
      discount_type: dType,
      discount_value: dValue,
      discount_mode: dMode,
      discount_uses_left: dUses,
      discount_expires_at: dExpires,
    },
    createdAt: nowStr,
  });

  const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(u.id);
  const settings = getLimitSettingsConn(conn);
  const valText = dType === 'percent' ? `giảm ${dValue}%` : `giảm ${formatVndPlain(dValue)}`;
  const scopeText =
    dMode === 'uses' ? `cho ${dUses} lượt ghép mất phí kế tiếp` : `đến hết ${dExpires.slice(0, 10)}`;

  return {
    ok: true,
    statusCode: 200,
    code,
    code_kind: 'discount',
    message: `Đã áp dụng Voucher ${code} (${valText} ${scopeText}).`,
    quota: computeQuotaSnapshotFromRow(updated, settings, now),
  };
}

function redeemGiftCodeTx(conn, u, codeRow, code, now, nowStr, meta) {
  const curExpired = Boolean(u.plan_expires_at && u.plan_expires_at < nowStr);
  const curPosterDaily = curExpired ? 0 : Number(u.poster_quota_daily ?? 0);
  const curGarenaDaily = curExpired ? 0 : Number(u.garena_quota_daily ?? 0);
  const curCredits = Math.max(0, Number(u.poster_credits || 0));
  const curBalance = Math.max(0, Math.trunc(Number(u.balance_vnd || 0)));

  const addCredits = Math.max(0, Number(codeRow.poster_credits || 0));
  const addVnd = Math.max(0, Math.trunc(Number(codeRow.bonus_vnd || 0)));
  const codePosterDaily = Number(codeRow.poster_quota_daily ?? 0);
  const codeGarenaDaily = Number(codeRow.garena_quota_daily ?? 0);

  const nextCredits = curCredits + addCredits;
  const nextBalance = curBalance + addVnd;

  let nextPosterDaily = curPosterDaily;
  let nextGarenaDaily = curGarenaDaily;
  let nextExpiresAt = curExpired ? '' : String(u.plan_expires_at || '');

  const grantsDailyQuota = codePosterDaily !== 0 || codeGarenaDaily !== 0;
  if (grantsDailyQuota) {
    const hadActiveDaily = !curExpired && (curPosterDaily !== 0 || curGarenaDaily !== 0);
    if (codePosterDaily !== 0) {
      nextPosterDaily = hadActiveDaily
        ? pickBetterDailyQuota(curPosterDaily, codePosterDaily)
        : codePosterDaily;
    }
    if (codeGarenaDaily !== 0) {
      nextGarenaDaily = hadActiveDaily
        ? pickBetterDailyQuota(curGarenaDaily, codeGarenaDaily)
        : codeGarenaDaily;
    }

    const durDays = Number(codeRow.duration_days || 0);
    if (durDays <= 0) {
      nextExpiresAt = '';
    } else if (hadActiveDaily && !nextExpiresAt) {
      nextExpiresAt = '';
    } else {
      let baseDate = now;
      if (hadActiveDaily && nextExpiresAt && nextExpiresAt > nowStr) {
        const parsed = new Date(nextExpiresAt.replace(' ', 'T'));
        if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > now.getTime()) {
          baseDate = parsed;
        }
      }
      nextExpiresAt = addDaysLocalStr(baseDate, durDays);
    }
  }

  prepareStmt(
    conn,
    `
    UPDATE users
    SET poster_quota_daily = ?, poster_credits = ?, garena_quota_daily = ?,
        balance_vnd = ?, plan_expires_at = ?
    WHERE id = ?
    `
  ).run(nextPosterDaily, nextCredits, nextGarenaDaily, nextBalance, nextExpiresAt, u.id);

  if (addVnd > 0) {
    insertWalletTxConn(conn, {
      userId: u.id,
      userEmail: u.email,
      amountVnd: addVnd,
      balanceAfter: nextBalance,
      type: 'giftcode_topup',
      refCode: code,
      note: `Cộng ví từ Giftcode ${code}`,
      actorEmail: u.email,
      createdAt: nowStr,
    });
  }

  prepareStmt(conn, 'UPDATE activation_codes SET used_count = used_count + 1 WHERE code = ?').run(code);
  prepareStmt(
    conn,
    'INSERT INTO activation_redemptions (id, code, user_id, user_email, redeemed_at) VALUES (?, ?, ?, ?, ?)'
  ).run(`red_${uuidHex().slice(0, 12)}`, code, u.id, u.email, nowStr);

  insertAuditLogConn(conn, {
    actorId: u.id,
    actorEmail: u.email,
    action: 'user_redeem_code',
    targetId: u.id,
    targetEmail: u.email,
    ip: meta.ip,
    userAgent: meta.userAgent,
    detail: {
      code,
      code_kind: 'gift',
      poster_quota_daily: nextPosterDaily,
      poster_credits: nextCredits,
      garena_quota_daily: nextGarenaDaily,
      bonus_vnd: addVnd,
      balance_after: nextBalance,
      plan_expires_at: nextExpiresAt,
    },
    createdAt: nowStr,
  });

  const updated = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(u.id);
  const settings = getLimitSettingsConn(conn);
  return {
    ok: true,
    statusCode: 200,
    code,
    code_kind: 'gift',
    message: `Đã áp dụng Giftcode ${code} thành công!`,
    quota: computeQuotaSnapshotFromRow(updated, settings, now),
  };
}

export function redeemActivationCode(userId, rawCode, meta = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || !/^[A-Z0-9_-]{4,32}$/.test(code)) {
    return {
      ok: false,
      statusCode: 400,
      reason: 'invalid_format',
      error: 'Vui lòng nhập mã hợp lệ (4–32 ký tự).',
    };
  }

  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');

  let res;
  try {
    res = withDbConn((conn) =>
      runTx(conn, () => {
        const codeRow = prepareStmt(conn, 'SELECT * FROM activation_codes WHERE code = ?').get(code);
        if (!codeRow) {
          return {
            ok: false,
            statusCode: 404,
            reason: 'not_found',
            error: 'Mã không tồn tại hoặc đã bị thu hồi.',
          };
        }
        if (codeRow.expires_at && codeRow.expires_at < nowStr) {
          return {
            ok: false,
            statusCode: 400,
            reason: 'expired',
            error: 'Mã này đã hết hạn sử dụng.',
          };
        }
        if (codeRow.max_uses > 0 && Number(codeRow.used_count || 0) >= Number(codeRow.max_uses)) {
          return {
            ok: false,
            statusCode: 400,
            reason: 'exhausted',
            error: 'Mã này đã hết lượt nhập.',
          };
        }

        const dup = prepareStmt(
          conn,
          'SELECT id FROM activation_redemptions WHERE code = ? AND user_id = ?'
        ).get(code, userId);
        if (dup) {
          return {
            ok: false,
            statusCode: 409,
            reason: 'already_used',
            error: 'Tài khoản của bạn đã sử dụng mã này rồi.',
          };
        }

        const u = prepareStmt(conn, SELECT_USER_QUOTA_ROW_SQL).get(userId);
        if (!u) {
          return { ok: false, statusCode: 404, error: 'Không tìm thấy tài khoản.' };
        }

        return codeRow.code_kind === 'discount'
          ? redeemDiscountCodeTx(conn, u, codeRow, code, now, nowStr, meta)
          : redeemGiftCodeTx(conn, u, codeRow, code, now, nowStr, meta);
      })
    );
  } catch (err) {
    if (isSqliteConstraintError(err)) {
      return {
        ok: false,
        statusCode: 409,
        reason: 'already_used',
        error: 'Tài khoản của bạn đã sử dụng mã này rồi.',
      };
    }
    logger.error(`redeemActivationCode DB error for user ${userId}`, err);
    return {
      ok: false,
      statusCode: isSqliteBusyError(err) ? 503 : 500,
      error: isSqliteBusyError(err)
        ? 'Hệ thống đang bận, vui lòng thử nhập lại mã sau vài giây.'
        : 'Không thể áp dụng mã lúc này. Vui lòng thử lại sau.',
    };
  }

  if (res.ok) invalidateSessionCache();
  return res;
}
