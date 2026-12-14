import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { CATALOG_PATH, EFFECTS_DIR, PORT, PROJECT_ROOT } from '../../config.js';
import { openImage } from '../../pil/index.js';
import { resizeSkinStandard, saveCropJpg } from '../../processor/constants.js';
import { inferEffectMetadata, normEffectText } from '../../processor/effect-wave.js';
import { writeJsonAtomic } from '../../py/index.js';
import { getJsonBody, requireAdmin, requireAuth } from '../policy.js';
import { UPLOAD_IMAGE_LIMITS, validateImageMagicBytes } from '../upload-guard.js';
import { getLanIp, getQueryParam, isWithinDir, sendJson } from '../utils.js';

export function registerLibraryRoutes(app, { matcher, withImageSlot, onLibraryMutated = null }) {
  const router = express.Router({ caseSensitive: true, strict: false });

  const notifyMutated = () => {
    if (typeof onLibraryMutated === 'function') onLibraryMutated();
  };

  router.get('/api/catalog', (req, res) => {
    const reqUser = requireAuth(req, res);
    if (!reqUser) return;
    matcher.reload();
    matcher.sortCatalogByTagOrder();
    const isAdm = reqUser.role === 'admin';
    const resp = {
      ok: true,
      ...matcher.catalog,
      skin_clusters: Array.isArray(matcher.rules?.skin_clusters) ? matcher.rules.skin_clusters : []
    };
    if (isAdm) {
      const lanIp = getLanIp();
      resp.lan_url = `http://${lanIp}:${PORT}`;
      resp.port = PORT;
      resp.rules_summary = {
        posters_analyzed: matcher.rules.posters_analyzed || 0,
        placements_learned: matcher.rules.placements_learned || 0,
        total_tag_clusters: matcher.rules.total_tag_clusters || 0,
      };
      resp.ignored_skins = (matcher.ignoredSigs || []).map((x) => ({
        id: x.id,
        name: x.name || '',
        image: x.image || '',
      }));
    } else {
      resp.ignored_skins = [];
    }
    sendJson(res, resp);
  });

  router.get('/api/library/find-duplicates', (req, res) => {
    if (!requireAdmin(req, res)) return;
    matcher.reload();
    sendJson(res, { ok: true, duplicates: matcher.findAllDuplicates() });
  });

  router.post('/api/library/save-skins-batch', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const saved = [];
    for (const item of payload.items || []) {
      const entry = await matcher.saveNewSkinToLibrary(
        item.image,
        item.name || '',
        item.tier || 'KHAC',
        item.force_yellow_ss ?? null
      );
      saved.push({ temp_uid: item.uid, skin: entry });
    }
    notifyMutated();
    sendJson(res, { ok: true, saved });
  });

  router.post('/api/library/ignore-skins-batch', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const added = await matcher.ignoreSkinsBatch(payload.items || []);
    notifyMutated();
    sendJson(res, { ok: true, added, total_ignored: matcher.ignoredSigs.length });
  });

  router.post('/api/library/unignore-skin', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const rem = await matcher.unignoreSkin(payload.id || '', Boolean(payload.clear_all));
    notifyMutated();
    sendJson(res, { ok: true, remaining: rem });
  });

  router.post('/api/library/update-skin', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const updated = matcher.updateSkinMeta(
      payload.id,
      payload.name !== undefined ? payload.name : null,
      payload.tier !== undefined ? payload.tier : null,
      payload.yellow_ss_tag !== undefined ? payload.yellow_ss_tag : null
    );
    notifyMutated();
    sendJson(res, { ok: true, skin: updated });
  });

  router.post('/api/library/batch-update-tag', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const cnt = matcher.batchUpdateSkinTier(
      payload.ids || [],
      payload.tier !== undefined && payload.tier !== null ? String(payload.tier) : ''
    );
    notifyMutated();
    sendJson(res, { ok: true, updated: cnt });
  });

  router.post('/api/library/batch-delete', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const undoRecords = [];
    for (const sid of payload.ids || []) {
      const rec = matcher.deleteSkinFromLibrary(String(sid || ''), true);
      if (rec) undoRecords.push(rec);
    }
    notifyMutated();
    sendJson(res, { ok: true, deleted: undoRecords.length, undo_records: undoRecords });
  });

  router.post('/api/library/restore-skins', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const restored = matcher.restoreSkinsFromUndo(payload.records || []);
    notifyMutated();
    sendJson(res, { ok: true, restored: restored.length, skins: restored });
  });

  router.post('/api/library/replace-skin-image', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const rawBytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const magic = validateImageMagicBytes(rawBytes);
    if (!magic.ok) {
      sendJson(res, { ok: false, error: magic.error }, magic.status || 400);
      return;
    }
    const skinId = getQueryParam(req, 'id', '').trim();
    const name = req.query?.name !== undefined ? getQueryParam(req, 'name', '') : null;
    const tier = req.query?.tier !== undefined ? getQueryParam(req, 'tier', '') : null;
    try {
      const updated = await withImageSlot(async () => {
        const im = await openImage(rawBytes, UPLOAD_IMAGE_LIMITS);
        return matcher.replaceSkinImage(skinId, im, name, tier);
      });
      if (!updated) {
        sendJson(res, { ok: false, error: 'Không tìm thấy skin để thay ảnh' }, 404);
      } else {
        notifyMutated();
        sendJson(res, { ok: true, skin: updated });
      }
    } catch (err) {
      if (err?.status === 400 || err?.code === 'INVALID_IMAGE' || err?.code === 'IMAGE_TOO_LARGE') {
        sendJson(res, { ok: false, error: err.message || 'Ảnh tải lên không hợp lệ.' }, 400);
        return;
      }
      throw err;
    }
  });

  router.post('/api/library/tags/save', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const tags = matcher.saveSkinTags(payload.tags || []);
    notifyMutated();
    sendJson(res, { ok: true, skin_tags: tags });
  });

  router.post('/api/library/delete-skin', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const rec = matcher.deleteSkinFromLibrary(String(payload.id || ''), true);
    notifyMutated();
    sendJson(res, { ok: Boolean(rec), undo_record: rec });
  });

  router.post('/api/library/update-effect', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const eid = String(payload.id || '').trim();
    const newName = String(payload.name || '').trim();
    let updatedEff = null;
    for (const ef of matcher.catalog.effects || []) {
      if (ef.id === eid) {
        if (newName) {
          ef.name = newName;
          const inferred = inferEffectMetadata(newName, eid);
          if (inferred.hero) ef.hero = inferred.hero;
          if (inferred.effect_kind) ef.effect_kind = inferred.effect_kind;
          if (inferred.skin_keywords && inferred.skin_keywords.length > 0) ef.skin_keywords = inferred.skin_keywords;
        }
        updatedEff = ef;
        break;
      }
    }
    if (updatedEff) {
      writeJsonAtomic(CATALOG_PATH, matcher.catalog, 2);
      notifyMutated();
      sendJson(res, { ok: true, effect: updatedEff });
    } else {
      sendJson(res, { ok: false, error: 'Không tìm thấy hiệu ứng' }, 404);
    }
  });

  router.post('/api/library/delete-effect', (req, res) => {
    if (!requireAdmin(req, res)) return;
    const payload = getJsonBody(req);
    const eid = String(payload.id || '').trim();
    const effs = matcher.catalog.effects || [];
    const targetEf = effs.find((e) => e.id === eid);
    if (!targetEf) {
      sendJson(res, { ok: false, error: 'Không tìm thấy hiệu ứng' }, 404);
      return;
    }
    matcher.catalog.effects = effs.filter((e) => e.id !== eid);
    const imgRel = String(targetEf.image || '').replace(/^\/+/, '');
    if (imgRel && !matcher.catalog.effects.some((e) => String(e.image || '').replace(/^\/+/, '') === imgRel)) {
      const fp = path.resolve(PROJECT_ROOT, imgRel);
      if (isWithinDir(fp, EFFECTS_DIR) && fs.existsSync(fp)) {
        fs.rmSync(fp, { force: true });
      }
    }
    writeJsonAtomic(CATALOG_PATH, matcher.catalog, 2);
    notifyMutated();
    sendJson(res, { ok: true });
  });

  router.post('/api/library/upload-asset', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const rawBytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const magic = validateImageMagicBytes(rawBytes);
    if (!magic.ok) {
      sendJson(res, { ok: false, error: magic.error }, magic.status || 400);
      return;
    }
    const kind = (getQueryParam(req, 'kind', 'skin') || 'skin').toLowerCase();
    const name = (getQueryParam(req, 'name', 'Mới') || 'Mới').trim();
    const tier = getQueryParam(req, 'tier', '').trim();
    const force = getQueryParam(req, 'force', '0') === '1';
    const replaceId = getQueryParam(req, 'replace_id', '').trim();

    try {
      await withImageSlot(async () => {
        const im = await openImage(rawBytes, UPLOAD_IMAGE_LIMITS);
      if (kind === 'skin') {
        const normIm = resizeSkinStandard(im);
        if (!force && !replaceId) {
          const dup = matcher.findDuplicateForCard(normIm, name);
          if (dup) {
            sendJson(res, { ok: false, duplicate: dup });
            return;
          }
        }
        const tmpUrl = await saveCropJpg(normIm, 'tmp_lib');
        const entry = await matcher.saveNewSkinToLibrary(tmpUrl, name, tier, null, replaceId);
        notifyMutated();
        sendJson(res, { ok: true, entry, kind: 'skin', replaced: Boolean(replaceId) });
      } else if (kind === 'effect') {
        const eid = `eff_custom_${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`;
        fs.mkdirSync(EFFECTS_DIR, { recursive: true });
        const dst = path.join(EFFECTS_DIR, `${eid}.jpg`);
        await im.convert('RGB').save(dst, 'JPEG', { quality: 95 });
        const inferred = inferEffectMetadata(name, eid);
        const qHero = getQueryParam(req, 'hero', '').trim().toLowerCase() || inferred.hero;
        const qEkind = getQueryParam(req, 'effect_kind', '').trim().toLowerCase() || inferred.effect_kind;
        const qKwsRaw = getQueryParam(req, 'skin_keywords', '').trim();
        const qKws = qKwsRaw
          ? qKwsRaw.split(',').map((x) => normEffectText(x)).filter(Boolean)
          : inferred.skin_keywords;
        const entry = {
          id: eid,
          name,
          category: 'nut_ha',
          image: `/data/effects/${path.basename(dst)}`,
          hero: qHero,
          effect_kind: qEkind,
          skin_keywords: qKws,
        };
        if (!matcher.catalog.effects) matcher.catalog.effects = [];
        matcher.catalog.effects.unshift(entry);
        writeJsonAtomic(CATALOG_PATH, matcher.catalog, 2);
        notifyMutated();
        sendJson(res, { ok: true, entry, kind: 'effect' });
      }
      });
    } catch (err) {
      if (err?.status === 400 || err?.code === 'INVALID_IMAGE' || err?.code === 'IMAGE_TOO_LARGE') {
        sendJson(res, { ok: false, error: err.message || 'Ảnh tải lên không hợp lệ.' }, 400);
        return;
      }
      throw err;
    }
  });

  app.use(router);
}
