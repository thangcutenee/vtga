/**
 * Exact port of Pillow libImaging/Resample.c (separable convolution,
 * filter support scaling on downscale, 8bpc fixed-point precision_bits rounding).
 */

export const Resampling = Object.freeze({
  NEAREST: 0,
  LANCZOS: 1,
  BILINEAR: 2,
  BICUBIC: 3,
});

function bilinearFilter(x) {
  if (x < 0.0) x = -x;
  if (x < 1.0) return 1.0 - x;
  return 0.0;
}

function bicubicFilter(x) {
  const a = -0.5;
  if (x < 0.0) x = -x;
  if (x < 1.0) {
    return ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0;
  }
  if (x < 2.0) {
    return (((x - 5.0) * x + 8.0) * x - 4.0) * a;
  }
  return 0.0;
}

function sincFilter(x) {
  if (x === 0.0) return 1.0;
  x *= Math.PI;
  return Math.sin(x) / x;
}

function lanczosFilter(x) {
  if (-3.0 <= x && x < 3.0) {
    return sincFilter(x) * sincFilter(x / 3.0);
  }
  return 0.0;
}

function getFilterDef(filter) {
  switch (filter) {
    case Resampling.BILINEAR:
      return { fn: bilinearFilter, support: 1.0 };
    case Resampling.BICUBIC:
      return { fn: bicubicFilter, support: 2.0 };
    case Resampling.LANCZOS:
      return { fn: lanczosFilter, support: 3.0 };
    default:
      throw new Error(`Unsupported resampling filter: ${filter}`);
  }
}

/**
 * Port of Pillow precompute_coeffs + normalize_coeffs_8bpc.
 */
function precomputeCoeffs(inSize, in0, in1, outSize, filterDef) {
  const scale = (in1 - in0) / outSize;
  const filterscale = scale < 1.0 ? 1.0 : scale;
  const support = filterDef.support * filterscale;
  const ksize = Math.ceil(support) * 2 + 1;

  const bounds = new Int32Array(outSize * 2);
  const kkFloat = new Float64Array(outSize * ksize);
  const ss = 1.0 / filterscale;
  const filterFn = filterDef.fn;

  for (let xx = 0; xx < outSize; xx++) {
    const center = in0 + (xx + 0.5) * scale;
    let xmin = Math.trunc(center - support + 0.5);
    if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5);
    if (xmax > inSize) xmax = inSize;
    const count = xmax - xmin;

    const kOff = xx * ksize;
    let ww = 0.0;
    for (let x = 0; x < count; x++) {
      const w = filterFn((x + xmin - center + 0.5) * ss);
      kkFloat[kOff + x] = w;
      ww += w;
    }
    if (ww !== 0.0) {
      for (let x = 0; x < count; x++) {
        kkFloat[kOff + x] /= ww;
      }
    }
    bounds[xx * 2] = xmin;
    bounds[xx * 2 + 1] = count;
  }

  // normalize_coeffs_8bpc
  let maxval = 0.0;
  for (let i = 0; i < kkFloat.length; i++) {
    const a = Math.abs(kkFloat[i]);
    if (a > maxval) maxval = a;
  }

  let precisionBits = 32 - 8 - 2; // 22
  // Reduce precision if coefficients exceed 1.0 significantly (e.g. Lanczos/Bicubic)
  while (precisionBits > 0 && maxval >= 1 << (31 - 8 - precisionBits)) {
    precisionBits--;
  }
  const fpScale = 2 ** precisionBits;
  const kkInt = new Int32Array(outSize * ksize);
  for (let i = 0; i < kkFloat.length; i++) {
    const v = kkFloat[i];
    kkInt[i] = v < 0 ? Math.trunc(-0.5 + v * fpScale) : Math.trunc(0.5 + v * fpScale);
  }

  return { ksize, bounds, kk: kkInt, precisionBits };
}

function clip8(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : v;
}

