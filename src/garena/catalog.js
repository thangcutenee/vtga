import fs from 'node:fs';
import path from 'node:path';
import { LQ_CATALOG_DIR } from './config.js';
import { SKIN_OVERRIDES_BY_UNI_ID, canonicalizeHeroName, classifySkinFlags } from './skin-tiers.js';

/**
 * Shared read-only in-memory catalog of Arena of Valor heroes, skins, and items.
 * Loaded once and reused across all concurrent user requests.
 */
export class LqAssetCatalog {
  constructor(catalogDir = LQ_CATALOG_DIR) {
    this.catalogDir = catalogDir;
    this._loaded = false;
    this._heroesById = new Map();
    this._skinsByPair = new Map();
    this._skinsByUni = new Map();
    this._itemsById = new Map();
  }

  ensureLoaded() {
    if (this._loaded) return;
    const readJson = (filename, fallback) => {
      const fp = path.join(this.catalogDir, filename);
      try {
        if (fs.existsSync(fp)) {
          return JSON.parse(fs.readFileSync(fp, 'utf8'));
        }
      } catch {
        // ignore
      }
      return fallback;
    };

    const rawHeroes = readJson('heroes_catalog.json', {});
    for (const [k, v] of Object.entries(rawHeroes)) {
      const hid = Number.parseInt(k, 10);
      if (Number.isFinite(hid)) {
        const name = typeof v === 'object' && v ? v.name : v;
        this._heroesById.set(hid, canonicalizeHeroName(String(name || `Hero #${hid}`)));
      }
    }

    const rawSkins = readJson('skins_catalog.json', []);
    for (const row of rawSkins) {
      const uniId = Number.parseInt(row.uni_id, 10);
      const heroId = Number.parseInt(row.hero_id, 10);
      const skinId = Number.parseInt(row.skin_id, 10);
      const ov = SKIN_OVERRIDES_BY_UNI_ID[uniId];
      const spec = {
        uni_id: uniId,
        hero_id: heroId,
        skin_id: skinId,
        hero_name: canonicalizeHeroName(String((ov && ov.hero_name) || row.hero_name || this._heroesById.get(heroId) || '')),
        skin_name: String((ov && ov.skin_name) || row.skin_name || ''),
        quality: Number.parseInt(row.quality || 0, 10) || 0,
        is_limit: Boolean(ov && 'is_limit' in ov ? ov.is_limit : row.is_limit),
        limit_label: String(row.limit_label || ''),
        limit_qual_pic: String(row.limit_qual_pic || ''),
        limit_label_url: String(row.limit_label_url || ''),
        skin_level: Number.parseInt(row.skin_level || 0, 10) || 0,
        coupons_price: Number.parseInt(row.coupons_price || 0, 10) || 0,
        skin_coin_price: Number.parseInt(row.skin_coin_price || 0, 10) || 0,
        get_path: String(row.get_path || ''),
        show_in_shop: Boolean(row.show_in_shop),
        rank_limit_type: Number.parseInt(ov && 'rank_limit_type' in ov ? ov.rank_limit_type : row.rank_limit_type || 0, 10) || 0,
      };
      this._skinsByPair.set(`${heroId}:${skinId}`, spec);
      this._skinsByUni.set(uniId, spec);
      if (!this._heroesById.has(heroId) && spec.hero_name) {
        this._heroesById.set(heroId, spec.hero_name);
      }
    }

    for (const [uniStr, ov] of Object.entries(SKIN_OVERRIDES_BY_UNI_ID)) {
      const uniId = Number.parseInt(uniStr, 10);
      if (this._skinsByUni.has(uniId)) continue;
      const spec = {
        uni_id: uniId,
        hero_id: ov.hero_id,
        skin_id: ov.skin_id,
        hero_name: canonicalizeHeroName(ov.hero_name),
        skin_name: ov.skin_name,
        quality: 0,
        is_limit: Boolean(ov.is_limit),
        limit_label: '',
        limit_qual_pic: '',
        limit_label_url: '',
        skin_level: 0,
        coupons_price: 0,
        skin_coin_price: 0,
        get_path: 'Nhận từ sự kiện',
        show_in_shop: false,
        rank_limit_type: ov.rank_limit_type || 0,
      };
      this._skinsByPair.set(`${spec.hero_id}:${spec.skin_id}`, spec);
      this._skinsByUni.set(uniId, spec);
    }

    const rawItems = readJson('items_catalog.json', {});
    for (const [k, v] of Object.entries(rawItems)) {
      const iid = Number.parseInt(k, 10);
      if (Number.isFinite(iid)) this._itemsById.set(iid, v);
    }
    this._loaded = true;
  }

  getHeroName(heroId) {
    this.ensureLoaded();
    return this._heroesById.get(Number(heroId)) || `Hero #${heroId}`;
  }

  getSkin(heroId, skinId) {
    this.ensureLoaded();
    return this._skinsByPair.get(`${Number(heroId)}:${Number(skinId)}`) || null;
  }

  getSkinByUniId(uniId) {
    this.ensureLoaded();
    return this._skinsByUni.get(Number(uniId)) || null;
  }

  getItemInfo(itemId) {
    this.ensureLoaded();
    return this._itemsById.get(Number(itemId)) || null;
  }

  static classifySkinTier(spec, { wakeLevel = 0 } = {}) {
    if (wakeLevel > 0) return `Tiến hóa (Bậc ${wakeLevel})`;
    if (!spec) return 'Không rõ (ngoài HeroSkinShop)';
    if (spec.skin_id === 0) return 'Mặc định';
    const lbl = (spec.limit_label || '').toLowerCase();
    if (lbl.includes('paiweisai') || spec.rank_limit_type > 0) return 'Thưởng Hạng';
    const flags = classifySkinFlags(spec.hero_name, spec.skin_name, {
      limitLabel: spec.limit_label,
      limitQualPic: spec.limit_qual_pic,
      limitLabelUrl: spec.limit_label_url,
      couponsPrice: spec.coupons_price,
      getPath: spec.get_path,
      rankLimitType: spec.rank_limit_type,
    });
    if (flags.is_sss) return 'SSS / Tuyệt sắc';
    if (flags.is_anime_vip) return flags.is_ss ? 'Anime VIP (SS/SSS)' : 'Anime VIP';
    if (flags.is_ss) return spec.is_limit ? 'SS Hữu hạn' : 'SS';
    if (flags.is_anime) return 'Anime / Collab';
    if (spec.coupons_price >= 799) return spec.is_limit ? 'Giới hạn / Cao cấp' : 'Cao cấp';
    if (spec.is_limit || (spec.get_path || '').toLowerCase().includes('sự kiện')) return 'Sự kiện / Giới hạn';
    if (spec.coupons_price >= 399) return 'Sử thi';
    return 'Thường / Shop';
  }
}

export const sharedLqCatalog = new LqAssetCatalog();
