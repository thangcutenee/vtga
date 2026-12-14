import fs from 'node:fs';
import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { PilImage } from './image.js';

const FONT_REG = [
  { path: 'C:\\Windows\\Fonts\\calibri.ttf', family: 'AoVCalibri' },
  { path: 'C:\\Windows\\Fonts\\calibrib.ttf', family: 'AoVCalibriBold' },
  { path: 'C:\\Windows\\Fonts\\arial.ttf', family: 'AoVArial' },
  { path: 'C:\\Windows\\Fonts\\arialbd.ttf', family: 'AoVArialBold' },
  { path: 'C:\\Windows\\Fonts\\times.ttf', family: 'AoVTimes' },
  { path: 'C:\\Windows\\Fonts\\timesbd.ttf', family: 'AoVTimesBold' },
];

const registeredFamilies = new Set();
for (const f of FONT_REG) {
  try {
    if (fs.existsSync(f.path)) {
      GlobalFonts.registerFromPath(f.path, f.family);
      registeredFamilies.add(f.family);
    }
  } catch {
    // ignore missing font
  }
}

export function getRegularFontSpec(size) {
  const fam = registeredFamilies.has('AoVCalibri')
    ? 'AoVCalibri'
    : registeredFamilies.has('AoVArial')
      ? 'AoVArial'
      : registeredFamilies.has('AoVTimes')
        ? 'AoVTimes'
        : 'sans-serif';
  return `${Math.round(size)}px "${fam}"`;
}

export function getBoldFontSpec(size) {
  const fam = registeredFamilies.has('AoVCalibriBold')
    ? 'AoVCalibriBold'
    : registeredFamilies.has('AoVArialBold')
      ? 'AoVArialBold'
      : registeredFamilies.has('AoVTimesBold')
        ? 'AoVTimesBold'
        : 'sans-serif';
  return `${Math.round(size)}px "${fam}"`;
}

export function getOcrAnchorFontSpec(size = 30) {
  const fam = registeredFamilies.has('AoVArialBold')
    ? 'AoVArialBold'
    : registeredFamilies.has('AoVCalibriBold')
      ? 'AoVCalibriBold'
      : registeredFamilies.has('AoVArial')
        ? 'AoVArial'
        : 'sans-serif';
  return `${Math.round(size)}px "${fam}"`;
}

function rgbaCss(color) {
  if (typeof color === 'string') return color;
  if (Array.isArray(color)) {
    const [r, g, b, a] = color;
    if (a !== undefined) return `rgba(${r},${g},${b},${(a / 255).toFixed(4)})`;
    return `rgb(${r},${g},${b})`;
  }
  return `rgb(${color},${color},${color})`;
}

/**
 * Draw text onto a CanvasRenderingContext2D using Pillow's default anchor="la" (left, ascender).
 */
export function pilText(ctx, text, x, y, fontSpec, fill) {
  ctx.save();
  ctx.font = fontSpec;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = rgbaCss(fill);
  ctx.fillText(String(text), x, y);
  ctx.restore();
}

/**
 * Measure text bounding box approximating Pillow ImageDraw.textbbox((x, y), text, font).
 * Returns [left, top, right, bottom].
 */
export function pilTextBBox(ctx, text, x, y, fontSpec) {
  ctx.save();
  ctx.font = fontSpec;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const m = ctx.measureText(String(text));
  ctx.restore();
  const left = x - (m.actualBoundingBoxLeft || 0);
  const right = x + (m.actualBoundingBoxRight || m.width || 0);
  const top = y + (m.fontBoundingBoxAscent !== undefined && m.actualBoundingBoxAscent !== undefined
    ? Math.max(0, m.fontBoundingBoxAscent - m.actualBoundingBoxAscent)
    : 0);
  const height = (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0);
  const bottom = height > 0 ? top + height : y + (m.fontBoundingBoxDescent || 16);
  return [Math.round(left), Math.round(top), Math.round(right), Math.round(bottom)];
}

/**
 * Create a Pillow-compatible L-mode rounded rectangle mask using @napi-rs/canvas.
 */
