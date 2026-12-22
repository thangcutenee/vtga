import { normalizeVi } from './formatters.js';

export const WAVE_ACCESSORIES = [
  {
    id: 'wave_liliana',
    skinId: 'skin_0014',
    matchRe: /liliana.*wave/i,
    name: 'PK Liliana WaVe',
    image: '/data/accessories/wave_liliana.jpg',
  },
  {
    id: 'wave_sinestrea',
    skinId: 'skin_0034',
    matchRe: /sinestr.*wave/i,
    name: 'PK Sinestrea WaVe',
    image: '/data/accessories/wave_sinestrea.jpg',
  },
  {
    id: 'wave_yena',
    skinId: 'skin_0029',
    matchRe: /yena.*wave/i,
    name: 'PK Yena WaVe',
    image: '/data/accessories/wave_yena.jpg',
  },
];

export function getWaveAccForSkin(sk) {
  if (!sk) return null;
  return (
    WAVE_ACCESSORIES.find(
      (wa) => sk.library_id === wa.skinId || sk.id === wa.skinId || wa.matchRe.test(sk.name || '')
    ) || null
  );
}

export const TIER_LABELS = {
  SSS: 'SSS',
  SSS_PURE: 'SSS (Đầu)',
  SSS_YELLOW: 'SSS (Tag Vàng)',
  EVO: 'Tiến Hóa',
  SS: 'Bậc SS',
  KHAC: 'Skin Sự Kiện',
  SSM: 'Sổ Sứ Mệnh',
  'S+NU': 'Bậc S+ Nữ',
  'S+NAM': 'Bậc S+ Nam',
  S: 'Bậc S',
  A: 'Bậc A',
};

export const DEFAULT_SKIN_TAGS = [
  { id: 'SSS', name: 'SSS (Đầu)', vip: true },
  { id: 'SSS_YELLOW', name: 'SSS (Tag SS Vàng)', vip: true },
  { id: 'EVO', name: 'Tiến Hóa (EVO)', vip: true },
  { id: 'SS', name: 'Bậc SS', vip: true },
  { id: 'KHAC', name: 'Skin Sự Kiện', vip: false },
  { id: 'SSM', name: 'Sổ Sứ Mệnh', vip: false },
  { id: 'S+NU', name: 'Bậc S+ Nữ', vip: false },
  { id: 'S+NAM', name: 'Bậc S+ Nam', vip: false },
  { id: 'S', name: 'Bậc S', vip: false },
  { id: 'A', name: 'Bậc A', vip: false },
];

export const BAG_ITEM_DEFS = [
  { key: 'da_quy', qtyProp: 'daQuyQty', label: 'Số lượng Đá Quý', shortLabel: 'Đá Quý', image: '/data/items/da_quy.png' },
  { key: 'the_doi_ten', qtyProp: 'theDoiTenQty', label: 'Số Thẻ Đổi Tên', shortLabel: 'Thẻ Đổi Tên', image: '/data/items/the_doi_ten.png' },
  { key: 'gts_xanh', qtyProp: 'gtsXanhQty', label: 'Giấy Tuyệt Sắc Xanh', shortLabel: 'GTS Xanh', image: '/data/items/gts_xanh.png' },
  { key: 'gts_hong', qtyProp: 'gtsHongQty', label: 'Giấy Tuyệt Sắc Hồng', shortLabel: 'GTS Hồng', image: '/data/items/gts_hong.png' },
];

export const MIN_VIP_CARD_QH = 10000;

export function parseVipQh(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  const kMatch = s.match(/^(\d+(?:[.,]\d+)?)k$/);
  if (kMatch) return Math.round(parseFloat(kMatch[1].replace(',', '.')) * 1000);
  const digits = s.replace(/[^0-9]/g, '');
  return digits ? parseInt(digits, 10) : null;
}

export function resolveVipInfo(qhRaw) {
  const qh = parseVipQh(qhRaw);
  if (qh === null || qh < MIN_VIP_CARD_QH) return null;
  if (qh < 20000) return { level: 7, cap: 20000, image: '/data/vip/vip_7.jpg', text: `${qh}/20000`, qh };
  if (qh < 50000) return { level: 8, cap: 50000, image: '/data/vip/vip_8.png', text: `${qh}/50000`, qh };
  if (qh < 100000) return { level: 9, cap: 100000, image: '/data/vip/vip_9.jpg', text: `${qh}/100000`, qh };
  return { level: 10, cap: 100000, image: '/data/vip/vip_10.jpg', text: `${qh}/100000`, qh };
}

