/**
 * Exact client-side poster layout & 100%-exact-fit row-splitting algorithms (Rule 8 + Inline Top Items).
 * Supports 3 layout shapes: 'vuong' (Square), 'chu_nhat' (Rectangle), and 'tu_dong' (Auto),
 * guaranteeing 0 empty trailing slots on the final row.
 */

export const QUICK_LIMIT_CHIPS = [
  { label: 'Lấy tất cả', value: '' },
  { label: '65', value: '65' },
  { label: '91', value: '91' },
  { label: '100', value: '100' },
  { label: '115', value: '115' },
  { label: '133', value: '133' },
  { label: '155', value: '155' },
  { label: '171', value: '171' },
  { label: '202', value: '202' },
  { label: '220', value: '220' },
  { label: '245', value: '245' },
  { label: '250', value: '250' },
];

export const FORMULA_PRESETS = [
  { value: '6', label: 'Form 6 - 9 - 10 (Siêu cao / Nhiều hàng ~40-120)' },
  { value: '8', label: 'Form 8 - 11 - 12 (Cao / Nhiều hàng ~60-180)' },
  { value: '10', label: 'Form 10 - 13 - 14 (Acc ít skin ~50-75)' },
  { value: '12', label: 'Form 12 - 15 - 16 (Acc vừa ~75-110)' },
  { value: '14', label: 'Form 14 - 17 - 18 (Acc khá ~110-150)' },
  { value: '16', label: 'Form 16 - 19 - 20 (Mặc định chuẩn ~150-210)' },
  { value: '19', label: 'Form 19 - 22 - 23 (Acc lớn ~210-280)' },
  { value: '22', label: 'Form 22 - 25 - 26 (Acc khủng ~280-360)' },
  { value: '24', label: 'Form 24 - 27 - 28 (Acc siêu khủng ~360-440)' },
  { value: '26', label: 'Form 26 - 29 - 30 (Acc full kho 450+)' },
  { value: 'custom', label: 'Tự nhập N tuỳ chỉnh...' },
];

export const LAYOUT_SHAPE_META = Object.freeze({
  vuong: { key: 'vuong', label: 'Cao', minAspect: 0.36, maxAspect: 1.05, targetAspect: 0.68 },
  chu_nhat: { key: 'chu_nhat', label: 'Dài', minAspect: 1.25, maxAspect: 2.85, targetAspect: 1.80 },
  tu_dong: { key: 'tu_dong', label: 'Tự động', minAspect: 0.55, maxAspect: 2.45, targetAspect: 1.15 },
});

export function normalizeFrameShape(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'vuong' || s === 'cao') return 'vuong';
  if (s === 'chu_nhat' || s === 'dai') return 'chu_nhat';
  if (s === 'tu_dong') return 'tu_dong';
  return 'chu_nhat';
}

export function getShapeLabel(shape) {
  return LAYOUT_SHAPE_META[normalizeFrameShape(shape)]?.label || 'Dài';
}

export const DEFAULT_TOP_ZONE_ORDER = ['vip_card', 'rank_tag', 'top_tinh', 'bag_items', 'effect', 'evo_wheel'];

