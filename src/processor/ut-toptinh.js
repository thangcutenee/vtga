import crypto from 'node:crypto';
import { runWindowsOcrWords } from '../ocr/win-ocr.js';
import { drawTextOnPilImage, getOcrAnchorFontSpec } from '../pil/draw.js';
import { Resampling, enhanceContrast, newImage } from '../pil/index.js';
import { pyRound } from '../py/index.js';
import { UT_COLS, UT_GAPS_X, cropPctBox, getThumb1024, saveCropJpg } from './constants.js';
import { SkinMatcher } from './matcher.js';
import { findCompleteGridRows } from './shop.js';

export async function parseWinRateFromUtCrop(crop, ocrPool = undefined) {
  const cw = crop.width;
  const ch = crop.height;
  const roi = crop
    .crop([Math.trunc(cw * 0.48), Math.trunc(ch * 0.76), Math.trunc(cw * 0.98), Math.trunc(ch * 0.92)])
    .convert('RGB');
  const font = getOcrAnchorFontSpec(30);
  for (const [th, cval] of [
    [68, 1.6],
    [94, 2.2],
  ]) {
    const tw = Math.max(40, Math.trunc(pyRound(roi.width * (th / Math.max(roi.height, 1)))));
    const rsz = enhanceContrast(roi.resize([tw, th], Resampling.BICUBIC), cval);
    const canv = newImage('RGB', [tw + 185, th + 40], [20, 25, 42]);
    canv.paste(rsz, [95, 20]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 14, y: 34, font, fill: [255, 255, 255] },
      { text: 'END', x: 95 + tw + 8, y: 34, font, fill: [255, 255, 255] },
    ]);
    for (const [, , wt] of await runWindowsOcrWords(canv, ocrPool)) {
      const up = wt.toUpperCase();
      if (up === 'TOP' || up === 'END') continue;
      const m = /(\d{1,3}(?:[.,]\d+)?)/.exec(wt);
      if (m) {
        const val = Number.parseFloat(m[1].replace(',', '.'));
        if (Number.isFinite(val) && val >= 0.0 && val <= 100.0) return val;
      }
    }
  }
  return null;
}

export async function parseMatchesFromUtCrop(crop, ocrPool = undefined) {
  const cw = crop.width;
  const ch = crop.height;
  // On aligned TLT card (topH = 1.038*cw, btmH = 0.750*cw, ch = 1.788*cw),
  // "Trận <N>" sits right below the mastery badge (~71.5%..78.8% of total height)
  const roi = crop
    .crop([Math.trunc(cw * 0.48), Math.trunc(ch * 0.715), Math.trunc(cw * 0.98), Math.trunc(ch * 0.788)])
    .convert('RGB');
  const font = getOcrAnchorFontSpec(30);
  for (const [th, cval] of [
    [68, 1.6],
    [94, 2.2],
  ]) {
    const tw = Math.max(40, Math.trunc(pyRound(roi.width * (th / Math.max(roi.height, 1)))));
    const rsz = enhanceContrast(roi.resize([tw, th], Resampling.BICUBIC), cval);
    const canv = newImage('RGB', [tw + 185, th + 40], [20, 25, 42]);
    canv.paste(rsz, [95, 20]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 14, y: 34, font, fill: [255, 255, 255] },
      { text: 'END', x: 95 + tw + 8, y: 34, font, fill: [255, 255, 255] },
    ]);
    for (const [, , wt] of await runWindowsOcrWords(canv, ocrPool)) {
      const up = wt.toUpperCase();
      if (up === 'TOP' || up === 'END') continue;
      if (wt.includes('%')) continue;
      const cleaned = wt.replace(/[.,\s]/g, '');
      const m = /^(\d{1,6})$/.exec(cleaned);
      if (m) {
        const val = Number.parseInt(m[1], 10);
        if (Number.isFinite(val) && val >= 0 && val <= 200_000) return val;
      }
    }
  }
  return null;
}

