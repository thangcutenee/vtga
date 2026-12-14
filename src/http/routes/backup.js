import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createBackupZip, initDb, restoreBackupZip, writeAuditLog } from '../../db/database.js';
import { strftimeLocal } from '../../py/time.js';
import { requireAdmin } from '../policy.js';
import { ensureRecentAdminReauthAsync } from '../reauth.js';
import { getClientIp } from '../security.js';
import { getQueryParam, sendJson, serveFile } from '../utils.js';

export function registerBackupRoutes(app, { onAfterRestore = null } = {}) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/backup/download', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    const full = getQueryParam(req, 'full', '0') === '1';
    const stamp = strftimeLocal(new Date(), '%Y%m%d_%H%M');
    const bname = full
      ? `AoV_Full_Portable_Backup_${stamp}.zip`
      : `AoV_Database_Rules_Backup_${stamp}.zip`;
    // Write to an unserved OS temp directory with a 128-bit random name (never inside /data/exports) (I-8)
    const tmpZip = path.join(os.tmpdir(), `aov_backup_${crypto.randomBytes(16).toString('hex')}.zip`);
    try {
      await createBackupZip(tmpZip, full);
      writeAuditLog({
        actorId: curUser.id,
        actorEmail: curUser.email,
        action: 'admin_backup_download',
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || '',
        detail: { full },
      });
      await serveFile(res, tmpZip, { noCache: true, downloadName: bname });
    } finally {
      fs.rmSync(tmpZip, { force: true });
    }
  });

  router.post('/api/backup/restore', async (req, res) => {
    const curUser = requireAdmin(req, res);
    if (!curUser) return;
    if (!(await ensureRecentAdminReauthAsync(req, res, curUser, null))) return;

    const rawZip = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const result = await restoreBackupZip(rawZip);
    if (typeof onAfterRestore === 'function') {
      await onAfterRestore();
    }
    initDb({ runAutoBackup: false });
    writeAuditLog({
      actorId: curUser.id,
      actorEmail: curUser.email,
      action: 'admin_backup_restore',
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || '',
      detail: { restored_files: result?.restored_files || 0 },
    });
    sendJson(res, { ok: true, ...result });
  });

  app.use(router);
}
