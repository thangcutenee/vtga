import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import { RULES_PATH } from '../../config.js';
import { learnCustomUserOrder } from '../../processor/matcher.js';
import { getJsonBody, requireAdmin } from '../policy.js';
import { sendJson, serveFile } from '../utils.js';
import { writeJsonAtomic } from '../../py/index.js';

function sanitizeSkinClusters(rawList, skinsById) {
  const list = Array.isArray(rawList) ? rawList : [];
  const clusters = [];
  for (const item of list) {
    if (clusters.length >= 200) break;
    if (!item || typeof item !== 'object') continue;
    const skin_ids = [];
    const seen = new Set();
    const rawSkinIds = Array.isArray(item.skin_ids) ? item.skin_ids : [];
    for (const sid of rawSkinIds) {
      if (skin_ids.length >= 200) break;
      const id = String(sid ?? '').trim();
      if (!id || seen.has(id)) continue;
      if (skinsById && skinsById.size > 0 && !skinsById.has(id)) continue;
      seen.add(id);
      skin_ids.push(id);
    }
    if (skin_ids.length < 2) continue;
    clusters.push({
      id: String(item.id || '').trim() || 'cl_' + crypto.randomUUID().replaceAll('-', '').slice(0, 10),
      name: String(item.name || '').trim().slice(0, 120) || 'Cụm không tên',
      enabled: item.enabled !== false,
      skin_ids,
    });
  }
  return clusters;
}

export function registerRulesRoutes(app, { matcher, onLibraryMutated = null }) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.get('/api/rules/export', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    if (fs.existsSync(RULES_PATH)) {
      await serveFile(res, RULES_PATH, { noCache: true, downloadName: 'skin_order_rules.json' });
      return;
    }
    sendJson(res, { ok: false, error: 'Not found' }, 404);
  });

  router.post('/api/rules/learn-order', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const info = learnCustomUserOrder(matcher, payload.skin_ids || []);
    if (typeof onLibraryMutated === 'function') onLibraryMutated();
    sendJson(res, { ok: true, ...(info || {}) });
  });

  router.get('/api/rules/clusters', (req, res) => {
    if (!requireAdmin(req, res)) return;
    matcher.reload();
    const clusters = Array.isArray(matcher.rules?.skin_clusters) ? matcher.rules.skin_clusters : [];
    sendJson(res, { ok: true, skin_clusters: clusters });
  });

  router.post('/api/rules/clusters', (req, res) => {
    if (!requireAdmin(req, res)) return;
    matcher.reload();
    const payload = getJsonBody(req);
    const clean = sanitizeSkinClusters(payload.skin_clusters || [], matcher.skinsById);
    matcher.rules.skin_clusters = clean;
    writeJsonAtomic(RULES_PATH, matcher.rules, 2);
    if (typeof onLibraryMutated === 'function') onLibraryMutated();
    sendJson(res, { ok: true, skin_clusters: clean });
  });

  app.use(router);
}
