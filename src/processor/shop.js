import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config.js';
import { l1Dist } from '../np/index.js';
import { runWindowsOcrWords } from '../ocr/win-ocr.js';
import { drawTextOnPilImage, getOcrAnchorFontSpec } from '../pil/draw.js';
import {
  Resampling,
  autocontrast,
  enhanceContrast,
  invert,
  newImage,
  openImage,
} from '../pil/index.js';
import { pyRound, sequenceMatcherRatio } from '../py/index.js';
import {
  SHOP_COLS,
  SHOP_GAPS_X,
  STD_CARD_H,
  STD_CARD_W,
  applyLightroomGrade,
  cropPctBox,
  evoFamilyKey,
  getThumb1024,
  normViAlnum,
  saveCropJpg,
} from './constants.js';
import { SkinMatcher } from './matcher.js';
import { ocrCurrencyBar } from './profile.js';

export function findCompleteGridRows(im, colsPct, gapsXPct, yMinPct, yMaxPct, minRowHPct, maxRowHPct) {
  const tw = 1024;
  const th = 472;
  const thumb = getThumb1024(im);

  const yStart = Math.trunc(th * yMinPct);
  const yEnd = Math.trunc(th * yMaxPct);
  const rawGapRows = new Set();

  const firstGapHalf = gapsXPct[0] - colsPct[0][1];
  const lastGapHalf = colsPct[colsPct.length - 1][0] - gapsXPct[gapsXPct.length - 1];
  const leftOuterGap = Math.max(0.01, colsPct[0][0] - firstGapHalf);
  const rightOuterGap = Math.min(0.99, colsPct[colsPct.length - 1][1] + lastGapHalf);
  const allGapXs = [leftOuterGap, ...gapsXPct, rightOuterGap].map((p) => Math.trunc(tw * p));

  const colSampleX = colsPct.map(([c1, c2], i) => {
    const gxL = allGapXs[i];
    const gxR = allGapXs[i + 1];
    const sxs = [0.02, 0.25, 0.50, 0.75, 0.98].map((f) => Math.trunc(tw * (c1 + (c2 - c1) * f)));
    return [gxL, gxR, sxs];
  });

  const data = thumb.data;
  const stride = tw * 3;
  for (let y = yStart; y < yEnd; y++) {
    const rowOff = y * stride;
    let okCols = 0;
    for (const [gxL, gxR, sxs] of colSampleX) {
      const gOffL = rowOff + gxL * 3;
      const lr = data[gOffL];
      const lg = data[gOffL + 1];
      const lb = data[gOffL + 2];
      const gOffR = rowOff + gxR * 3;
      const rr = data[gOffR];
      const rg = data[gOffR + 1];
      const rb = data[gOffR + 2];
      let errL = 0;
      let errR = 0;
      for (let k = 0; k < sxs.length; k++) {
        const sOff = rowOff + sxs[k] * 3;
        const sr = data[sOff];
        const sg = data[sOff + 1];
        const sb = data[sOff + 2];
        errL += Math.abs(sr - lr) + Math.abs(sg - lg) + Math.abs(sb - lb);
        errR += Math.abs(sr - rr) + Math.abs(sg - rg) + Math.abs(sb - rb);
      }
      if (Math.min(errL, errR) / sxs.length < 13.5) okCols++;
    }
    if (okCols >= colsPct.length - 1) rawGapRows.add(y);
  }

  const gapRows = new Set();
  let run = [];
  for (let y = yStart; y <= yEnd; y++) {
    if (rawGapRows.has(y)) {
      run.push(y);
    } else {
      if (run.length >= 4) {
        for (const ry of run) gapRows.add(ry);
      }
      run = [];
    }
  }

  const rowsPct = [];
  let inRow = false;
  let sy = yStart;
  for (let y = yStart; y < yEnd; y++) {
    const isGap = gapRows.has(y);
    if (!isGap && !inRow) {
      sy = y;
      inRow = true;
    } else if (isGap && inRow) {
      const rh = (y - sy) / th;
      if (rh >= minRowHPct && rh <= maxRowHPct) {
        rowsPct.push([sy / th, (y - 1) / th]);
      }
      inRow = false;
    }
  }
  if (inRow) {
    const rh = (yEnd - sy) / th;
    if (rh >= minRowHPct && rh <= maxRowHPct && yEnd < th - 2) {
      rowsPct.push([sy / th, (yEnd - 1) / th]);
    }
  }
  return rowsPct;
}

