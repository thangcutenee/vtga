import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  CATALOG_PATH,
  IGNORED_SKINS_PATH,
  IGNORED_THUMBS_DIR,
  PROJECT_ROOT,
  RULES_PATH,
  SIGNATURES_PATH,
  SKINS_DIR,
  TRASH_SKINS_DIR,
} from '../config.js';
import { isWithinDir } from '../http/utils.js';
import { argminAbsDiffAxis1, l1Dist } from '../np/index.js';
import { ImageFilter, Resampling, openImage } from '../pil/index.js';
import { pyRound, writeJsonAtomic } from '../py/index.js';
import { clearAssetCache } from '../renderer/asset-cache.js';
import {
  STD_CARD_H,
  STD_CARD_W,
  applyLightroomGrade,
  evoFamilyKey,
  normViAlnum,
  resizeSkinStandard,
} from './constants.js';

export class SkinMatcher {
  constructor(opts = {}) {
    this.catalog = { skins: [], effects: [], evo_badges: [], top_badges: [], items: [], skin_tags: [] };
    this.skinsById = new Map();
    this.sigs = [];
    this.ignoredSigs = [];
    this.rules = { clusters: [], skin_order_map: {} };

    this._sab = null;
    this._sigIds = [];
    this._sigOffset = 0;
    this._sigMat = null;

    this._ignArtOffset = 0;
    this._ignArtMat = null;
    this._ignArtRows = 0;

    this._ignMidOffset = 0;
    this._ignMidMat = null;
    this._ignMidRows = 0;

    this._clusterMeta = [];
    this._clusterOffset = 0;
    this._clusterStride = 0;
    this._clusterUniformCols = 0;
    this._clusterSigLens = null;
    this._clusterSigMat = null;

    this._writeQueue = Promise.resolve();

    if (opts && opts.sharedSnapshot) {
      this.applySharedSnapshot(opts.sharedSnapshot);
    } else {
      this.reload();
    }
  }