/**
 * Split an OCD-aligned vertical TLT card into Hero Portrait (top) + Stats Panel (bottom),
 * resize the Stats Panel proportionally to match the Hero Portrait's height, and place them
 * side-by-side ([Hero | Stats]) to form a landscape horizontal TLT card (~2.30:1 aspect).
 */
export function makeHorizontalUtCard(alignedIm, { resample = Resampling.BICUBIC } = {}) {
  const rgb = alignedIm.mode === 'RGB' ? alignedIm : alignedIm.convert('RGB');
  const cw = rgb.width;
  const ch = rgb.height;
  if (cw < 40 || ch < 60) return rgb;

  const expectedTopH = Math.trunc(pyRound(cw * 1.038));
  const splitY =
    expectedTopH >= Math.trunc(ch * 0.45) && expectedTopH <= Math.trunc(ch * 0.68)
      ? expectedTopH
      : Math.max(20, Math.min(ch - 20, Math.trunc(pyRound(ch * (1.038 / 1.788)))));
  const btmH = ch - splitY;
  if (splitY < 20 || btmH < 20) return rgb;

  const leftPart = rgb.crop([0, 0, cw, splitY]);
  const rawRight = rgb.crop([0, splitY, cw, ch]);
  const rightW = Math.max(40, Math.trunc(pyRound(cw * (splitY / Math.max(btmH, 1)))));
  const rightPart = rawRight.resize([rightW, splitY], resample);

  const out = newImage('RGB', [cw + rightW, splitY]);
  out.paste(leftPart, [0, 0]);
  out.paste(rightPart, [cw, 0]);
  return out;
}

export function alignUtCardOcd(im) {
  let rgb = im.convert('RGB');
  let cw = rgb.width;
  let ch = rgb.height;
  if (cw < 80 || ch < 120) return rgb;
  const xsB = [0.08, 0.14, 0.20, 0.26, 0.74, 0.80, 0.86, 0.92].map((f) => Math.trunc(cw * f));

  let yBand = null;
  for (let y = Math.trunc(ch * 0.50); y < Math.trunc(ch * 0.66); y++) {
    if (y - 4 < 0 || y + 10 >= ch) continue;
    let sumBs = 0;
    let sumRs = 0;
    for (let y2 = y + 1; y2 < y + 11; y2++) {
      let bRow = 0;
      let rRow = 0;
      for (const x of xsB) {
        const [r, , b] = rgb.getpixel(x, y2);
        bRow += b;
        rRow += r;
      }
      sumBs += bRow / xsB.length;
      sumRs += rRow / xsB.length;
    }
    const mb = sumBs / 10.0;
    const mr = sumRs / 10.0;
    let minRb = 255;
    let maxRb = 0;
    for (const x of xsB) {
      const b = rgb.getpixel(x, y + 3)[2];
      if (b < minRb) minRb = b;
      if (b > maxRb) maxRb = b;
    }
    const spread = maxRb - minRb;
    let prevB = 0;
    let nextB = 0;
    for (const x of xsB) {
      prevB += rgb.getpixel(x, y - 3)[2];
      nextB += rgb.getpixel(x, y + 2)[2];
    }
    const jump = nextB / xsB.length - prevB / xsB.length;
    if (mb >= 130 && mb - mr >= 44 && spread <= 20 && jump >= 16) {
      yBand = y;
      break;
    }
  }

  if (yBand === null) return rgb;

  const yProbe = Math.min(ch - 1, yBand + 14);
  let xLeft = 0;
  for (let x = 0; x < Math.min(3, Math.floor(cw / 10)); x++) {
    const [, pg, pb] = rgb.getpixel(x, yProbe);
    if (pg < 76 || pb < 133) xLeft = x + 1;
    else break;
  }
  let xRight = cw;
  for (let x = cw - 1; x > Math.max(cw - 4, cw - 1 - Math.floor(cw / 10)); x--) {
    const [, pg, pb] = rgb.getpixel(x, yProbe);
    if (pg < 76 || pb < 133) xRight = x;
    else break;
  }

  if (xLeft > 0 || xRight < cw) {
    rgb = rgb.crop([xLeft, 0, xRight, ch]);
    cw = rgb.width;
    ch = rgb.height;
  }

  const topH = Math.trunc(pyRound(cw * 1.038));
  const btmH = Math.trunc(pyRound(cw * 0.750));
  const outH = topH + btmH;
  const srcY1 = yBand - topH;
  const srcY2 = yBand + btmH;

  if (srcY1 >= 0 && srcY2 <= ch) {
    return rgb.crop([0, srcY1, cw, srcY2]);
  }

  const out = newImage('RGB', [cw, outH]);
  const validY1 = Math.max(0, srcY1);
  const validY2 = Math.min(ch, srcY2);
  const dstY = Math.max(0, -srcY1);
  if (validY2 > validY1) {
    out.paste(rgb.crop([0, validY1, cw, validY2]), [0, dstY]);
  }
  if (dstY > 0) {
    const topStrip = rgb.crop([0, 0, cw, 1]);
    for (let yy = 0; yy < dstY; yy++) out.paste(topStrip, [0, yy]);
  }
  const paintedBtm = dstY + Math.max(0, validY2 - validY1);
  if (paintedBtm < outH) {
    const btmStrip = rgb.crop([0, ch - 1, cw, ch]);
    for (let yy = paintedBtm; yy < outH; yy++) out.paste(btmStrip, [0, yy]);
  }
  return out;
}