export function computeInlineTopCols(
  baseN,
  {
    activeTop = [],
    activeVip = null,
    activeRankTag = null,
    activeEffCount = 0,
    activeWheelsCount = 0,
    activeBagItemsCount = 0,
    topZoneOrder = DEFAULT_TOP_ZONE_ORDER,
    optShowProfile = true,
    cardWidth = 225,
    blockGapPx = 9,
  } = {}
) {
  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const hasBagCard = Number(activeBagItemsCount) > 0;
  const hasRankTag = Boolean(activeRankTag && activeRankTag.image);
  const totalItems =
    activeTop.length +
    (activeVip ? 1 : 0) +
    (hasRankTag ? 1 : 0) +
    (hasBagCard ? 1 : 0) +
    activeEffCount +
    activeWheelsCount;
  if (totalItems === 0 || !optShowProfile) return 0;

  const cardW = Math.max(150, Math.min(320, Number(cardWidth) || 225));
  const cardH = Math.round(cardW * (539 / 382));
  const blockSep = Math.max(0, Math.min(60, Number(blockGapPx ?? 9))) + 12;
  const effGap = 6;
  const fullCols = n + 4;
  const row1Cols = n + 3;
  const innerW = fullCols * cardW;

  const zoneItems = {
    vip_card: activeVip
      ? [{ zone: 'vip_card', w: Math.max(24, Math.round(cardH * (283 / 343))) }]
      : [],
    rank_tag: hasRankTag ? [{ zone: 'rank_tag', w: Math.max(24, Math.round(cardH * 0.71)) }] : [],
    top_tinh: activeTop.map((t) => ({
      zone: 'top_tinh',
      w: Math.max(24, Math.round(cardH * (Number(t.aspect) || 0.72))),
    })),
    bag_items: hasBagCard
      ? [
          {
            zone: 'bag_items',
            w: Math.max(24, Math.round(cardH * (Number(activeBagItemsCount) <= 2 ? 0.71 : 1.06))),
          },
        ]
      : [],
    effect: Array.from({ length: activeEffCount }, () => ({
      zone: 'effect',
      w: Math.max(24, Math.round(cardH * 1.68)),
    })),
    evo_wheel: Array.from({ length: activeWheelsCount }, () => ({
      zone: 'evo_wheel',
      w: cardH,
    })),
  };

  const normalizedOrder = Array.isArray(topZoneOrder) ? topZoneOrder : DEFAULT_TOP_ZONE_ORDER;
  const seen = new Set();
  const items = [];
  for (const zone of normalizedOrder) {
    if (!zoneItems[zone] || seen.has(zone)) continue;
    seen.add(zone);
    items.push(...zoneItems[zone]);
  }
  for (const zone of DEFAULT_TOP_ZONE_ORDER) {
    if (!seen.has(zone) && zoneItems[zone]) {
      seen.add(zone);
      items.push(...zoneItems[zone]);
    }
  }

  let zb = 0;
  let eg = 0;
  for (let i = 1; i < items.length; i++) {
    if (items[i].zone !== items[i - 1].zone) zb++;
    if (items[i].zone === 'effect' && items[i - 1].zone === 'effect') eg++;
  }

  const natWAll = items.reduce((acc, it) => acc + it.w, 0) + zb * blockSep + eg * effGap;
  const kAll = Math.max(1, Math.ceil((natWAll + 2 * blockSep) / Math.max(cardW, 1)));
  if (natWAll < innerW * 0.78 && kAll <= Math.max(1, row1Cols - 2)) {
    return kAll;
  }

  const inlineKeep = items.filter((it) => ['vip_card', 'bag_items', 'evo_wheel'].includes(it.zone));
  const topBarZones = items.filter((it) => ['rank_tag', 'top_tinh', 'effect'].includes(it.zone));
  if (inlineKeep.length > 0 && topBarZones.length > 0) {
    let zbInl = 0;
    for (let i = 1; i < inlineKeep.length; i++) {
      if (inlineKeep[i].zone !== inlineKeep[i - 1].zone) zbInl++;
    }
    const inlW = inlineKeep.reduce((acc, it) => acc + it.w, 0) + zbInl * blockSep;
    return Math.min(
      Math.max(1, row1Cols - 2),
      Math.max(1, Math.ceil((inlW + 2 * blockSep) / Math.max(cardW, 1)))
    );
  }
  return 0;
}

/**
 * Estimates final rendered poster dimensions & width/height aspect ratio for a (baseN, totalRows) layout.
 */
/**
 * Balanced maximum horizontal TLT cards that fit clearly on one row without squishing text.
 * Targets row height around ~0.95..1.05x skin card height (12 cols -> 4, 16 -> 5, 20 -> 6, 24 -> 7).
 */
export function computeMaxHorizontalTltCount(baseN) {
  const fullCols = Math.max(5, Math.min(32, Number(baseN) || 16)) + 4;
  return Math.max(2, Math.floor(fullCols / 3.2 + 0.45));
}

