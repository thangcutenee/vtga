// Browser-side Lightroom presets utility (ES module, no backend imports).
// Mirrors src/processor/lightroom-presets.js logic and integrates the
// Lightroom 2018 (ProPhoto Linear) transform for RGBA buffers (stride = 4).

export const DEFAULT_LIGHTROOM_PRESET = 'aov_glow';
export const LEGACY_LIGHTROOM_PRESET = 'classic';

export const LIGHTROOM_PRESETS = Object.freeze([
  {
    id: 'classic',
    label: 'Lightroom Chuẩn (Cũ)',
    shortLabel: 'Chuẩn (Cũ)',
    description: 'Công thức ProPhoto Linear gốc (+0.40 EV / +30% Sat)',
    defaultExposureEv: 0.4,
    defaultSaturationPct: 30,
  },
  {
    id: 'aov_glow',
    label: 'Trong Sáng Rực Rỡ (Preset Ảnh 2)',
    shortLabel: 'Trong sáng (Ảnh 2)',
    description:
      'Shadows +41, Whites -17, Tone Curve, Temp +7, Vibrance +17, Sat +14, HSL 8 kênh, Color Grading & Calibration',
    defaultExposureEv: 0,
    defaultSaturationPct: 0,
  },
]);

export function normalizeLightroomPreset(val, fallback = LEGACY_LIGHTROOM_PRESET) {
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (s === 'aov_glow' || s === 'classic') return s;
  return fallback;
}

export function getLightroomPresetMeta(id) {
  const normalized = normalizeLightroomPreset(id, LEGACY_LIGHTROOM_PRESET);
  return LIGHTROOM_PRESETS.find((p) => p.id === normalized) || LIGHTROOM_PRESETS[0];
}

// ---------------------------------------------------------------------------
// Math helpers
// ---------------------------------------------------------------------------

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function clamp255(x) {
  return x < 0 ? 0 : x > 255 ? 255 : x;
}

function srgbToLinear(x) {
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(x) {
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function rgbToHsl(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h *= 60;
  return [h, s, l];
}

function hue2rgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hk = (((h % 360) + 360) % 360) / 360;
  return [
    hue2rgb(p, q, hk + 1 / 3),
    hue2rgb(p, q, hk),
    hue2rgb(p, q, hk - 1 / 3),
  ];
}

// ---------------------------------------------------------------------------
// PCHIP (Fritsch-Carlson monotonic cubic Hermite spline) - SciPy-compatible
// ---------------------------------------------------------------------------

function pchipSlopes(xs, ys) {
  const n = xs.length;
  const h = new Array(n - 1);
  const delta = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    delta[i] = (ys[i + 1] - ys[i]) / h[i];
  }

  const m = new Array(n).fill(0);

  if (n === 2) {
    m[0] = delta[0];
    m[1] = delta[0];
    return m;
  }

  // Interior points: weighted harmonic mean (Brodlie / Fritsch-Carlson)
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] === 0 || delta[i] === 0 || delta[i - 1] * delta[i] < 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // Endpoints: SciPy PchipInterpolator 3-point formula (shape-preserving)
  const endpointSlope = (h0, h1, d0, d1) => {
    let d = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (d * d0 <= 0) {
      d = 0;
    } else if (d0 * d1 <= 0 && Math.abs(d) > 3 * Math.abs(d0)) {
      d = 3 * d0;
    }
    return d;
  };

  m[0] = endpointSlope(h[0], h[1], delta[0], delta[1]);
  m[n - 1] = endpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);

  return m;
}