export async function extractUaThich(im, matcher, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const rows = findCompleteGridRows(imRgb, UT_COLS, UT_GAPS_X, 0.205, 0.975, 0.480, 0.640);
  const prepared = [];
  for (const [ry1, ry2] of rows) {
    for (const [cx1, cx2] of UT_COLS) {
      let rawC = cropPctBox(imRgb, [cx1, ry1, cx2, ry2]);
      if (rawC.width < 320) {
        const th = Math.max(120, Math.trunc(pyRound(rawC.height * (380.0 / Math.max(rawC.width, 1)))));
        rawC = rawC.resize([380, th], Resampling.BICUBIC);
      }
      const crop = alignUtCardOcd(rawC);
      prepared.push({ crop, vec: SkinMatcher.computeDedupVec(crop) });
    }
  }

  const cards = new Array(prepared.length);
  let cursor = 0;
  const workerCount = Math.min(2, prepared.length);
  async function cardWorker() {
    while (cursor < prepared.length) {
      const idx = cursor++;
      const { crop, vec } = prepared[idx];
      const [wr, matches, imgUrl] = await Promise.all([
        parseWinRateFromUtCrop(crop, ocrPool),
        parseMatchesFromUtCrop(crop, ocrPool),
        saveCropJpg(crop, 'uathich'),
      ]);
      cards[idx] = {
        id: `ut_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
        uid: `ut_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
        image: imgUrl,
        win_rate: wr,
        matches,
        aspect: pyRound(crop.width / Math.max(crop.height, 1), 4),
        dedup_vec: vec,
      };
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => cardWorker()));
  return cards;
}