export function estimatePosterGeometry(
  baseN,
  totalRows,
  {
    cardWidth = 225,
    rowGapPx = 24,
    tltGapPx = 24,
    outerMarginPx = 12,
    hasTopBanner = false,
    bannerAspect = 0.46,
    hasExtraTopBar = false,
    uaThichCount = 0,
    tltHorizontal = false,
  } = {}
) {
  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const rows = Math.max(1, Math.trunc(Number(totalRows) || 1));
  const cardW = Math.max(150, Math.min(320, Number(cardWidth) || 225));
  const cardH = Math.round(cardW * (539 / 382));
  const rowSep = Math.max(0, Math.min(100, Number(rowGapPx ?? 24))) + 12;
  const tltSep = Math.max(0, Math.min(100, Number(tltGapPx ?? 24))) + 12;
  const pad = Math.max(0, Math.min(60, Number(outerMarginPx ?? 12))) + 14;

  const fullCols = n + 4;
  const innerW = fullCols * cardW;
  let totalH = pad * 2 + rows * cardH + Math.max(0, rows - 1) * rowSep;

  if (hasTopBanner) {
    const bH = Math.max(120, Math.round(innerW * (Number(bannerAspect) || 0.46)));
    totalH += bH + rowSep;
  }
  if (hasExtraTopBar) {
    totalH += Math.round(cardH * 0.85) + rowSep;
  }
  if (uaThichCount > 0) {
    let utH;
    if (tltHorizontal) {
      const fitH = Math.max(80, Math.round(innerW / Math.max(uaThichCount * 2.30, 0.1)));
      utH = Math.min(Math.round(cardH * 1.35), fitH);
    } else {
      utH =
        uaThichCount >= 3
          ? Math.max(80, Math.min(Math.round(cardH * 1.4), Math.round(innerW / Math.max(uaThichCount * 0.78, 0.1))))
          : Math.round(cardH * 1.25);
    }
    totalH += tltSep + utH;
  }

  const totalW = innerW + pad * 2;
  const gridH = pad * 2 + rows * cardH + Math.max(0, rows - 1) * rowSep;
  return {
    width: totalW,
    height: totalH,
    aspect: totalW / Math.max(1, totalH),
    gridAspect: totalW / Math.max(1, gridH),
  };
}

/**
 * Generates all 100%-exact-fit (zero empty trailing slots) layout candidates for a given shape mode.
 * Each candidate guarantees: Row 2 has baseN skins, Row 1 has (baseN + 3 - inlineTopCols) skins,
 * and every subsequent row has exactly (baseN + 4) skins — 0 gaps!
 */
