import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_DIR,
  EXPORTS_DIR,
  IGNORED_THUMBS_DIR,
  PROJECT_ROOT,
  SESSION_CROPS_DIR,
  SKINS_DIR,
} from '../config.js';
import { Resampling, enhanceColor, newImage } from '../pil/index.js';
import { pyRound, stripVietnameseDiacritics } from '../py/index.js';

export { DATA_DIR, EXPORTS_DIR, IGNORED_THUMBS_DIR, PROJECT_ROOT, SESSION_CROPS_DIR, SKINS_DIR };

for (const d of [SESSION_CROPS_DIR, EXPORTS_DIR, SKINS_DIR, IGNORED_THUMBS_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

export const STD_SCREEN_W = 3584;
export const STD_SCREEN_H = 1654;
export const STD_CARD_W = 382;
export const STD_CARD_H = 539;
export const STD_AVATAR_W = 260;
export const STD_AVATAR_H = 286;

export const SHOP_COLS = [
  [0.2490, 0.3682],
  [0.3740, 0.4941],
  [0.5000, 0.6191],
  [0.6250, 0.7441],
  [0.7490, 0.8701],
];
export const SHOP_GAPS_X = [0.3711, 0.4970, 0.6220, 0.7466];

export const UT_COLS = [
  [0.2729, 0.4156],
  [0.4284, 0.5711],
  [0.5841, 0.7268],
  [0.7397, 0.8824],
];
export const UT_GAPS_X = [0.4216, 0.5773, 0.7330];

export function resizeSkinStandard(im) {
  const rgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const srcW = rgb.width;
  const srcH = rgb.height;
  if (srcW === STD_CARD_W && srcH === STD_CARD_H) {
    return rgb;
  }
  const scale = Math.max(STD_CARD_W / Math.max(srcW, 1), STD_CARD_H / Math.max(srcH, 1));
  const nw = Math.max(1, Math.trunc(pyRound(srcW * scale)));
  const nh = Math.max(1, Math.trunc(pyRound(srcH * scale)));
  const rsz = rgb.resize([nw, nh], Resampling.LANCZOS);
  const left = Math.floor((nw - STD_CARD_W) / 2);
  const top = Math.floor((nh - STD_CARD_H) / 2);
  return rsz.crop([left, top, left + STD_CARD_W, top + STD_CARD_H]);
}

export function resizeAvatarStandard(im, bgRgb = [42, 54, 99]) {
  let rgb;
  if (im.mode === 'RGBA') {
    const bg = newImage('RGBA', [im.width, im.height], [...bgRgb, 255]);
    bg.paste(im, [0, 0], im);
    rgb = bg.convert('RGB');
  } else {
    rgb = im.mode === 'RGB' ? im : im.convert('RGB');
  }
  const srcW = rgb.width;
  const srcH = rgb.height;
  if (srcW === STD_AVATAR_W && srcH === STD_AVATAR_H) {
    return rgb;
  }
  const scale = Math.max(STD_AVATAR_W / Math.max(srcW, 1), STD_AVATAR_H / Math.max(srcH, 1));
  const nw = Math.max(STD_AVATAR_W, Math.trunc(pyRound(srcW * scale)));
  const nh = Math.max(STD_AVATAR_H, Math.trunc(pyRound(srcH * scale)));
  const rsz = rgb.resize([nw, nh], Resampling.LANCZOS);
  const left = Math.floor((nw - STD_AVATAR_W) / 2);
  const top = Math.floor((nh - STD_AVATAR_H) / 2);
  return rsz.crop([left, top, left + STD_AVATAR_W, top + STD_AVATAR_H]);
}

export function cropLogicalBox(im, boxStd, targetSize = null, resample = Resampling.BILINEAR) {
  const w = im.width;
  const h = im.height;
  const sx = w / STD_SCREEN_W;
  const sy = h / STD_SCREEN_H;
  const x1 = Math.max(0, Math.min(w - 1, Math.trunc(pyRound(boxStd[0] * sx))));
  const y1 = Math.max(0, Math.min(h - 1, Math.trunc(pyRound(boxStd[1] * sy))));
  const x2 = Math.max(x1 + 1, Math.min(w, Math.trunc(pyRound(boxStd[2] * sx))));
  const y2 = Math.max(y1 + 1, Math.min(h, Math.trunc(pyRound(boxStd[3] * sy))));
  let patch = im.crop([x1, y1, x2, y2]);
  if (targetSize && (patch.width !== targetSize[0] || patch.height !== targetSize[1])) {
    patch = patch.resize(targetSize, resample);
  }
  return patch;
}

export function cropPctBox(im, boxPct, targetSize = null, resample = Resampling.BILINEAR) {
  const w = im.width;
  const h = im.height;
  const x1 = Math.max(0, Math.min(w - 1, Math.trunc(pyRound(boxPct[0] * w))));
  const y1 = Math.max(0, Math.min(h - 1, Math.trunc(pyRound(boxPct[1] * h))));
  const x2 = Math.max(x1 + 1, Math.min(w, Math.trunc(pyRound(boxPct[2] * w))));
  const y2 = Math.max(y1 + 1, Math.min(h, Math.trunc(pyRound(boxPct[3] * h))));
  let patch = im.crop([x1, y1, x2, y2]);
  if (targetSize && (patch.width !== targetSize[0] || patch.height !== targetSize[1])) {
    patch = patch.resize(targetSize, resample);
  }
  return patch;
}

export function normalizeScreenshotSize(im) {
  return im.mode === 'RGB' ? im : im.convert('RGB');
}

/**
 * Memoize 1024x472 RGB thumbnail on `im._thumb1024` so screenshot classification
 * and grid/row/banner extractors only downscale a 3584x1654 screenshot once.
 */
export function getThumb1024(im) {
  if (im._thumb1024) return im._thumb1024;
  const rgb = im.mode === 'RGB' ? im : im.convert('RGB');
  if (rgb._thumb1024) {
    Object.defineProperty(im, '_thumb1024', { value: rgb._thumb1024, enumerable: false, configurable: true });
    return rgb._thumb1024;
  }
  const thumb =
    rgb.width === 1024 && rgb.height === 472 ? rgb : rgb.resize([1024, 472], Resampling.BILINEAR);
  Object.defineProperty(im, '_thumb1024', { value: thumb, enumerable: false, configurable: true });
  if (rgb !== im) {
    Object.defineProperty(rgb, '_thumb1024', { value: thumb, enumerable: false, configurable: true });
  }
  return thumb;
}

export async function saveCropJpg(im, prefix = 'crop', quality = 95) {
  // 128-bit cryptographic randomness to prevent cross-user crop filename guessing (I-8)
  const fname = `${prefix}_${crypto.randomBytes(16).toString('hex')}.jpg`;
  const fpath = path.join(SESSION_CROPS_DIR, fname);
  await im.convert('RGB').save(fpath, 'JPEG', { quality });
  return `/data/session_crops/${fname}`;
}

export function normViAlnum(s) {
  return stripVietnameseDiacritics(String(s || '').toLowerCase())
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export const EVO_FAMILY_ALIASES = [
  ['valhein_xathan', ['valhein', 'xa than', 'kagutsuchi']],
  ['nakroth_sieuviet', ['nakroth', 'sieu viet']],
  ['ngokhong_nhocti', ['ngo khong', 'tieu bao', 'nhoc ti', 'khi_nhocti']],
  ['butterfly_tanthe', ['butterfly', 'binh minh', 'tan the', 'butter_tanthe']],
];

export function evoFamilyKey(nameOrSkin) {
  const raw =
    nameOrSkin && typeof nameOrSkin === 'object'
      ? `${nameOrSkin.name || ''} ${nameOrSkin.id || ''}`
      : String(nameOrSkin || '');
  const norm = normViAlnum(raw);
  for (const [fam, keys] of EVO_FAMILY_ALIASES) {
    if (keys.some((k) => norm.includes(k))) return fam;
  }
  return norm.replace(/\bbac\s+(iv|iii|ii|i|v|[1-5])\b/g, '').trim();
}

const LR_LUT_CACHE = new Map();

const LR_S2L_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255.0;
  LR_S2L_LUT[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
const LR_L2S_SIZE = 4096;
const LR_L2S_LUT = new Uint8Array(LR_L2S_SIZE + 1);
for (let i = 0; i <= LR_L2S_SIZE; i++) {
  const v = i / LR_L2S_SIZE;
  const out = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1.0 / 2.4) - 0.055;
  LR_L2S_LUT[i] = Math.max(0, Math.min(255, Math.round(out * 255.0)));
}

export function getLightroomExposureLut(exposureEv) {
  if (Math.abs(exposureEv) <= 0.001) return null;
  const evKey = pyRound(Number(exposureEv), 4);
  let lut = LR_LUT_CACHE.get(evKey);
  if (!lut) {
    const expA = Math.pow(2.0, 1.5 * exposureEv);
    const expAm1 = expA - 1.0;
    lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const s = i / 255.0;
      const lin = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      let v = lin <= 0 ? 0 : lin >= 1 ? 1 : (expA * lin) / (1.0 + expAm1 * lin);
      v = Math.max(0.0, Math.min(1.0, v));
      const out = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1.0 / 2.4) - 0.055;
      lut[i] = Math.max(0, Math.min(255, Math.trunc(pyRound(out * 255.0))));
    }
    LR_LUT_CACHE.set(evKey, lut);
  }
  return lut;
}

export function applyLightroom2018ToRgbBuffer(buf, exposureEv = 0.40, saturationPct = 30.0, stride = 3) {
  const ev = Number(exposureEv ?? 0);
  const sat = Number(saturationPct ?? 0);
  const doExp = Math.abs(ev) > 0.001;
  const doSat = Math.abs(sat) > 0.1;
  if (!doExp && !doSat) return;

  const expA = doExp ? Math.pow(2.0, 1.5 * ev) : 1.0;
  const expAm1 = expA - 1.0;
  const satFactor = doSat ? Math.max(0.0, 1.0 + (sat / 100.0) * 1.05) : 1.0;

  for (let i = 0; i < buf.length; i += stride) {
    const r = LR_S2L_LUT[buf[i]];
    const g = LR_S2L_LUT[buf[i + 1]];
    const b = LR_S2L_LUT[buf[i + 2]];

    let pr = 0.529317 * r + 0.330092 * g + 0.140588 * b;
    let pg = 0.098368 * r + 0.873465 * g + 0.028169 * b;
    let pb = 0.016879 * r + 0.117663 * g + 0.865457 * b;

    if (doExp) {
      pr = pr <= 0 ? 0 : pr >= 1 ? 1 : (expA * pr) / (1.0 + expAm1 * pr);
      pg = pg <= 0 ? 0 : pg >= 1 ? 1 : (expA * pg) / (1.0 + expAm1 * pg);
      pb = pb <= 0 ? 0 : pb >= 1 ? 1 : (expA * pb) / (1.0 + expAm1 * pb);
    }

    if (doSat) {
      const y = 0.2880402 * pr + 0.7118741 * pg + 0.0000857 * pb;
      pr = y + (pr - y) * satFactor;
      pg = y + (pg - y) * satFactor;
      pb = y + (pb - y) * satFactor;
      if (pr < 0) pr = 0;
      if (pg < 0) pg = 0;
      if (pb < 0) pb = 0;
    }

    const sr =  2.034193 * pr - 0.727420 * pg - 0.306766 * pb;
    const sg = -0.228811 * pr + 1.231729 * pg - 0.002922 * pb;
    const sb = -0.008565 * pr - 0.153273 * pg + 1.161839 * pb;
    buf[i]     = LR_L2S_LUT[sr <= 0 ? 0 : sr >= 1 ? LR_L2S_SIZE : (sr * LR_L2S_SIZE + 0.5) | 0];
    buf[i + 1] = LR_L2S_LUT[sg <= 0 ? 0 : sg >= 1 ? LR_L2S_SIZE : (sg * LR_L2S_SIZE + 0.5) | 0];
    buf[i + 2] = LR_L2S_LUT[sb <= 0 ? 0 : sb >= 1 ? LR_L2S_SIZE : (sb * LR_L2S_SIZE + 0.5) | 0];
  }
}

export function applyLightroomGrade(im, exposureEv = 0.40, saturationPct = 30.0) {
  const rgb = im.mode === 'RGB' ? im.copy() : im.convert('RGB');
  applyLightroom2018ToRgbBuffer(rgb.data, exposureEv, saturationPct, 3);
  return rgb;
}
