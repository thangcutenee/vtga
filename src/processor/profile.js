import { drawTextOnPilImage, getOcrAnchorFontSpec } from '../pil/draw.js';
import { Resampling, enhanceContrast, newImage } from '../pil/index.js';
import { runWindowsOcrWords } from '../ocr/win-ocr.js';
import { pyRound } from '../py/index.js';
import { STD_SCREEN_H, STD_SCREEN_W, cropPctBox, saveCropJpg } from './constants.js';

/**
 * Port of Python ocr_profile_counts(im).
 */
export async function ocrProfileCounts(im, ocrPool = undefined) {
  const w = im.width;
  const h = im.height;
  const is16_9 = w / Math.max(h, 1) < 1.92;
  const font = getOcrAnchorFontSpec(42);

  function iceWhiteMask(rsz, minR = 160, maxSpread = 72) {
    const tw = rsz.width;
    const th = rsz.height;
    const work = newImage('RGB', [tw, th], [20, 25, 42]);
    const src = rsz.data;
    const dst = work.data;
    for (let i = 0; i < src.length; i += 3) {
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (r >= minR && g >= minR + 8 && b >= minR + 12 && mx - mn <= maxSpread) {
        dst[i] = 255;
        dst[i + 1] = 255;
        dst[i + 2] = 255;
      }
    }
    return work;
  }

  function parseOcrNums(words, minVal = 10, maxVal = 1800) {
    const out = [];
    const sorted = [...words].sort((a, b) => a[0] - b[0]);
    for (const [wx, , wt] of sorted) {
      if (wx < 95 || wt.toUpperCase() === 'TOP' || wt.toUpperCase() === 'END') continue;
      const cleaned = wt.replace(/O/g, '0').replace(/o/g, '0');
      for (const m of cleaned.matchAll(/\d{2,4}/g)) {
        const v = Number.parseInt(m[0], 10);
        if (v >= minVal && v <= maxVal) out.push([wx, v]);
      }
    }
    return out;
  }

  async function tryExtract(roi, targetH, mode) {
    const tw = Math.max(40, Math.trunc(pyRound(roi.width * (targetH / Math.max(roi.height, 1)))));
    const rsz = roi.resize([tw, targetH], Resampling.BICUBIC);
    let work;
    if (mode === 'white') work = iceWhiteMask(rsz, 165, 68);
    else if (mode === 'white_strict') work = iceWhiteMask(rsz, 185, 58);
    else if (mode === 'contrast') work = enhanceContrast(rsz, 1.65);
    else work = rsz;

    const canvas = newImage('RGB', [tw + 230, targetH + 60], [20, 25, 42]);
    const ty = Math.trunc(targetH * 0.28);
    canvas.paste(work, [110, 30]);
    drawTextOnPilImage(canvas, [
      { text: 'TOP', x: 16, y: ty, font, fill: [255, 255, 255] },
      { text: 'END', x: 110 + tw + 16, y: ty, font, fill: [255, 255, 255] },
    ]);
    const words = await runWindowsOcrWords(canvas, ocrPool);
    return parseOcrNums(words).map((t) => t[1]);
  }

  const [xLo, xMid, xHi] = is16_9 ? [0.655, 0.745, 0.835] : [0.684, 0.752, 0.822];
  const roiTight = im
    .crop([Math.trunc(w * xLo), Math.trunc(h * 0.884), Math.trunc(w * xHi), Math.trunc(h * 0.945)])
    .convert('RGB');
  const roiFull = im
    .crop([Math.trunc(w * (xLo - 0.012)), Math.trunc(h * 0.874), Math.trunc(w * (xHi + 0.008)), Math.trunc(h * 0.949)])
    .convert('RGB');

  const votes = new Map();
  let firstValid = null;
  for (const [roiImg, targetH, mode] of [
    [roiTight, 116, 'raw'],
    [roiFull, 120, 'raw'],
    [roiTight, 116, 'white'],
    [roiTight, 116, 'contrast'],
    [roiFull, 120, 'contrast'],
    [roiFull, 116, 'white_strict'],
  ]) {
    const nums = await tryExtract(roiImg, targetH, mode);
    if (nums.length >= 2) {
      const [hCnt, sCnt] = [nums[0], nums[1]];
      if (hCnt >= 10 && hCnt <= 220 && sCnt >= hCnt && sCnt <= 1800) {
        const key = `${hCnt},${sCnt}`;
        const cnt = (votes.get(key) || 0) + 1;
        votes.set(key, cnt);
        if (!firstValid) firstValid = [hCnt, sCnt];
        if (cnt >= 2) return [hCnt, sCnt];
      }
    }
  }

  const roiLeft = im
    .crop([Math.trunc(w * (xLo - 0.006)), Math.trunc(h * 0.884), Math.trunc(w * xMid), Math.trunc(h * 0.945)])
    .convert('RGB');
  const roiRight = im
    .crop([Math.trunc(w * (xMid - 0.004)), Math.trunc(h * 0.884), Math.trunc(w * (xHi + 0.006)), Math.trunc(h * 0.945)])
    .convert('RGB');

  async function readSingle(roiPart, loV, hiV) {
    const cVotes = new Map();
    for (const [th, mode] of [
      [110, 'raw'],
      [110, 'white'],
      [110, 'contrast'],
      [92, 'white_strict'],
    ]) {
      const ns = (await tryExtract(roiPart, th, mode)).filter((v) => v >= loV && v <= hiV);
      if (ns.length > 0) {
        const v = ns[0];
        const c = (cVotes.get(v) || 0) + 1;
        cVotes.set(v, c);
        if (c >= 2) return v;
      }
    }
    if (cVotes.size > 0) {
      let bestV = null;
      let bestC = -1;
      for (const [v, c] of cVotes.entries()) {
        if (c > bestC || (c === bestC && v > bestV)) {
          bestC = c;
          bestV = v;
        }
      }
      return bestV;
    }
    return null;
  }

  const hSep = await readSingle(roiLeft, 10, 220);
  const sSep = await readSingle(roiRight, 10, 1800);
  if (hSep !== null && sSep !== null && hSep <= sSep) return [hSep, sSep];
  if (firstValid) return firstValid;
  return [hSep, sSep];
}