export function generateLayoutCandidates(
  shapeMode = 'vuong',
  {
    showProfile = true,
    activeTop = [],
    activeVip = null,
    activeRankTag = null,
    activeEffCount = 0,
    activeWheelsCount = 0,
    activeBagItemsCount = 0,
    topZoneOrder = DEFAULT_TOP_ZONE_ORDER,
    cardWidth = 225,
    blockGapPx = 9,
    rowGapPx = 24,
    tltGapPx = 24,
    outerMarginPx = 12,
    hasTopBanner = false,
    uaThichCount = 0,
    minBaseN = 5,
    maxBaseN = 32,
    minRows = 2,
    maxRows = 26,
    includeRowVariants = false,
  } = {}
) {
  const shape = normalizeFrameShape(shapeMode);
  const meta = LAYOUT_SHAPE_META[shape];
  const hasTopItems =
    activeTop.length +
      (activeVip ? 1 : 0) +
      (activeRankTag ? 1 : 0) +
      (Number(activeBagItemsCount) > 0 ? 1 : 0) +
      activeEffCount +
      activeWheelsCount >
    0;

  const byKey = new Map();
  const rStart = showProfile ? Math.max(2, minRows) : Math.max(1, minRows);

  for (let n = minBaseN; n <= maxBaseN; n++) {
    const fullCols = n + 4;
    const inlineK = showProfile
      ? computeInlineTopCols(n, {
          activeTop,
          activeVip,
          activeEffCount,
          activeWheelsCount,
          activeBagItemsCount,
          topZoneOrder,
          optShowProfile: true,
          cardWidth,
          blockGapPx,
        })
      : 0;
    const row1Cap = showProfile ? Math.max(0, n + 3 - inlineK) : 0;
    const hasExtraTopBar = hasTopItems && inlineK === 0;

    for (let rows = rStart; rows <= maxRows; rows++) {
      const skinSlots = showProfile
        ? n + row1Cap + (rows - 2) * fullCols
        : rows * fullCols;

      if (skinSlots <= 0) continue;

      const geo = estimatePosterGeometry(n, rows, {
        cardWidth,
        rowGapPx,
        tltGapPx,
        outerMarginPx,
        hasTopBanner,
        hasExtraTopBar,
        uaThichCount,
      });

      const evalAspect = shape === 'chu_nhat' || shape === 'vuong' ? geo.gridAspect : geo.aspect;
      if (evalAspect < meta.minAspect || evalAspect > meta.maxAspect) continue;

      const dist = Math.abs(evalAspect - meta.targetAspect);
      const dedupKey = includeRowVariants ? `${skinSlots}_${rows}` : skinSlots;
      const prev = byKey.get(dedupKey);
      if (!prev || dist < prev._dist) {
        byKey.set(dedupKey, {
          skinSlots,
          rows,
          baseN: n,
          row1Cap,
          row2Cap: showProfile ? n : 0,
          fullCols,
          inlineTopCols: inlineK,
          formula: showProfile ? `${n} - ${n + 3} - ${fullCols}` : `${fullCols} cột đều`,
          aspect: Number(geo.aspect.toFixed(2)),
          width: geo.width,
          height: geo.height,
          shapeMode: shape,
          _dist: dist,
        });
      }
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => a.skinSlots - b.skinSlots || a.rows - b.rows)
    .map(({ _dist, ...rest }) => rest);
}

/**
 * Picks the largest 100%-exact-fit layout candidate whose skinSlots <= availableSkinCount
 * for the requested shapeMode. Guarantees ZERO empty trailing slots on the final row.
 */
export function snapToExactFitLayout(availableSkinCount, shapeMode = 'chu_nhat', opts = {}) {
  const maxSkins = Math.max(0, Math.trunc(Number(availableSkinCount || 0)));
  if (maxSkins === 0) return null;

  const shape = normalizeFrameShape(shapeMode);
  const candidates = generateLayoutCandidates(shape, opts);

  let best = null;
  for (const c of candidates) {
    if (c.skinSlots <= maxSkins) {
      best = c;
    } else {
      break;
    }
  }
  if (best) return best;

  // Fallback for very small accounts (below smallest candidate of selected shape)
  const autoCandidates = shape !== 'tu_dong' ? generateLayoutCandidates('tu_dong', opts) : candidates;
  for (const c of autoCandidates) {
    if (c.skinSlots <= maxSkins) {
      best = c;
    } else {
      break;
    }
  }
  if (best) return best;

  // Ultra-small accounts (< smallest 2-row showProfile grid): find best small exact fit with wider aspect bounds
  const wideCandidates = generateLayoutCandidates('tu_dong', {
    ...opts,
    minBaseN: 5,
    maxBaseN: 32,
    minRows: 1,
    maxRows: 4,
  });
  for (const c of wideCandidates) {
    if (c.skinSlots <= maxSkins) {
      best = c;
    } else {
      break;
    }
  }
  if (best) return best;

  // Absolute fallback when showProfile=true and skin count is tiny (e.g. 1-12 skins)
  const showProfile = opts.showProfile !== false;
  const fallbackN = Math.max(5, Math.min(12, maxSkins));
  return {
    skinSlots: maxSkins,
    rows: showProfile ? (maxSkins > fallbackN ? 2 : 1) : 1,
    baseN: fallbackN,
    row1Cap: showProfile ? Math.max(0, maxSkins - fallbackN) : 0,
    row2Cap: showProfile ? Math.min(maxSkins, fallbackN) : 0,
    fullCols: fallbackN + 4,
    inlineTopCols: 0,
    formula: showProfile ? `${fallbackN} - ${fallbackN + 3} - ${fallbackN + 4}` : `${fallbackN + 4} cột đều`,
    aspect: 1.5,
    width: 0,
    height: 0,
    shapeMode: shape,
  };
}

/**
 * Generates curated quick-pick chip counts for HubView matching the active shape ('chu_nhat' | 'vuong'),
 * every single chip being a 100%-exact-fit skin count!
 */
export function getQuickChipsForShape(shapeMode = 'chu_nhat', opts = {}) {
  const shape = normalizeFrameShape(shapeMode);
  const candidates = generateLayoutCandidates(shape, opts);
  const targets =
    shape === 'chu_nhat'
      ? [30, 45, 55, 65, 75, 85, 95, 110, 125, 140, 155, 175, 195, 220, 250, 285, 325, 370, 420]
      : [35, 50, 65, 80, 100, 120, 140, 165, 190, 220, 250, 285, 325, 370, 420];
  const picked = new Set();
  const chips = [{ label: 'Lấy tất cả', value: '' }];

  for (const t of targets) {
    let closest = null;
    let bestDiff = 1e9;
    for (const c of candidates) {
      const d = Math.abs(c.skinSlots - t);
      if (d < bestDiff && !picked.has(c.skinSlots)) {
        bestDiff = d;
        closest = c;
      }
    }
    if (closest && bestDiff <= 18) {
      picked.add(closest.skinSlots);
    }
  }

  const sortedCounts = Array.from(picked).sort((a, b) => a - b);
  for (const cnt of sortedCounts) {
    chips.push({ label: String(cnt), value: String(cnt) });
  }
  return chips;
}

export function autoCalculateOptimalBaseN(
  activeSkinCount,
  showProfile,
  shape = 'chu_nhat',
  inlineColsFn = () => 0,
  extraGeoOpts = {}
) {
  if (activeSkinCount <= 0) return 12;
  const normShape = normalizeFrameShape(shape);
  const targetAspect = LAYOUT_SHAPE_META[normShape]?.targetAspect || 1.88;

  let bestN = 12;
  let bestScore = 1e9;

  for (let n = 5; n <= 32; n++) {
    const fullCols = n + 4;
    let totalRows = 0;
    let remainder = 0;

    if (showProfile) {
      const topCap = n + Math.max(0, n + 3 - inlineColsFn(n));
      if (activeSkinCount <= topCap) {
        totalRows = 2;
        remainder = topCap - activeSkinCount;
      } else {
        const rem = activeSkinCount - topCap;
        totalRows = 2 + Math.ceil(rem / fullCols);
        const last = rem % fullCols;
        remainder = last === 0 ? 0 : fullCols - last;
      }
    } else {
      totalRows = Math.max(1, Math.ceil(activeSkinCount / fullCols));
      const last = activeSkinCount % fullCols;
      remainder = last === 0 ? 0 : fullCols - last;
    }

    const geo = estimatePosterGeometry(n, totalRows, extraGeoOpts);
    const remPenalty = remainder === 0 ? 0 : remainder <= 2 ? remainder * 4.5 : remainder * 8.0;
    const score = Math.abs(geo.aspect - targetAspect) * 18 + remPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestN = n;
    }
  }
  return bestN;
}