function resampleNearest(src, srcW, srcH, dstW, dstH, ch) {
  const dst = new Uint8Array(dstW * dstH * ch);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const xMap = new Int32Array(dstW);
  for (let x = 0; x < dstW; x++) {
    let sx = Math.floor((x + 0.5) * scaleX);
    if (sx >= srcW) sx = srcW - 1;
    xMap[x] = sx * ch;
  }
  for (let y = 0; y < dstH; y++) {
    let sy = Math.floor((y + 0.5) * scaleY);
    if (sy >= srcH) sy = srcH - 1;
    const srcRow = sy * srcW * ch;
    const dstRow = y * dstW * ch;
    for (let x = 0; x < dstW; x++) {
      const sOff = srcRow + xMap[x];
      const dOff = dstRow + x * ch;
      for (let c = 0; c < ch; c++) {
        dst[dOff + c] = src[sOff + c];
      }
    }
  }
  return dst;
}

function resampleHorizontal(src, srcW, srcH, dstW, ch, coeffs) {
  const { ksize, bounds, kk, precisionBits } = coeffs;
  const dst = new Uint8Array(dstW * srcH * ch);
  const init = 2 ** (precisionBits - 1);
  const div = 2 ** precisionBits;

  if (ch === 3) {
    for (let y = 0; y < srcH; y++) {
      const srcRow = y * srcW * 3;
      const dstRow = y * dstW * 3;
      for (let x = 0; x < dstW; x++) {
        const xmin = bounds[x * 2];
        const count = bounds[x * 2 + 1];
        const kOff = x * ksize;
        let s0 = init;
        let s1 = init;
        let s2 = init;
        let sIdx = srcRow + xmin * 3;
        for (let i = 0; i < count; i++) {
          const w = kk[kOff + i];
          s0 += src[sIdx] * w;
          s1 += src[sIdx + 1] * w;
          s2 += src[sIdx + 2] * w;
          sIdx += 3;
        }
        const dIdx = dstRow + x * 3;
        dst[dIdx] = clip8(Math.floor(s0 / div));
        dst[dIdx + 1] = clip8(Math.floor(s1 / div));
        dst[dIdx + 2] = clip8(Math.floor(s2 / div));
      }
    }
  } else if (ch === 1) {
    for (let y = 0; y < srcH; y++) {
      const srcRow = y * srcW;
      const dstRow = y * dstW;
      for (let x = 0; x < dstW; x++) {
        const xmin = bounds[x * 2];
        const count = bounds[x * 2 + 1];
        const kOff = x * ksize;
        let s0 = init;
        let sIdx = srcRow + xmin;
        for (let i = 0; i < count; i++) {
          s0 += src[sIdx + i] * kk[kOff + i];
        }
        dst[dstRow + x] = clip8(Math.floor(s0 / div));
      }
    }
  } else {
    for (let y = 0; y < srcH; y++) {
      const srcRow = y * srcW * ch;
      const dstRow = y * dstW * ch;
      for (let x = 0; x < dstW; x++) {
        const xmin = bounds[x * 2];
        const count = bounds[x * 2 + 1];
        const kOff = x * ksize;
        const dIdx = dstRow + x * ch;
        for (let c = 0; c < ch; c++) {
          let s = init;
          let sIdx = srcRow + xmin * ch + c;
          for (let i = 0; i < count; i++) {
            s += src[sIdx] * kk[kOff + i];
            sIdx += ch;
          }
          dst[dIdx + c] = clip8(Math.floor(s / div));
        }
      }
    }
  }
  return dst;
}