export function makeRoundedRectMask(w, h, radius) {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#ffffff';
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.quadraticCurveTo(w, 0, w, r);
  ctx.lineTo(w, h - r);
  ctx.quadraticCurveTo(w, h, w - r, h);
  ctx.lineTo(r, h);
  ctx.quadraticCurveTo(0, h, 0, h - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fill();

  const imgData = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let p = 0, i = 3; p < w * h; p++, i += 4) {
    out[p] = imgData[i];
  }
  return new PilImage(w, h, 'L', out);
}

let scratchMeasureCtx = null;
export function measurePilTextBBox(text, fontSpec) {
  if (!scratchMeasureCtx) {
    scratchMeasureCtx = createCanvas(16, 16).getContext('2d');
  }
  return pilTextBBox(scratchMeasureCtx, text, 0, 0, fontSpec);
}

/**
 * Exact visual ink bounding box [left, top, right, bottom] relative to (0, 0)
 * when rendered with pilText (textAlign='left', textBaseline='top').
 */
export function measureCanvasInkBBox(text, fontSpec) {
  if (!scratchMeasureCtx) {
    scratchMeasureCtx = createCanvas(16, 16).getContext('2d');
  }
  const ctx = scratchMeasureCtx;
  ctx.save();
  ctx.font = fontSpec;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const m = ctx.measureText(String(text));
  ctx.restore();
  const left = -(m.actualBoundingBoxLeft || 0);
  const right = m.actualBoundingBoxRight || m.width || 0;
  const top = m.actualBoundingBoxAscent !== undefined ? -m.actualBoundingBoxAscent : 0;
  const bottom = m.actualBoundingBoxDescent !== undefined ? m.actualBoundingBoxDescent : (m.fontBoundingBoxDescent || 16);
  return [Math.round(left), Math.round(top), Math.round(right), Math.round(bottom)];
}

const trueDigitBoundsCache = new Map();

/**
 * Vertical ink bounds { top, bottom, height, mid } for true digits ("0128"),
 * cached per fontSpec. Offsets are relative to textBaseline='top' at (0, 0).
 */
export function measureTrueDigitVerticalBounds(fontSpec) {
  if (trueDigitBoundsCache.has(fontSpec)) {
    return trueDigitBoundsCache.get(fontSpec);
  }

  const mPx = /(\d+(?:\.\d+)?)px/.exec(String(fontSpec));
  const approxPx = Math.max(8, Math.ceil(Number(mPx?.[1] || 32)));
  const cw = Math.max(64, approxPx * 6);
  const ch = Math.max(48, approxPx * 3);
  const padY = Math.max(12, Math.ceil(approxPx * 0.8));

  const ctx = createCanvas(cw, ch).getContext('2d');
  ctx.clearRect(0, 0, cw, ch);
  pilText(ctx, '0128', 8, padY, fontSpec, [255, 255, 255, 255]);

  const data = ctx.getImageData(0, 0, cw, ch).data;
  let minY = ch;
  let maxY = -1;
  for (let y = 0; y < ch; y++) {
    const row = y * cw * 4;
    for (let x = 0; x < cw; x++) {
      if (data[row + x * 4 + 3] > 20) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        break;
      }
    }
  }

  let top;
  let bottom;
  if (maxY >= minY) {
    top = minY - padY;
    bottom = maxY - padY;
  } else {
    const [, inkTop, , inkBottom] = measureCanvasInkBBox('0128', fontSpec);
    top = inkTop;
    bottom = inkBottom;
  }

  const height = Math.max(1, bottom - top + 1);
  const mid = (top + bottom) / 2;
  const result = { top, bottom, height, mid };
  trueDigitBoundsCache.set(fontSpec, result);
  return result;
}

function traceRoundedRect(ctx, x1, y1, x2, y2, radius) {
  const w = Math.max(0, x2 - x1);
  const h = Math.max(0, y2 - y1);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x1 + r, y1);
  ctx.lineTo(x2 - r, y1);
  ctx.quadraticCurveTo(x2, y1, x2, y1 + r);
  ctx.lineTo(x2, y2 - r);
  ctx.quadraticCurveTo(x2, y2, x2 - r, y2);
  ctx.lineTo(x1 + r, y2);
  ctx.quadraticCurveTo(x1, y2, x1, y2 - r);
  ctx.lineTo(x1, y1 + r);
  ctx.quadraticCurveTo(x1, y1, x1 + r, y1);
  ctx.closePath();
}