  _withLibLock(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  _rebuildSigMatrices() {
    const validIds = [];
    const validRows = [];
    for (const entry of this.sigs) {
      const sid = entry?.id;
      const lsig = entry?.art_sig;
      if (sid && lsig && lsig.length === 768) {
        validIds.push(sid);
        validRows.push(lsig);
      }
    }

    const ignArt = this.ignoredSigs
      .map((e) => e?.art_sig)
      .filter((a) => a && a.length === 768);
    const ignMid = this.ignoredSigs
      .map((e) => e?.mid_sig)
      .filter((a) => a && a.length === 768);

    const clusterMeta = [];
    const clusterSigs = [];
    let maxClusterLen = 0;
    let minClusterLen = Infinity;
    for (const cl of this.rules?.clusters || []) {
      if (cl && cl.sig && cl.sig.length > 0) {
        const len = cl.sig.length;
        clusterMeta.push({
          id: cl.id,
          rank: cl.rank ?? 0.85,
          tier: cl.tier,
        });
        clusterSigs.push(cl.sig);
        if (len > maxClusterLen) maxClusterLen = len;
        if (len < minClusterLen) minClusterLen = len;
      }
    }

    const sigBytes = validRows.length * 768;
    const ignArtBytes = ignArt.length * 768;
    const ignMidBytes = ignMid.length * 768;
    const clusterStride = clusterSigs.length > 0 ? maxClusterLen : 0;
    const clusterBytes = clusterSigs.length * clusterStride;
    const totalBytes = Math.max(1, sigBytes + ignArtBytes + ignMidBytes + clusterBytes);

    const sab = new SharedArrayBuffer(totalBytes);
    let offset = 0;

    let sigMat = null;
    const sigOffset = offset;
    if (sigBytes > 0) {
      sigMat = new Uint8Array(sab, sigOffset, sigBytes);
      for (let r = 0; r < validRows.length; r++) {
        const src = validRows[r];
        const base = r * 768;
        for (let c = 0; c < 768; c++) sigMat[base + c] = src[c];
      }
      offset += sigBytes;
    }

    let ignArtMat = null;
    const ignArtOffset = offset;
    if (ignArtBytes > 0) {
      ignArtMat = new Uint8Array(sab, ignArtOffset, ignArtBytes);
      for (let r = 0; r < ignArt.length; r++) {
        const src = ignArt[r];
        const base = r * 768;
        for (let c = 0; c < 768; c++) ignArtMat[base + c] = src[c];
      }
      offset += ignArtBytes;
    }

    let ignMidMat = null;
    const ignMidOffset = offset;
    if (ignMidBytes > 0) {
      ignMidMat = new Uint8Array(sab, ignMidOffset, ignMidBytes);
      for (let r = 0; r < ignMid.length; r++) {
        const src = ignMid[r];
        const base = r * 768;
        for (let c = 0; c < 768; c++) ignMidMat[base + c] = src[c];
      }
      offset += ignMidBytes;
    }

    let clusterSigMat = null;
    let clusterSigLens = null;
    let clusterUniformCols = 0;
    const clusterOffset = offset;
    if (clusterBytes > 0) {
      clusterSigMat = new Uint8Array(sab, clusterOffset, clusterBytes);
      if (minClusterLen === maxClusterLen) {
        clusterUniformCols = maxClusterLen;
      } else {
        clusterSigLens = new Uint16Array(clusterSigs.length);
      }
      for (let r = 0; r < clusterSigs.length; r++) {
        const src = clusterSigs[r];
        const base = r * clusterStride;
        const len = src.length;
        if (clusterSigLens) clusterSigLens[r] = len;
        for (let c = 0; c < len; c++) clusterSigMat[base + c] = src[c];
      }
      offset += clusterBytes;
    }

    this._sab = sab;
    this._sigIds = validIds;
    this._sigOffset = sigOffset;
    this._sigMat = sigMat;

    this._ignArtRows = ignArt.length;
    this._ignArtOffset = ignArtOffset;
    this._ignArtMat = ignArtMat;

    this._ignMidRows = ignMid.length;
    this._ignMidOffset = ignMidOffset;
    this._ignMidMat = ignMidMat;

    this._clusterMeta = clusterMeta;
    this._clusterOffset = clusterOffset;
    this._clusterStride = clusterStride;
    this._clusterUniformCols = clusterUniformCols;
    this._clusterSigLens = clusterSigLens;
    this._clusterSigMat = clusterSigMat;
  }

  exportSharedSnapshot() {
    return {
      sab: this._sab,
      sigIds: this._sigIds,
      sigOffset: this._sigOffset,
      ignArtRows: this._ignArtRows,
      ignArtOffset: this._ignArtOffset,
      ignMidRows: this._ignMidRows,
      ignMidOffset: this._ignMidOffset,
      clusterMeta: this._clusterMeta,
      clusterOffset: this._clusterOffset,
      clusterStride: this._clusterStride,
      clusterUniformCols: this._clusterUniformCols,
      clusterSigLens: this._clusterSigLens,
      catalog: {
        skins: this.catalog.skins || [],
        effects: this.catalog.effects || [],
        evo_badges: this.catalog.evo_badges || [],
        top_badges: this.catalog.top_badges || [],
        items: this.catalog.items || [],
        skin_tags: this.catalog.skin_tags || [],
        custom_order_active: Boolean(this.catalog.custom_order_active),
      },
      skin_order_map: this.rules?.skin_order_map || {},
    };
  }

  applySharedSnapshot(snap) {
    if (!snap || !snap.sab) return;
    const cat = snap.catalog || {};
    this.catalog = {
      skins: cat.skins || [],
      effects: cat.effects || [],
      evo_badges: cat.evo_badges || [],
      top_badges: cat.top_badges || [],
      items: cat.items || [],
      skin_tags: cat.skin_tags || [],
      custom_order_active: Boolean(cat.custom_order_active),
    };
    this.skinsById = new Map((this.catalog.skins || []).map((s) => [s.id, s]));
    this.rules = {
      clusters: [],
      skin_order_map: snap.skin_order_map || {},
      custom_order_active: Boolean(cat.custom_order_active),
    };

    const sab = snap.sab;
    this._sab = sab;
    this._sigIds = snap.sigIds || [];
    this._sigOffset = snap.sigOffset || 0;
    const sigBytes = this._sigIds.length * 768;
    this._sigMat = sigBytes > 0 ? new Uint8Array(sab, this._sigOffset, sigBytes) : null;

    // Zero-copy subarray views for callers reading matcher.sigs directly (e.g. EVO portrait fallback)
    this.sigs = this._sigMat
      ? this._sigIds.map((id, i) => ({
          id,
          art_sig: this._sigMat.subarray(i * 768, (i + 1) * 768),
        }))
      : [];

    this._ignArtRows = snap.ignArtRows || 0;
    this._ignArtOffset = snap.ignArtOffset || 0;
    this._ignArtMat =
      this._ignArtRows > 0 ? new Uint8Array(sab, this._ignArtOffset, this._ignArtRows * 768) : null;

    this._ignMidRows = snap.ignMidRows || 0;
    this._ignMidOffset = snap.ignMidOffset || 0;
    this._ignMidMat =
      this._ignMidRows > 0 ? new Uint8Array(sab, this._ignMidOffset, this._ignMidRows * 768) : null;

    this._clusterMeta = snap.clusterMeta || [];
    this._clusterOffset = snap.clusterOffset || 0;
    this._clusterStride = snap.clusterStride || 0;
    this._clusterUniformCols = snap.clusterUniformCols || 0;
    this._clusterSigLens = snap.clusterSigLens || null;
    const clusterBytes = this._clusterMeta.length * this._clusterStride;
    this._clusterSigMat = clusterBytes > 0 ? new Uint8Array(sab, this._clusterOffset, clusterBytes) : null;
  }

  reload() {
    if (fs.existsSync(CATALOG_PATH)) {
      this.catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
      const rmap = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, max: 6, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6 };
      for (const s of this.catalog.skins || []) {
        if (s.tier === 'EVO' && !s.evo_level) {
          const m = /b[ậa]c\s*(max|iv|iii|ii|i|v|[1-6])\b/i.exec(s.name || '');
          if (m) s.evo_level = rmap[m[1].toLowerCase()];
        }
      }
      this.skinsById = new Map((this.catalog.skins || []).map((s) => [s.id, s]));
    }
    if (fs.existsSync(SIGNATURES_PATH)) {
      this.sigs = JSON.parse(fs.readFileSync(SIGNATURES_PATH, 'utf8'));
    }
    if (fs.existsSync(IGNORED_SKINS_PATH)) {
      try {
        this.ignoredSigs = JSON.parse(fs.readFileSync(IGNORED_SKINS_PATH, 'utf8'));
      } catch {
        this.ignoredSigs = [];
      }
    } else {
      this.ignoredSigs = [];
    }
    if (fs.existsSync(RULES_PATH)) {
      this.rules = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));
    }
    this._rebuildSigMatrices();
  }

  static computeArtSig(im) {
    const w = im.width;
    const h = im.height;
    const art = im.crop([Math.trunc(w * 0.04), Math.trunc(h * 0.015), Math.trunc(w * 0.98), Math.trunc(h * 0.72)]).convert('RGB');
    return Array.from(art.resize([16, 16], Resampling.BILINEAR).tobytes());
  }

  static computeMidSig(im) {
    const w = im.width;
    const h = im.height;
    const art = im.crop([Math.trunc(w * 0.05), Math.trunc(h * 0.14), Math.trunc(w * 0.96), Math.trunc(h * 0.66)]).convert('RGB');
    return Array.from(art.resize([16, 16], Resampling.BILINEAR).tobytes());
  }

  static computeBadgeSig(im) {
    const w = im.width;
    const h = im.height;
    const roi = im.crop([Math.trunc(w * 0.50), Math.trunc(h * 0.015), Math.trunc(w * 0.975), Math.trunc(h * 0.145)]).convert('RGB');
    return Array.from(roi.resize([18, 8], Resampling.BILINEAR).tobytes());
  }

  static computeDedupVec(im) {
    const g = im.convert('RGB').filter(ImageFilter.BoxBlur(2)).resize([16, 22], Resampling.BILINEAR);
    return Array.from(g.tobytes());
  }

  static vecDist(v1, v2) {
    return l1Dist(v1, v2) / Math.max(v1.length, 1);
  }

  static hasYellowSsBadge(im) {
    const w = im.width;
    const h = im.height;
    const roi = im
      .crop([Math.trunc(w * 0.55), Math.trunc(h * 0.02), Math.trunc(w * 0.92), Math.trunc(h * 0.12)])
      .convert('RGB')
      .resize([12, 6], Resampling.BILINEAR);
    const raw = roi.tobytes();
    let warm = 0;
    for (let i = 0; i < raw.length; i += 3) {
      const r = raw[i];
      const g = raw[i + 1];
      const b = raw[i + 2];
      if (r > 165 && g > 130 && r - b > 45 && g - b > 25 && Math.abs(r - g) < 70) {
        warm++;
      }
    }
    return warm >= 24;
  }

  inferTagClusterForNewCard(card382, tier) {
    const bsig = SkinMatcher.computeBadgeSig(card382);
    const bsigLen = bsig.length; // 432 bytes (18x8x3)

    if (this._clusterSigMat && this._clusterMeta.length > 0) {
      if (this._clusterUniformCols > 0 && this._clusterUniformCols <= bsigLen) {
        const [bestIdx, bestSum] = argminAbsDiffAxis1(
          this._clusterSigMat,
          this._clusterMeta.length,
          this._clusterUniformCols,
          bsig
        );
        const bestD = bestSum / bsigLen;
        if (bestD < 15.0) {
          const cl = this._clusterMeta[bestIdx];
          return [cl.id, cl.rank ?? 0.85, cl.tier ?? tier];
        }
        return ['tag_custom', 0.85, tier];
      }

      let bestCl = null;
      let bestD = 999.0;
      const mat = this._clusterSigMat;
      const stride = this._clusterStride;
      for (let r = 0; r < this._clusterMeta.length; r++) {
        const rowLen = this._clusterSigLens ? this._clusterSigLens[r] : this._clusterUniformCols;
        const cmpLen = Math.min(bsigLen, rowLen);
        const base = r * stride;
        let sum = 0;
        for (let c = 0; c < cmpLen; c++) {
          const diff = bsig[c] - mat[base + c];
          sum += diff < 0 ? -diff : diff;
        }
        const d = sum / bsigLen;
        if (d < 15.0 && d < bestD) {
          bestD = d;
          bestCl = this._clusterMeta[r];
        }
      }
      if (bestCl) {
        return [bestCl.id, bestCl.rank ?? 0.85, bestCl.tier ?? tier];
      }
      return ['tag_custom', 0.85, tier];
    }

    let bestCl = null;
    let bestD = 999.0;
    for (const cl of this.rules.clusters || []) {
      if (cl.sig) {
        const d = l1Dist(bsig, cl.sig) / bsigLen;
        if (d < 15.0 && d < bestD) {
          bestD = d;
          bestCl = cl;
        }
      }
    }
    if (bestCl) {
      return [bestCl.id, bestCl.rank ?? 0.85, bestCl.tier ?? tier];
    }
    return ['tag_custom', 0.85, tier];
  }

  async matchCard(cardIm, threshold = 24.5) {
    const rgb = cardIm.mode === 'RGB' ? cardIm : cardIm.convert('RGB');
    const w = rgb.width;
    const h = rgb.height;
    const art16 = rgb
      .crop([Math.trunc(w * 0.04), Math.trunc(h * 0.015), Math.trunc(w * 0.98), Math.trunc(h * 0.72)])
      .resize([16, 16], Resampling.BILINEAR);
    const art16Grd = applyLightroomGrade(art16, 0.40, 30.0);

    let bestId = null;
    let bestDist = 999.0;

    if (this._sigMat && this._sigIds.length > 0) {
      const invLen = 1.0 / 768.0;
      const rows = this._sigIds.length;
      for (const patch of [art16, art16Grd]) {
        const [idx, minSum] = argminAbsDiffAxis1(this._sigMat, rows, 768, patch.tobytes());
        const d = minSum * invLen;
        if (d < bestDist) {
          bestDist = d;
          bestId = this._sigIds[idx];
        }
      }
    }

    if (bestId && this.skinsById.has(bestId)) {
      const skin = this.skinsById.get(bestId);
      const isEvoCandidate =
        skin.tier === 'EVO' ||
        skin.id === 'skin_0114' ||
        skin.id === 'skin_0134';

      // Strict two-stage verification for EVO skins from screenshots to eliminate false positives
      // (e.g. non-EVO bright cards drifting into evo_butter_tanthe_1 at dist ~14+)
      if (isEvoCandidate) {
        const evoArtMax = Math.min(threshold, 13.0);
        if (bestDist <= evoArtMax) {
          const fpath = path.join(PROJECT_ROOT, String(skin.image || '').replace(/^\/+/, ''));
          if (fs.existsSync(fpath)) {
            const refIm = (await openImage(fpath)).convert('RGB');
            const refMidRaw = SkinMatcher.computeMidSig(refIm);
            const mid16 = rgb
              .crop([Math.trunc(w * 0.05), Math.trunc(h * 0.14), Math.trunc(w * 0.96), Math.trunc(h * 0.66)])
              .resize([16, 16], Resampling.BILINEAR);
            const mid16Grd = applyLightroomGrade(mid16, 0.40, 30.0);
            const midD =
              Math.min(l1Dist(mid16.tobytes(), refMidRaw), l1Dist(mid16Grd.tobytes(), refMidRaw)) / 768.0;
            if (midD <= 12.5) {
              return [skin, pyRound(Math.min(bestDist, midD), 2)];
            }
          } else if (bestDist <= 11.5) {
            return [skin, pyRound(bestDist, 2)];
          }
        }
        return [null, pyRound(bestDist, 2)];
      }

      if (bestDist <= threshold) {
        return [skin, pyRound(bestDist, 2)];
      }

      if (bestDist <= threshold + 5.5) {
        const fpath = path.join(PROJECT_ROOT, String(skin.image || '').replace(/^\/+/, ''));
        if (fs.existsSync(fpath)) {
          const refIm = (await openImage(fpath)).convert('RGB');
          const refMidRaw = SkinMatcher.computeMidSig(refIm);
          const mid16 = rgb
            .crop([Math.trunc(w * 0.05), Math.trunc(h * 0.14), Math.trunc(w * 0.96), Math.trunc(h * 0.66)])
            .resize([16, 16], Resampling.BILINEAR);
          const mid16Grd = applyLightroomGrade(mid16, 0.40, 30.0);
          const midD =
            Math.min(l1Dist(mid16.tobytes(), refMidRaw), l1Dist(mid16Grd.tobytes(), refMidRaw)) / 768.0;
          if (midD <= 18.5) {
            return [skin, pyRound(midD, 2)];
          }
        }
      }
    }
    return [null, pyRound(bestDist, 2)];
  }

  isIgnoredCard(cardIm, threshold = 25.5) {
    if (this._ignArtRows === 0 && this._ignMidRows === 0) return false;
    const rgb = cardIm.mode === 'RGB' ? cardIm : cardIm.convert('RGB');
    const w = rgb.width;
    const h = rgb.height;
    const art16 = rgb
      .crop([Math.trunc(w * 0.04), Math.trunc(h * 0.015), Math.trunc(w * 0.98), Math.trunc(h * 0.72)])
      .resize([16, 16], Resampling.BILINEAR);
    const art16Grd = applyLightroomGrade(art16, 0.40, 30.0);
    const mid16 = rgb
      .crop([Math.trunc(w * 0.05), Math.trunc(h * 0.14), Math.trunc(w * 0.96), Math.trunc(h * 0.66)])
      .resize([16, 16], Resampling.BILINEAR);
    const mid16Grd = applyLightroomGrade(mid16, 0.40, 30.0);

    if (this._ignArtMat && this._ignArtRows > 0) {
      for (const p16 of [art16, art16Grd]) {
        const [, minSum] = argminAbsDiffAxis1(this._ignArtMat, this._ignArtRows, 768, p16.tobytes());
        if (minSum / 768.0 <= threshold) return true;
      }
    }
    if (this._ignMidMat && this._ignMidRows > 0) {
      for (const p16 of [mid16, mid16Grd]) {
        const [, minSum] = argminAbsDiffAxis1(this._ignMidMat, this._ignMidRows, 768, p16.tobytes());
        if (minSum / 768.0 <= 23.0) return true;
      }
    }
    return false;
  }

  async ignoreSkinsBatch(items) {
    return this._withLibLock(async () => {
      let added = 0;
      for (const item of items || []) {
        const cropRel = String(item?.image || '').replace(/^\/+/, '');
        if (!cropRel) continue;
        const srcPath = path.join(PROJECT_ROOT, cropRel);
        if (!fs.existsSync(srcPath)) continue;
        const imRaw = await openImage(srcPath);
        const rgb = imRaw.convert('RGB').resize([STD_CARD_W, STD_CARD_H], Resampling.LANCZOS);
        if (this.isIgnoredCard(rgb, 20.0)) continue;
        const ignId = `ign_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
        const thumbName = `${ignId}.jpg`;
        await rgb.resize([128, 180], Resampling.LANCZOS).save(path.join(IGNORED_THUMBS_DIR, thumbName), 'JPEG', { quality: 90 });
        this.ignoredSigs.push({
          id: ignId,
          name: String(item.name || 'Skin đã ẩn').trim(),
          image: `/data/ignored_thumbs/${thumbName}`,
          art_sig: SkinMatcher.computeArtSig(rgb),
          mid_sig: SkinMatcher.computeMidSig(rgb),
        });
        added++;
      }
      this._rebuildSigMatrices();
      writeJsonAtomic(IGNORED_SKINS_PATH, this.ignoredSigs, null);
      return added;
    });
  }

  async unignoreSkin(ignId = '', clearAll = false) {
    return this._withLibLock(async () => {
      if (clearAll) {
        for (const e of this.ignoredSigs) {
          const rel = String(e.image || '').replace(/^\/+/, '');
          if (rel) fs.rmSync(path.join(PROJECT_ROOT, rel), { force: true });
        }
        this.ignoredSigs = [];
      } else {
        const kept = [];
        for (const e of this.ignoredSigs) {
          if (e.id === ignId) {
            const rel = String(e.image || '').replace(/^\/+/, '');
            if (rel) fs.rmSync(path.join(PROJECT_ROOT, rel), { force: true });
          } else {
            kept.push(e);
          }
        }
        this.ignoredSigs = kept;
      }
      this._rebuildSigMatrices();
      writeJsonAtomic(IGNORED_SKINS_PATH, this.ignoredSigs, null);
      return this.ignoredSigs.length;
    });
  }

  _effectiveTier(s) {
    const t = String(s.tier || '').trim();
    if (!t) return '';
    const tagIds = new Set((this.catalog.skin_tags || []).map((x) => String(x.id || '').trim()));
    if (t === 'SSS' && s.yellow_ss_tag && tagIds.has('SSS_YELLOW')) {
      return 'SSS_YELLOW';
    }
    return t;
  }

  _buildTagRankMap() {
    const tags = this.catalog.skin_tags || [];
    const tagRank = new Map();
    tags.forEach((t, idx) => tagRank.set(String(t.id || '').trim(), idx));
    if (tagRank.has('SSS') && !tagRank.has('SSS_PURE')) {
      tagRank.set('SSS_PURE', tagRank.get('SSS'));
    }
    return tagRank;
  }

  _skinTagRank(s, tagRank) {
    const eff = this._effectiveTier(s);
    const rawT = String(s.tier || '').trim();
    if (!eff) return tagRank.size + 100;
    if (tagRank.has(eff)) return tagRank.get(eff);
    if (tagRank.has(rawT)) return tagRank.get(rawT);
    return tagRank.size + 50;
  }

  sortCatalogByTagOrder() {
    const tagRank = this._buildTagRankMap();
    const skins = this.catalog.skins || [];
    skins.sort((a, b) => {
      const ra = this._skinTagRank(a, tagRank);
      const rb = this._skinTagRank(b, tagRank);
      if (ra !== rb) return ra - rb;
      const oa = Number.parseInt(a.learned_order ?? 99999, 10);
      const ob = Number.parseInt(b.learned_order ?? 99999, 10);
      if (oa !== ob) return oa - ob;
      const na = String(a.name || '').toLowerCase();
      const nb = String(b.name || '').toLowerCase();
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
    this.skinsById = new Map(skins.map((s) => [s.id, s]));
  }

  findDuplicateForCard(cardRgb, name = '', excludeId = '') {
    const normC = resizeSkinStandard(cardRgb);
    const artSig = SkinMatcher.computeArtSig(normC);
    let bestVis = null;
    let bestD = 999.0;
    for (const entry of this.sigs) {
      const sid = entry.id;
      if (!sid || sid === excludeId || !this.skinsById.has(sid)) continue;
      const lsig = entry.art_sig;
      if (!lsig || lsig.length !== artSig.length) continue;
      let pre = 0;
      for (let i = 0; i < 48; i++) pre += Math.abs(artSig[i] - lsig[i]);
      if (pre / 48 > 20) continue;
      const d = l1Dist(artSig, lsig) / artSig.length;
      if (d < bestD) {
        bestD = d;
        bestVis = this.skinsById.get(sid);
      }
    }
    if (bestVis && bestD < 14.5) {
      return { reason: 'visual', dist: pyRound(bestD, 2), skin: bestVis };
    }
    const cleanN = normViAlnum(name);
    if (cleanN) {
      for (const s of this.catalog.skins || []) {
        if (s.id === excludeId) continue;
        if (normViAlnum(s.name || '') === cleanN) {
          return { reason: 'name', dist: pyRound(bestD, 2), skin: s };
        }
      }
    }
    return null;
  }

  findAllDuplicates() {
    const out = [];
    const seenPairs = new Set();
    for (let i = 0; i < this.sigs.length; i++) {
      const s1Id = this.sigs[i].id;
      const s1 = this.skinsById.get(s1Id);
      if (!s1) continue;
      const a = this.sigs[i].art_sig || [];
      const base1 = s1Id.replace(/_(?:lv)?[1-5]$/, '');
      for (let j = i + 1; j < this.sigs.length; j++) {
        const s2Id = this.sigs[j].id;
        const s2 = this.skinsById.get(s2Id);
        if (!s2) continue;
        if (s1.tier === 'EVO' && s2.tier === 'EVO') {
          const base2 = s2Id.replace(/_(?:lv)?[1-5]$/, '');
          if (base1 === base2 && s1.evo_level !== s2.evo_level) continue;
        }
        const b = this.sigs[j].art_sig || [];
        if (a.length !== b.length || a.length === 0) continue;
        let pre = 0;
        for (let k = 0; k < 48; k++) pre += Math.abs(a[k] - b[k]);
        if (pre / 48 > 16) continue;
        const d = l1Dist(a, b) / a.length;
        if (d < 14.5) {
          const pk = s1Id < s2Id ? `${s1Id}|${s2Id}` : `${s2Id}|${s1Id}`;
          if (!seenPairs.has(pk)) {
            seenPairs.add(pk);
            out.push({ type: 'visual', dist: pyRound(d, 2), skins: [s1, s2] });
          }
        }
      }
    }
    const byName = new Map();
    for (const s of this.catalog.skins || []) {
      const kn = normViAlnum(s.name || '');
      if (kn) {
        if (!byName.has(kn)) byName.set(kn, []);
        byName.get(kn).push(s);
      }
    }
    for (const grp of byName.values()) {
      if (grp.length > 1) {
        out.push({ type: 'name', name: grp[0].name || '', count: grp.length, skins: grp });
      }
    }
    return out;
  }

  async replaceSkinImage(skinId, newIm, name = null, tier = null) {
    if (!this.skinsById.has(skinId)) return null;
    const s = this.skinsById.get(skinId);
    const oldRel = String(s.image || '').replace(/^\/+/, '');
    const rgb = resizeSkinStandard(newIm);
    const newName = `${skinId}_${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}.jpg`;
    const dstPath = path.join(SKINS_DIR, newName);
    await rgb.save(dstPath, 'JPEG', { quality: 95 });
    const artSig = SkinMatcher.computeArtSig(rgb);

    s.image = `/data/skins/${newName}`;
    if (name !== null && String(name).trim()) s.name = String(name).trim();
    if (tier !== null) {
      const rawT = String(tier).trim();
      if (rawT === 'SSS_YELLOW') {
        s.tier = 'SSS';
        s.yellow_ss_tag = true;
      } else if (rawT === 'SSS_PURE') {
        s.tier = 'SSS';
        s.yellow_ss_tag = false;
      } else {
        s.tier = rawT;
        if (rawT === 'SSS') s.yellow_ss_tag = false;
      }
    }
    s.search_text = `${s.name || ''} ${s.tier || ''}`.trim().toLowerCase();

    let replaced = false;
    for (const entry of this.sigs) {
      if (entry.id === skinId) {
        entry.art_sig = artSig;
        replaced = true;
        break;
      }
    }
    if (!replaced) this.sigs.push({ id: skinId, art_sig: artSig });

    if (oldRel && !(this.catalog.skins || []).some((x) => String(x.image || '').replace(/^\/+/, '') === oldRel)) {
      const oldFp = path.resolve(PROJECT_ROOT, oldRel);
      if (oldFp.startsWith(path.resolve(SKINS_DIR)) && fs.existsSync(oldFp)) {
        fs.rmSync(oldFp, { force: true });
      }
    }

    clearAssetCache();
    this.sortCatalogByTagOrder();
    this._rebuildSigMatrices();
    writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
    writeJsonAtomic(SIGNATURES_PATH, this.sigs, null);
    return s;
  }

  async saveNewSkinToLibrary(cropRelUrl, name, tier, forceYellowSs = null, replaceId = '') {
    return this._withLibLock(async () => {
      const rel = String(cropRelUrl || '').replace(/^\/+/, '');
      const srcPath = path.join(PROJECT_ROOT, rel);
      if (!fs.existsSync(srcPath)) {
        throw new Error(`Crop file not found: ${srcPath}`);
      }
      const im = await openImage(srcPath);
      if (replaceId && this.skinsById.has(replaceId)) {
        return this.replaceSkinImage(replaceId, im, name, tier);
      }
      const rgb = resizeSkinStandard(im);
      const artSig = SkinMatcher.computeArtSig(rgb);
      let ySs = forceYellowSs === null ? SkinMatcher.hasYellowSsBadge(rgb) : Boolean(forceYellowSs);
      const [cid, crank] = this.inferTagClusterForNewCard(rgb, tier);

      for (const entry of this.sigs) {
        const sid = entry.id;
        const lsig = entry.art_sig;
        if (sid && lsig && this.skinsById.has(sid)) {
          if (l1Dist(artSig, lsig) / Math.max(artSig.length, 1) <= 12.0) {
            return this.skinsById.get(sid);
          }
        }
      }

      const existingIds = new Set();
      let maxNum = 0;
      const collectId = (id) => {
        if (!id) return;
        existingIds.add(id);
        const m = /^skin_(\d+)$/.exec(String(id));
        if (m) {
          const n = parseInt(m[1], 10);
          if (Number.isFinite(n) && n > maxNum) maxNum = n;
        }
      };
      for (const s of (this.catalog.skins || [])) collectId(s && s.id);
      if (this.skinsById && typeof this.skinsById.keys === 'function') {
        for (const id of this.skinsById.keys()) collectId(id);
      }
      if (Array.isArray(this.sigs)) {
        for (const entry of this.sigs) collectId(entry && entry.id);
      }

      let nextNum = Math.max((this.catalog.skins || []).length + 1, maxNum + 1);
      while (true) {
        const candidateId = `skin_${String(nextNum).padStart(4, '0')}`;
        if (
          existingIds.has(candidateId) ||
          fs.existsSync(path.join(SKINS_DIR, `${candidateId}.jpg`))
        ) {
          nextNum++;
          continue;
        }
        break;
      }
      const skinId = `skin_${String(nextNum).padStart(4, '0')}`;
      const dstName = `${skinId}.jpg`;
      await rgb.save(path.join(SKINS_DIR, dstName), 'JPEG', { quality: 95 });

      const rawT = String(tier || '').trim();
      let saveTier = rawT;
      if (rawT === 'SSS_YELLOW') {
        saveTier = 'SSS';
        ySs = true;
      } else if (rawT === 'SSS_PURE') {
        saveTier = 'SSS';
        ySs = false;
      }

      const cleanLabel = String(name || '').trim() || (saveTier || 'Skin Mới');
      const newEntry = {
        id: skinId,
        name: cleanLabel,
        search_text: `${cleanLabel} ${saveTier}`.trim().toLowerCase(),
        tier: saveTier,
        freq: 1,
        yellow_ss_tag: ySs,
        tag_cluster: cid,
        cluster_rank: crank,
        skin_rank: crank,
        learned_order: (this.catalog.skins || []).length + 1,
        image: `/data/skins/${dstName}`,
      };
      this.catalog.skins.push(newEntry);
      this.skinsById.set(skinId, newEntry);
      this.sigs.push({ id: skinId, art_sig: artSig });
      if (this.catalog.custom_order_active) {
        this._placeSkinsIntoTagZone([skinId]);
      }
      clearAssetCache();
      this.sortCatalogByTagOrder();
      this._rebuildSigMatrices();
      writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
      writeJsonAtomic(SIGNATURES_PATH, this.sigs, null);
      return newEntry;
    });
  }

  _placeSkinsIntoTagZone(movedIds) {
    const movedSet = new Set(movedIds.filter((sid) => this.skinsById.has(sid)));
    if (movedSet.size === 0) return;
    const tagRank = this._buildTagRankMap();
    const others = (this.catalog.skins || []).filter((s) => !movedSet.has(s.id));
    others.sort((a, b) => {
      const oa = Number.parseInt(a.learned_order ?? 999999, 10);
      const ob = Number.parseInt(b.learned_order ?? 999999, 10);
      if (oa !== ob) return oa - ob;
      const ra = this._skinTagRank(a, tagRank);
      const rb = this._skinTagRank(b, tagRank);
      if (ra !== rb) return ra - rb;
      const na = String(a.name || '').toLowerCase();
      const nb = String(b.name || '').toLowerCase();
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
    const orderIds = others.map((s) => s.id);
    for (const sid of movedIds) {
      if (!this.skinsById.has(sid) || orderIds.includes(sid)) continue;
      const tr = this._skinTagRank(this.skinsById.get(sid), tagRank);
      let insertIdx = orderIds.length;
      let lastSame = -1;
      for (let i = 0; i < orderIds.length; i++) {
        const otr = this._skinTagRank(this.skinsById.get(orderIds[i]), tagRank);
        if (otr === tr) lastSame = i;
        else if (otr > tr && lastSame < 0) {
          insertIdx = i;
          break;
        }
      }
      if (lastSame >= 0) insertIdx = lastSame + 1;
      orderIds.splice(insertIdx, 0, sid);
    }
    if (!this.rules.skin_order_map) this.rules.skin_order_map = {};
    orderIds.forEach((sid, i) => {
      this.skinsById.get(sid).learned_order = i + 1;
      this.rules.skin_order_map[sid] = i + 1;
    });
  }

  updateSkinMeta(skinId, name = null, tier = null, yellowSsTag = null) {
    if (!this.skinsById.has(skinId)) return null;
    const s = this.skinsById.get(skinId);
    const oldEff = this._effectiveTier(s);
    if (name !== null) s.name = String(name).trim();
    if (tier !== null) {
      const rawT = String(tier).trim();
      if (rawT === 'SSS_YELLOW') {
        s.tier = 'SSS';
        s.yellow_ss_tag = true;
      } else if (rawT === 'SSS_PURE') {
        s.tier = 'SSS';
        s.yellow_ss_tag = false;
      } else {
        s.tier = rawT;
        if (yellowSsTag !== null) s.yellow_ss_tag = Boolean(yellowSsTag);
        else if (rawT === 'SSS' || rawT === '') s.yellow_ss_tag = false;
      }
    }
    s.search_text = `${s.name} ${s.tier}`.trim().toLowerCase();
    if (this.catalog.custom_order_active && this._effectiveTier(s) !== oldEff) {
      this._placeSkinsIntoTagZone([skinId]);
      writeJsonAtomic(RULES_PATH, this.rules, 2);
    }
    this.sortCatalogByTagOrder();
    writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
    return s;
  }

  batchUpdateSkinTier(skinIds, rawTier) {
    let updated = 0;
    const changedIds = [];
    const rt = String(rawTier || '').trim();
    for (const sid of skinIds || []) {
      if (!this.skinsById.has(sid)) continue;
      const s = this.skinsById.get(sid);
      const oldEff = this._effectiveTier(s);
      if (rt === 'SSS_YELLOW') {
        s.tier = 'SSS';
        s.yellow_ss_tag = true;
      } else if (rt === 'SSS_PURE') {
        s.tier = 'SSS';
        s.yellow_ss_tag = false;
      } else {
        s.tier = rt;
        if (rt === 'SSS' || rt === '') s.yellow_ss_tag = false;
      }
      s.search_text = `${s.name} ${s.tier}`.trim().toLowerCase();
      if (this._effectiveTier(s) !== oldEff) changedIds.push(sid);
      updated++;
    }
    if (updated > 0) {
      if (this.catalog.custom_order_active && changedIds.length > 0) {
        this._placeSkinsIntoTagZone(changedIds);
        writeJsonAtomic(RULES_PATH, this.rules, 2);
      }
      this.sortCatalogByTagOrder();
      writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
    }
    return updated;
  }

  saveSkinTags(tagsList) {
    const cleanTags = [];
    const seen = new Set();
    for (const t of tagsList || []) {
      const tid = String(t?.id || '').trim().toUpperCase();
      const tname = String(t?.name || tid).trim();
      if (!tid || seen.has(tid)) continue;
      seen.add(tid);
      cleanTags.push({ id: tid, name: tname, vip: Boolean(t?.vip) });
    }
    const validIds = new Set(cleanTags.map((t) => t.id));
    for (const s of this.catalog.skins || []) {
      const effTier = s.tier === 'SSS' && s.yellow_ss_tag ? 'SSS_YELLOW' : s.tier || '';
      if (!validIds.has(effTier) && !validIds.has(s.tier || '')) {
        s.tier = '';
        s.yellow_ss_tag = false;
        s.search_text = String(s.name || '').trim().toLowerCase();
      }
    }
    this.catalog.skin_tags = cleanTags;
    this.sortCatalogByTagOrder();
    if (this.catalog.custom_order_active) {
      if (!this.rules.skin_order_map) this.rules.skin_order_map = {};
      (this.catalog.skins || []).forEach((s, i) => {
        s.learned_order = i + 1;
        this.rules.skin_order_map[s.id] = i + 1;
      });
      writeJsonAtomic(RULES_PATH, this.rules, 2);
    }
    writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
    this.reload();
    return cleanTags;
  }

  async ensureSignaturesReady() {
    const skins = this.catalog.skins || [];
    const existingById = new Map();
    for (const entry of this.sigs || []) {
      if (entry?.id && Array.isArray(entry.art_sig) && entry.art_sig.length === 768) {
        existingById.set(entry.id, entry);
      }
    }
    if (existingById.size === skins.length && skins.every((s) => existingById.has(s.id))) {
      return { resized: 0, signatures_rebuilt: 0, cached: skins.length };
    }
    return this.standardizeAllSkins();
  }

  async standardizeAllSkins() {
    let resizedCnt = 0;
    const newSigs = [];
    for (const s of this.catalog.skins || []) {
      const rel = String(s.image || '').replace(/^\/+/, '');
      const fp = path.join(PROJECT_ROOT, rel);
      if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue;
      const imRaw = await openImage(fp);
      let stdRgb;
      if (imRaw.width !== STD_CARD_W || imRaw.height !== STD_CARD_H || imRaw.mode !== 'RGB') {
        stdRgb = resizeSkinStandard(imRaw);
        await stdRgb.save(fp, 'JPEG', { quality: 95 });
        resizedCnt++;
      } else {
        stdRgb = imRaw;
      }
      newSigs.push({ id: s.id, art_sig: SkinMatcher.computeArtSig(stdRgb) });
    }
    this.sigs = newSigs;
    if (resizedCnt > 0) clearAssetCache();
    this._rebuildSigMatrices();
    writeJsonAtomic(SIGNATURES_PATH, this.sigs, null);
    return { resized: resizedCnt, signatures_rebuilt: newSigs.length };
  }

  deleteSkinFromLibrary(skinId, returnUndo = false) {
    if (!this.skinsById.has(skinId)) return returnUndo ? null : false;
    const skins = this.catalog.skins || [];
    const oldIndex = skins.findIndex((s) => s.id === skinId);
    const removed = { ...this.skinsById.get(skinId) };
    this.skinsById.delete(skinId);
    const foundSig = this.sigs.find((e) => e.id === skinId);
    const removedSig = foundSig ? { id: foundSig.id, art_sig: Array.from(foundSig.art_sig || []) } : null;
    let oldOrderVal = null;
    if (this.rules.skin_order_map && Object.prototype.hasOwnProperty.call(this.rules.skin_order_map, skinId)) {
      oldOrderVal = this.rules.skin_order_map[skinId];
      delete this.rules.skin_order_map[skinId];
      writeJsonAtomic(RULES_PATH, this.rules, 2);
    }
    const imgRel = String(removed.image || '').replace(/^\/+/, '');
    this.catalog.skins = skins.filter((s) => s.id !== skinId);
    this.sigs = this.sigs.filter((e) => e.id !== skinId);

    let trashRel = '';
    if (imgRel && !this.catalog.skins.some((s) => String(s.image || '').replace(/^\/+/, '') === imgRel)) {
      const fpath = path.resolve(PROJECT_ROOT, imgRel);
      if (isWithinDir(fpath, SKINS_DIR) && fs.existsSync(fpath) && fs.statSync(fpath).isFile()) {
        fs.mkdirSync(TRASH_SKINS_DIR, { recursive: true });
        const tName = `${skinId}__${path.basename(fpath)}`;
        const tPath = path.join(TRASH_SKINS_DIR, tName);
        fs.renameSync(fpath, tPath);
        trashRel = `data/_trash_skins/${tName}`;
        try {
          const tFiles = fs
            .readdirSync(TRASH_SKINS_DIR)
            .map((f) => {
              const p = path.join(TRASH_SKINS_DIR, f);
              return { p, m: fs.statSync(p).mtimeMs };
            })
            .sort((a, b) => b.m - a.m);
          for (const oldF of tFiles.slice(200)) fs.rmSync(oldF.p, { force: true });
        } catch {
          // ignore
        }
      }
    }

    clearAssetCache();
    this._rebuildSigMatrices();
    writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
    writeJsonAtomic(SIGNATURES_PATH, this.sigs, null);
    if (returnUndo) {
      return {
        skin: removed,
        index: oldIndex >= 0 ? oldIndex : skins.length,
        sig: removedSig,
        order_val: oldOrderVal,
        trash_image: trashRel,
        orig_image_rel: imgRel,
      };
    }
    return true;
  }

  restoreSkinsFromUndo(records) {
    if (!records || records.length === 0) return [];
    const restored = [];
    let rulesDirty = false;
    const orderedRecs = [...records].sort(
      (a, b) => Number.parseInt(a.index ?? 999999, 10) - Number.parseInt(b.index ?? 999999, 10)
    );
    for (const rec of orderedRecs) {
      const skin = rec?.skin;
      if (!skin || typeof skin !== 'object' || !skin.id) continue;
      const sid = skin.id;
      if (this.skinsById.has(sid)) continue;
      const trashRel = String(rec.trash_image || '').replace(/^\/+/, '');
      const origRel = String(rec.orig_image_rel || skin.image || '').replace(/^\/+/, '');
      if (trashRel && origRel) {
        const tPath = path.resolve(PROJECT_ROOT, trashRel);
        const oPath = path.resolve(PROJECT_ROOT, origRel);
        if (isWithinDir(tPath, TRASH_SKINS_DIR) && fs.existsSync(tPath) && isWithinDir(oPath, SKINS_DIR)) {
          fs.mkdirSync(path.dirname(oPath), { recursive: true });
          fs.renameSync(tPath, oPath);
        }
      }
      if (!this.catalog.skins) this.catalog.skins = [];
      const idx = Math.max(
        0,
        Math.min(this.catalog.skins.length, Number.parseInt(rec.index ?? this.catalog.skins.length, 10))
      );
      this.catalog.skins.splice(idx, 0, skin);
      this.skinsById.set(sid, skin);

      if (rec.sig && rec.sig.id === sid) {
        this.sigs = this.sigs.filter((e) => e.id !== sid);
        this.sigs.push(rec.sig);
      }
      if (rec.order_val !== null && rec.order_val !== undefined) {
        if (!this.rules.skin_order_map) this.rules.skin_order_map = {};
        this.rules.skin_order_map[sid] = rec.order_val;
        rulesDirty = true;
      }
      restored.push(skin);
    }
    if (restored.length > 0) {
      clearAssetCache();
      this._rebuildSigMatrices();
      writeJsonAtomic(CATALOG_PATH, this.catalog, 2);
      writeJsonAtomic(SIGNATURES_PATH, this.sigs, null);
      if (rulesDirty) writeJsonAtomic(RULES_PATH, this.rules, 2);
    }
    return restored;
  }

  learnCustomUserOrder(orderedSkinIds) {
    return learnCustomUserOrder(this, orderedSkinIds);
  }
}

export function learnCustomUserOrder(matcher, orderedSkinIds) {
  matcher.reload();
  const present = [];
  const seen = new Set();
  for (const rawSid of orderedSkinIds || []) {
    const sid = String(rawSid || '').trim();
    if (sid && matcher.skinsById.has(sid) && !seen.has(sid)) {
      seen.add(sid);
      present.push(sid);
    }
  }
  if (present.length < 2) {
    return { learned: 0, total: matcher.skinsById.size };
  }

  const tagRank = matcher._buildTagRankMap();
  const tRank = (s) => matcher._skinTagRank(s, tagRank);
  const evoBonus = (s) => {
    if (String(s.tier || '').trim() !== 'EVO') return 0;
    const lvl = Number.parseInt(s.evo_level || 5, 10);
    return (6 - Math.max(1, Math.min(6, lvl))) * 1000;
  };

  const allSkins = [...(matcher.catalog.skins || [])];
  if (matcher.catalog.custom_order_active) {
    allSkins.sort((a, b) => {
      const oa = Number.parseInt(a.learned_order ?? 999999, 10);
      const ob = Number.parseInt(b.learned_order ?? 999999, 10);
      if (oa !== ob) return oa - ob;
      const ra = tRank(a);
      const rb = tRank(b);
      if (ra !== rb) return ra - rb;
      return String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase());
    });
  } else {
    allSkins.sort((a, b) => {
      const ra = tRank(a);
      const rb = tRank(b);
      if (ra !== rb) return ra - rb;
      const ea = evoBonus(a);
      const eb = evoBonus(b);
      if (ea !== eb) return ea - eb;
      const oa = Number.parseInt(a.learned_order ?? 999999, 10);
      const ob = Number.parseInt(b.learned_order ?? 999999, 10);
      if (oa !== ob) return oa - ob;
      return String(a.name || '').toLowerCase().localeCompare(String(b.name || '').toLowerCase());
    });
  }

  let allIds = allSkins.map((s) => s.id);
  const posOf = new Map(allIds.map((sid, idx) => [sid, idx]));
  const slotIndices = present.map((sid) => posOf.get(sid)).sort((a, b) => a - b);
  for (let i = 0; i < present.length; i++) {
    allIds[slotIndices[i]] = present[i];
  }

  const splitEvoFams = new Set(['butterfly_tanthe', 'nakroth_sieuviet', 'valhein_xathan', 'ngokhong_nhocti']);
  const presentSet = new Set(present);
  const evoSiblingsByAnchor = new Map();
  const evoToRemove = new Set();

  for (const sid of present) {
    const sk = matcher.skinsById.get(sid);
    if (String(sk.tier || '').trim() !== 'EVO') continue;
    const fam = evoFamilyKey(sk);
    if (!fam) continue;
    const skHi = Number.parseInt(sk.evo_level || 1, 10) > 3;
    const sibs = allIds.filter((oid) => {
      if (presentSet.has(oid) || evoToRemove.has(oid)) return false;
      const osk = matcher.skinsById.get(oid);
      if (String(osk.tier || '').trim() !== 'EVO') return false;
      if (evoFamilyKey(osk) !== fam) return false;
      if (splitEvoFams.has(fam) && (Number.parseInt(osk.evo_level || 1, 10) > 3) !== skHi) return false;
      return true;
    });
    if (sibs.length > 0) {
      sibs.sort(
        (a, b) =>
          Number.parseInt(matcher.skinsById.get(b).evo_level || 1, 10) -
          Number.parseInt(matcher.skinsById.get(a).evo_level || 1, 10)
      );
      evoSiblingsByAnchor.set(sid, sibs);
      for (const oid of sibs) evoToRemove.add(oid);
    }
  }

  if (evoToRemove.size > 0) {
    const finalIds = [];
    for (const oid of allIds) {
      if (evoToRemove.has(oid)) continue;
      finalIds.push(oid);
      if (evoSiblingsByAnchor.has(oid)) finalIds.push(...evoSiblingsByAnchor.get(oid));
    }
    allIds = finalIds;
  }

  if (!matcher.rules.skin_order_map) matcher.rules.skin_order_map = {};
  allIds.forEach((sid, idx) => {
    matcher.skinsById.get(sid).learned_order = idx + 1;
    matcher.rules.skin_order_map[sid] = idx + 1;
  });
  matcher.catalog.custom_order_active = true;
  matcher.rules.custom_order_active = true;
  matcher.rules.custom_order_count = present.length;
  matcher.catalog.skins = allIds.map((sid) => matcher.skinsById.get(sid));
  matcher.skinsById = new Map(matcher.catalog.skins.map((s) => [s.id, s]));

  writeJsonAtomic(CATALOG_PATH, matcher.catalog, 2);
  writeJsonAtomic(RULES_PATH, matcher.rules, 2);
  return { learned: present.length, total: allIds.length };
}
