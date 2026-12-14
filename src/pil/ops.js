/**
 * Port of Pillow ImageFilter (BoxBlur, SHARPEN), ImageEnhance (Contrast, Color),
 * ImageOps (autocontrast, invert), and ImageChops (darker).
 */

function clip8(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : v;
}

/**
 * Exact port of Pillow ImagingBoxBlur (horizontal + vertical separable box blur).
 */
export function boxBlur(img, radius) {
  const r = Number(radius);
  if (r <= 0) return img.copy();
  const { width: w, height: h, mode, data: src } = img;
  const ch = mode === 'L' ? 1 : mode === 'RGBA' ? 4 : 3;

  const rInt = Math.floor(r);
  const edgeWeight = r - rInt;
  const ww = rInt * 2 + 1 + edgeWeight * 2;

  // Horizontal pass
  const tmp = new Uint8Array(w * h * ch);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w * ch;
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let acc = 0.0;
        for (let dx = -rInt; dx <= rInt; dx++) {
          const sx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
          acc += src[rowOff + sx * ch + c];
        }
        if (edgeWeight > 0) {
          const lx = x - rInt - 1 < 0 ? 0 : x - rInt - 1;
          const rx = x + rInt + 1 >= w ? w - 1 : x + rInt + 1;
          acc += (src[rowOff + lx * ch + c] + src[rowOff + rx * ch + c]) * edgeWeight;
        }
        tmp[rowOff + x * ch + c] = clip8(Math.floor(acc / ww + 0.5));
      }
    }
  }

  // Vertical pass
  const out = new Uint8Array(w * h * ch);
  const stride = w * ch;
  for (let y = 0; y < h; y++) {
    const dstRow = y * stride;
    for (let x = 0; x < w; x++) {
      const xc = x * ch;
      for (let c = 0; c < ch; c++) {
        let acc = 0.0;
        for (let dy = -rInt; dy <= rInt; dy++) {
          const sy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
          acc += tmp[sy * stride + xc + c];
        }
        if (edgeWeight > 0) {
          const uy = y - rInt - 1 < 0 ? 0 : y - rInt - 1;
          const dy2 = y + rInt + 1 >= h ? h - 1 : y + rInt + 1;
          acc += (tmp[uy * stride + xc + c] + tmp[dy2 * stride + xc + c]) * edgeWeight;
        }
        out[dstRow + xc + c] = clip8(Math.floor(acc / ww + 0.5));
      }
    }
  }

  return img._spawn(w, h, mode, out);
}

/**
 * Exact port of Pillow ImageFilter.SHARPEN:
 * 3x3 kernel [[-2,-2,-2], [-2,32,-2], [-2,-2,-2]], scale=16, offset=0.
 * Border pixels (1px edge) are copied unchanged, matching Pillow ImagingFilter3x3.
 */
export function sharpenFilter(img) {
  const { width: w, height: h, mode, data: src } = img;
  const ch = mode === 'L' ? 1 : mode === 'RGBA' ? 4 : 3;
  const out = new Uint8Array(src);
  if (w < 3 || h < 3) return img._spawn(w, h, mode, out);

  const stride = w * ch;
  for (let y = 1; y < h - 1; y++) {
    const row = y * stride;
    const prevRow = (y - 1) * stride;
    const nextRow = (y + 1) * stride;
    for (let x = 1; x < w - 1; x++) {
      const xc = x * ch;
      for (let c = 0; c < ch; c++) {
        const sumNeighbors =
          src[prevRow + xc - ch + c] +
          src[prevRow + xc + c] +
          src[prevRow + xc + ch + c] +
          src[row + xc - ch + c] +
          src[row + xc + ch + c] +
          src[nextRow + xc - ch + c] +
          src[nextRow + xc + c] +
          src[nextRow + xc + ch + c];
        const val = (32 * src[row + xc + c] - 2 * sumNeighbors) / 16.0;
        out[row + xc + c] = clip8(Math.trunc(val + (val >= 0 ? 0.5 : -0.5)));
      }
    }
  }
  return img._spawn(w, h, mode, out);
}

/**
 * Pillow Image.blend(im1, im2, alpha): out = im1 * (1 - alpha) + im2 * alpha.
 * Note: in Pillow ImageEnhance, alpha can be > 1.0 (extrapolation).
 */
export function blendImages(im1, im2, alpha) {
  const a = Number(alpha);
  const inv = 1.0 - a;
  const d1 = im1.data;
  const d2 = im2.data;
  const out = new Uint8Array(d1.length);
  for (let i = 0; i < d1.length; i++) {
    const v = d1[i] * inv + d2[i] * a;
    out[i] = clip8(Math.trunc(v));
  }
  return im1._spawn(im1.width, im1.height, im1.mode, out);
}