export const RANK_TAG_OPTIONS = Object.freeze([
  { id: 'chien_than', label: 'Chiến Thần', shortLabel: 'C.Thần', image: '/rank_tags/chien_than.png' },
  { id: 'chien_tuong', label: 'Chiến Tướng', shortLabel: 'C.Tướng', image: '/rank_tags/chien_tuong.png' },
  { id: 'thach_dau', label: 'Thách Đấu', shortLabel: 'T.Đấu', image: '/rank_tags/thach_dau.png' },
]);

export function resolveRankTagInfo(rawId) {
  const key = String(rawId || '').trim().toLowerCase();
  if (!key) return null;
  const found = RANK_TAG_OPTIONS.find((x) => x.id === key);
  return found ? { id: found.id, label: found.label, shortLabel: found.shortLabel, image: found.image } : null;
}

export function getEffectiveSkinTagId(sk, skinTags = DEFAULT_SKIN_TAGS) {
  if (!sk) return '';
  const tags = Array.isArray(skinTags) && skinTags.length ? skinTags : DEFAULT_SKIN_TAGS;
  if (sk.tier === 'SSS' && sk.yellow_ss_tag && tags.some((t) => t.id === 'SSS_YELLOW')) {
    return 'SSS_YELLOW';
  }
  if (sk.tier === 'SSS_PURE' && !tags.some((t) => t.id === 'SSS_PURE') && tags.some((t) => t.id === 'SSS')) {
    return 'SSS';
  }
  return String(sk.tier || '').trim();
}

export function getTagLabel(tagId, skinTags = DEFAULT_SKIN_TAGS) {
  const id = String(tagId || '').trim();
  if (!id) return '';
  const tags = Array.isArray(skinTags) && skinTags.length ? skinTags : DEFAULT_SKIN_TAGS;
  const found = tags.find((t) => t.id === id);
  return found ? found.name : '';
}

export function isProtectedVipSkin(sk, skinTags = DEFAULT_SKIN_TAGS) {
  if (!sk) return false;
  if (sk.pinned) return true;
  const tags = Array.isArray(skinTags) && skinTags.length ? skinTags : DEFAULT_SKIN_TAGS;
  const effId = getEffectiveSkinTagId(sk, tags);
  const found = tags.find((t) => t.id === effId);
  if (found) return Boolean(found.vip);
  return ['SSS', 'SSS_PURE', 'SSS_YELLOW', 'EVO', 'SS'].includes(String(sk.tier || ''));
}

export function isSssOrAboveSkin(sk, skinTags = DEFAULT_SKIN_TAGS) {
  if (!sk) return false;
  const tier = String(sk.tier || '');
  if (tier.startsWith('SSS')) return true;
  const tags = Array.isArray(skinTags) && skinTags.length ? skinTags : DEFAULT_SKIN_TAGS;
  const sssIdx = tags.findIndex((t) => t.id === 'SSS');
  const effIdx = tags.findIndex((t) => t.id === getEffectiveSkinTagId(sk, tags));
  return sssIdx !== -1 && effIdx !== -1 && effIdx <= sssIdx;
}