/**
 * Port of Python ocr_currency_bar(im, start_x_pct=0.44).
 */
export async function ocrCurrencyBar(im, startXPct = 0.44, ocrPool = undefined) {
  const w = im.width;
  const h = im.height;
  const strip = im
    .crop([Math.trunc(w * startXPct), Math.trunc(h * 0.014), Math.trunc(w * 0.926), Math.trunc(h * 0.074)])
    .convert('RGB');
  const th = 66;
  const tw = Math.max(60, Math.trunc(pyRound(strip.width * (th / Math.max(strip.height, 1)))));
  const colorRsz = strip.resize([tw, th], Resampling.BICUBIC);
  const font = getOcrAnchorFontSpec(30);

  async function parseStripPass(useWhiteMask) {
    let work;
    if (useWhiteMask) {
      work = newImage('RGB', [tw, th], [20, 25, 42]);
      const src = colorRsz.data;
      const dst = work.data;
      for (let i = 0; i < src.length; i += 3) {
        const r = src[i];
        const g = src[i + 1];
        const b = src[i + 2];
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        if (r >= 172 && g >= 172 && b >= 168 && mx - mn <= 45) {
          dst[i] = r;
          dst[i + 1] = g;
          dst[i + 2] = b;
        }
      }
    } else {
      work = colorRsz;
    }

    const padL = 100;
    const canvas = newImage('RGB', [tw + padL + 90, th + 40], [20, 25, 42]);
    canvas.paste(work, [padL, 20]);
    drawTextOnPilImage(canvas, [
      { text: 'TOP', x: 14, y: 34, font, fill: [255, 255, 255] },
      { text: 'END', x: padL + tw + 8, y: 34, font, fill: [255, 255, 255] },
    ]);

    const words = await runWindowsOcrWords(canvas, ocrPool);
    const toks = [];
    for (const [wx, ww, wt] of words) {
      const up = wt.toUpperCase();
      if (up === 'TOP' || up === 'END' || up === '+') continue;
      const sx = wx - padL;
      if (sx >= -5 && sx <= tw) toks.push([sx, sx + ww, wt]);
    }
    toks.sort((a, b) => a[0] - b[0]);

    const merged = [];
    for (const [sx1, sx2, wt] of toks) {
      const clean = wt.replace(/O/g, '0').replace(/o/g, '0');
      if (
        merged.length > 0 &&
        sx1 - merged[merged.length - 1][1] < 26 &&
        /^\d+(?:\.\d+)?$/.test(merged[merged.length - 1][2]) &&
        /^[kKmM]$/.test(clean)
      ) {
        merged[merged.length - 1][1] = sx2;
        merged[merged.length - 1][2] += clean;
        continue;
      }
      if (!/\d/.test(clean)) continue;
      if (
        merged.length > 0 &&
        sx1 - merged[merged.length - 1][1] < 22 &&
        /^\d+$/.test(merged[merged.length - 1][2]) &&
        /^\d+[kKmM]?$/.test(clean)
      ) {
        merged[merged.length - 1][1] = sx2;
        merged[merged.length - 1][2] += clean;
      } else {
        merged.push([sx1, sx2, clean]);
      }
    }

    let gFound = '';
    let qFound = '';
    for (let [sx1, , val] of merged) {
      const coinFused = val.length >= 3 && val.startsWith('0');
      if (coinFused) val = val.replace(/^0+/, '') || '0';
      const ix1 = Math.max(0, Math.trunc(sx1) - (coinFused ? 14 : 58));
      const ix2 = Math.max(ix1 + 1, Math.min(tw, Math.trunc(sx1) + (coinFused ? 34 : -2)));
      let goldPts = 0;
      let cyanPts = 0;
      let redPts = 0;
      for (let x = ix1; x < ix2; x += 2) {
        for (let y = 8; y < th - 8; y += 2) {
          const [r, g, b] = colorRsz.getpixel(x, y);
          if (r > 175 && g > 135 && r - b > 55 && g - b > 25 && Math.abs(r - g) < 75) goldPts++;
          if (b > 185 && g > 165 && b - r > 35) cyanPts++;
          if (r > 180 && r - g > 65 && r - b > 45) redPts++;
        }
      }
      const numClean = val.replace(/[^0-9kKmM.]/g, '');
      if (goldPts >= 7 && goldPts > redPts && !gFound) {
        gFound = numClean;
      } else if (cyanPts >= 7 && cyanPts > goldPts) {
        qFound = numClean.replace(/[^0-9]/g, '');
      }
    }
    return [gFound, qFound];
  }

  let [g1, q1] = await parseStripPass(false);
  if (!g1 || !q1) {
    const [g2, q2] = await parseStripPass(true);
    g1 = g1 || g2;
    q1 = q1 || q2;
  }
  return [g1, q1];
}