export function checkShopCardPurchasable(bottomStrip) {
  const rgb = bottomStrip.convert('RGB').resize([60, 16], Resampling.BILINEAR);
  let cyanPixels = 0;
  for (let y = 3; y < 13; y++) {
    for (let x = 6; x < 54; x++) {
      const [r, g, b] = rgb.getpixel(x, y);
      if (b > 195 && g > 165 && b - r > 85) cyanPixels++;
    }
  }
  let sumG = 0;
  let sumB = 0;
  let cnt = 0;
  for (let x = 4; x < 14; x++) {
    const [, g, b] = rgb.getpixel(x, 8);
    sumG += g;
    sumB += b;
    cnt++;
  }
  for (let x = 46; x < 56; x++) {
    const [, g, b] = rgb.getpixel(x, 8);
    sumG += g;
    sumB += b;
    cnt++;
  }
  const avgG = sumG / cnt;
  const avgB = sumB / cnt;
  return cyanPixels >= 5 || (avgB > 168 && avgG > 96);
}

export function classifyShopFooterOcr(words) {
  const norm = normViAlnum((words || []).join(' '));
  const compact = norm.replace(/ /g, '');
  if (!compact) return 'unknown';
  if (/\d{2,}/.test(compact) || compact.length >= 10) return 'unowned';
  const unownedKeys = [
    'nhan', 'sukien', 'svkien', 'kien', 'chua', 'ssm', 'mua', 'quanhuy',
    'vongquay', 'khobau', 'mienphi', 'thue', 'gioihan', 'docquyen', 'dattruoc',
    'suk', 'mo',
  ];
  if (unownedKeys.some((k) => compact.includes(k))) {
    if (!compact.includes('huu') && !compact.includes('hru') && !compact.includes('hcru')) {
      return 'unowned';
    }
  }
  if (['huu', 'hru', 'hcru', 'hvu', 'hiiu', 'h0u'].some((k) => compact.includes(k))) return 'owned';
  if (/^s?[o08e]?h[uuvir0c]{1,3}$/.test(compact)) return 'owned';
  if (/^s[o08e][a-z]{1,3}u$/.test(compact)) return 'owned';
  if (compact.length <= 8 && sequenceMatcherRatio(compact, 'sohuu') >= 0.62) return 'owned';
  return compact.length >= 5 ? 'unowned' : 'unknown';
}

export async function checkShopRowOwnedFlags(btmStrips, ocrPool = undefined) {
  const n = btmStrips.length;
  if (n === 0) return [];
  const status = btmStrips.map((st) => (checkShopCardPurchasable(st) ? 'unowned' : 'pending'));
  const pendingIdxs = [];
  status.forEach((st, i) => {
    if (st === 'pending') pendingIdxs.push(i);
  });
  if (pendingIdxs.length === 0) return new Array(n).fill(false);

  function prepStrip(st, tw, th, invertMode) {
    if (invertMode) {
      let g = st.convert('L').resize([tw, th], Resampling.BICUBIC);
      g = autocontrast(g, 2);
      g = invert(g);
      return enhanceContrast(g, 2.0).convert('RGB');
    }
    return enhanceContrast(st.convert('RGB').resize([tw, th], Resampling.BICUBIC), 1.9);
  }

  const fnt = getOcrAnchorFontSpec(26);
  const preps = [];
  let totalW = 170;
  for (const i of pendingIdxs) {
    const g = prepStrip(btmStrips[i], 190, 52, true);
    preps.push([i, g]);
    totalW += g.width + 26;
  }

  const canvas = newImage('RGB', [totalW, 88], [255, 255, 255]);
  let curX = 80;
  const boxes = [];
  for (const [i, g] of preps) {
    canvas.paste(g, [curX, 18]);
    boxes.push([i, curX, curX + g.width]);
    curX += g.width + 26;
  }
  drawTextOnPilImage(canvas, [
    { text: 'TOP', x: 10, y: 28, font: fnt, fill: [0, 0, 0] },
    { text: 'END', x: curX, y: 28, font: fnt, fill: [0, 0, 0] },
  ]);

  const words = await runWindowsOcrWords(canvas, ocrPool);
  for (const [i, bx1, bx2] of boxes) {
    const cwds = words
      .filter(([wx, ww, wt]) => {
        const up = wt.toUpperCase();
        if (up === 'TOP' || up === 'END') return false;
        const cx = wx + ww / 2.0;
        return cx >= bx1 - 12 && cx <= bx2 + 12;
      })
      .map((t) => t[2]);
    status[i] = classifyShopFooterOcr(cwds);
  }

  for (const i of pendingIdxs) {
    if (status[i] !== 'unknown') continue;
    for (const inv of [false, true]) {
      const g = prepStrip(btmStrips[i], 200, 56, inv);
      const cwds = (await runWindowsOcrWords(g, ocrPool)).map((t) => t[2]);
      const res = classifyShopFooterOcr(cwds);
      if (res !== 'unknown') {
        status[i] = res;
        break;
      }
    }
  }

  return status.map((st) => st === 'owned');
}