export function getKnownEvoFamilyKey(sk) {
  if (!sk) return '';
  const idStr = String(sk.library_id || sk.skin_id || sk.id || '').toLowerCase();
  const raw = normalizeVi(`${sk.name || ''} ${sk.hero || ''} ${idStr}`);
  if (
    idStr.startsWith('evo_van_xathan') ||
    idStr === 'skin_0707' ||
    (/\bvalhein\b/.test(raw) && /\b(?:xa than|kagutsuchi)\b/.test(raw))
  ) {
    return 'valhein_xathan';
  }
  if (
    idStr.startsWith('evo_nak_sieuviet') ||
    idStr === 'skin_0708' ||
    idStr === 'skin_0114' ||
    (/\bnakroth\b/.test(raw) && /\bsieu viet\b/.test(raw))
  ) {
    return 'nakroth_sieuviet';
  }
  if (
    idStr.startsWith('evo_khi_nhocti') ||
    idStr === 'skin_0706' ||
    (/\b(?:ngo khong|wukong)\b/.test(raw) && /\b(?:nhoc ti|nhoc ty|tieu bao|ba dao)\b/.test(raw))
  ) {
    return 'ngokhong_nhocti';
  }
  if (
    idStr.startsWith('evo_butter_tanthe') ||
    idStr === 'skin_0134' ||
    (/\bbutterfly\b/.test(raw) && /\b(?:binh minh|tan the)\b/.test(raw))
  ) {
    return 'butterfly_tanthe';
  }
  return '';
}