export const PROFILE_AVATAR_BOX_16_9 = [0.0360, 0.1325, 0.1240, 0.3055];
export const PROFILE_AVATAR_BOX_WIDE = [0.0830, 0.1325, 0.1555, 0.3055];

export function getProfileAvatarBoxPx(w, h) {
  const is16_9 = w / Math.max(h, 1) < 1.92;
  const box = is16_9 ? PROFILE_AVATAR_BOX_16_9 : PROFILE_AVATAR_BOX_WIDE;
  const x1 = Math.max(0, Math.min(w - 1, Math.trunc(pyRound(box[0] * w))));
  const y1 = Math.max(0, Math.min(h - 1, Math.trunc(pyRound(box[1] * h))));
  const x2 = Math.max(x1 + 1, Math.min(w, Math.trunc(pyRound(box[2] * w))));
  const y2 = Math.max(y1 + 1, Math.min(h, Math.trunc(pyRound(box[3] * h))));
  return [x1, y1, x2, y2];
}

/**
 * Port of Python extract_profile(im).
 */
export async function extractProfile(im, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const w = imRgb.width;
  const h = imRgb.height;
  const is16_9 = w / Math.max(h, 1) < 1.92;

  let avatar;
  let xLo;
  let xHi;
  let rx1;
  let rx2;
  if (is16_9) {
    avatar = cropPctBox(imRgb, PROFILE_AVATAR_BOX_16_9);
    xLo = Math.trunc(w * 0.050);
    xHi = Math.trunc(w * 0.280);
    rx1 = Math.trunc(w * 0.0360);
    rx2 = Math.trunc(w * 0.2980);
  } else {
    avatar = cropPctBox(imRgb, PROFILE_AVATAR_BOX_WIDE);
    xLo = Math.trunc(w * 0.095);
    xHi = Math.trunc(w * 0.275);
    rx1 = Math.trunc(w * 0.0840);
    rx2 = Math.trunc(w * 0.3025);
  }

  const stepX = Math.max(1, Math.trunc(pyRound((6 * w) / STD_SCREEN_W)));
  const spkOff = Math.max(2, Math.trunc(pyRound((4 * h) / STD_SCREEN_H)));
  const topY1 = Math.trunc(h * 0.515);
  const topY2 = Math.trunc(h * 0.566);
  const btmY1 = Math.trunc(h * 0.765);
  const btmY2 = Math.trunc(h * 0.810);

  function rowLuma(yIdx) {
    const y = Math.max(0, Math.min(h - 1, yIdx));
    let sum = 0;
    let cnt = 0;
    const rowOff = y * w * 3;
    for (let x = xLo; x < xHi; x += stepX) {
      const off = rowOff + x * 3;
      sum += imRgb.data[off] + imRgb.data[off + 1] + imRgb.data[off + 2];
      cnt++;
    }
    return sum / Math.max(cnt, 1);
  }

  const topVals = new Map();
  for (let y = Math.max(0, topY1 - spkOff); y < Math.min(h, topY2 + spkOff + 1); y++) {
    topVals.set(y, rowLuma(y));
  }
  let bestTopY = Math.trunc(h * 0.549);
  let bestTopSpk = 0.0;
  for (let y = topY1; y <= topY2; y++) {
    const v = topVals.get(y);
    const spk = v - 0.5 * ((topVals.get(y - spkOff) ?? v) + (topVals.get(y + spkOff) ?? v));
    if (spk > bestTopSpk) {
      bestTopSpk = spk;
      bestTopY = y;
    }
  }

  const btmVals = new Map();
  for (let y = Math.max(0, btmY1 - spkOff); y < Math.min(h, btmY2 + spkOff + 1); y++) {
    btmVals.set(y, rowLuma(y));
  }
  let bestBtmY = Math.trunc(h * 0.783);
  let bestBtmSpk = 0.0;
  for (let y = btmY1; y <= btmY2; y++) {
    const v = btmVals.get(y);
    const spk = v - 0.5 * ((btmVals.get(y - spkOff) ?? v) + (btmVals.get(y + spkOff) ?? v));
    if (spk > bestBtmSpk) {
      bestBtmSpk = spk;
      bestBtmY = y;
    }
  }

  const padY = Math.max(2, Math.trunc(pyRound(h * 0.0040)));
  const ry1 = bestTopSpk > 8.0 ? bestTopY + padY : Math.trunc(h * 0.5525);
  const ry2 = bestBtmSpk > 8.0 ? bestBtmY - padY : Math.trunc(h * 0.7795);
  const rankFull = imRgb.crop([rx1, ry1, rx2, ry2]);

  const [heroesCnt, skinsCnt] = await ocrProfileCounts(imRgb, ocrPool);
  return {
    full_screen_url: await saveCropJpg(imRgb, 'profile_full', 96),
    avatar_url: await saveCropJpg(avatar, 'avatar'),
    rank_full_url: await saveCropJpg(rankFull, 'rankfull', 96),
    heroes_count: heroesCnt,
    skins_count: skinsCnt,
  };
}