function resampleVertical(src, w, srcH, dstH, ch, coeffs) {
  const { ksize, bounds, kk, precisionBits } = coeffs;
  const dst = new Uint8Array(w * dstH * ch);
  const init = 2 ** (precisionBits - 1);
  const div = 2 ** precisionBits;
  const stride = w * ch;

  if (ch === 3) {
    for (let y = 0; y < dstH; y++) {
      const ymin = bounds[y * 2];
      const count = bounds[y * 2 + 1];
      const kOff = y * ksize;
      const dstRow = y * stride;
      for (let x = 0; x < w; x++) {
        const x3 = x * 3;
        let s0 = init;
        let s1 = init;
        let s2 = init;
        let sIdx = ymin * stride + x3;
        for (let i = 0; i < count; i++) {
          const wgt = kk[kOff + i];
          s0 += src[sIdx] * wgt;
          s1 += src[sIdx + 1] * wgt;
          s2 += src[sIdx + 2] * wgt;
          sIdx += stride;
        }
        const dIdx = dstRow + x3;
        dst[dIdx] = clip8(Math.floor(s0 / div));
        dst[dIdx + 1] = clip8(Math.floor(s1 / div));
        dst[dIdx + 2] = clip8(Math.floor(s2 / div));
      }
    }
  } else if (ch === 1) {
    for (let y = 0; y < dstH; y++) {
      const ymin = bounds[y * 2];
      const count = bounds[y * 2 + 1];
      const kOff = y * ksize;
      const dstRow = y * w;
      for (let x = 0; x < w; x++) {
        let s0 = init;
        let sIdx = ymin * w + x;
        for (let i = 0; i < count; i++) {
          s0 += src[sIdx] * kk[kOff + i];
          sIdx += w;
        }
        dst[dstRow + x] = clip8(Math.floor(s0 / div));
      }
    }
  } else {
    for (let y = 0; y < dstH; y++) {
      const ymin = bounds[y * 2];
      const count = bounds[y * 2 + 1];
      const kOff = y * ksize;
      const dstRow = y * stride;
      for (let x = 0; x < w; x++) {
        const xc = x * ch;
        const dIdx = dstRow + xc;
        for (let c = 0; c < ch; c++) {
          let s = init;
          let sIdx = ymin * stride + xc + c;
          for (let i = 0; i < count; i++) {
            s += src[sIdx] * kk[kOff + i];
            sIdx += stride;
          }
          dst[dIdx + c] = clip8(Math.floor(s / div));
        }
      }
    }
  }
  return dst;
}

function premultiplyRgba(src) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a === 255) {
      out[i] = src[i];
      out[i + 1] = src[i + 1];
      out[i + 2] = src[i + 2];
      out[i + 3] = 255;
    } else if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
    } else {
      out[i] = ((src[i] * a + 127) / 255) | 0;
      out[i + 1] = ((src[i + 1] * a + 127) / 255) | 0;
      out[i + 2] = ((src[i + 2] * a + 127) / 255) | 0;
      out[i + 3] = a;
    }
  }
  return out;
}

function unpremultiplyRgba(src) {
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const a = src[i + 3];
    if (a === 255 || a === 0) {
      out[i] = src[i];
      out[i + 1] = src[i + 1];
      out[i + 2] = src[i + 2];
      out[i + 3] = a;
    } else {
      const inv = 255.0 / a;
      out[i] = clip8(Math.round(src[i] * inv));
      out[i + 1] = clip8(Math.round(src[i + 1] * inv));
      out[i + 2] = clip8(Math.round(src[i + 2] * inv));
      out[i + 3] = a;
    }
  }
  return out;
}

/**
 * Resample raw pixel buffer (RGB, RGBA, or L) matching Pillow Image.resize().
 */
export function resampleBuffer(src, srcW, srcH, dstW, dstH, mode, filter = Resampling.BICUBIC) {
  const ch = mode === 'L' ? 1 : mode === 'RGBA' ? 4 : 3;
  if (srcW === dstW && srcH === dstH) {
    return new Uint8Array(src);
  }
  if (filter === Resampling.NEAREST) {
    return resampleNearest(src, srcW, srcH, dstW, dstH, ch);
  }

  const filterDef = getFilterDef(filter);
  const workSrc = mode === 'RGBA' ? premultiplyRgba(src) : src;

  let cur = workSrc;
  let curW = srcW;
  let curH = srcH;

  if (dstW !== srcW) {
    const hCoeffs = precomputeCoeffs(srcW, 0, srcW, dstW, filterDef);
    cur = resampleHorizontal(cur, curW, curH, dstW, ch, hCoeffs);
    curW = dstW;
  }
  if (dstH !== srcH) {
    const vCoeffs = precomputeCoeffs(srcH, 0, srcH, dstH, filterDef);
    cur = resampleVertical(cur, curW, curH, dstH, ch, vCoeffs);
    curH = dstH;
  }

  return mode === 'RGBA' ? unpremultiplyRgba(cur) : cur;
}
