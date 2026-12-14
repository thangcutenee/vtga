import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import archiver from 'archiver';
import yauzl from 'yauzl';
import {
  AUTO_BACKUPS_DIR,
  DATA_DIR,
  DB_PATH,
  EXPORTS_DIR,
  PROJECT_ROOT,
  SAVED_ASSETS_DIR,
  SAVED_POSTERS_DIR,
  SESSION_CROPS_DIR,
  SKINS_DIR,
  THUMB_DIR,
  TRASH_SKINS_DIR,
} from '../config.js';
import { sanitizeTextInput } from '../http/upload-guard.js';
import { logger } from '../logger.js';
import { addMinutesLocalStr, nowLocalStr, strftimeLocal } from '../py/time.js';
import { toPlain, uuidHex } from './audit.js';
import { closeDb, getConn, hasOpenConn, prepareStmt, runTx, withDbConn } from './connection.js';
import { initDbSchema } from './schema.js';
import { getStorageSettings } from './server-settings.js';
import { invalidateSessionCache } from './session-cache.js';

export function sanitizeFilename(name) {
  let clean = String(name || 'Tai_Khoan')
    .trim()
    .replace(/[<>:"/\\|?*#%&+;\x00-\x1f]/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+|\.+$/g, '');
  clean = clean.replace(/\s+/g, '_');
  clean = clean.slice(0, 100) || 'Tai_Khoan';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) {
    clean = `Acc_${clean}`;
  }
  return clean;
}

function resolveDataUrlPath(relUrl) {
  const clean = String(relUrl || '').replace(/^\/+/, '').replaceAll('\\', '/');
  if (clean.startsWith('data/')) {
    return path.resolve(DATA_DIR, clean.slice('data/'.length));
  }
  return path.resolve(PROJECT_ROOT, clean);
}

function isInsideDir(filePath, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(filePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
  } catch {
    // Môi trường không hỗ trợ Atomics.wait — bỏ qua, không chặn luồng lưu ảnh.
  }
}

function isTransientWinFsError(err) {
  return !!err && ['UNKNOWN', 'EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE'].includes(String(err.code || '').toUpperCase());
}

function safeCopyFileSync(src, dst, { attempts = 4 } = {}) {
  if (path.resolve(src) === path.resolve(dst)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let copyErr;
    try {
      fs.copyFileSync(src, dst);
      return;
    } catch (err) {
      copyErr = err;
    }
    // Fallback: OneDrive/Google Drive/Defender có thể chặn CopyFileExW (UNKNOWN)
    // nhưng readFileSync + writeFileSync lại thành công.
    let fallbackErr;
    try {
      const buf = fs.readFileSync(src);
      fs.writeFileSync(dst, buf);
      return;
    } catch (err) {
      fallbackErr = err;
    }
    lastErr = fallbackErr || copyErr;
    if (attempt < attempts - 1 && (isTransientWinFsError(copyErr) || isTransientWinFsError(fallbackErr))) {
      sleepSyncMs(70 * (attempt + 1));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

function safeMoveOrCopyFileSync(src, dst, { removeSrc = false, attempts = 4 } = {}) {
  if (path.resolve(src) === path.resolve(dst)) return;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (removeSrc === true) {
    try {
      fs.renameSync(src, dst);
      return;
    } catch {
      // renameSync thất bại (khác ổ đĩa hoặc bị khóa) — chuyển sang copy + xóa mềm.
    }
    safeCopyFileSync(src, dst, { attempts });
    try {
      fs.rmSync(src, { force: true });
    } catch {
      // Defender có thể đang giữ file tạm trong exports/ — bỏ qua, GC sẽ dọn sau.
    }
    return;
  }
  safeCopyFileSync(src, dst, { attempts });
}

function ownerFolderName(ownerUserId = '', ownerEmail = '') {
  const raw = String(ownerEmail || ownerUserId || 'shared').trim().toLowerCase();
  const safe = raw.replace(/[^a-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '');
  return safe.slice(0, 48) || 'shared';
}

export function persistAssetUrl(relUrl, ownerFolder = '') {
  const cleanFolder = ownerFolder ? ownerFolderName(ownerFolder, ownerFolder) : '';
  if (!relUrl) return relUrl;

  if (relUrl.startsWith('/data/session_crops/')) {
    const src = resolveDataUrlPath(relUrl);
    if (!isInsideDir(src, SESSION_CROPS_DIR)) return '';
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) return relUrl;
    const targetDir = cleanFolder ? path.join(SAVED_ASSETS_DIR, cleanFolder) : SAVED_ASSETS_DIR;
    fs.mkdirSync(targetDir, { recursive: true });
    const base = path.basename(src);
    const dst = path.join(targetDir, base);
    if (!fs.existsSync(dst)) {
      safeCopyFileSync(src, dst);
    }
    return cleanFolder ? `/data/saved_assets/${cleanFolder}/${base}` : `/data/saved_assets/${base}`;
  }

  // Lazily move legacy flat /data/saved_assets/<file> into per-user subfolder when ownerFolder is known
  if (cleanFolder && relUrl.startsWith('/data/saved_assets/')) {
    const rest = relUrl.slice('/data/saved_assets/'.length).replace(/^\/+/, '');
    if (rest && !rest.includes('/')) {
      const src = resolveDataUrlPath(relUrl);
      if (isInsideDir(src, SAVED_ASSETS_DIR) && fs.existsSync(src) && fs.statSync(src).isFile()) {
        const targetDir = path.join(SAVED_ASSETS_DIR, cleanFolder);
        fs.mkdirSync(targetDir, { recursive: true });
        const base = path.basename(src);
        const dst = path.join(targetDir, base);
        if (!fs.existsSync(dst)) {
          safeCopyFileSync(src, dst);
        }
        return `/data/saved_assets/${cleanFolder}/${base}`;
      }
    }
  }

  return relUrl;
}

export function persistStateAssets(stateObj, ownerFolder = '') {
  const st = JSON.parse(JSON.stringify(stateObj || {}));
  const prof = st.profile || {};
  for (const k of ['full_screen_url', 'avatar_url', 'custom_avatar_url', 'scanned_avatar_url', 'rank_url', 'rank_full_url', 'rank_2col_url', 'rank_3col_url']) {
    if (prof[k]) prof[k] = persistAssetUrl(prof[k], ownerFolder);
  }
  for (const arrKey of ['skins', 'top_tinh', 'evo_wheels', 'ua_thich']) {
    for (const item of st[arrKey] || []) {
      if (item && item.image) item.image = persistAssetUrl(item.image, ownerFolder);
    }
  }
  return st;
}

export function canAccessAccount(accRow, curUser) {
  if (!accRow || !curUser) return false;
  if (curUser.role === 'admin') return true;
  return String(accRow.owner_user_id || '') === String(curUser.id || '');
}

const CAN_ACCESS_POSTER_SQL = `
  SELECT owner_user_id FROM accounts
  WHERE export_url = ?
     OR export_url IN (?, ?, ?, ?)
  LIMIT 1
`;

export function canAccessSavedPoster(relUnderData, curUser) {
  if (!curUser) return false;
  if (curUser.role === 'admin') return true;
  const normRel = '/data/' + String(relUnderData || '').replaceAll('\\', '/').replace(/^\/+/, '');
  const parsed = path.posix.parse(normRel);
  const stemPrefix = path.posix.join(parsed.dir, parsed.name);
  const uid = String(curUser.id || '');
  return withDbConn((conn) => {
    const row = prepareStmt(conn, CAN_ACCESS_POSTER_SQL).get(
      normRel,
      `${stemPrefix}.jpg`,
      `${stemPrefix}.jpeg`,
      `${stemPrefix}.png`,
      `${stemPrefix}.webp`
    );
    if (!row) return false;
    return String(row.owner_user_id || '') === uid;
  });
}

export function canAccessSavedAsset(relUnderData, curUser) {
  if (!curUser) return false;
  if (curUser.role === 'admin') return true;
  const norm = String(relUnderData || '').replaceAll('\\', '/').replace(/^\/+/, '');
  const sub = norm.startsWith('saved_assets/') ? norm.slice('saved_assets/'.length) : norm;
  const segs = sub.split('/').filter(Boolean);
  // Flat legacy assets or admin notification banners live directly under saved_assets/
  if (segs.length <= 1) return true;
  const myFolder = ownerFolderName(curUser.id, curUser.email);
  return segs[0] === myFolder;
}

const ACCOUNT_META_COLS =
  'id, account_name, skin_count, formula, width, height, export_url, owner_user_id, owner_email, paid_image_count, unit_price_vnd, paid_total_vnd, edit_count, edit_expires_at, created_at, updated_at';
const SELECT_ACCOUNT_META_SQL = `SELECT ${ACCOUNT_META_COLS} FROM accounts WHERE id = ?`;
const SELECT_ACCOUNT_FULL_SQL = `SELECT ${ACCOUNT_META_COLS}, state_json FROM accounts WHERE id = ?`;
const UPSERT_ACCOUNT_SQL = `
  INSERT INTO accounts
  (id, account_name, skin_count, formula, width, height, export_url, state_json, owner_user_id, owner_email, paid_image_count, unit_price_vnd, paid_total_vnd, edit_count, edit_expires_at, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    account_name = excluded.account_name,
    skin_count = excluded.skin_count,
    formula = excluded.formula,
    width = excluded.width,
    height = excluded.height,
    export_url = excluded.export_url,
    state_json = excluded.state_json,
    owner_user_id = excluded.owner_user_id,
    owner_email = excluded.owner_email,
    paid_image_count = excluded.paid_image_count,
    unit_price_vnd = excluded.unit_price_vnd,
    paid_total_vnd = excluded.paid_total_vnd,
    edit_count = excluded.edit_count,
    edit_expires_at = excluded.edit_expires_at,
    updated_at = excluded.updated_at
`;

export function saveOrUpdateAccount(
  accId,
  accountName,
  renderRes,
  stateObj,
  ownerUserId = '',
  ownerEmail = '',
  billingMeta = null
) {
  const now = new Date();
  const nowStr = strftimeLocal(now, '%Y-%m-%d %H:%M:%S');
  if (!accId) {
    accId = `acc_${uuidHex().slice(0, 10)}`;
  }
  const cleanAccName =
    sanitizeTextInput(accountName, { maxLen: 120 }) || `Acc_${strftimeLocal(now, '%d%m_%H%M')}`;

  return withDbConn((conn) =>
    runTx(conn, () => {
      const existing = prepareStmt(
        conn,
        'SELECT created_at, export_url, owner_user_id, owner_email, paid_image_count, unit_price_vnd, paid_total_vnd, edit_count, edit_expires_at FROM accounts WHERE id = ?'
      ).get(accId);
      const createdAt = existing ? existing.created_at : nowStr;
      const effOwnerId = (existing && existing.owner_user_id ? existing.owner_user_id : ownerUserId) || '';
      const effOwnerEmail = (existing && existing.owner_email ? existing.owner_email : ownerEmail) || '';

      const folderName = ownerFolderName(effOwnerId, effOwnerEmail);
      const ownerDir = path.join(SAVED_POSTERS_DIR, folderName);
      fs.mkdirSync(ownerDir, { recursive: true });

      const expSrc = resolveDataUrlPath(renderRes.export_url || '');
      const ext = path.extname(expSrc).toLowerCase() || '.jpg';
      const safeName = sanitizeFilename(cleanAccName);
      let permPosterName = `${safeName}_${accId.slice(-6)}${ext}`;
      let permPosterPath = path.join(ownerDir, permPosterName);

      let permExportUrl;
      if (isInsideDir(expSrc, DATA_DIR) && fs.existsSync(expSrc)) {
        try {
          safeMoveOrCopyFileSync(expSrc, permPosterPath, { removeSrc: isInsideDir(expSrc, EXPORTS_DIR) });
        } catch (err) {
          if (isTransientWinFsError(err) && fs.existsSync(permPosterPath)) {
            // File đích bị Windows/OneDrive/Defender khóa cứng — tạo tên mới không đụng file khóa.
            permPosterName = `${safeName}_${accId.slice(-6)}_${Date.now().toString(36)}${ext}`;
            permPosterPath = path.join(ownerDir, permPosterName);
            safeMoveOrCopyFileSync(expSrc, permPosterPath, { removeSrc: isInsideDir(expSrc, EXPORTS_DIR) });
          } else if (err && err.code === 'ENOSPC') {
            throw new Error('Ổ đĩa lưu trữ trên máy chủ đã hết dung lượng trống, không thể lưu ảnh ghép.');
          } else {
            logger.error('save_account_poster_copy_failed', { accId, src: expSrc, dst: permPosterPath, error: err && err.message });
            throw err;
          }
        }
        permExportUrl = `/data/saved_posters/${folderName}/${permPosterName}`;
      } else {
        permExportUrl = renderRes.export_url;
      }

      const persistedState = persistStateAssets(stateObj, folderName);
      const skinCnt = (persistedState.skins || []).filter((s) => s.selected !== false).length;

      const bm = billingMeta && typeof billingMeta === 'object' ? billingMeta : {};
      const billableCount = Math.max(0, Math.trunc(Number(bm.image_count ?? skinCnt)));
      const chargedNow = Math.max(0, Math.trunc(Number(bm.charged_vnd ?? 0)));
      const unitPriceNow = Math.max(0, Math.trunc(Number(bm.unit_price_vnd ?? 0)));
      const editWindowHours = Math.max(1, Math.trunc(Number(bm.edit_window_hours ?? 24)));

      let paidImageCount;
      let unitPriceVnd;
      let paidTotalVnd;
      let editCount;
      let editExpiresAt;

      if (existing) {
        paidImageCount = Math.max(
          Math.max(0, Number(existing.paid_image_count || 0)),
          billableCount
        );
        unitPriceVnd =
          Number(existing.unit_price_vnd || 0) > 0
            ? Math.trunc(Number(existing.unit_price_vnd))
            : unitPriceNow;
        paidTotalVnd = Math.max(0, Math.trunc(Number(existing.paid_total_vnd || 0))) + chargedNow;
        editCount =
          Math.max(0, Math.trunc(Number(existing.edit_count || 0))) +
          (bm.increment_edit ? 1 : 0);
        editExpiresAt =
          String(existing.edit_expires_at || '').trim() ||
          addMinutesLocalStr(now, editWindowHours * 60);
      } else {
        paidImageCount = billableCount;
        unitPriceVnd = unitPriceNow;
        paidTotalVnd = chargedNow;
        editCount = 0;
        editExpiresAt = addMinutesLocalStr(now, editWindowHours * 60);
      }

      if (existing && existing.export_url && existing.export_url !== permExportUrl) {
        const oldP = resolveDataUrlPath(existing.export_url);
        if (fs.existsSync(oldP) && isInsideDir(oldP, SAVED_POSTERS_DIR)) {
          fs.rmSync(oldP, { force: true });
        }
      }

      prepareStmt(conn, UPSERT_ACCOUNT_SQL).run(
        accId,
        cleanAccName,
        skinCnt,
        renderRes.formula || '',
        renderRes.width || 0,
        renderRes.height || 0,
        permExportUrl,
        JSON.stringify(persistedState),
        effOwnerId,
        effOwnerEmail,
        paidImageCount,
        unitPriceVnd,
        paidTotalVnd,
        editCount,
        editExpiresAt,
        createdAt,
        nowStr
      );

      const savedMeta = toPlain(prepareStmt(conn, SELECT_ACCOUNT_META_SQL).get(accId));
      savedMeta._persisted_state = persistedState;
      return savedMeta;
    })
  );
}

export function renameAccount(accId, newName) {
  const cleanName = String(newName || '').trim();
  if (!cleanName) {
    throw new Error('Tên tài khoản không được để trống');
  }
  const nowStr = nowLocalStr();
  return withDbConn((conn) =>
    runTx(conn, () => {
      const row = prepareStmt(conn, 'SELECT id, export_url FROM accounts WHERE id = ?').get(accId);
      if (!row) {
        const err = new Error('Không tìm thấy tài khoản');
        err.code = 'NOT_FOUND';
        throw err;
      }
      const oldUrl = row.export_url;
      let newUrl = oldUrl;
      if (oldUrl) {
        const oldPath = resolveDataUrlPath(oldUrl);
        if (isInsideDir(oldPath, DATA_DIR) && fs.existsSync(oldPath)) {
          const ext = path.extname(oldPath).toLowerCase() || '.jpg';
          const newFname = `${sanitizeFilename(cleanName)}_${accId.slice(-6)}${ext}`;
          const targetDir = isInsideDir(oldPath, SAVED_POSTERS_DIR) ? path.dirname(oldPath) : SAVED_POSTERS_DIR;
          fs.mkdirSync(targetDir, { recursive: true });
          const newPath = path.join(targetDir, newFname);
          if (path.resolve(oldPath) !== path.resolve(newPath)) {
            safeMoveOrCopyFileSync(oldPath, newPath, { removeSrc: isInsideDir(oldPath, SAVED_POSTERS_DIR) });
          }
          const relNew = path.relative(DATA_DIR, newPath).replaceAll('\\', '/');
          newUrl = `/data/${relNew}`;
        }
      }
      prepareStmt(
        conn,
        'UPDATE accounts SET account_name = ?, export_url = ?, updated_at = ? WHERE id = ?'
      ).run(cleanName, newUrl, nowStr, accId);
      return toPlain(prepareStmt(conn, SELECT_ACCOUNT_META_SQL).get(accId));
    })
  );
}

const LIST_ACCOUNTS_OWNER_SQL = `
  SELECT ${ACCOUNT_META_COLS}
  FROM accounts WHERE owner_user_id = ? ORDER BY updated_at DESC
`;

const LIST_ACCOUNTS_ALL_SQL = `
  SELECT ${ACCOUNT_META_COLS}
  FROM accounts ORDER BY updated_at DESC
`;

const LIST_ACCOUNTS_OWNER_EMAIL_SQL = `
  SELECT ${ACCOUNT_META_COLS}
  FROM accounts WHERE LOWER(TRIM(owner_email)) = LOWER(TRIM(?)) ORDER BY updated_at DESC
`;

export function listAccounts(ownerUserId = null) {
  return withDbConn((conn) => {
    if (ownerUserId !== null && ownerUserId !== undefined) {
      return prepareStmt(conn, LIST_ACCOUNTS_OWNER_SQL).all(ownerUserId).map(toPlain);
    }
    return prepareStmt(conn, LIST_ACCOUNTS_ALL_SQL).all().map(toPlain);
  });
}

export function findOwnerAccountsByQuery(rawQuery) {
  const q = String(rawQuery || '').trim();
  const qLower = q.toLowerCase();
  if (!qLower) return { accounts: [], matchedUser: null };
  return withDbConn((conn) => {
    const u = prepareStmt(
      conn,
      `SELECT id, email, COALESCE(recovery_email, '') AS recovery_email
       FROM users
       WHERE LOWER(TRIM(id)) = ?
          OR LOWER(TRIM(email)) = ?
          OR (recovery_email <> '' AND LOWER(TRIM(recovery_email)) = ?)
       LIMIT 1`
    ).get(qLower, qLower, qLower);
    if (u) {
      const rows = prepareStmt(
        conn,
        `SELECT ${ACCOUNT_META_COLS}
         FROM accounts
         WHERE owner_user_id = ? OR LOWER(TRIM(owner_email)) = LOWER(TRIM(?))
         ORDER BY updated_at DESC`
      ).all(u.id, u.email).map(toPlain);
      return {
        accounts: rows,
        matchedUser: {
          id: u.id,
          email: u.email,
          recovery_email: u.recovery_email || '',
        },
      };
    }
    const rows = prepareStmt(
      conn,
      `SELECT ${ACCOUNT_META_COLS}
       FROM accounts
       WHERE LOWER(TRIM(owner_user_id)) = ? OR LOWER(TRIM(owner_email)) = ?
       ORDER BY updated_at DESC`
    ).all(qLower, qLower).map(toPlain);
    return { accounts: rows, matchedUser: null };
  });
}

export function listAccountsByOwnerEmail(ownerEmail) {
  return findOwnerAccountsByQuery(ownerEmail).accounts;
}

export function migrateSavedAssetsByOwner() {
  if (!fs.existsSync(DB_PATH)) return { migrated_accounts: 0, copied_files: 0 };
  let migratedAccounts = 0;
  let copiedFiles = 0;
  try {
    withDbConn((conn) =>
      runTx(conn, () => {
        const rows = prepareStmt(
          conn,
          "SELECT id, owner_user_id, owner_email, state_json FROM accounts WHERE state_json LIKE '%/data/saved_assets/%'"
        ).all();
        const upd = prepareStmt(conn, 'UPDATE accounts SET state_json = ? WHERE id = ?');
        for (const r of rows) {
          let st;
          try {
            st = JSON.parse(r.state_json || '{}');
          } catch {
            continue;
          }
          const folder = ownerFolderName(r.owner_user_id || '', r.owner_email || '');
          let changed = false;
          const rewrite = (url) => {
            if (typeof url !== 'string' || !url.startsWith('/data/saved_assets/')) return url;
            const rest = url.slice('/data/saved_assets/'.length).replace(/^\/+/, '');
            if (!rest || rest.includes('/')) return url;
            const src = resolveDataUrlPath(url);
            if (!isInsideDir(src, SAVED_ASSETS_DIR) || !fs.existsSync(src) || !fs.statSync(src).isFile()) {
              return url;
            }
            const targetDir = path.join(SAVED_ASSETS_DIR, folder);
            fs.mkdirSync(targetDir, { recursive: true });
            const base = path.basename(src);
            const dst = path.join(targetDir, base);
            if (!fs.existsSync(dst)) {
              safeCopyFileSync(src, dst);
              copiedFiles++;
            }
            changed = true;
            return `/data/saved_assets/${folder}/${base}`;
          };
          const prof = st.profile || {};
          for (const k of ['full_screen_url', 'avatar_url', 'custom_avatar_url', 'scanned_avatar_url', 'rank_url', 'rank_full_url', 'rank_2col_url', 'rank_3col_url']) {
            if (prof[k]) prof[k] = rewrite(prof[k]);
          }
          for (const arrKey of ['skins', 'top_tinh', 'evo_wheels', 'ua_thich']) {
            for (const item of st[arrKey] || []) {
              if (item && item.image) item.image = rewrite(item.image);
            }
          }
          if (changed) {
            upd.run(JSON.stringify(st), r.id);
            migratedAccounts++;
          }
        }
      })
    );
  } catch (err) {
    logger.warn('migrateSavedAssetsByOwner failed', err);
  }
  return { migrated_accounts: migratedAccounts, copied_files: copiedFiles };
}

export function findAccountsOwnershipByIds(ids) {
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (cleanIds.length === 0) return [];
  return withDbConn((conn) => {
    const out = [];
    // Chunk IN-clauses safely below SQLite's max parameter limit (999)
    for (let i = 0; i < cleanIds.length; i += 200) {
      const chunk = cleanIds.slice(i, i + 200);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = conn
        .prepare(`SELECT id, owner_user_id FROM accounts WHERE id IN (${placeholders})`)
        .all(...chunk);
      for (const r of rows) out.push(toPlain(r));
    }
    return out;
  });
}

export function getAccount(accId, includeState = true) {
  if (!accId) return null;
  return withDbConn((conn) => {
    if (!includeState) {
      return toPlain(prepareStmt(conn, SELECT_ACCOUNT_META_SQL).get(accId));
    }
    const row = prepareStmt(conn, SELECT_ACCOUNT_FULL_SQL).get(accId);
    if (!row) return null;
    const d = toPlain(row);
    try {
      d.state = JSON.parse(d.state_json || '{}');
    } catch (err) {
      logger.warn(`Corrupt state_json for account ${accId}`, err);
      d.state = {};
    }
    delete d.state_json;
    return d;
  });
}

export function deleteAccount(accId) {
  if (!accId) return;
  withDbConn((conn) =>
    runTx(conn, () => {
      const row = prepareStmt(conn, 'SELECT export_url FROM accounts WHERE id = ?').get(accId);
      if (row && row.export_url) {
        const p = resolveDataUrlPath(row.export_url);
        if (fs.existsSync(p) && isInsideDir(p, SAVED_POSTERS_DIR)) {
          fs.rmSync(p, { force: true });
        }
      }
      prepareStmt(conn, 'DELETE FROM accounts WHERE id = ?').run(accId);
    })
  );
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

export async function runDailyAutoBackup(keepCountOverride = null) {
  const today = strftimeLocal(new Date(), '%Y-%m-%d');
  const target = path.join(AUTO_BACKUPS_DIR, `auto_backup_${today}.zip`);
  if (fs.existsSync(target) || !fs.existsSync(DB_PATH)) {
    return;
  }
  try {
    await createBackupZip(target, false);
    const keepCount =
      Number.isFinite(Number(keepCountOverride)) && Number(keepCountOverride) >= 1
        ? Math.trunc(Number(keepCountOverride))
        : Math.max(1, Number(getStorageSettings().auto_backup_keep_count || 5));
    const snaps = fs
      .readdirSync(AUTO_BACKUPS_DIR)
      .filter((f) => /^auto_backup_.*\.zip$/.test(f))
      .sort();
    while (snaps.length > keepCount) {
      const oldest = snaps.shift();
      fs.rmSync(path.join(AUTO_BACKUPS_DIR, oldest), { force: true });
    }
  } catch (err) {
    logger.warn('Background daily auto-backup failed', err);
  }
}

export async function createBackupZip(outZipPath, includeMedia = true) {
  fs.mkdirSync(path.dirname(outZipPath), { recursive: true });
  const alreadyCompressed = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.zip']);
  const dbSnap = outZipPath + '.db.snap';

  try {
    if (fs.existsSync(DB_PATH)) {
      if (hasOpenConn(DB_PATH)) {
        try {
          getConn(DB_PATH).exec('PRAGMA wal_checkpoint(PASSIVE);');
        } catch {
          // ignore
        }
      }
      const srcConn = new DatabaseSync(DB_PATH, { readOnly: true, timeout: 15000 });
      try {
        await sqliteBackup(srcConn, dbSnap);
      } finally {
        srcConn.close();
      }
    }

    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(outZipPath);
      const archive = archiver('zip', { zlib: { level: 6 } });

      output.on('close', resolve);
      output.on('error', reject);
      archive.on('error', reject);
      archive.pipe(output);

      const addFile = (src, arcname) => {
        const ext = path.extname(src).toLowerCase();
        archive.file(src, { name: arcname, store: alreadyCompressed.has(ext) });
      };

      if (fs.existsSync(dbSnap)) {
        addFile(dbSnap, 'data/studio.db');
      } else if (fs.existsSync(DB_PATH)) {
        addFile(DB_PATH, 'data/studio.db');
      }

      for (const coreFile of [
        'catalog.json',
        'skin_signatures.json',
        'skin_order_rules.json',
        'ignored_skins.json',
      ]) {
        const fp = path.join(DATA_DIR, coreFile);
        if (fs.existsSync(fp)) {
          addFile(fp, `data/${coreFile}`);
        }
      }

      if (includeMedia) {
        for (const rootFile of [
          'server.js',
          'package.json',
          'package-lock.json',
          '.env.example',
          'README.md',
        ]) {
          const rf = path.join(PROJECT_ROOT, rootFile);
          if (fs.existsSync(rf) && fs.statSync(rf).isFile()) {
            addFile(rf, rootFile);
          }
        }
        for (const sub of ['src', 'public', 'windows']) {
          const sdir = path.join(PROJECT_ROOT, sub);
          for (const p of walkFiles(sdir)) {
            addFile(p, path.relative(PROJECT_ROOT, p).replaceAll('\\', '/'));
          }
        }
      }

      const folders = includeMedia
        ? [
            'saved_posters',
            'saved_assets',
            'ignored_thumbs',
            'skins',
            'effects',
            'evo',
            'top_badges',
            'items',
            'templates',
            'vip',
            'accessories',
          ]
        : ['saved_posters', 'saved_assets', 'ignored_thumbs'];

      for (const folderName of folders) {
        const fdir = path.join(DATA_DIR, folderName);
        for (const p of walkFiles(fdir)) {
          const relUnderData = path.relative(DATA_DIR, p).replaceAll('\\', '/');
          addFile(p, `data/${relUnderData}`);
        }
      }

      archive.finalize();
    });
  } finally {
    fs.rmSync(dbSnap, { force: true });
  }

  return outZipPath;
}

const MAX_RESTORE_ZIP_ENTRIES = 50_000;
const MAX_RESTORE_ZIP_UNCOMPRESSED_BYTES = 1.5 * 1024 * 1024 * 1024; // 1.5 GB

function preValidateZipEntries(buf, absDataDir) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      let settled = false;
      let entryCount = 0;
      let totalUncompressed = 0;
      const fail = (e) => {
        if (settled) return;
        settled = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        reject(e);
      };

      zipfile.on('error', fail);
      zipfile.on('end', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      zipfile.on('entry', (entry) => {
        entryCount++;
        totalUncompressed += Number(entry.uncompressedSize || 0);
        if (entryCount > MAX_RESTORE_ZIP_ENTRIES) {
          const e = new Error('Backup ZIP exceeds maximum file count limit');
          e.status = 400;
          fail(e);
          return;
        }
        if (totalUncompressed > MAX_RESTORE_ZIP_UNCOMPRESSED_BYTES) {
          const e = new Error('Backup ZIP exceeds maximum uncompressed size limit');
          e.status = 400;
          fail(e);
          return;
        }
        const rawName = String(entry.fileName || '');
        const member = rawName.replaceAll('\\', '/');
        if (
          member.includes('\0') ||
          member.startsWith('/') ||
          /^[a-zA-Z]:/.test(member) ||
          member.split('/').includes('..')
        ) {
          fail(new Error(`invalid relative path: ${rawName}`));
          return;
        }
        if (member.startsWith('data/')) {
          const relUnderData = member.slice('data/'.length);
          const dest = path.resolve(absDataDir, relUnderData);
          const relCheck = path.relative(absDataDir, dest);
          if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            fail(new Error(`invalid relative path: ${rawName}`));
            return;
          }
        }
        zipfile.readEntry();
      });

      zipfile.readEntry();
    });
  });
}