export function classifyTopBadgeWithConfidence(cropIm) {
  const rgb = cropIm.convert('RGB');
  const w = rgb.width;
  const h = rgb.height;

  const stats = { green: 0, blue: 0, purple: 0, red: 0, gold: 0, tot: 0 };

  const x0 = Math.trunc(w * 0.28);
  const x1 = Math.trunc(w * 0.72);
  const y0 = Math.trunc(h * 0.64);
  const y1 = Math.trunc(h * 0.84);
  const stepX = Math.max(1, Math.floor(w / 70));
  const stepY = Math.max(1, Math.floor(h / 95));

  for (let y = y0; y < y1; y += stepY) {
    for (let x = x0; x < x1; x += stepX) {
      const [r, g, b] = rgb.getpixel(x, y);
      if (b > r + 15 && r < 115 && g < 115) continue;
      if (Math.max(r, g, b) - Math.min(r, g, b) < 22) continue;
      if (g > r + 16 && g > b + 16) {
        stats.green++;
      } else if (b > r + 24 && g > r + 6) {
        stats.blue++;
      } else if (r > 115 && b > 115 && r + b - 2 * g > 28) {
        stats.purple++;
      } else if (r > 140 && r - g >= 58 && r - b >= 55 && g < 130) {
        stats.red++;
      } else if (r > 155 && g >= 115 && r - b >= 45 && r - g < 65) {
        stats.gold++;
      } else {
        continue;
      }
      stats.tot++;
    }
  }

  const { green, blue, purple, red, gold, tot } = stats;

  if (tot > 0) {
    const minStrong = Math.max(8, Math.round(tot * 0.08));

    if (
      green >= minStrong &&
      green >= blue * 1.6 &&
      green >= purple * 1.6 &&
      green >= red * 1.6
    ) {
      return { badgeType: 'khu_vuc', confident: true, stats };
    }
    if (
      blue >= minStrong &&
      blue >= green * 1.4 &&
      blue >= purple * 1.4 &&
      blue >= red * 1.4
    ) {
      return { badgeType: 'thanh_pho', confident: true, stats };
    }
    if (
      purple >= minStrong &&
      purple >= red * 1.6 &&
      purple >= green * 1.6 &&
      purple >= blue * 1.6
    ) {
      return { badgeType: 'viet_nam', confident: true, stats };
    }

    const warm = red + gold;
    if (warm >= Math.max(12, Math.round(tot * 0.12))) {
      const redShare = red / warm;
      if (red >= Math.max(14, Math.round(tot * 0.12)) && redShare >= 0.36) {
        return { badgeType: 'top100_may_chu', confident: true, stats };
      }
      if (gold >= Math.max(14, Math.round(tot * 0.12)) && redShare <= 0.22) {
        return { badgeType: 'may_chu', confident: true, stats };
      }
      if (redShare > 0.22 && redShare < 0.36) {
        return {
          badgeType: redShare >= 0.28 ? 'top100_may_chu' : 'may_chu',
          confident: false,
          stats,
        };
      }
    }
  }

  let rs = 0;
  let gs = 0;
  let bs = 0;
  let cnt = 0;
  for (let dx = -6; dx <= 6; dx += 3) {
    for (let dy = -6; dy <= 6; dy += 3) {
      const x = Math.max(0, Math.min(w - 1, Math.floor(w / 2) + dx));
      const y = Math.max(0, Math.min(h - 1, Math.trunc(h * 0.72) + dy));
      const [r, g, b] = rgb.getpixel(x, y);
      rs += r;
      gs += g;
      bs += b;
      cnt++;
    }
  }
  const r = rs / cnt;
  const g = gs / cnt;
  const b = bs / cnt;
  let fallbackType = 'khu_vuc';
  if (g > r + 20 && g > b + 15) fallbackType = 'khu_vuc';
  else if (b > r + 25 && g > r + 8) fallbackType = 'thanh_pho';
  else if (r > 115 && b > 115 && r + b - 2 * g > 30) fallbackType = 'viet_nam';
  else if (r > g + 35 && r > b + 45) fallbackType = g >= 118 ? 'may_chu' : 'top100_may_chu';
  return { badgeType: fallbackType, confident: false, stats };
}

export function detectTopBadgeType(cropIm) {
  return classifyTopBadgeWithConfidence(cropIm).badgeType;
}