/**
 * Exact port of Pillow ImageEnhance.Contrast(img).enhance(factor):
 * degenerate = solid image filled with int(mean(img.convert("L")) + 0.5).
 */
export function enhanceContrast(img, factor) {
  const gray = img.convert('L');
  let sum = 0;
  for (let i = 0; i < gray.data.length; i++) sum += gray.data[i];
  const mean = Math.trunc(sum / Math.max(1, gray.data.length) + 0.5);

  const degData = new Uint8Array(img.data.length);
  if (img.mode === 'RGBA') {
    for (let i = 0; i < degData.length; i += 4) {
      degData[i] = mean;
      degData[i + 1] = mean;
      degData[i + 2] = mean;
      degData[i + 3] = img.data[i + 3];
    }
  } else {
    degData.fill(mean);
  }
  const deg = img._spawn(img.width, img.height, img.mode, degData);
  return blendImages(deg, img, factor);
}

/**
 * Exact port of Pillow ImageEnhance.Color(img).enhance(factor):
 * degenerate = img.convert("L").convert(img.mode).
 */
export function enhanceColor(img, factor) {
  const deg = img.convert('L').convert(img.mode);
  if (img.mode === 'RGBA') {
    for (let i = 3; i < deg.data.length; i += 4) {
      deg.data[i] = img.data[i];
    }
  }
  return blendImages(deg, img, factor);
}

/**
 * Exact port of Pillow ImageOps.autocontrast(img, cutoff=0).
 */
export function autocontrast(img, cutoff = 0) {
  const { width: w, height: h, mode, data: src } = img;
  const ch = mode === 'L' ? 1 : mode === 'RGBA' ? 4 : 3;
  const out = new Uint8Array(src.length);
  const totalPixels = w * h;
  const cutoffLow = Array.isArray(cutoff) ? cutoff[0] : cutoff;
  const cutoffHigh = Array.isArray(cutoff) ? cutoff[1] : cutoff;

  for (let c = 0; c < ch; c++) {
    if (mode === 'RGBA' && c === 3) {
      for (let i = 3; i < src.length; i += 4) out[i] = src[i];
      continue;
    }
    const hist = new Int32Array(256);
    for (let p = c; p < src.length; p += ch) {
      hist[src[p]]++;
    }

    if (cutoffLow > 0) {
      let cut = Math.floor((totalPixels * cutoffLow) / 100);
      for (let v = 0; v < 256 && cut > 0; v++) {
        if (hist[v] <= cut) {
          cut -= hist[v];
          hist[v] = 0;
        } else {
          hist[v] -= cut;
          cut = 0;
        }
      }
    }
    if (cutoffHigh > 0) {
      let cut = Math.floor((totalPixels * cutoffHigh) / 100);
      for (let v = 255; v >= 0 && cut > 0; v--) {
        if (hist[v] <= cut) {
          cut -= hist[v];
          hist[v] = 0;
        } else {
          hist[v] -= cut;
          cut = 0;
        }
      }
    }

    let lo = 0;
    while (lo < 256 && hist[lo] === 0) lo++;
    let hi = 255;
    while (hi >= 0 && hist[hi] === 0) hi--;

    const lut = new Uint8Array(256);
    if (hi <= lo) {
      for (let i = 0; i < 256; i++) lut[i] = i;
    } else {
      const scale = 255.0 / (hi - lo);
      const offset = -lo * scale;
      for (let i = 0; i < 256; i++) {
        const ix = Math.trunc(i * scale + offset);
        lut[i] = clip8(ix);
      }
    }

    for (let p = c; p < src.length; p += ch) {
      out[p] = lut[src[p]];
    }
  }

  return img._spawn(w, h, mode, out);
}

/**
 * Exact port of Pillow ImageOps.invert(img).
 */
export function invert(img) {
  const out = new Uint8Array(img.data.length);
  for (let i = 0; i < img.data.length; i++) {
    out[i] = 255 - img.data[i];
  }
  return img._spawn(img.width, img.height, img.mode, out);
}

/**
 * Exact port of Pillow ImageChops.darker(im1, im2).
 */
export function darker(im1, im2) {
  const out = new Uint8Array(im1.data.length);
  const d1 = im1.data;
  const d2 = im2.data;
  for (let i = 0; i < out.length; i++) {
    out[i] = d1[i] < d2[i] ? d1[i] : d2[i];
  }
  return im1._spawn(im1.width, im1.height, im1.mode, out);
}