export async function restoreBackupZip(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  const absDataDir = path.resolve(DATA_DIR);

  // Pass 1: Pre-validate every ZIP entry path before closing or touching live DB!
  await preValidateZipEntries(buf, absDataDir);

  // Pass 2: Close persistent WAL connection, remove stale -wal/-shm sidecars, extract, and re-init DB
  closeDb();
  fs.rmSync(`${DB_PATH}-wal`, { force: true });
  fs.rmSync(`${DB_PATH}-shm`, { force: true });

  try {
    const result = await new Promise((resolve, reject) => {
      yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zipfile) => {
        if (err) return reject(err);
        let restoredFiles = 0;
        let settled = false;
        const fail = (e) => {
          if (settled) return;
          settled = true;
          try {
            zipfile.close();
          } catch {
            // ignore close error
          }
          reject(e);
        };

        zipfile.on('error', fail);
        zipfile.on('end', () => {
          if (!settled) {
            settled = true;
            resolve({ restored_files: restoredFiles });
          }
        });

        zipfile.on('entry', (entry) => {
          const member = String(entry.fileName || '').replaceAll('\\', '/');
          if (!member.startsWith('data/') || member.includes('..')) {
            zipfile.readEntry();
            return;
          }
          const relUnderData = member.slice('data/'.length);
          const dest = path.resolve(absDataDir, relUnderData);
          const relCheck = path.relative(absDataDir, dest);
          if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            zipfile.readEntry();
            return;
          }

          if (member.endsWith('/')) {
            fs.mkdirSync(dest, { recursive: true });
            zipfile.readEntry();
            return;
          }

          zipfile.openReadStream(entry, (streamErr, readStream) => {
            if (streamErr) {
              fail(streamErr);
              return;
            }
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const writeStream = fs.createWriteStream(dest);
            readStream.on('error', (rErr) => {
              writeStream.destroy();
              fail(rErr);
            });
            writeStream.on('error', (wErr) => {
              readStream.destroy();
              fail(wErr);
            });
            writeStream.on('finish', () => {
              restoredFiles++;
              zipfile.readEntry();
            });
            readStream.pipe(writeStream);
          });
        });

        zipfile.readEntry();
      });
    });

    return result;
  } finally {
    invalidateSessionCache();
    initDbSchema();
  }
}