export async function detectTopBadgeTypeAsync(cropIm, ocrPool = undefined) {
  const cls = classifyTopBadgeWithConfidence(cropIm);
  if (cls.confident) return cls.badgeType;

  try {
    const rgb = cropIm.convert('RGB');
    const w = rgb.width;
    const h = rgb.height;
    const y0 = Math.trunc(h * 0.80);
    const strip = rgb.crop([0, y0, w, h]);
    if (strip.width < 10 || strip.height < 6) return cls.badgeType;

    const th = Math.max(72, strip.height);
    const tw = Math.max(40, Math.trunc(pyRound(strip.width * (th / Math.max(strip.height, 1)))));
    const rsz = enhanceContrast(strip.resize([tw, th], Resampling.BICUBIC), 1.8);

    const font = getOcrAnchorFontSpec(30);
    const canv = newImage('RGB', [tw + 185, th + 40], [20, 25, 42]);
    canv.paste(rsz, [95, 20]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 14, y: 34, font, fill: [255, 255, 255] },
      { text: 'END', x: 95 + tw + 8, y: 34, font, fill: [255, 255, 255] },
    ]);

    const ocrWords = await runWindowsOcrWords(canv, ocrPool);
    const text = (ocrWords || [])
      .map((row) => String(Array.isArray(row) ? row[2] : '').trim())
      .filter((t) => t && t.toUpperCase() !== 'TOP' && t.toUpperCase() !== 'END')
      .join(' ')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd');
    if (/top\s*100\s*may|100\s*may\s*ch/.test(text)) return 'top100_may_chu';
    if (/(?:so|top|hang)\s*1\s*may/.test(text)) return 'may_chu';
    if (/viet\s*nam/.test(text)) return 'viet_nam';
    if (/thanh\s*pho|ha\s*noi|ho\s*chi\s*minh|tphcm/.test(text)) return 'thanh_pho';
    if (/mien\s*(?:bac|nam|trung)|khu\s*vuc/.test(text)) return 'khu_vuc';
  } catch {}

  return cls.badgeType;
}

export async function extractTopTinh(im, matcher, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const tw = 1024;
  const th = 472;
  const thumb = getThumb1024(imRgb);

  const y0 = Math.trunc(th * 0.230);
  const y1 = Math.trunc(th * 0.810);
  const xLo = Math.trunc(tw * 0.225);
  const xHi = Math.trunc(tw * 0.968);
  const gapXs = new Set();

  for (let x = xLo; x < xHi; x++) {
    const [r0, g0, b0] = thumb.getpixel(x, y0);
    const [r1, g1, b1] = thumb.getpixel(x, y1);
    let maxErr = 0;
    for (let y = Math.trunc(th * 0.275); y < Math.trunc(th * 0.645); y += 6) {
      const t = (y - y0) / (y1 - y0);
      const er = r0 * (1 - t) + r1 * t;
      const eg = g0 * (1 - t) + g1 * t;
      const eb = b0 * (1 - t) + b1 * t;
      const [r, g, b] = thumb.getpixel(x, y);
      const err = Math.abs(r - er) + Math.abs(g - eg) + Math.abs(b - eb);
      if (err > maxErr) maxErr = err;
    }
    if (maxErr < 34) gapXs.add(x);
  }

  const banners = [];
  let inB = false;
  let sx = Math.trunc(tw * 0.228);
  const endX = Math.trunc(tw * 0.965);
  const lastX = Math.trunc(tw * 0.964);
  for (let x = Math.trunc(tw * 0.228); x < endX; x++) {
    const isG = gapXs.has(x);
    if (!isG && !inB) {
      sx = x;
      inB = true;
    } else if ((isG || x === lastX) && inB) {
      const bw = (x - sx) / tw;
      if (bw >= 0.115 && bw <= 0.158) {
        const crop = cropPctBox(imRgb, [sx / tw, 0.265, (x - 1) / tw, 0.656]);
        banners.push({
          id: `top_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`,
          image: await saveCropJpg(crop, 'toptinh'),
          badge_type: await detectTopBadgeTypeAsync(crop, ocrPool),
          dedup_vec: SkinMatcher.computeDedupVec(crop),
        });
      }
      inB = false;
    }
  }
  return banners;
}