function pilImageToCanvas(pilImg, allowGrayscale = true) {
  const { width: w, height: h, mode, data } = pilImg;
  if (w <= 0 || h <= 0) return null;
  if (!allowGrayscale && mode !== 'RGB' && mode !== 'RGBA') return null;

  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(w, h);
  const dst = imgData.data;

  if (mode === 'RGB') {
    for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
      dst[j] = data[i];
      dst[j + 1] = data[i + 1];
      dst[j + 2] = data[i + 2];
      dst[j + 3] = 255;
    }
  } else if (mode === 'RGBA') {
    dst.set(data);
  } else {
    for (let i = 0, j = 0; i < data.length; i++, j += 4) {
      dst[j] = data[i];
      dst[j + 1] = data[i];
      dst[j + 2] = data[i];
      dst[j + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return { canvas, ctx, w, h };
}

function writeCanvasBackToPil(ctx, pilImg) {
  const { width: w, height: h, mode, data } = pilImg;
  const outData = ctx.getImageData(0, 0, w, h).data;
  if (mode === 'RGB') {
    for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
      data[i] = outData[j];
      data[i + 1] = outData[j + 1];
      data[i + 2] = outData[j + 2];
    }
  } else if (mode === 'RGBA') {
    data.set(outData);
  } else {
    for (let i = 0, j = 0; i < data.length; i++, j += 4) {
      data[i] = outData[j];
    }
  }
  return pilImg;
}

/**
 * Execute canvas drawing operations (text, line, roundedRect) directly on a PilImage (RGB, RGBA, or L).
 */
export function drawOpsOnPilImage(pilImg, ops) {
  if (!pilImg || !ops || ops.length === 0) return pilImg;
  const surface = pilImageToCanvas(pilImg, true);
  if (!surface) return pilImg;
  const { ctx } = surface;

  for (const op of ops) {
    if (op.type === 'text') {
      pilText(ctx, op.text, op.x, op.y, op.font, op.fill);
      continue;
    }
    if (op.type === 'line') {
      ctx.save();
      ctx.strokeStyle = rgbaCss(op.fill);
      ctx.lineWidth = op.width || 1;
      ctx.beginPath();
      ctx.moveTo(op.x1, op.y1 + 0.5);
      ctx.lineTo(op.x2 + 1, op.y2 + 0.5);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    if (op.type === 'roundedRect') {
      ctx.save();
      if (op.fill !== undefined && op.fill !== null) {
        traceRoundedRect(ctx, op.x1, op.y1, op.x2 + 1, op.y2 + 1, op.radius || 0);
        ctx.fillStyle = rgbaCss(op.fill);
        ctx.fill();
      }
      if (op.outline !== undefined && op.outline !== null) {
        const lw = op.width || 1;
        const inset = lw / 2;
        traceRoundedRect(
          ctx,
          op.x1 + inset,
          op.y1 + inset,
          op.x2 + 1 - inset,
          op.y2 + 1 - inset,
          Math.max(0, (op.radius || 0) - inset / 2)
        );
        ctx.strokeStyle = rgbaCss(op.outline);
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  return writeCanvasBackToPil(ctx, pilImg);
}

/**
 * Draw text directly onto a PilImage (RGB or RGBA) — used for OCR anchor strips ("TOP" / "END").
 */
export function drawTextOnPilImage(pilImg, items) {
  if (!pilImg || !items || items.length === 0) return pilImg;
  const surface = pilImageToCanvas(pilImg, true);
  if (!surface) return pilImg;
  const { ctx } = surface;
  for (const item of items) {
    pilText(ctx, item.text, item.x, item.y, item.font, item.fill);
  }
  return writeCanvasBackToPil(ctx, pilImg);
}

/**
 * Stamps a crisp tiled diagonal watermark + center trial notice onto an RGB/RGBA PilImage.
 * Executed ONLY on unactivated trial renders when Limit Mode is enabled.
 */
export function drawTrialWatermarkOnPilImage(pilImg, watermarkText) {
  const text = String(watermarkText || '').trim();
  if (!pilImg || !text) return pilImg;
  const surface = pilImageToCanvas(pilImg, false);
  if (!surface) return pilImg;
  const { ctx, w, h } = surface;

  const diagFontSize = Math.max(22, Math.min(72, Math.round(Math.min(w, h) * 0.048)));
  const diagFont = getBoldFontSpec(diagFontSize);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.rotate(-Math.PI / 7.5);
  ctx.font = diagFont;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const metrics = ctx.measureText(text);
  const stepX = Math.max(260, Math.round((metrics.width || diagFontSize * 8) + diagFontSize * 3.2));
  const stepY = Math.max(130, Math.round(diagFontSize * 3.6));
  const span = Math.hypot(w, h);

  let rowIdx = 0;
  for (let y = -span; y <= span; y += stepY, rowIdx++) {
    const offsetX = (rowIdx % 2) * Math.round(stepX / 2);
    for (let x = -span; x <= span; x += stepX) {
      const px = x + offsetX;
      ctx.lineWidth = Math.max(3, Math.round(diagFontSize * 0.14));
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.strokeText(text, px, y);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.fillText(text, px, y);
    }
  }
  ctx.restore();

  // Prominent center-bottom banner so resizing doesn't obscure trial status
  const bannerFontSize = Math.max(20, Math.min(54, Math.round(Math.min(w, h) * 0.038)));
  const bannerFont = getBoldFontSpec(bannerFontSize);
  ctx.save();
  ctx.font = bannerFont;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const bm = ctx.measureText(text);
  const bw = Math.min(w - 32, Math.round((bm.width || bannerFontSize * 10) + bannerFontSize * 2.2));
  const bh = Math.round(bannerFontSize * 1.9);
  const bx1 = Math.round((w - bw) / 2);
  const by1 = Math.round(h / 2 - bh / 2);
  traceRoundedRect(ctx, bx1, by1, bx1 + bw, by1 + bh, Math.round(bh / 2));
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.fill();
  ctx.lineWidth = Math.max(2, Math.round(bannerFontSize * 0.08));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fillText(text, Math.round(w / 2), Math.round(h / 2));
  ctx.restore();

  return writeCanvasBackToPil(ctx, pilImg);
}

/**
 * Stamps a crisp 2-line repeating diagonal anti-theft watermark directly onto the
 * low-resolution edit preview image (baked into JPEG pixels so inspecting DevTools
 * or right-click saving cannot retrieve a clean image).
 */
const EDIT_WM_CACHE_MAX = 16;
const editWmCache = new Map();

export function drawEditPreviewWatermarkOnPilImage(pilImg, line1 = 'VTGA.CLICK', line2 = 'CHƯA THANH TOÁN', cardW = 84) {
  const l1 = String(line1 || '').trim();
  const l2 = String(line2 || '').trim();
  if (!pilImg || (!l1 && !l2)) return pilImg;
  if (pilImg.mode !== 'RGB' && pilImg.mode !== 'RGBA') return pilImg;

  const w = pilImg.width;
  const h = pilImg.height;
  if (w <= 0 || h <= 0) return pilImg;

  const baseCard = Math.max(58, Math.min(240, Number(cardW) || 84));
  const cacheKey = `${w}x${h}|${baseCard}|${l1}|${l2}`;

  let wmRgba = editWmCache.get(cacheKey);
  if (wmRgba) {
    // Refresh LRU order (most-recently used at the end)
    editWmCache.delete(cacheKey);
    editWmCache.set(cacheKey, wmRgba);
  } else {
    const wmCanvas = createCanvas(w, h);
    const ctx = wmCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    const f1Size = Math.max(10, Math.min(28, Math.round(baseCard * 0.165)));
    const f2Size = Math.max(9, Math.min(25, Math.round(f1Size * 0.88)));
    const font1 = getBoldFontSpec(f1Size);
    const font2 = getBoldFontSpec(f2Size);

    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((-33 * Math.PI) / 180);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';

    ctx.font = font1;
    const w1 = l1 ? ctx.measureText(l1).width : 0;
    ctx.font = font2;
    const w2 = l2 ? ctx.measureText(l2).width : 0;
    const maxTextW = Math.max(w1, w2, f1Size * 5);

    const stepX = Math.max(115, Math.round(maxTextW + f1Size * 2.3));
    const stepY = Math.max(70, Math.round((l1 && l2 ? f1Size + f2Size + 8 : f1Size + 6) * 2.65));
    const lineGap = Math.max(2, Math.round(f1Size * 0.18));
    const span = Math.hypot(w, h) + Math.max(stepX, stepY);

    const drawStampLine = (txt, font, fSize, x, y, strokeAlpha, fillAlpha) => {
      ctx.font = font;
      ctx.lineWidth = Math.max(2.0, fSize * 0.16);
      ctx.strokeStyle = `rgba(0, 0, 0, ${strokeAlpha})`;
      ctx.strokeText(txt, x, y);
      ctx.fillStyle = `rgba(255, 255, 255, ${fillAlpha})`;
      ctx.fillText(txt, x, y);
    };

    let rowIdx = 0;
    for (let y = -span; y <= span; y += stepY, rowIdx++) {
      const offsetX = (rowIdx % 2) * Math.round(stepX / 2);
      for (let x = -span; x <= span; x += stepX) {
        const px = x + offsetX;
        if (l1 && l2) {
          drawStampLine(l1, font1, f1Size, px, y - (f2Size + lineGap) / 2, 0.72, 0.9);
          drawStampLine(l2, font2, f2Size, px, y + (f1Size + lineGap) / 2, 0.7, 0.86);
        } else {
          drawStampLine(l1 || l2, font1, f1Size, px, y, 0.72, 0.9);
        }
      }
    }
    ctx.restore();

    wmRgba = new Uint8Array(ctx.getImageData(0, 0, w, h).data);
    editWmCache.set(cacheKey, wmRgba);
    if (editWmCache.size > EDIT_WM_CACHE_MAX) {
      const oldestKey = editWmCache.keys().next().value;
      editWmCache.delete(oldestKey);
    }
  }

  const data = pilImg.data;
  const isRgba = pilImg.mode === 'RGBA';
  const pixelCount = w * h;

  if (isRgba) {
    for (let p = 0, di = 0, wi = 0; p < pixelCount; p++, di += 4, wi += 4) {
      const a = wmRgba[wi + 3];
      if (a === 0) continue;
      const sr = wmRgba[wi];
      const sg = wmRgba[wi + 1];
      const sb = wmRgba[wi + 2];
      if (a === 255) {
        data[di] = sr;
        data[di + 1] = sg;
        data[di + 2] = sb;
        data[di + 3] = 255;
      } else {
        const inv = 255 - a;
        data[di] = (sr * a + data[di] * inv + 127) / 255 | 0;
        data[di + 1] = (sg * a + data[di + 1] * inv + 127) / 255 | 0;
        data[di + 2] = (sb * a + data[di + 2] * inv + 127) / 255 | 0;
        data[di + 3] = Math.min(255, a + ((data[di + 3] * inv + 127) / 255 | 0));
      }
    }
  } else {
    for (let p = 0, di = 0, wi = 0; p < pixelCount; p++, di += 3, wi += 4) {
      const a = wmRgba[wi + 3];
      if (a === 0) continue;
      const sr = wmRgba[wi];
      const sg = wmRgba[wi + 1];
      const sb = wmRgba[wi + 2];
      if (a === 255) {
        data[di] = sr;
        data[di + 1] = sg;
        data[di + 2] = sb;
      } else {
        const inv = 255 - a;
        data[di] = (sr * a + data[di] * inv + 127) / 255 | 0;
        data[di + 1] = (sg * a + data[di + 1] * inv + 127) / 255 | 0;
        data[di + 2] = (sb * a + data[di + 2] * inv + 127) / 255 | 0;
      }
    }
  }

  return pilImg;
}