export function splitSkinsForLayout(activeSkins, baseN, showProfile, inlineTopCols = 0) {
  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const fullCols = n + 4;
  const row1Cap = Math.max(0, n + 3 - inlineTopCols);

  if (!showProfile) {
    const fullRows = [];
    for (let i = 0; i < activeSkins.length; i += fullCols) {
      fullRows.push({
        startIndex: i,
        cap: fullCols,
        items: activeSkins.slice(i, i + fullCols),
      });
    }
    return {
      row1Cap: 0,
      row2Cap: 0,
      fullCols,
      r2Skins: [],
      r1Skins: [],
      fullRows,
    };
  }

  const r2Skins = activeSkins.slice(0, n);
  const r1Skins = activeSkins.slice(n, n + row1Cap);
  const rem = activeSkins.slice(n + row1Cap);
  const fullRows = [];
  for (let i = 0; i < rem.length; i += fullCols) {
    fullRows.push({
      startIndex: n + row1Cap + i,
      cap: fullCols,
      items: rem.slice(i, i + fullCols),
    });
  }

  return {
    row1Cap,
    row2Cap: n,
    fullCols,
    r2Skins,
    r1Skins,
    fullRows,
  };
}

/**
 * Converts a splitSkinsForLayout result into visual top-to-bottom rows as rendered on the poster:
 * [Row 1 (next to Avatar/Top), Row 2 (next to InfoBox), Row 3+, ...]
 */
export function buildVisualSkinRows(split, showProfile) {
  if (!split) return [];
  if (!showProfile) {
    return (split.fullRows || []).map((r, idx) => ({
      rowKey: `uni_${idx}`,
      kind: 'full',
      cap: r.cap,
      items: r.items || [],
    }));
  }

  const rows = [];
  if ((split.r1Skins || []).length > 0) {
    rows.push({
      rowKey: 'r1',
      kind: 'r1',
      cap: split.row1Cap,
      items: split.r1Skins,
    });
  }
  if ((split.r2Skins || []).length > 0) {
    rows.push({
      rowKey: 'r2',
      kind: 'r2',
      cap: split.row2Cap,
      items: split.r2Skins,
    });
  }
  for (let i = 0; i < (split.fullRows || []).length; i++) {
    const r = split.fullRows[i];
    if ((r.items || []).length > 0) {
      rows.push({
        rowKey: `full_${i}`,
        kind: 'full',
        cap: r.cap,
        items: r.items,
      });
    }
  }
  return rows;
}

/**
 * Exact inverse of visual top-to-bottom ordering back into Rule 8 activeSkins order:
 * Visual order = [r1, r2, fullRows...] -> Rule 8 order = [r2, r1, fullRows...].
 * Guarantees 1-to-1 fidelity between direct manipulation on the poster and Rule 8 rendering!
 */
export function visualOrderToRule8Order(visualList, baseN, showProfile, inlineTopCols = 0) {
  const list = Array.isArray(visualList) ? [...visualList] : [];
  if (!showProfile) return list;

  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const row1Cap = Math.max(0, n + 3 - inlineTopCols);
  const r2Len = Math.min(list.length, n);
  const r1Len = Math.min(Math.max(0, list.length - r2Len), row1Cap);

  const newR1 = list.slice(0, r1Len);
  const newR2 = list.slice(r1Len, r1Len + r2Len);
  const newRest = list.slice(r1Len + r2Len);
  return [...newR2, ...newR1, ...newRest];
}