function measureDirStats(dirPath) {
  let bytes = 0;
  let files = 0;
  if (!dirPath || !fs.existsSync(dirPath)) return { bytes: 0, mb: 0, files: 0 };
  for (const fp of walkFiles(dirPath)) {
    try {
      bytes += fs.statSync(fp).size;
      files++;
    } catch {
      // ignore
    }
  }
  return {
    bytes,
    mb: Math.round((bytes / (1024 * 1024)) * 100) / 100,
    files,
  };
}

function measureDbStats() {
  let bytes = 0;
  let files = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${DB_PATH}${suffix}`;
    try {
      if (fs.existsSync(p)) {
        bytes += fs.statSync(p).size;
        files++;
      }
    } catch {
      // ignore
    }
  }
  return {
    bytes,
    mb: Math.round((bytes / (1024 * 1024)) * 100) / 100,
    files,
  };
}

export function getServerStorageBreakdown() {
  const savedPosters = measureDirStats(SAVED_POSTERS_DIR);
  const savedAssets = measureDirStats(SAVED_ASSETS_DIR);
  const sessionCrops = measureDirStats(SESSION_CROPS_DIR);
  const exportsTmp = measureDirStats(EXPORTS_DIR);
  const thumbCache = measureDirStats(THUMB_DIR);
  const trashSkins = measureDirStats(TRASH_SKINS_DIR);
  const autoBackups = measureDirStats(AUTO_BACKUPS_DIR);
  const catalogSkins = measureDirStats(SKINS_DIR);
  const studioDb = measureDbStats();

  const totalBytes =
    savedPosters.bytes +
    savedAssets.bytes +
    sessionCrops.bytes +
    exportsTmp.bytes +
    thumbCache.bytes +
    trashSkins.bytes +
    autoBackups.bytes +
    catalogSkins.bytes +
    studioDb.bytes;

  let accountCount = 0;
  let adminAccountCount = 0;
  if (fs.existsSync(DB_PATH)) {
    try {
      withDbConn((conn) => {
        accountCount = Number(prepareStmt(conn, 'SELECT COUNT(*) AS cnt FROM accounts').get()?.cnt || 0);
        adminAccountCount = Number(
          prepareStmt(
            conn,
            "SELECT COUNT(*) AS cnt FROM accounts a JOIN users u ON u.id = a.owner_user_id WHERE u.role = 'admin'"
          ).get()?.cnt || 0
        );
      });
    } catch {
      // ignore
    }
  }

  return {
    saved_posters: savedPosters,
    saved_assets: savedAssets,
    session_crops: sessionCrops,
    exports: exportsTmp,
    thumb_cache: thumbCache,
    trash_skins: trashSkins,
    auto_backups: autoBackups,
    catalog_skins: catalogSkins,
    studio_db: studioDb,
    total_bytes: totalBytes,
    total_mb: Math.round((totalBytes / (1024 * 1024)) * 100) / 100,
    account_count: accountCount,
    admin_account_count: adminAccountCount,
  };
}

/**
 * Deletes expired saved poster orders + poster files older than retentionHours.
 * Strictly preserves wallet_transactions (billing history), users (balances/credits),
 * and optionally skips Admin-owned posters when skipAdmin is true.
 */
export function purgeExpiredPosters({ retentionHours = 0, skipAdmin = true } = {}) {
  const hours = Number(retentionHours || 0);
  if (!Number.isFinite(hours) || hours <= 0 || !fs.existsSync(DB_PATH)) {
    return { purged_posters: 0, freed_bytes: 0 };
  }

  const cutoffStr = addMinutesLocalStr(new Date(), -Math.round(hours * 60));
  let purgedPosters = 0;
  let freedBytes = 0;

  withDbConn((conn) =>
    runTx(conn, () => {
      const sql = skipAdmin
        ? `SELECT a.id, a.export_url
           FROM accounts a
           LEFT JOIN users u ON u.id = a.owner_user_id
           WHERE a.updated_at < ?
             AND COALESCE(u.role, 'user') <> 'admin'`
        : `SELECT a.id, a.export_url
           FROM accounts a
           WHERE a.updated_at < ?`;
      const expiredRows = prepareStmt(conn, sql).all(cutoffStr);
      if (expiredRows.length === 0) return;

      const delStmt = prepareStmt(conn, 'DELETE FROM accounts WHERE id = ?');
      for (const row of expiredRows) {
        if (row.export_url) {
          const fp = resolveDataUrlPath(row.export_url);
          if (isInsideDir(fp, SAVED_POSTERS_DIR) && fs.existsSync(fp)) {
            try {
              freedBytes += fs.statSync(fp).size;
              fs.rmSync(fp, { force: true });
            } catch {
              // ignore
            }
          }
        }
        delStmt.run(row.id);
        purgedPosters++;
      }
    })
  );

  return { purged_posters: purgedPosters, freed_bytes: freedBytes };
}

function collectReferencedUrlsFromObject(node, refSessionCrops, refAssets, depth = 0) {
  if (!node || depth > 8) return;
  if (typeof node === 'string') {
    const clean = node.trim().replace(/^\/+/, '').replaceAll('\\', '/');
    if (clean.startsWith('data/session_crops/')) {
      refSessionCrops.add(path.posix.basename(clean));
    } else if (clean.startsWith('data/saved_assets/')) {
      refAssets.add(clean);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectReferencedUrlsFromObject(item, refSessionCrops, refAssets, depth + 1);
    }
    return;
  }
  if (typeof node === 'object') {
    for (const val of Object.values(node)) {
      collectReferencedUrlsFromObject(val, refSessionCrops, refAssets, depth + 1);
    }
  }
}

export function cleanupServerStorage(
  catalogSkins = null,
  maxSessionAgeSec = 1800,
  {
    vacuum = true,
    thumbCacheMaxAgeDays = 7,
    trashSkinRetentionDays = 7,
    auditLogRetentionDays = 90,
    autoBackupKeepCount = null,
    purgeExpired = false,
    posterRetentionHours = 0,
    skipAdminPosters = true,
  } = {}
) {
  let freedBytes = 0;
  let removedFiles = 0;
  let purgedPosters = 0;
  let purgedDbRows = 0;
  let prunedBackups = 0;
  const nowSec = Date.now() / 1000;

  if (purgeExpired && posterRetentionHours > 0) {
    const pRes = purgeExpiredPosters({
      retentionHours: posterRetentionHours,
      skipAdmin: skipAdminPosters,
    });
    purgedPosters = pRes.purged_posters;
    freedBytes += pRes.freed_bytes;
    removedFiles += pRes.purged_posters;
  }

  const delFile = (p) => {
    try {
      const sz = fs.statSync(p).size;
      fs.rmSync(p, { force: true });
      freedBytes += sz;
      removedFiles++;
      return true;
    } catch {
      return false;
    }
  };

  // 1. Collect referenced posters, assets & active queued session_crops from studio.db FIRST
  const refPosters = new Set();
  const refAssets = new Set();
  const protectedSessionCrops = new Set();

  if (fs.existsSync(DB_PATH)) {
    withDbConn((conn) => {
      const rows = prepareStmt(conn, 'SELECT export_url, state_json FROM accounts').all();
      for (const r of rows) {
        const exp = String(r.export_url || '').replace(/^\/+/, '').replaceAll('\\', '/');
        if (exp.startsWith('data/saved_posters/')) {
          refPosters.add(exp);
        }
        let st;
        try {
          st = JSON.parse(r.state_json);
        } catch {
          continue;
        }
        const prof = st.profile || {};
        for (const k of ['full_screen_url', 'avatar_url', 'custom_avatar_url', 'scanned_avatar_url', 'rank_url', 'rank_full_url', 'rank_2col_url', 'rank_3col_url']) {
          const u = String(prof[k] || '').replace(/^\/+/, '').replaceAll('\\', '/');
          if (u.startsWith('data/saved_assets/')) refAssets.add(u);
        }
        for (const lstK of ['skins', 'top_tinh', 'evo_wheels', 'ua_thich']) {
          for (const item of st[lstK] || []) {
            const u = String(item?.image || '').replace(/^\/+/, '').replaceAll('\\', '/');
            if (u.startsWith('data/saved_assets/')) refAssets.add(u);
          }
        }
      }
      try {
        for (const nr of prepareStmt(conn, 'SELECT image_url FROM admin_notifications').all()) {
          const u = String(nr.image_url || '').replace(/^\/+/, '').replaceAll('\\', '/');
          if (u.startsWith('data/saved_assets/')) refAssets.add(u);
        }
      } catch {
        // ignore
      }
      // Protect any session_crops or saved_assets still referenced by active queued/processing render_jobs
      try {
        const activeJobs = prepareStmt(
          conn,
          "SELECT payload_json FROM render_jobs WHERE status IN ('queued', 'processing') AND payload_json <> ''"
        ).all();
        for (const j of activeJobs) {
          try {
            collectReferencedUrlsFromObject(JSON.parse(j.payload_json), protectedSessionCrops, refAssets);
          } catch {
            // ignore
          }
        }
      } catch {
        // render_jobs may not exist in legacy test DBs
      }
    });
  }

  // 2. Temp exports (> 120s)
  if (fs.existsSync(EXPORTS_DIR)) {
    for (const name of fs.readdirSync(EXPORTS_DIR)) {
      const p = path.join(EXPORTS_DIR, name);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && nowSec - st.mtimeMs / 1000 >= 120) delFile(p);
      } catch {
        // ignore
      }
    }
  }

  // 3. Stale session_crops (skipping files referenced by active render_jobs!)
  if (fs.existsSync(SESSION_CROPS_DIR)) {
    for (const name of fs.readdirSync(SESSION_CROPS_DIR)) {
      if (protectedSessionCrops.has(name)) continue;
      const p = path.join(SESSION_CROPS_DIR, name);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && nowSec - st.mtimeMs / 1000 >= maxSessionAgeSec) delFile(p);
      } catch {
        // ignore
      }
    }
  }

  // 4. Orphaned saved_posters & saved_assets (supports per-user subfolders + removes empty dirs)
  const pruneEmptySubdirs = (rootDir) => {
    if (!fs.existsSync(rootDir)) return;
    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(rootDir, entry.name);
      try {
        if (fs.readdirSync(sub).length === 0) fs.rmdirSync(sub);
      } catch {
        // ignore
      }
    }
  };

  if (fs.existsSync(SAVED_POSTERS_DIR)) {
    for (const p of walkFiles(SAVED_POSTERS_DIR)) {
      const relP = 'data/' + path.relative(DATA_DIR, p).replaceAll('\\', '/');
      if (!refPosters.has(relP)) delFile(p);
    }
    pruneEmptySubdirs(SAVED_POSTERS_DIR);
  }

  if (fs.existsSync(SAVED_ASSETS_DIR)) {
    for (const p of walkFiles(SAVED_ASSETS_DIR)) {
      const relP = 'data/' + path.relative(DATA_DIR, p).replaceAll('\\', '/');
      if (!refAssets.has(relP)) delFile(p);
    }
    pruneEmptySubdirs(SAVED_ASSETS_DIR);
  }

  // 5. Orphaned skins in data/skins/ not referenced by catalog.json
  if (Array.isArray(catalogSkins) && fs.existsSync(SKINS_DIR)) {
    const refSkins = new Set(
      catalogSkins
        .filter((s) => s && s.image)
        .map((s) => path.posix.basename(String(s.image).replace(/^\/+/, '')))
    );
    for (const name of fs.readdirSync(SKINS_DIR)) {
      const p = path.join(SKINS_DIR, name);
      try {
        if (fs.statSync(p).isFile() && !refSkins.has(name)) delFile(p);
      } catch {
        // ignore
      }
    }
  }

  // 6. Stale thumbnail cache (.thumb_cache/)
  const thumbMaxSec = Math.max(1, Number(thumbCacheMaxAgeDays || 7)) * 86400;
  if (fs.existsSync(THUMB_DIR)) {
    for (const p of walkFiles(THUMB_DIR)) {
      try {
        const st = fs.statSync(p);
        if (st.isFile() && nowSec - st.mtimeMs / 1000 >= thumbMaxSec) delFile(p);
      } catch {
        // ignore
      }
    }
  }

  // 7. Old trash skins (_trash_skins/)
  const trashMaxSec = Math.max(1, Number(trashSkinRetentionDays || 7)) * 86400;
  if (fs.existsSync(TRASH_SKINS_DIR)) {
    for (const p of walkFiles(TRASH_SKINS_DIR)) {
      try {
        const st = fs.statSync(p);
        if (st.isFile() && nowSec - st.mtimeMs / 1000 >= trashMaxSec) delFile(p);
      } catch {
        // ignore
      }
    }
  }

  // 8. Prune excess auto_backups snapshots when keepCount is specified
  if (autoBackupKeepCount !== null && autoBackupKeepCount !== undefined && fs.existsSync(AUTO_BACKUPS_DIR)) {
    const keepN = Math.max(1, Math.trunc(Number(autoBackupKeepCount) || 5));
    const snaps = fs
      .readdirSync(AUTO_BACKUPS_DIR)
      .filter((f) => /^auto_backup_.*\.zip$/.test(f))
      .sort();
    while (snaps.length > keepN) {
      const oldest = snaps.shift();
      if (delFile(path.join(AUTO_BACKUPS_DIR, oldest))) {
        prunedBackups++;
      }
    }
  }

  // 9. Clean expired DB rows (sessions, password_resets, old finished render_jobs, old audit_logs)
  if (fs.existsSync(DB_PATH)) {
    const nowStr = nowLocalStr();
    const jobCutoffIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const auditDays = Math.max(0, Math.trunc(Number(auditLogRetentionDays ?? 90)));
    const auditCutoffStr = auditDays > 0 ? addMinutesLocalStr(new Date(), -auditDays * 1440) : '';

    try {
      withDbConn((conn) =>
        runTx(conn, () => {
          try {
            purgedDbRows += Number(
              prepareStmt(conn, 'DELETE FROM sessions WHERE expires_at < ?').run(nowStr).changes || 0
            );
          } catch {
            // ignore
          }
          try {
            purgedDbRows += Number(
              prepareStmt(conn, 'DELETE FROM password_resets WHERE expires_at < ?').run(nowStr).changes || 0
            );
          } catch {
            // ignore
          }
          try {
            purgedDbRows += Number(
              prepareStmt(
                conn,
                "DELETE FROM render_jobs WHERE status IN ('done', 'failed', 'cancelled') AND finished_at <> '' AND finished_at < ?"
              ).run(jobCutoffIso).changes || 0
            );
          } catch {
            // ignore
          }
          if (auditCutoffStr) {
            try {
              purgedDbRows += Number(
                prepareStmt(conn, 'DELETE FROM audit_logs WHERE created_at < ?').run(auditCutoffStr).changes || 0
              );
            } catch {
              // ignore
            }
          }
        })
      );
    } catch {
      // ignore
    }
  }

  // 10. Legacy history.json & optional DB vacuum
  const legacyHist = path.join(DATA_DIR, 'history.json');
  if (fs.existsSync(legacyHist)) {
    try {
      if (fs.statSync(legacyHist).isFile()) delFile(legacyHist);
    } catch {
      // ignore
    }
  }

  if (vacuum && fs.existsSync(DB_PATH)) {
    try {
      withDbConn((conn) => {
        conn.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        conn.exec('VACUUM;');
      });
    } catch {
      // ignore
    }
  }

  return {
    removed_files: removedFiles,
    freed_bytes: freedBytes,
    freed_mb: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
    purged_posters: purgedPosters,
    purged_db_rows: purgedDbRows,
    pruned_backups: prunedBackups,
  };
}