function pchipEval(xs, ys, ms, x) {
  const n = xs.length;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  let i = 0;
  // xs is small (5 points) so linear scan is fine
  while (i < n - 2 && x > xs[i + 1]) i++;
  const h = xs[i + 1] - xs[i];
  const t = (x - xs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return h00 * ys[i] + h10 * h * ms[i] + h01 * ys[i + 1] + h11 * h * ms[i + 1];
}

// ---------------------------------------------------------------------------
// aov_glow preset pixel transform
// ---------------------------------------------------------------------------

const TONE_CURVE_XS = [0, 64 / 255, 128 / 255, 192 / 255, 1];
const TONE_CURVE_YS = [1 / 255, 66 / 255, 133 / 255, 196 / 255, 253 / 255];
const TONE_CURVE_MS = pchipSlopes(TONE_CURVE_XS, TONE_CURVE_YS);

const HSL_CENTERS = [0, 30, 60, 120, 180, 230, 275, 320];
const HSL_H = [0, 0, 0, 0, 0, 0, 0.06, 0];
const HSL_S = [-0.03, 0.08, 0.06, 0.1, 0.08, -0.1, -0.09, 0];
const HSL_L = [0, -0.12, -0.26, -0.1, -0.22, -0.13, -0.1, 0];

// HSL channel mixer weights for a given hue (raised-cosine on circle)
function computeHslChannelWeights(h) {
  const weights = new Array(8).fill(0);
  const n = HSL_CENTERS.length;
  for (let k = 0; k < n; k++) {
    const c = HSL_CENTERS[k];
    const prevC = HSL_CENTERS[(k - 1 + n) % n];
    const nextC = HSL_CENTERS[(k + 1) % n];
    const dPrev = (((c - prevC) % 360) + 360) % 360;
    const dNext = (((nextC - c) % 360) + 360) % 360;
    const dh = ((((h - c + 180) % 360) + 360) % 360) - 180;
    let w = 0;
    if (dh <= 0 && dh > -dPrev) {
      w = 0.5 * (1 + Math.cos((Math.PI * dh) / dPrev));
    } else if (dh > 0 && dh < dNext) {
      w = 0.5 * (1 + Math.cos((Math.PI * dh) / dNext));
    }
    weights[k] = w;
  }
  return weights;
}

// Precompute white balance gains and calibration matrix (constants)
const AOV_TEMP = 7 / 100;
const AOV_TINT = -2 / 100;

const AOV_WB_R = Math.exp(0.32 * AOV_TEMP + 0.14 * AOV_TINT);
const AOV_WB_G = Math.exp(-0.28 * AOV_TINT);
const AOV_WB_B = Math.exp(-0.32 * AOV_TEMP + 0.14 * AOV_TINT);
const AOV_WB_NORM = 0.2126 * AOV_WB_R + 0.7152 * AOV_WB_G + 0.0722 * AOV_WB_B;
const AOV_WB = [AOV_WB_R / AOV_WB_NORM, AOV_WB_G / AOV_WB_NORM, AOV_WB_B / AOV_WB_NORM];

function buildCalibrationMatrix() {
  const rh = 0;
  const gh = (-3 / 100) * 0.18;
  const bh = (-3 / 100) * 0.18;
  const rs = 0;
  const gs = (5 / 100) * 0.35;
  const bs = (8 / 100) * 0.35;

  const row0 = [1 + rs, -0.5 * rs - gh, -0.5 * rs + bh];
  const row1 = [-0.5 * gs + rh, 1 + gs, -0.5 * gs - bh];
  const row2 = [-0.5 * bs - rh, -0.5 * bs + gh, 1 + bs];

  const normalize = (row) => {
    const sum = row[0] + row[1] + row[2];
    return [row[0] / sum, row[1] / sum, row[2] / sum];
  };

  return [normalize(row0), normalize(row1), normalize(row2)];
}

const AOV_CAL_MATRIX = buildCalibrationMatrix();

function applyAovGlowPixel(r01, g01, b01) {
  // (1) sRGB -> linear
  let r = srgbToLinear(r01);
  let g = srgbToLinear(g01);
  let b = srgbToLinear(b01);

  // (2) White Balance
  r *= AOV_WB[0];
  g *= AOV_WB[1];
  b *= AOV_WB[2];

  // (3) Camera Calibration: matrix multiply, clamp, linear -> sRGB
  const m = AOV_CAL_MATRIX;
  let cr = m[0][0] * r + m[0][1] * g + m[0][2] * b;
  let cg = m[1][0] * r + m[1][1] * g + m[1][2] * b;
  let cb = m[2][0] * r + m[2][1] * g + m[2][2] * b;
  cr = clamp01(cr);
  cg = clamp01(cg);
  cb = clamp01(cb);
  r = linearToSrgb(cr);
  g = linearToSrgb(cg);
  b = linearToSrgb(cb);

  // (4) Basic Light
  const contrast = -0.02;
  const highlights = 0;
  const shadows = 0.41;
  const whites = -0.17;
  const blacks = 0;
  const dehaze = 0.03;

  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const lumSafe = Math.max(lum, 1e-5);

  const wBlacks = Math.exp(-Math.pow(lum / 0.18, 2)) * (1 - lum);
  const wShadows = 4 * lum * Math.pow(1 - lum, 2.2);
  const wHighlights = 4 * Math.pow(lum, 2.2) * (1 - lum);
  const wWhites = Math.exp(-Math.pow((1 - lum) / 0.22, 2)) * lum;

  const dl =
    0.16 * blacks * wBlacks +
    0.28 * shadows * wShadows +
    0.25 * highlights * wHighlights +
    0.14 * whites * wWhites +
    contrast * 0.14 * Math.sin(2 * Math.PI * lum - Math.PI) * Math.sqrt(Math.max(0, lum * (1 - lum) * 4)) -
    0.1 * dehaze * Math.pow(1 - lum, 1.6);

  const newLum = clamp01(lum + dl);
  const scale = Math.min(newLum / lumSafe, 3.0);
  const blendProp = clamp01(lum / 0.15);

  r = clamp01(blendProp * (r * scale) + (1 - blendProp) * (r + (newLum - lum)));
  g = clamp01(blendProp * (g * scale) + (1 - blendProp) * (g + (newLum - lum)));
  b = clamp01(blendProp * (b * scale) + (1 - blendProp) * (b + (newLum - lum)));

  // (5) Master RGB Tone Curve (PCHIP)
  r = clamp01(pchipEval(TONE_CURVE_XS, TONE_CURVE_YS, TONE_CURVE_MS, r));
  g = clamp01(pchipEval(TONE_CURVE_XS, TONE_CURVE_YS, TONE_CURVE_MS, g));
  b = clamp01(pchipEval(TONE_CURVE_XS, TONE_CURVE_YS, TONE_CURVE_MS, b));

  // (6) RGB -> HSL, Vibrance + Saturation
  const hsl = rgbToHsl(r, g, b);
  let h = hsl[0];
  let s = hsl[1];
  let l = hsl[2];

  const vib = 0.17;
  const sat = 0.14 + 0.18 * 0.03;

  const dhSkin = Math.abs(((((h - 28 + 180) % 360) + 360) % 360) - 180);
  const skinProt = 1 - 0.35 * Math.exp(-Math.pow(dhSkin / 22, 2));

  s = clamp01(s + vib * 0.55 * skinProt * s * Math.pow(1 - s, 0.85));
  s = clamp01(s + sat * 0.85 * s * (1 - 0.45 * s));

  // (7) 8-channel HSL Color Mixer
  const weights = computeHslChannelWeights(h);
  let dhShift = 0;
  let dsShift = 0;
  let dlShift = 0;
  for (let k = 0; k < 8; k++) {
    dhShift += weights[k] * HSL_H[k];
    dsShift += weights[k] * HSL_S[k];
    dlShift += weights[k] * HSL_L[k];
  }
  dhShift *= 25.0;
  dlShift *= 0.22 * Math.pow(s, 0.7) * (1 - Math.abs(2 * l - 1));

  h = (((h + dhShift) % 360) + 360) % 360;
  if (dsShift >= 0) {
    s = clamp01(s + dsShift * 0.75 * s * (1 - 0.4 * s));
  } else {
    s = clamp01(s * (1 + dsShift));
  }
  l = clamp01(l + dlShift);

  // HSL -> RGB
  const rgb = hslToRgb(h, s, l);
  r = rgb[0];
  g = rgb[1];
  b = rgb[2];

  // (8) Color Grading Shadows (hue = 307, sat = 0.03)
  const lum2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const wSh = Math.pow(clamp01(1 - lum2 / 0.55), 1.5);
  const tintRgb = hslToRgb(307, 1.0, 0.5);
  const factor = wSh * (lum2 * (1 - lum2) * 3.5 + 0.15) * 0.3 * 0.03;
  r = clamp01(r + (tintRgb[0] - 0.5) * factor);
  g = clamp01(g + (tintRgb[1] - 0.5) * factor);
  b = clamp01(b + (tintRgb[2] - 0.5) * factor);

  return [r, g, b];
}

// ---------------------------------------------------------------------------
// 33x33x33 3D LUT
// ---------------------------------------------------------------------------

const LUT_SIZE = 33;
const LUT_TOTAL = LUT_SIZE * LUT_SIZE * LUT_SIZE * 3;

let cachedAovGlowLut = null;

function buildAovGlowLut33() {
  const lut = new Float32Array(LUT_TOTAL);
  const denom = LUT_SIZE - 1;
  let idx = 0;
  for (let ir = 0; ir < LUT_SIZE; ir++) {
    const r01 = ir / denom;
    for (let ig = 0; ig < LUT_SIZE; ig++) {
      const g01 = ig / denom;
      for (let ib = 0; ib < LUT_SIZE; ib++) {
        const b01 = ib / denom;
        const out = applyAovGlowPixel(r01, g01, b01);
        lut[idx++] = out[0] * 255;
        lut[idx++] = out[1] * 255;
        lut[idx++] = out[2] * 255;
      }
    }
  }
  return lut;
}

export function getAovGlowLut33() {
  if (!cachedAovGlowLut) {
    cachedAovGlowLut = buildAovGlowLut33();
  }
  return cachedAovGlowLut;
}

// ---------------------------------------------------------------------------
// Trilinear LUT application (in-place)
// ---------------------------------------------------------------------------

export function applyLut33ToBuffer(buf, lut, stride = 3) {
  if (!buf || !lut) return;
  const len = buf.length;
  const scale = 32 / 255;
  const s = stride || 3;
  const size = LUT_SIZE;

  for (let i = 0; i + 2 < len; i += s) {
    const rv = buf[i];
    const gv = buf[i + 1];
    const bv = buf[i + 2];

    const fr = rv * scale;
    const fg = gv * scale;
    const fb = bv * scale;

    let r0 = fr | 0;
    let g0 = fg | 0;
    let b0 = fb | 0;
    if (r0 > 31) r0 = 31;
    if (g0 > 31) g0 = 31;
    if (b0 > 31) b0 = 31;

    const dr = fr - r0;
    const dg = fg - g0;
    const db = fb - b0;

    const r1 = r0 + 1;
    const g1 = g0 + 1;
    const b1 = b0 + 1;

    const base000 = ((r0 * size + g0) * size + b0) * 3;
    const base001 = ((r0 * size + g0) * size + b1) * 3;
    const base010 = ((r0 * size + g1) * size + b0) * 3;
    const base011 = ((r0 * size + g1) * size + b1) * 3;
    const base100 = ((r1 * size + g0) * size + b0) * 3;
    const base101 = ((r1 * size + g0) * size + b1) * 3;
    const base110 = ((r1 * size + g1) * size + b0) * 3;
    const base111 = ((r1 * size + g1) * size + b1) * 3;

    const w000 = (1 - dr) * (1 - dg) * (1 - db);
    const w001 = (1 - dr) * (1 - dg) * db;
    const w010 = (1 - dr) * dg * (1 - db);
    const w011 = (1 - dr) * dg * db;
    const w100 = dr * (1 - dg) * (1 - db);
    const w101 = dr * (1 - dg) * db;
    const w110 = dr * dg * (1 - db);
    const w111 = dr * dg * db;

    const outR =
      w000 * lut[base000] +
      w001 * lut[base001] +
      w010 * lut[base010] +
      w011 * lut[base011] +
      w100 * lut[base100] +
      w101 * lut[base101] +
      w110 * lut[base110] +
      w111 * lut[base111];
    const outG =
      w000 * lut[base000 + 1] +
      w001 * lut[base001 + 1] +
      w010 * lut[base010 + 1] +
      w011 * lut[base011 + 1] +
      w100 * lut[base100 + 1] +
      w101 * lut[base101 + 1] +
      w110 * lut[base110 + 1] +
      w111 * lut[base111 + 1];
    const outB =
      w000 * lut[base000 + 2] +
      w001 * lut[base001 + 2] +
      w010 * lut[base010 + 2] +
      w011 * lut[base011 + 2] +
      w100 * lut[base100 + 2] +
      w101 * lut[base101 + 2] +
      w110 * lut[base110 + 2] +
      w111 * lut[base111 + 2];

    buf[i] = clamp255((outR + 0.5) | 0);
    buf[i + 1] = clamp255((outG + 0.5) | 0);
    buf[i + 2] = clamp255((outB + 0.5) | 0);
  }
}

// ---------------------------------------------------------------------------
// Lightroom 2018 (ProPhoto Linear) transform
// Mirrors src/processor/constants.js lookup tables with stride = 4 (RGBA).
// ---------------------------------------------------------------------------

const LR_S2L_LUT = new Float32Array(256);
const LR_L2S_SIZE = 4096;
const LR_L2S_LUT = new Uint8Array(LR_L2S_SIZE + 1);

(function initLightroom2018Tables() {
  for (let i = 0; i < 256; i++) {
    const v = i / 255;
    LR_S2L_LUT[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  for (let i = 0; i <= LR_L2S_SIZE; i++) {
    const v = i / LR_L2S_SIZE;
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    const byte = Math.round(s * 255);
    LR_L2S_LUT[i] = byte <= 0 ? 0 : byte >= 255 ? 255 : byte;
  }
})();

export function applyLightroom2018ToRgbaData(data, exposureEv = 0.4, saturationPct = 30) {
  if (!data || data.length < 4) return;

  const ev = Number(exposureEv ?? 0);
  const sat = Number(saturationPct ?? 0);
  const doExp = Math.abs(ev) > 0.001;
  const doSat = Math.abs(sat) > 0.1;
  if (!doExp && !doSat) return;

  const expA = doExp ? Math.pow(2.0, 1.5 * ev) : 1.0;
  const expAm1 = expA - 1.0;
  const satFactor = doSat ? Math.max(0.0, 1.0 + (sat / 100.0) * 1.05) : 1.0;

  const len = data.length;
  for (let i = 0; i < len; i += 4) {
    const r = LR_S2L_LUT[data[i]];
    const g = LR_S2L_LUT[data[i + 1]];
    const b = LR_S2L_LUT[data[i + 2]];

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
      pr = Math.max(0, y + (pr - y) * satFactor);
      pg = Math.max(0, y + (pg - y) * satFactor);
      pb = Math.max(0, y + (pb - y) * satFactor);
    }

    const sr = 2.034193 * pr - 0.727420 * pg - 0.306766 * pb;
    const sg = -0.228811 * pr + 1.231729 * pg - 0.002922 * pb;
    const sb = -0.008565 * pr - 0.153273 * pg + 1.161839 * pb;

    data[i] = LR_L2S_LUT[sr <= 0 ? 0 : sr >= 1 ? LR_L2S_SIZE : (sr * LR_L2S_SIZE + 0.5) | 0];
    data[i + 1] = LR_L2S_LUT[sg <= 0 ? 0 : sg >= 1 ? LR_L2S_SIZE : (sg * LR_L2S_SIZE + 0.5) | 0];
    data[i + 2] = LR_L2S_LUT[sb <= 0 ? 0 : sb >= 1 ? LR_L2S_SIZE : (sb * LR_L2S_SIZE + 0.5) | 0];
  }
}

// ---------------------------------------------------------------------------
// Preset dispatcher (RGBA, stride = 4) for Live Canvas Preview
// ---------------------------------------------------------------------------

export function applyLightroomPresetToRgbaData(data, options = {}) {
  const { preset = LEGACY_LIGHTROOM_PRESET, exposureEv, saturationPct } = options;
  const normalized = normalizeLightroomPreset(preset, LEGACY_LIGHTROOM_PRESET);

  if (normalized === 'aov_glow') {
    applyLut33ToBuffer(data, getAovGlowLut33(), 4);
    const ev = Number(exposureEv ?? 0);
    const sat = Number(saturationPct ?? 0);
    if (Math.abs(ev) > 0.001 || Math.abs(sat) > 0.1) {
      applyLightroom2018ToRgbaData(data, ev, sat);
    }
    return;
  }

  applyLightroom2018ToRgbaData(
    data,
    Number(exposureEv ?? 0.4),
    Number(saturationPct ?? 30)
  );
}