function nudgeLinearArray(arr, selSet, direction) {
  let changed = false;
  if (direction === 'left') {
    for (let i = 1; i < arr.length; i++) {
      if (selSet.has(arr[i].uid) && !selSet.has(arr[i - 1].uid)) {
        const tmp = arr[i - 1];
        arr[i - 1] = arr[i];
        arr[i] = tmp;
        changed = true;
      }
    }
  } else if (direction === 'right') {
    for (let i = arr.length - 2; i >= 0; i--) {
      if (selSet.has(arr[i].uid) && !selSet.has(arr[i + 1].uid)) {
        const tmp = arr[i + 1];
        arr[i + 1] = arr[i];
        arr[i] = tmp;
        changed = true;
      }
    }
  }
  return changed;
}

export function moveVisualSkinsRule8Flow({
  split,
  showProfile,
  selectedUids,
  targetUid,
  position = 'auto',
  baseN,
  inlineTopCols = 0,
}) {
  const uids = Array.isArray(selectedUids) ? selectedUids.filter(Boolean) : [];
  if (!uids.length || !targetUid || !split) return { changed: false, rule8Order: [] };

  const selSet = new Set(uids);
  if (selSet.has(targetUid)) return { changed: false, rule8Order: [] };

  const visualFlat = buildVisualSkinRows(split, showProfile).flatMap((r) => r.items);
  const byUid = new Map(visualFlat.map((s) => [s.uid, s]));
  const movingItems = uids.map((u) => byUid.get(u)).filter(Boolean);
  if (!movingItems.length) return { changed: false, rule8Order: [] };

  const origTargetVisualIdx = visualFlat.findIndex((s) => s.uid === targetUid);
  if (origTargetVisualIdx === -1) return { changed: false, rule8Order: [] };
  const firstSelVisualIdx = visualFlat.findIndex((s) => selSet.has(s.uid));

  if (showProfile && (split.r1Skins || []).length > 0 && (split.r2Skins || []).length > 0) {
    const r1 = [...split.r1Skins];
    const r2 = [...split.r2Skins];
    const rest = (split.fullRows || []).flatMap((r) => r.items || []);
    const r1Len = r1.length;
    const r2Len = r2.length;
    const origRule8 = [...r2, ...r1, ...rest];
    const flow13 = [...r1, ...rest];
    const targetInR2 = r2.some((s) => s.uid === targetUid);
    const remR2 = r2.filter((s) => !selSet.has(s.uid));
    const rem13 = flow13.filter((s) => !selSet.has(s.uid));
    const targetArr = targetInR2 ? remR2 : rem13;
    const newTargetIdx = targetArr.findIndex((s) => s.uid === targetUid);
    if (newTargetIdx === -1) return { changed: false, rule8Order: origRule8 };

    let insertAt;
    if (position === 'before') insertAt = newTargetIdx;
    else if (position === 'after') insertAt = newTargetIdx + 1;
    else insertAt = firstSelVisualIdx < origTargetVisualIdx ? newTargetIdx + 1 : newTargetIdx;

    targetArr.splice(insertAt, 0, ...movingItems);

    if (remR2.length > r2Len) {
      const overflow = remR2.splice(r2Len);
      rem13.unshift(...overflow);
    } else if (remR2.length < r2Len) {
      const need = r2Len - remR2.length;
      const pulled = [];
      for (let i = r1Len; i < rem13.length && pulled.length < need; ) {
        if (!selSet.has(rem13[i].uid)) {
          pulled.push(rem13.splice(i, 1)[0]);
        } else {
          i++;
        }
      }
      for (let i = rem13.length - 1; i >= 0 && pulled.length < need; i--) {
        if (!selSet.has(rem13[i].uid)) {
          pulled.push(rem13.splice(i, 1)[0]);
        }
      }
      remR2.push(...pulled);
    }

    const nextRule8 = [...remR2, ...rem13];
    const changed = nextRule8.some((s, i) => s.uid !== origRule8[i]?.uid);
    return { changed, rule8Order: nextRule8 };
  }

  const remaining = visualFlat.filter((s) => !selSet.has(s.uid));
  const newTargetIdx = remaining.findIndex((s) => s.uid === targetUid);
  if (newTargetIdx === -1) return { changed: false, rule8Order: [] };

  let insertAt;
  if (position === 'before') insertAt = newTargetIdx;
  else if (position === 'after') insertAt = newTargetIdx + 1;
  else insertAt = firstSelVisualIdx < origTargetVisualIdx ? newTargetIdx + 1 : newTargetIdx;

  remaining.splice(insertAt, 0, ...movingItems);
  const changed = remaining.some((s, i) => s.uid !== visualFlat[i]?.uid);
  const rule8Order = visualOrderToRule8Order(remaining, baseN, showProfile, inlineTopCols);
  return { changed, rule8Order };
}

