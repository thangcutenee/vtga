import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import express from 'express';
import { DATA_DIR, PROJECT_ROOT } from '../../config.js';
import {
  canAccessAccount,
  cleanupServerStorage,
  deleteAccount,
  findAccountsOwnershipByIds,
  findOwnerAccountsByQuery,
  getAccount,
  listAccounts,
  listAccountsByOwnerEmail,
  renameAccount,
  sanitizeFilename,
} from '../../db/database.js';
import { logger } from '../../logger.js';
import { strftimeLocal } from '../../py/time.js';
import { getJsonBody, requireAuth } from '../policy.js';
import { sanitizeTextInput } from '../upload-guard.js';
import { convertImageBytes, getQueryParam, isWithinDir, sendJson } from '../utils.js';

export function registerAccountRoutes(app, { getCatalogSkins = () => null } = {}) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/accounts', (req, res) => {
    const curU = requireAuth(req, res);
    if (!curU) return;
    const reqOwnerQuery =
      curU.role === 'admin' ? getQueryParam(req, 'owner_email', '').trim() : '';
    if (reqOwnerQuery) {
      const found = findOwnerAccountsByQuery(reqOwnerQuery);
      const accs = found.accounts;
      const u = found.matchedUser;
      const ownerLabel = u ? (u.email + ' (' + u.id + ')') : reqOwnerQuery;
      sendJson(res, {
        ok: true,
        accounts: accs,
        filter_owner_email: reqOwnerQuery.toLowerCase(),
        filter_owner_label: ownerLabel,
        filter_owner_matched: Boolean(u || accs.length > 0),
        total_count: accs.length,
      });
    } else {
      const accs = listAccounts(curU.id);
      sendJson(res, {
        ok: true,
        accounts: accs,
        filter_owner_email: '',
        filter_owner_label: '',
        filter_owner_matched: false,
        total_count: accs.length,
      });
    }
  });

  router.get('/api/accounts/get', (req, res) => {
    const curU = requireAuth(req, res);
    if (!curU) return;
    const accId = getQueryParam(req, 'id', '').trim();
    const acc = getAccount(accId, true);
    if (!acc) {
      sendJson(res, { ok: false, error: 'Không tìm thấy tài khoản' }, 404);
    } else if (!canAccessAccount(acc, curU)) {
      sendJson(res, { ok: false, error: 'Bạn không có quyền truy cập ảnh ghép này' }, 403);
    } else {
      sendJson(res, { ok: true, account: acc });
    }
  });

  router.get('/api/accounts/download-batch', async (req, res) => {
    const curU = requireAuth(req, res);
    if (!curU) return;
    const rawIds = getQueryParam(req, 'ids', '').trim();
    const reqFmt = getQueryParam(req, 'fmt', '').toLowerCase().trim();
    const reqOwnerEmail =
      curU.role === 'admin' ? getQueryParam(req, 'owner_email', '').trim().toLowerCase() : '';
    const idSet = new Set(rawIds.split(',').map((x) => x.trim()).filter(Boolean));
    const allAccs =
      curU.role === 'admin'
        ? idSet.size > 0
          ? listAccounts(null)
          : reqOwnerEmail
            ? findOwnerAccountsByQuery(reqOwnerEmail).accounts
            : listAccounts(curU.id)
        : listAccounts(curU.id);
    const ownedIds = new Set(allAccs.map((a) => a.id));

    // Batch ownership check in 1 SQL query instead of N+1 per requested ID
    if (idSet.size > 0 && curU.role !== 'admin') {
      const missingIds = [...idSet].filter((reqAid) => !ownedIds.has(reqAid));
      if (missingIds.length > 0) {
        const otherAccs = findAccountsOwnershipByIds(missingIds);
        if (otherAccs.some((acc) => !canAccessAccount(acc, curU))) {
          sendJson(res, { ok: false, error: 'Bạn không có quyền tải ảnh ghép của tài khoản khác' }, 403);
          return;
        }
      }
    }

    const chosen = allAccs.filter((a) => idSet.size === 0 || idSet.has(a.id));
    const stamp = strftimeLocal(new Date(), '%Y%m%d_%H%M');
    const zname = `Anh_Da_Ghep_${stamp}.zip`;
    const safeDl = encodeURIComponent(zname);

    // Stream ZIP directly to response without writing predictable files to /data/exports (I-8)
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${safeDl}`);
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');

    const archive = archiver('zip', { zlib: { level: 6 } });
    const donePromise = new Promise((resolve, reject) => {
      res.on('close', resolve);
      res.on('finish', resolve);
      archive.on('error', reject);
      archive.on('end', resolve);
    });
    archive.pipe(res);

    const usedNames = new Set();
    for (const a of chosen) {
      const rel = String(a.export_url || '').replace(/^\/+/, '').replaceAll('\\', '/');
      if (!rel) continue;
      const fp = rel.startsWith('data/')
        ? path.resolve(DATA_DIR, rel.slice('data/'.length))
        : path.resolve(PROJECT_ROOT, rel);
      if (!isWithinDir(fp, DATA_DIR) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue;
      const base = sanitizeFilename(a.account_name || a.id);
      const curExt = path.extname(fp).toLowerCase();
      const outExt = ['png', 'jpg', 'webp'].includes(reqFmt) ? `.${reqFmt}` : curExt;
      let arc = `${base}${outExt}`;
      if (usedNames.has(arc)) {
        arc = `${base}_${a.id.slice(-4)}${outExt}`;
      }
      usedNames.add(arc);
      if (['png', 'jpg', 'webp'].includes(reqFmt) && outExt !== curExt) {
        const converted = await convertImageBytes(fp, reqFmt);
        archive.append(converted, { name: arc });
      } else {
        archive.file(fp, { name: arc });
      }
    }

    try {
      await archive.finalize();
      await donePromise;
    } catch (err) {
      logger.warn('ZIP batch stream ended with error', err);
      if (!res.headersSent) {
        sendJson(res, { ok: false, error: 'Không thể tạo tệp nén tải về' }, 500);
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  router.post('/api/accounts/rename', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const targetAcc = getAccount(payload.id, false);
    if (!targetAcc) {
      sendJson(res, { ok: false, error: 'Không tìm thấy tài khoản' }, 404);
      return;
    }
    if (!canAccessAccount(targetAcc, curUser)) {
      sendJson(res, { ok: false, error: 'Không có quyền đổi tên ảnh ghép này' }, 403);
      return;
    }
    const cleanName = sanitizeTextInput(payload.account_name || '', { maxLen: 120 });
    if (!cleanName || cleanName.length > 120) {
      sendJson(res, { ok: false, error: 'Tên tài khoản không hợp lệ (1–120 ký tự)' }, 400);
      return;
    }
    try {
      const updated = renameAccount(payload.id, cleanName);
      sendJson(res, { ok: true, account: updated });
    } catch (err) {
      if (err?.code === 'NOT_FOUND') {
        sendJson(res, { ok: false, error: 'Không tìm thấy tài khoản' }, 404);
        return;
      }
      throw err;
    }
  });

  router.post('/api/accounts/delete', (req, res) => {
    const curUser = requireAuth(req, res);
    if (!curUser) return;
    const payload = getJsonBody(req);
    const targetAcc = getAccount(payload.id, false);
    if (!targetAcc) {
      sendJson(res, { ok: true });
      return;
    }
    if (!canAccessAccount(targetAcc, curUser)) {
      sendJson(res, { ok: false, error: 'Không có quyền xoá ảnh ghép này' }, 403);
      return;
    }
    deleteAccount(payload.id);
    cleanupServerStorage(getCatalogSkins(), 3600, { vacuum: false });
    sendJson(res, { ok: true });
  });

  app.use(router);
}