export function isLowTierBadgeCard(card382) {
  const w = card382.width;
  const h = card382.height;
  const roi = card382
    .crop([Math.trunc(w * 0.60), Math.trunc(h * 0.015), Math.trunc(w * 0.95), Math.trunc(h * 0.125)])
    .convert('RGB')
    .resize([24, 12], Resampling.BILINEAR);
  let greenTeal = 0;
  let vividBadge = 0;
  const raw = roi.data;
  for (let i = 0; i < raw.length; i += 3) {
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];
    if (g > 95 && g - r > 18 && b - r > 12) greenTeal++;
    if ((r > 155 && r - b > 40) || (b > 150 && r > 110 && b - g > 25)) vividBadge++;
  }
  return greenTeal >= 65 && greenTeal > vividBadge * 1.35;
}

export async function formatSkinMatchResult(cardCrop, matchedSkin, dist, isUnownedPrice, matcher, suggestedName = '') {
  if (matchedSkin) {
    const lvl = matchedSkin.evo_level || 0;
    return {
      matched: true,
      skin_id: matchedSkin.id,
      library_id: matchedSkin.id,
      name: matchedSkin.name,
      tier: matchedSkin.tier,
      evo_level: lvl,
      evo_badge: matchedSkin.tier === 'EVO' && lvl ? (lvl >= 6 ? 'evo_max' : `evo_${lvl}`) : '',
      yellow_ss_tag: Boolean(matchedSkin.yellow_ss_tag),
      tag_cluster: matchedSkin.tag_cluster || '',
      learned_order: matchedSkin.learned_order ?? 9999,
      is_low_tier: matchedSkin.tier === 'A',
      image: matchedSkin.image,
      dist,
      unowned_hint: isUnownedPrice,
      dedup_vec: null,
    };
  }
  const dedupVec = SkinMatcher.computeDedupVec(cardCrop);
  if (matcher.isIgnoredCard(cardCrop)) {
    return {
      matched: false,
      ignored: true,
      skin_id: `ignored_${crypto.randomUUID().replaceAll('-', '').slice(0, 6)}`,
      library_id: null,
      name: 'Skin đã chặn',
      tier: 'A',
      evo_level: 0,
      evo_badge: '',
      yellow_ss_tag: false,
      tag_cluster: '',
      learned_order: 9999,
      is_low_tier: true,
      image: '',
      dist,
      unowned_hint: true,
      dedup_vec: dedupVec,
    };
  }
  const cardCrop382 =
    cardCrop.width === STD_CARD_W && cardCrop.height === STD_CARD_H
      ? cardCrop.convert('RGB')
      : cardCrop.convert('RGB').resize([STD_CARD_W, STD_CARD_H], Resampling.LANCZOS);
  const cropUrl = await saveCropJpg(cardCrop382, 'new_skin');
  const lowA = isLowTierBadgeCard(cardCrop382);
  let [cid, crank, guessedTier] = matcher.inferTagClusterForNewCard(cardCrop382, lowA ? 'A' : 'KHAC');
  if (lowA) guessedTier = 'A';
  const cleanSug = String(suggestedName || '').trim() || (lowA ? 'Trang phục Bậc A' : 'Skin mới chưa có trong kho');
  return {
    matched: false,
    skin_id: `custom_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
    library_id: null,
    name: cleanSug,
    tier: guessedTier,
    evo_level: 0,
    evo_badge: '',
    yellow_ss_tag: SkinMatcher.hasYellowSsBadge(cardCrop382),
    tag_cluster: cid,
    learned_order: lowA ? 980 : Math.trunc(crank * 1000) + 500,
    is_low_tier: lowA || guessedTier === 'A',
    image: cropUrl,
    dist,
    unowned_hint: isUnownedPrice,
    dedup_vec: dedupVec,
  };
}

export function parseEvoLevelFromText(text) {
  const norm = normViAlnum(text);
  if (!norm) return null;
  const romanMap = { max: 6, '6': 6, v: 5, '5': 5, iv: 4, '4': 4, iii: 3, '3': 3, ii: 2, '2': 2, i: 1, '1': 1 };
  for (const pat of [
    /\b(?:bac|cap|lv|level|evo)\s*(max|iv|iii|ii|i|v|[1-6])\b/g,
    /\btien hoa\s*(max|iv|iii|ii|i|v|[1-6])\b/g,
  ]) {
    const matches = [...norm.matchAll(pat)].map((m) => romanMap[m[1]]);
    if (matches.length > 0) return Math.max(...matches);
  }
  return null;
}

export function lookupCatalogEvo(matcher, familyKey, level) {
  if (!familyKey) return null;
  const lvl = Math.max(1, Math.min(6, Number.parseInt(level || 1, 10)));
  let fallback = null;
  for (const s of matcher.catalog.skins || []) {
    if (s.tier !== 'EVO') continue;
    if (evoFamilyKey(s) !== familyKey) continue;
    if (!fallback) fallback = s;
    const sLvl = s.evo_level || parseEvoLevelFromText(s.name || '');
    if (sLvl === lvl) return s;
  }
  return fallback;
}

const EVO_NUM_TW = 36;
const EVO_NUM_TH = 20;
let _EVO_ROMAN_TEMPLATES = null;

function getEvoRomanTemplates() {
  if (_EVO_ROMAN_TEMPLATES) return _EVO_ROMAN_TEMPLATES;
  const TW = EVO_NUM_TW;
  const TH = EVO_NUM_TH;
  const blank = () => new Float32Array(TW * TH);
  const addRect = (v, x1, y1, x2, y2, val = 160) => {
    for (let y = Math.max(0, Math.round(y1)); y <= Math.min(TH - 1, Math.round(y2)); y++) {
      for (let x = Math.max(0, Math.round(x1)); x <= Math.min(TW - 1, Math.round(x2)); x++) {
        if (val > v[y * TW + x]) v[y * TW + x] = val;
      }
    }
  };
  const drawI = (v, cx) => {
    addRect(v, cx - 1, 2, cx + 1, 16, 160);
    addRect(v, cx - 2, 2, cx + 2, 3, 145);
    addRect(v, cx - 2, 15, cx + 2, 16, 145);
  };
  const drawV = (v, cx, halfTop = 4.5) => {
    for (let y = 2; y <= 16; y++) {
      const t = (y - 2) / 14;
      const lx = (cx - halfTop) * (1 - t) + cx * t;
      const rx = (cx + halfTop) * (1 - t) + cx * t;
      addRect(v, lx - 1, y, lx + 1, y, 160);
      addRect(v, rx - 1, y, rx + 1, y, 160);
    }
    addRect(v, cx - halfTop - 1.5, 2, cx - halfTop + 1.5, 3, 145);
    addRect(v, cx + halfTop - 1.5, 2, cx + halfTop + 1.5, 3, 145);
  };
  const blur = (v) => {
    const o = new Float32Array(TW * TH);
    for (let y = 0; y < TH; y++) {
      for (let x = 0; x < TW; x++) {
        let s = 0;
        let wtSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy;
            const xx = x + dx;
            if (yy >= 0 && yy < TH && xx >= 0 && xx < TW) {
              const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
              s += v[yy * TW + xx] * wt;
              wtSum += wt;
            }
          }
        }
        o[y * TW + x] = s / wtSum;
      }
    }
    return o;
  };

  const cx = 17.5;
  const t1 = blank();
  drawI(t1, cx);
  const t2 = blank();
  drawI(t2, cx - 5);
  drawI(t2, cx + 5);
  const t3 = blank();
  drawI(t3, cx - 9.5);
  drawI(t3, cx);
  drawI(t3, cx + 9.5);
  const t4 = blank();
  drawI(t4, cx - 7.5);
  drawV(t4, cx + 4.0, 4.0);
  const t5 = blank();
  drawV(t5, cx, 4.5);

  _EVO_ROMAN_TEMPLATES = [
    [1, blur(t1)],
    [2, blur(t2)],
    [3, blur(t3)],
    [4, blur(t4)],
    [5, blur(t5)],
  ];
  return _EVO_ROMAN_TEMPLATES;
}

function locateEvoWordInCard(std) {
  const bx1 = 225;
  const by1 = 8;
  const bx2 = 374;
  const by2 = 108;
  const bw = bx2 - bx1;
  const bh = by2 - by1;

  const white = new Uint8Array(bw * bh);
  const dark = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const [r, g, b] = std.getpixel(bx1 + x, by1 + y);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const minC = Math.min(r, g, b);
      if (luma >= 165 && minC >= 125 && r - b <= 35) white[y * bw + x] = 1;
      if (luma <= 115) dark[y * bw + x] = 1;
    }
  }

  const evoInk = new Uint8Array(bw * bh);
  for (let y = 4; y < 58; y++) {
    for (let x = 14; x < bw - 14; x++) {
      if (!white[y * bw + x]) continue;
      let dL = false;
      let dR = false;
      for (let d = 1; d <= 18; d++) {
        if (x - d >= 0 && dark[y * bw + (x - d)]) dL = true;
        if (x + d < bw && dark[y * bw + (x + d)]) dR = true;
      }
      if (dL && dR) evoInk[y * bw + x] = 1;
    }
  }

  const rowCounts = new Int32Array(bh);
  for (let y = 4; y < 58; y++) {
    let cnt = 0;
    for (let x = 14; x < bw - 14; x++) {
      if (evoInk[y * bw + x]) cnt++;
    }
    rowCounts[y] = cnt;
  }
  let peakY = 22;
  let peakCnt = 0;
  for (let y = 6; y < 52; y++) {
    if (rowCounts[y] > peakCnt) {
      peakCnt = rowCounts[y];
      peakY = y;
    }
  }
  if (peakCnt < 12) return null;

  let evoY1 = peakY;
  let evoY2 = peakY;
  while (evoY1 > 4 && rowCounts[evoY1 - 1] >= Math.max(6, peakCnt * 0.25)) evoY1--;
  while (evoY2 < 58 && rowCounts[evoY2 + 1] >= Math.max(6, peakCnt * 0.25)) evoY2++;
  const evoH = Math.max(12, evoY2 - evoY1 + 1);

  let evoX1 = bw;
  let evoX2 = 0;
  for (let x = 12; x < bw - 12; x++) {
    let colHits = 0;
    for (let y = evoY1; y <= evoY2; y++) {
      if (evoInk[y * bw + x]) colHits++;
    }
    if (colHits >= Math.max(3, evoH * 0.25)) {
      if (x < evoX1) evoX1 = x;
      if (x > evoX2) evoX2 = x;
    }
  }
  const evoW = Math.max(30, evoX2 - evoX1 + 1);
  return {
    cx: bx1 + (evoX1 + evoX2) / 2,
    y1: by1 + evoY1,
    y2: by1 + evoY2,
    w: evoW,
    h: evoH,
  };
}

function extractEvoNumeralPatch(std, evo, dxFrac = 0, dyFrac = 0) {
  const TW = EVO_NUM_TW;
  const TH = EVO_NUM_TH;
  const halfW = evo.w * 0.36;
  const cx = evo.cx + (-0.045 + dxFrac) * evo.w;
  const topY = evo.y2 + evo.h * (0.28 + dyFrac);
  const botY = topY + evo.h * 0.88;
  const x1 = Math.max(0, Math.round(cx - halfW));
  const x2 = Math.min(std.width, Math.round(cx + halfW));
  const y1 = Math.max(0, Math.round(topY));
  const y2 = Math.min(std.height, Math.round(botY));
  if (x2 - x1 < 8 || y2 - y1 < 6) return null;

  const crop = std.crop([x1, y1, x2, y2]).resize([TW, TH], Resampling.BILINEAR);
  const isDark = new Uint8Array(TW * TH);
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      const i = (y * TW + x) * 3;
      const r = crop.data[i];
      const g = crop.data[i + 1];
      const b = crop.data[i + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma <= 105 || (r < 75 && g < 105)) isDark[y * TW + x] = 1;
    }
  }

  const rawVals = new Float32Array(TW * TH);
  let maxVal = 0;
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      let dL = false;
      let dR = false;
      for (let d = 1; d <= 6; d++) {
        if (x - d >= 0 && isDark[y * TW + (x - d)]) dL = true;
        if (x + d < TW && isDark[y * TW + (x + d)]) dR = true;
      }
      if (!dL || !dR) continue;
      const i = (y * TW + x) * 3;
      const r = crop.data[i];
      const g = crop.data[i + 1];
      const b = crop.data[i + 2];
      const warmPen = Math.max(0, r - b - 20) * 1.6;
      const v = Math.max(0, Math.min(r, g, b) - warmPen - 65);
      rawVals[y * TW + x] = v;
      if (v > maxVal) maxVal = v;
    }
  }
  if (maxVal < 20) return null;
  const out = new Float32Array(TW * TH);
  const floor = maxVal * 0.30;
  for (let i = 0; i < TW * TH; i++) out[i] = Math.max(0, rawVals[i] - floor);
  return out;
}

function nccScore(a, b) {
  let ma = 0;
  let mb = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const va = a[i] - ma;
    const vb = b[i] - mb;
    num += va * vb;
    da += va * va;
    db += vb * vb;
  }
  if (da < 1e-3 || db < 1e-3) return -1;
  return num / Math.sqrt(da * db);
}

export async function detectCardEvoLevel(cardCrop, familyKey, matcher) {
  if (!cardCrop || !familyKey) return null;
  const cardRgb = cardCrop.mode === 'RGB' ? cardCrop : cardCrop.convert('RGB');
  const std =
    cardRgb.width === STD_CARD_W && cardRgb.height === STD_CARD_H
      ? cardRgb
      : cardRgb.resize([STD_CARD_W, STD_CARD_H], Resampling.BICUBIC);

  // 1. Red EVO crest is always Level V
  const crestRoi = std.crop([222, 8, 368, 78]).resize([36, 16], Resampling.BILINEAR);
  const cpx = crestRoi.data;
  let redHits = 0;
  let blueHits = 0;
  for (let i = 0; i < cpx.length; i += 3) {
    const r = cpx[i];
    const g = cpx[i + 1];
    const b = cpx[i + 2];
    if (r > 135 && r - b > 55 && r - g > 28) redHits++;
    else if (b > 125 && b - r > 35) blueHits++;
  }
  if (redHits >= 45 && redHits > blueHits * 1.4) return 5;

  // 2. Locate the "EVO" text and read the Roman numeral (I, II, III, IV, V) directly underneath
  const evo = locateEvoWordInCard(std);
  if (evo) {
    const templates = getEvoRomanTemplates();
    const patches = [];
    for (const dy of [-0.08, -0.04, 0, 0.04, 0.08]) {
      for (const dx of [-0.03, 0, 0.03]) {
        const p = extractEvoNumeralPatch(std, evo, dx, dy);
        if (p) patches.push(p);
      }
    }
    if (patches.length > 0) {
      let bestLvl = null;
      let bestSc = -1;
      for (const [lvl, tpl] of templates) {
        let lvlBest = -1;
        for (const p of patches) {
          const sc = nccScore(p, tpl);
          if (sc > lvlBest) lvlBest = sc;
        }
        if (lvlBest > bestSc) {
          bestSc = lvlBest;
          bestLvl = lvl;
        }
      }
      if (bestLvl !== null && bestSc >= 0.25) {
        return bestLvl;
      }
    }
  }

  return null;
}

export async function normalizeShopEvoSkin(matchedSkin, matcher, cardCrop = null) {
  if (!matchedSkin || matchedSkin.tier !== 'EVO') return matchedSkin;
  const fam = evoFamilyKey(matchedSkin);
  const detLvl = cardCrop ? await detectCardEvoLevel(cardCrop, fam, matcher) : null;
  if (detLvl !== null) {
    return lookupCatalogEvo(matcher, fam, detLvl) || matchedSkin;
  }
  const existingLvl = Number(matchedSkin.evo_level || 0) || parseEvoLevelFromText(matchedSkin.name || '') || 0;
  if (existingLvl >= 1) {
    return lookupCatalogEvo(matcher, fam, existingLvl) || matchedSkin;
  }
  return lookupCatalogEvo(matcher, fam, 1) || matchedSkin;
}

async function extractPartialTopShopRow(imStd, firstRowY1Pct, matcher, ocrPool = undefined) {
  if (firstRowY1Pct < 0.305) return [];
  const w = imStd.width;
  const h = imStd.height;
  const py1 = Math.trunc(h * 0.193);
  const py2 = Math.trunc(h * (firstRowY1Pct - 0.023));
  const fullRowH = Math.trunc(h * 0.4767);
  const fullArtH = Math.trunc(fullRowH * 0.848);
  const btnH = fullRowH - fullArtH;
  const artPy2 = py2 - btnH;
  const visH = artPy2 - py1;
  let visFrac = visH / Math.max(fullArtH, 1);
  if (visH < Math.trunc(h * 0.105) || visFrac < 0.28) return [];
  visFrac = Math.min(0.85, visFrac);
  const skinLineY1 = Math.max(py1, artPy2 - Math.trunc(h * 0.056));

  const btmStrips = SHOP_COLS.map(([cx1, cx2]) =>
    imStd.crop([Math.trunc(w * cx1), artPy2, Math.trunc(w * cx2), py2])
  );
  const ownedFlags = await checkShopRowOwnedFlags(btmStrips, ocrPool);
  if (!ownedFlags.some(Boolean)) return [];

  const strip = newImage('RGB', [1300, 90], [20, 25, 42]);
  const font = getOcrAnchorFontSpec(28);
  const colMeta = [];
  let curX = 85;
  for (let ci = 0; ci < SHOP_COLS.length; ci++) {
    const [cx1, cx2] = SHOP_COLS[ci];
    const x1 = Math.trunc(w * cx1);
    const x2 = Math.trunc(w * cx2);
    const isUnowned = !ownedFlags[ci];
    const ncrop = enhanceContrast(
      imStd.crop([x1, skinLineY1, x2, artPy2]).resize([210, 66], Resampling.BICUBIC),
      1.8
    );
    strip.paste(ncrop, [curX, 12]);
    colMeta.push([x1, x2, curX, curX + 210, isUnowned]);
    curX += 235;
  }
  if (colMeta.every((m) => m[4])) return [];

  drawTextOnPilImage(strip, [
    { text: 'TOP', x: 10, y: 28, font, fill: [255, 255, 255] },
    { text: 'END', x: curX, y: 28, font, fill: [255, 255, 255] },
  ]);

  const words = await runWindowsOcrWords(strip, ocrPool);
  const out = [];
  for (const [x1, x2, sx1, sx2, isUnowned] of colMeta) {
    if (isUnowned) continue;
    const cwds = words
      .filter(([wx, ww, wt]) => {
        const up = wt.toUpperCase();
        if (up === 'TOP' || up === 'END') return false;
        const cx = wx + ww / 2.0;
        return cx >= sx1 - 12 && cx <= sx2 + 12;
      })
      .map((t) => t[2]);
    const ocrS = normViAlnum(cwds.join(' '));
    if (ocrS.length < 4) continue;

    const rawVisCrop = imStd.crop([x1, py1, x2, artPy2]);
    const visSmall = rawVisCrop.resize([24, 12], Resampling.BILINEAR);
    const visRaw = visSmall.tobytes();
    const visGraded = applyLightroomGrade(visSmall, 0.40, 30.0).tobytes();
    const cands = [];
    for (const sk of matcher.catalog.skins || []) {
      const sn = normViAlnum(sk.name || '');
      if (!sn) continue;
      const rat = sequenceMatcherRatio(ocrS, sn);
      const substrOk =
        ocrS.length >= 6 &&
        (sn.includes(ocrS) || ocrS.includes(sn)) &&
        Math.min(ocrS.length, sn.length) / Math.max(ocrS.length, sn.length) >= 0.58;
      if (rat >= 0.86 || substrOk) {
        const fpath = path.join(PROJECT_ROOT, String(sk.image || '').replace(/^\/+/, ''));
        const refSlice = await getCachedCatalogRefSlice(fpath, visFrac);
        if (!refSlice) continue;
        const vdRaw = l1Dist(visRaw, refSlice) / Math.max(visRaw.length, 1);
        const vdGrd = l1Dist(visGraded, refSlice) / Math.max(visGraded.length, 1);
        cands.push([Math.min(vdRaw, vdGrd), sk]);
      }
    }
    if (cands.length > 0) {
      cands.sort((a, b) => a[0] - b[0]);
      let [bestVd, bestSk] = cands[0];
      if (bestVd < 22.0) {
        bestSk = await normalizeShopEvoSkin(bestSk, matcher);
        out.push(await formatSkinMatchResult(rawVisCrop, bestSk, pyRound(bestVd, 2), false, matcher));
      }
    }
  }
  return out;
}

const REF_SLICE_CACHE_MAX = 400;
const refSliceCache = new Map();

async function getCachedCatalogRefSlice(fpath, visFrac) {
  const key = `${fpath}|${Math.round(visFrac * 100)}`;
  const hit = refSliceCache.get(key);
  if (hit !== undefined) return hit;
  if (!fs.existsSync(fpath)) return null;
  const sim = (await openImage(fpath)).convert('RGB');
  const sw = sim.width;
  const sh = sim.height;
  const slice = sim
    .crop([0, Math.trunc(sh * (1.0 - visFrac)), sw, sh])
    .resize([24, 12], Resampling.BILINEAR)
    .tobytes();
  if (refSliceCache.size >= REF_SLICE_CACHE_MAX) {
    const oldest = refSliceCache.keys().next().value;
    refSliceCache.delete(oldest);
  }
  refSliceCache.set(key, slice);
  return slice;
}

export async function extractShopGrid(im, matcher, readCurrency = false, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const rows = findCompleteGridRows(imRgb, SHOP_COLS, SHOP_GAPS_X, 0.185, 0.992, 0.425, 0.515);

  const partialTopPromise =
    rows.length > 0 ? extractPartialTopShopRow(imRgb, rows[0][0], matcher, ocrPool) : Promise.resolve([]);

  const rowPromises = rows.map(async ([ry1, ry2]) => {
    const chP = ry2 - ry1;
    const btmStrips = SHOP_COLS.map(([cx1, cx2]) =>
      cropPctBox(imRgb, [cx1, ry1 + chP * 0.855, cx2, ry2])
    );
    const ownedFlags = await checkShopRowOwnedFlags(btmStrips, ocrPool);
    const rowOut = [];
    for (let ci = 0; ci < SHOP_COLS.length; ci++) {
      if (!ownedFlags[ci]) continue;
      const [cx1, cx2] = SHOP_COLS[ci];
      const cardRaw = cropPctBox(imRgb, [cx1, ry1, cx2, ry1 + chP * 0.848]);
      let [matchedSkin, dist] = await matcher.matchCard(cardRaw);
      matchedSkin = await normalizeShopEvoSkin(matchedSkin, matcher, cardRaw);
      rowOut.push(await formatSkinMatchResult(cardRaw, matchedSkin, dist, false, matcher));
    }
    return rowOut;
  });

  const currPromise = readCurrency ? ocrCurrencyBar(imRgb, 0.645, ocrPool) : Promise.resolve(null);

  const [partialTop, rowResults, currRes] = await Promise.all([
    partialTopPromise,
    Promise.all(rowPromises),
    currPromise,
  ]);

  const results = [...partialTop];
  for (const r of rowResults) results.push(...r);

  let currency = {};
  if (currRes) {
    const [gTxt, qhTxt] = currRes;
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }
  return [results, currency];
}