export function nudgeVisualSkinsRule8Flow({
  split,
  showProfile,
  selectedUids,
  direction,
  baseN,
  inlineTopCols = 0,
}) {
  const uids = Array.isArray(selectedUids) ? selectedUids.filter(Boolean) : [];
  if (!uids.length || !split) return { changed: false, rule8Order: [] };

  const selSet = new Set(uids);
  const rows = buildVisualSkinRows(split, showProfile);
  const flat = rows.flatMap((r) => r.items);
  if (flat.length <= 1) return { changed: false, rule8Order: [] };

  if (direction === 'left' || direction === 'right') {
    if (showProfile && (split.r1Skins || []).length > 0 && (split.r2Skins || []).length > 0) {
      const r2Arr = [...split.r2Skins];
      const flow13Arr = [
        ...split.r1Skins,
        ...(split.fullRows || []).flatMap((r) => r.items || []),
      ];
      const c2 = nudgeLinearArray(r2Arr, selSet, direction);
      const c13 = nudgeLinearArray(flow13Arr, selSet, direction);
      return { changed: c2 || c13, rule8Order: [...r2Arr, ...flow13Arr] };
    }
    const arr = [...flat];
    const changed = nudgeLinearArray(arr, selSet, direction);
    return {
      changed,
      rule8Order: changed ? visualOrderToRule8Order(arr, baseN, showProfile, inlineTopCols) : [],
    };
  }

  if (direction === 'up' || direction === 'down') {
    const grid = rows.map((r) => [...r.items]);
    let changed = false;

    if (direction === 'up') {
      for (let r = 1; r < grid.length; r++) {
        for (let c = 0; c < grid[r].length; c++) {
          const item = grid[r][c];
          if (!item || !selSet.has(item.uid)) continue;
          const nr = r - 1;
          if (nr < 0 || nr >= grid.length) continue;
          const nc = Math.min(c, grid[nr].length - 1);
          if (nc < 0) continue;
          const target = grid[nr][nc];
          if (!target || selSet.has(target.uid)) continue;
          grid[nr][nc] = item;
          grid[r][c] = target;
          changed = true;
        }
      }
    } else {
      for (let r = grid.length - 2; r >= 0; r--) {
        for (let c = 0; c < grid[r].length; c++) {
          const item = grid[r][c];
          if (!item || !selSet.has(item.uid)) continue;
          const nr = r + 1;
          if (nr < 0 || nr >= grid.length) continue;
          const nc = Math.min(c, grid[nr].length - 1);
          if (nc < 0) continue;
          const target = grid[nr][nc];
          if (!target || selSet.has(target.uid)) continue;
          grid[nr][nc] = item;
          grid[r][c] = target;
          changed = true;
        }
      }
    }

    return {
      changed,
      rule8Order: changed
        ? visualOrderToRule8Order(grid.flat(), baseN, showProfile, inlineTopCols)
        : [],
    };
  }

  return { changed: false, rule8Order: [] };
}

