import { runWindowsOcrWords } from '../ocr/win-ocr.js';
import { drawTextOnPilImage, getOcrAnchorFontSpec } from '../pil/draw.js';
import { ImageFilter, Resampling, enhanceContrast, newImage } from '../pil/index.js';
import { pyRound } from '../py/index.js';
import { cropPctBox, normViAlnum } from './constants.js';
import { ocrCurrencyBar } from './profile.js';

export async function extractVipRecharge(im, readCurrency = false, ocrPool = undefined) {
  const imStd = im.mode === 'RGB' ? im : im.convert('RGB');
  let vipQh = null;
  let vipCap = null;

  const roiTight = cropPctBox(imStd, [0.215, 0.480, 0.465, 0.560]);
  const roiWide = cropPctBox(imStd, [0.200, 0.455, 0.475, 0.700]);
  const roiBand = cropPctBox(imStd, [0.120, 0.440, 0.560, 0.600]);
  const roiPanel = cropPctBox(imStd, [0.080, 0.300, 0.620, 0.820]);
  const font = getOcrAnchorFontSpec(34);

  function whiteMaskRgb(img) {
    const out = newImage('RGB', [img.width, img.height], [20, 25, 42]);
    const src = img.data;
    const dst = out.data;
    for (let i = 0; i < src.length; i += 3) {
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      if (r >= 165 && g >= 165 && b >= 165 && Math.max(r, g, b) - Math.min(r, g, b) <= 55) {
        dst[i] = 255;
        dst[i + 1] = 255;
        dst[i + 2] = 255;
      }
    }
    return out;
  }

  async function ocrAnchored(img) {
    const canv = newImage('RGB', [img.width + 210, img.height + 44], [20, 25, 42]);
    const ty = Math.max(8, Math.floor((canv.height - 34) / 2));
    canv.paste(img, [105, 22]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 12, y: ty, font, fill: [255, 255, 255] },
      { text: 'END', x: 105 + img.width + 12, y: ty, font, fill: [255, 255, 255] },
    ]);
    const words = await runWindowsOcrWords(canv, ocrPool);
    return words
      .filter(([, , wt]) => wt.toUpperCase() !== 'TOP' && wt.toUpperCase() !== 'END')
      .map((t) => t[2])
      .join(' ');
  }

  function parseProgress(txt) {
    let clean = txt.replace(/[,.' ]/g, '');
    clean = clean.replace(/(?<=\d)[oO]|[oO](?=\d)/g, '0');
    let m = /(\d{1,7})[/|\\lI](\d{4,7})/.exec(clean);
    if (!m) m = /(\d{1,7})[/|\\lI]?(100000|50000|20000|10000)(?!\d)/.exec(clean);
    if (m) {
      const qhV = Number.parseInt(m[1], 10);
      const capV = Number.parseInt(m[2], 10);
      if (qhV >= 0 && qhV <= capV * 1.5) return [qhV, capV];
    }
    return null;
  }

  const wideTexts = [];
  for (const [roiImg, thPx, mode] of [
    [roiTight, 96, 'raw'],
    [roiTight, 96, 'contrast'],
    [roiTight, 96, 'white'],
    [roiTight, 64, 'sharp'],
    [roiTight, 140, 'sharp'],
    [roiWide, 180, 'raw'],
    [roiWide, 180, 'contrast'],
    [roiBand, 140, 'raw'],
    [roiBand, 140, 'white'],
    [roiPanel, 520, 'raw'],
  ]) {
    const twPx = Math.max(80, Math.trunc(pyRound(roiImg.width * (thPx / Math.max(roiImg.height, 1)))));
    let work = roiImg.resize([twPx, thPx], Resampling.BICUBIC);
    if (mode === 'contrast') work = enhanceContrast(work, 1.75);
    else if (mode === 'white') work = whiteMaskRgb(work);
    else if (mode === 'sharp') work = enhanceContrast(work.filter(ImageFilter.SHARPEN), 1.5);
    let txt;
    try {
      txt = await ocrAnchored(work);
    } catch {
      continue;
    }
    if (roiImg !== roiTight) wideTexts.push(txt);
    const parsed = parseProgress(txt);
    if (parsed) {
      [vipQh, vipCap] = parsed;
      break;
    }
  }

  if (vipQh === null && wideTexts.length > 0) {
    const vipCaps = { 7: 10000, 8: 20000, 9: 50000, 10: 100000 };
    for (const wt of wideTexts) {
      const cl = wt.replace(/[,.'"]/g, '');
      const mRem = /(\d{2,6})\s*thang\s*cap.*?vip\s*(\d{1,2})/.exec(normViAlnum(cl));
      if (mRem) {
        const remV = Number.parseInt(mRem[1], 10);
        const nextV = Number.parseInt(mRem[2], 10);
        if (vipCaps[nextV] && remV >= 0 && remV <= vipCaps[nextV]) {
          vipCap = vipCaps[nextV];
          vipQh = vipCap - remV;
          break;
        }
      }
    }
  }

  let currency = {};
  if (readCurrency) {
    const [gTxt, qhTxt] = await ocrCurrencyBar(imStd, 0.60, ocrPool);
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }

  const vipInfo = vipQh !== null ? { vip_qh: vipQh, vip_cap: vipCap } : null;
  return [vipInfo, currency];
}

export async function extractRankStars(im, ocrPool = undefined) {
  const imRgb = im.convert('RGB');
  const w = imRgb.width;
  const h = imRgb.height;
  const is16_9 = w / Math.max(h, 1) < 1.92;
  const x1 = Math.trunc(w * (is16_9 ? 0.73 : 0.71));
  const x2 = Math.trunc(w * (is16_9 ? 0.98 : 0.90));

  const roiStar = imRgb.crop([x1, Math.trunc(h * 0.585), x2, Math.trunc(h * 0.665)]);
  const roiMid = imRgb.crop([x1, Math.trunc(h * 0.540), x2, Math.trunc(h * 0.675)]);
  const roiWide = imRgb.crop([x1, Math.trunc(h * 0.495), x2, Math.trunc(h * 0.690)]);
  const font = getOcrAnchorFontSpec(34);

  function whiteMask(img) {
    const out = newImage('RGB', [img.width, img.height], [20, 25, 42]);
    const src = img.data;
    const dst = out.data;
    for (let i = 0; i < src.length; i += 3) {
      const r = src[i];
      const g = src[i + 1];
      const b = src[i + 2];
      if (r >= 175 && g >= 175 && b >= 175 && Math.max(r, g, b) - Math.min(r, g, b) <= 45) {
        dst[i] = 255;
        dst[i + 1] = 255;
        dst[i + 2] = 255;
      }
    }
    return out;
  }

  async function ocrAnchored(img) {
    const canv = newImage('RGB', [img.width + 210, img.height + 44], [20, 25, 42]);
    const ty = Math.max(8, Math.floor((canv.height - 34) / 2));
    canv.paste(img, [105, 22]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 12, y: ty, font, fill: [255, 255, 255] },
      { text: 'END', x: 105 + img.width + 12, y: ty, font, fill: [255, 255, 255] },
    ]);
    const words = await runWindowsOcrWords(canv, ocrPool);
    return words
      .filter(([, , wt]) => wt.toUpperCase() !== 'TOP' && wt.toUpperCase() !== 'END')
      .map((t) => t[2])
      .join(' ');
  }

  function parseStarCount(txt) {
    if (!txt) return null;
    let cleaned = txt.replace(/\d+\s*\/\s*\d+/g, ' ');
    cleaned = cleaned.replace(/[×X*]/g, 'x');
    cleaned = cleaned.replace(/(?<=x\s)[oO]|(?<=\d)[oO]|[oO](?=\d)/g, '0');
    const m = /x\s*(\d{1,4})\b/.exec(cleaned);
    if (m) {
      const val = Number.parseInt(m[1], 10);
      if (val >= 0 && val <= 9999) return val;
    }
    return null;
  }

  for (const [roi, thPx, mode] of [
    [roiMid, 96, 'raw'],
    [roiStar, 76, 'raw'],
    [roiStar, 76, 'white'],
    [roiMid, 96, 'contrast'],
    [roiWide, 140, 'raw'],
    [roiStar, 96, 'contrast'],
  ]) {
    const twPx = Math.max(70, Math.trunc(pyRound(roi.width * (thPx / Math.max(roi.height, 1)))));
    let work = roi.resize([twPx, thPx], Resampling.BICUBIC);
    if (mode === 'contrast') work = enhanceContrast(work, 1.65);
    else if (mode === 'white') work = whiteMask(work);
    let txt;
    try {
      txt = await ocrAnchored(work);
    } catch {
      continue;
    }
    const stars = parseStarCount(txt);
    if (stars !== null) return { stars, label: `x${stars}` };
  }
  return null;
}