export function getEvoFamilyKey(sk) {
  const known = getKnownEvoFamilyKey(sk);
  if (known) return known;
  const raw = normalizeVi(`${sk?.name || ''} ${sk?.library_id || ''} ${sk?.id || ''}`);
  return raw
    .replace(/\bbac\s*(max|iv|iii|ii|i|v|[1-6])\b/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export const SPECIAL_SPLIT_EVO_FAMILIES = [
  'butterfly_tanthe',
  'nakroth_sieuviet',
  'valhein_xathan',
  'ngokhong_nhocti',
];

export function isSpecialSplitEvoSkin(sk) {
  if (!sk) return false;
  if (!isEvoSkin(sk)) return false;
  return SPECIAL_SPLIT_EVO_FAMILIES.includes(getEvoFamilyKey(sk));
}

export const EVO_ROMAN_LABELS = Object.freeze({
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'MAX',
});

export function isEvoSkin(sk) {
  if (!sk) return false;
  return (
    sk.tier === 'EVO' ||
    Boolean(sk.evo_badge) ||
    (Number.isFinite(Number(sk.evo_level)) && Number(sk.evo_level) >= 1) ||
    Boolean(getKnownEvoFamilyKey(sk))
  );
}

export function resolveSkinEvoLevel(sk) {
  if (!sk) return 1;
  // 1. Explicit badge wins if set (e.g. user changed level in editor)
  const badge = String(sk.evo_badge || '').trim().toLowerCase();
  if (badge) {
    if (badge.includes('max') || badge.endsWith('_6')) return 6;
    const bm = /(\d)$/.exec(badge);
    if (bm) return Math.min(6, Math.max(1, Number(bm[1])));
  }

  // 2. Explicit numeric evo_level from catalog / scanner / Garena
  if (Number.isFinite(Number(sk.evo_level)) && Number(sk.evo_level) >= 1) {
    return Math.min(6, Math.max(1, Math.trunc(Number(sk.evo_level))));
  }

  // 3. Catalog ID pattern (e.g. evo_nak_sieuviet_max, evo_van_xathan_3)
  const libId = String(sk.library_id || sk.id || '').toLowerCase();
  if (/_max$/.test(libId)) return 6;
  const lm = /_(?:lv)?([1-6])$/.exec(libId);
  if (lm) return Math.min(6, Math.max(1, Number(lm[1])));

  // 4. Normalized display name (handles Vietnamese diacritics reliably: Bậc I..V, Bậc MAX, Lv.3)
  const normName = normalizeVi(sk.name || '');
  const nm = /\b(?:bac|lv\.?|level|evo)\s*(max|iv|iii|ii|i|v|[1-6])\b/i.exec(normName);
  if (nm) {
    const map = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, max: 6, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6 };
    return map[nm[1].toLowerCase()] || 1;
  }
  if (/\bmax\b/i.test(normName)) return 6;
  return 1;
}

export function computeSkinSortScore(sk, catalogContext = {}) {
  const tags = Array.isArray(catalogContext.skinTags) && catalogContext.skinTags.length
    ? catalogContext.skinTags
    : DEFAULT_SKIN_TAGS;
  const customOrderActive = Boolean(catalogContext.customOrderActive);
  const catalogSkins = catalogContext.skins || [];

  if (sk.pinned) {
    return -1_000_000 + Number(sk.pin_order || 0);
  }

  const evoLvl = resolveSkinEvoLevel(sk);
  if (isSpecialSplitEvoSkin(sk) && evoLvl > 3) {
    const famOrd = Math.max(0, SPECIAL_SPLIT_EVO_FAMILIES.indexOf(getEvoFamilyKey(sk)));
    return -500_000 + (6 - Math.min(6, evoLvl)) * 100 + famOrd;
  }

  const effId = getEffectiveSkinTagId(sk, tags);
  const tagIdxRaw = tags.findIndex((t) => t.id === effId);
  const tagIdx = tagIdxRaw === -1 ? tags.length + 2 : tagIdxRaw;

  if (customOrderActive) {
    if (Number.isFinite(Number(sk.learned_order)) && Number(sk.learned_order) > 0) {
      return Number(sk.learned_order);
    }
    let maxTagOrd = (tagIdx + 1) * 1000;
    for (const c of catalogSkins) {
      if (getEffectiveSkinTagId(c, tags) === effId && Number(c.learned_order) > 0) {
        if (Number(c.learned_order) > maxTagOrd) maxTagOrd = Number(c.learned_order);
      }
    }
    return maxTagOrd + 0.5;
  }

  const rawTier = String(sk.tier || '');
  const learned = Number.isFinite(Number(sk.learned_order)) ? Number(sk.learned_order) : 45_000;
  return (
    (tagIdx + 1) * 100_000 +
    (rawTier === 'EVO' ? (6 - evoLvl) * 1000 : 0) +
    Math.min(89_999, Math.max(0, learned))
  );
}

export function applySkinClusters(sortedList, skinClusters = []) {
  if (!Array.isArray(sortedList) || sortedList.length < 2) return [...sortedList];
  if (!Array.isArray(skinClusters) || skinClusters.length === 0) return [...sortedList];

  let arr = [...sortedList];
  const lockedUids = new Set();

  for (const cl of skinClusters) {
    if (!cl || cl.enabled === false) continue;
    if (!Array.isArray(cl.skin_ids) || cl.skin_ids.length < 2) continue;

    const orderMap = new Map();
    for (let i = 0; i < cl.skin_ids.length; i++) {
      orderMap.set(String(cl.skin_ids[i]), i);
    }

    const matchedItems = [];
    for (const sk of arr) {
      const libId = String(sk.library_id || sk.id || '');
      if (!orderMap.has(libId)) continue;
      if (sk.pinned) continue;
      if (sk.selected === false) continue;
      const uid = sk.uid || libId;
      if (lockedUids.has(uid)) continue;
      matchedItems.push(sk);
    }

    if (matchedItems.length < 2) continue;

    const anchorIdx = arr.findIndex((sk) => matchedItems.includes(sk));

    matchedItems.sort((a, b) => {
      const la = String(a.library_id || a.id || '');
      const lb = String(b.library_id || b.id || '');
      return orderMap.get(la) - orderMap.get(lb);
    });

    const matchedSet = new Set(matchedItems);
    for (const sk of matchedItems) lockedUids.add(sk.uid || String(sk.library_id || sk.id || ''));

    const nextArr = [];
    for (let i = 0; i < arr.length; i++) {
      if (i === anchorIdx) {
        for (const sk of matchedItems) nextArr.push(sk);
      }
      if (!matchedSet.has(arr[i])) nextArr.push(arr[i]);
    }
    arr = nextArr;
  }

  return arr;
}

export function sortSkinsList(list, catalogContext = {}) {
  const sorted = [...list].sort((a, b) => {
    const sa = computeSkinSortScore(a, catalogContext);
    const sb = computeSkinSortScore(b, catalogContext);
    if (sa !== sb) return sa - sb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });
  if (Array.isArray(catalogContext?.skinClusters) && catalogContext.skinClusters.length > 0) {
    return applySkinClusters(sorted, catalogContext.skinClusters);
  }
  return sorted;
}

export function vecL1Dist(v1, v2) {
  if (!Array.isArray(v1) || !Array.isArray(v2) || v1.length === 0 || v1.length !== v2.length) {
    return 999;
  }
  let sum = 0;
  for (let i = 0; i < v1.length; i++) {
    sum += Math.abs(v1[i] - v2[i]);
  }
  return sum / v1.length;
}