export function getLastRowFitInfo({
  activeCount,
  eligibleHiddenCount,
  baseN,
  showProfile,
  inlineTopCols = 0,
}) {
  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const fullCols = n + 4;
  if (activeCount <= 0) {
    return { status: 'fit', rem: 0, miss: 0, label: 'Hàng cuối đã khít' };
  }

  if (showProfile) {
    const row1Cap = Math.max(0, n + 3 - inlineTopCols);
    const topCap = n + row1Cap;
    if (activeCount < topCap) {
      const miss = topCap - activeCount;
      if (eligibleHiddenCount >= miss) {
        return { status: 'fill', rem: 0, miss, label: `Bù ${miss} tấm cho khít` };
      }
      if (activeCount > n) {
        const rem = activeCount - n;
        return { status: 'trim', rem, miss, label: `Cắt ${rem} tấm lẻ` };
      }
      return { status: 'fit', rem: 0, miss: 0, label: 'Hàng đầu gọn' };
    }
    if (activeCount === topCap) {
      return { status: 'fit', rem: 0, miss: 0, label: 'Hàng cuối đã khít' };
    }
    const afterTop = activeCount - topCap;
    const rem = afterTop % fullCols;
    if (rem === 0) {
      return { status: 'fit', rem: 0, miss: 0, label: 'Hàng cuối đã khít' };
    }
    const miss = fullCols - rem;
    const fillThreshold = Math.max(4, Math.floor(fullCols * 0.4));
    if (miss <= fillThreshold && eligibleHiddenCount >= miss) {
      return { status: 'fill', rem, miss, label: `Bù ${miss} tấm cho khít` };
    }
    return { status: 'trim', rem, miss, label: `Cắt ${rem} tấm lẻ` };
  }

  const rem = activeCount % fullCols;
  if (rem === 0) {
    return { status: 'fit', rem: 0, miss: 0, label: 'Hàng cuối đã khít' };
  }
  const miss = fullCols - rem;
  const fillThreshold = Math.max(4, Math.floor(fullCols * 0.4));
  if (miss <= fillThreshold && eligibleHiddenCount >= miss) {
    return { status: 'fill', rem, miss, label: `Bù ${miss} tấm cho khít` };
  }
  return { status: 'trim', rem, miss, label: `Cắt ${rem} tấm lẻ` };
}

/**
 * Computes the exact-fit target skin count while keeping the current Form (baseN) unchanged:
 * - Prefers filling from eligible hidden reserve skins when missing slots <= 40% of a row
 *   AND the filled total does not exceed paidCap (e.g. paidImageCount on a saved order).
 * - Otherwise trims trailing uneven skins off the final row (never trimming down to 0).
 */
export function computeKeepFormLastRowPlan({
  activeCount,
  eligibleHiddenCount = 0,
  baseN,
  showProfile = true,
  inlineTopCols = 0,
  paidCap = Infinity,
}) {
  const curCount = Math.max(0, Math.trunc(Number(activeCount || 0)));
  if (curCount <= 0) {
    return { action: 'none', alreadyFit: true, targetCount: 0, delta: 0 };
  }

  const n = Math.max(5, Math.min(32, Number(baseN) || 16));
  const inlineK = showProfile ? Math.max(0, Math.trunc(Number(inlineTopCols || 0))) : 0;
  const fullCols = n + 4;
  const fillThreshold = Math.max(4, Math.floor(fullCols * 0.4));
  const hiddenAvail = Math.max(0, Math.trunc(Number(eligibleHiddenCount || 0)));
  const maxAllowed =
    paidCap !== null && paidCap !== undefined && Number.isFinite(Number(paidCap)) && Number(paidCap) > 0
      ? Math.trunc(Number(paidCap))
      : Infinity;

  if (showProfile) {
    const row1Cap = Math.max(0, n + 3 - inlineK);
    const topCap = n + row1Cap;

    if (curCount < topCap) {
      const miss = topCap - curCount;
      if (miss <= fillThreshold && hiddenAvail >= miss && curCount + miss <= maxAllowed) {
        return { action: 'fill', alreadyFit: false, targetCount: topCap, delta: miss };
      }
      if (curCount > n) {
        return { action: 'trim', alreadyFit: false, targetCount: n, delta: curCount - n };
      }
      return { action: 'none', alreadyFit: curCount === n, targetCount: curCount, delta: 0 };
    }
    if (curCount === topCap) {
      return { action: 'none', alreadyFit: true, targetCount: curCount, delta: 0 };
    }

    const afterTop = curCount - topCap;
    const rem = afterTop % fullCols;
    if (rem === 0) {
      return { action: 'none', alreadyFit: true, targetCount: curCount, delta: 0 };
    }
    const miss = fullCols - rem;
    if (miss <= fillThreshold && hiddenAvail >= miss && curCount + miss <= maxAllowed) {
      return { action: 'fill', alreadyFit: false, targetCount: curCount + miss, delta: miss };
    }
    return { action: 'trim', alreadyFit: false, targetCount: curCount - rem, delta: rem };
  }

  const rem = curCount % fullCols;
  if (rem === 0) {
    return { action: 'none', alreadyFit: true, targetCount: curCount, delta: 0 };
  }
  const miss = fullCols - rem;
  if (miss <= fillThreshold && hiddenAvail >= miss && curCount + miss <= maxAllowed) {
    return { action: 'fill', alreadyFit: false, targetCount: curCount + miss, delta: miss };
  }
  if (curCount > fullCols) {
    return { action: 'trim', alreadyFit: false, targetCount: curCount - rem, delta: rem };
  }
  return { action: 'none', alreadyFit: false, targetCount: curCount, delta: 0 };
}
