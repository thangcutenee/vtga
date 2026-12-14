import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { boxBlur, sharpenFilter } from './ops.js';
import { Resampling, resampleBuffer } from './resample.js';

function channelsFor(mode) {
  if (mode === 'L') return 1;
  if (mode === 'RGBA') return 4;
  if (mode === 'RGB') return 3;
  throw new Error(`Unsupported PilImage mode: ${mode}`);
}

export class PilImage {
  constructor(width, height, mode, data) {
    this.width = width | 0;
    this.height = height | 0;
    this.mode = mode;
    const expected = this.width * this.height * channelsFor(mode);
    if (data) {
      if (data.length !== expected) {
        throw new Error(`PilImage buffer length ${data.length} !== expected ${expected} (${width}x${height} ${mode})`);
      }
      this.data = data instanceof Uint8Array ? data : new Uint8Array(data);
    } else {
      this.data = new Uint8Array(expected);
    }
  }

  get size() {
    return [this.width, this.height];
  }

  _spawn(w, h, mode, data) {
    return new PilImage(w, h, mode, data);
  }

  copy() {
    return new PilImage(this.width, this.height, this.mode, new Uint8Array(this.data));
  }

  tobytes() {
    return this.data;
  }

  /**
   * Port of Pillow Image.convert(mode).
   * - RGBA -> RGB drops alpha (NO compositing onto background).
   * - RGB -> L uses Pillow fixed-point formula: (R*19595 + G*38470 + B*7471 + 0x8000) >> 16.
   */
  convert(targetMode) {
    if (targetMode === this.mode) return this.copy();
    const n = this.width * this.height;
    const src = this.data;

    if (this.mode === 'RGBA' && targetMode === 'RGB') {
      const out = new Uint8Array(n * 3);
      for (let i = 0, j = 0; i < n * 4; i += 4, j += 3) {
        out[j] = src[i];
        out[j + 1] = src[i + 1];
        out[j + 2] = src[i + 2];
      }
      return new PilImage(this.width, this.height, 'RGB', out);
    }

    if (this.mode === 'RGB' && targetMode === 'RGBA') {
      const out = new Uint8Array(n * 4);
      for (let i = 0, j = 0; i < n * 3; i += 3, j += 4) {
        out[j] = src[i];
        out[j + 1] = src[i + 1];
        out[j + 2] = src[i + 2];
        out[j + 3] = 255;
      }
      return new PilImage(this.width, this.height, 'RGBA', out);
    }

    if ((this.mode === 'RGB' || this.mode === 'RGBA') && targetMode === 'L') {
      const step = this.mode === 'RGBA' ? 4 : 3;
      const out = new Uint8Array(n);
      for (let i = 0, p = 0; p < n; i += step, p++) {
        out[p] = (src[i] * 19595 + src[i + 1] * 38470 + src[i + 2] * 7471 + 0x8000) >> 16;
      }
      return new PilImage(this.width, this.height, 'L', out);
    }

    if (this.mode === 'L' && targetMode === 'RGB') {
      const out = new Uint8Array(n * 3);
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        const v = src[i];
        out[j] = v;
        out[j + 1] = v;
        out[j + 2] = v;
      }
      return new PilImage(this.width, this.height, 'RGB', out);
    }

    if (this.mode === 'L' && targetMode === 'RGBA') {
      const out = new Uint8Array(n * 4);
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        const v = src[i];
        out[j] = v;
        out[j + 1] = v;
        out[j + 2] = v;
        out[j + 3] = 255;
      }
      return new PilImage(this.width, this.height, 'RGBA', out);
    }

    throw new Error(`Unsupported conversion: ${this.mode} -> ${targetMode}`);
  }

  /**
   * Port of Pillow Image.crop((x0, y0, x1, y1)).
   * Out-of-bounds pixels are filled with 0 (black/transparent).
   */
  crop(box) {
    const x0 = Math.trunc(box[0]);
    const y0 = Math.trunc(box[1]);
    const x1 = Math.trunc(box[2]);
    const y1 = Math.trunc(box[3]);
    const outW = Math.max(0, x1 - x0);
    const outH = Math.max(0, y1 - y0);
    const ch = channelsFor(this.mode);
    const out = new Uint8Array(outW * outH * ch);

    const sxStart = Math.max(0, x0);
    const syStart = Math.max(0, y0);
    const sxEnd = Math.min(this.width, x1);
    const syEnd = Math.min(this.height, y1);
    const copyW = sxEnd - sxStart;

    if (copyW > 0 && syEnd > syStart) {
      const srcStride = this.width * ch;
      const dstStride = outW * ch;
      const dxStart = (sxStart - x0) * ch;
      const rowBytes = copyW * ch;
      for (let sy = syStart; sy < syEnd; sy++) {
        const srcOff = sy * srcStride + sxStart * ch;
        const dstOff = (sy - y0) * dstStride + dxStart;
        out.set(this.data.subarray(srcOff, srcOff + rowBytes), dstOff);
      }
    }

    return new PilImage(outW, outH, this.mode, out);
  }

  /**
   * Port of Pillow Image.resize((w, h), resample).
   */
  resize(size, resample = Resampling.BICUBIC) {
    const dstW = Math.max(1, Math.trunc(size[0]));
    const dstH = Math.max(1, Math.trunc(size[1]));
    const buf = resampleBuffer(this.data, this.width, this.height, dstW, dstH, this.mode, resample);
    return new PilImage(dstW, dstH, this.mode, buf);
  }

  /**
   * Port of Pillow Image.thumbnail((maxW, maxH), resample) — mutates in place.
   */
  thumbnail(maxSize, resample = Resampling.BICUBIC) {
    let x = Math.floor(maxSize[0]);
    let y = Math.floor(maxSize[1]);
    if (x >= this.width && y >= this.height) return this;
    const aspect = this.width / this.height;
    if (x / y >= aspect) {
      x = Math.max(1, Math.round(y * aspect));
    } else {
      y = Math.max(1, Math.round(x / aspect));
    }
    const rsz = this.resize([x, y], resample);
    this.width = rsz.width;
    this.height = rsz.height;
    this.data = rsz.data;
    return this;
  }

  getpixel(x, y) {
    const xi = Math.trunc(x);
    const yi = Math.trunc(y);
    const ch = channelsFor(this.mode);
    const off = (yi * this.width + xi) * ch;
    if (ch === 1) return this.data[off];
    if (ch === 3) return [this.data[off], this.data[off + 1], this.data[off + 2]];
    return [this.data[off], this.data[off + 1], this.data[off + 2], this.data[off + 3]];
  }

  putpixel(x, y, val) {
    const xi = Math.trunc(x);
    const yi = Math.trunc(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return;
    const ch = channelsFor(this.mode);
    const off = (yi * this.width + xi) * ch;
    if (ch === 1) {
      this.data[off] = val & 0xff;
    } else {
      for (let c = 0; c < ch; c++) this.data[off + c] = (val[c] ?? 255) & 0xff;
    }
  }

  /**
   * Port of Pillow Image.paste(im, box=(x, y), mask=None).
   */
  paste(src, box = [0, 0], mask = null) {
    const ox = Math.trunc(box[0]);
    const oy = Math.trunc(box[1]);
    const dstCh = channelsFor(this.mode);
    const srcImg = src.mode === this.mode ? src : src.convert(this.mode);

    const x0 = Math.max(0, ox);
    const y0 = Math.max(0, oy);
    const x1 = Math.min(this.width, ox + srcImg.width);
    const y1 = Math.min(this.height, oy + srcImg.height);
    if (x1 <= x0 || y1 <= y0) return;

    if (!mask) {
      const copyRowBytes = (x1 - x0) * dstCh;
      const dstStride = this.width * dstCh;
      const srcStride = srcImg.width * dstCh;
      const sx0Bytes = (x0 - ox) * dstCh;
      const dx0Bytes = x0 * dstCh;
      const srcData = srcImg.data;
      for (let y = y0; y < y1; y++) {
        const sRowOff = (y - oy) * srcStride + sx0Bytes;
        const dRowOff = y * dstStride + dx0Bytes;
        this.data.set(srcData.subarray(sRowOff, sRowOff + copyRowBytes), dRowOff);
      }
      return;
    }

    let maskData;
    if (mask.mode === 'L') {
      maskData = mask.data;
    } else if (mask.mode === 'RGBA') {
      const mSrc = mask.data;
      const n = mask.width * mask.height;
      maskData = new Uint8Array(n);
      for (let p = 0, i = 3; p < n; p++, i += 4) {
        maskData[p] = mSrc[i];
      }
    } else {
      maskData = mask.convert('L').data;
    }

    const dstData = this.data;
    const srcData = srcImg.data;
    const dstW = this.width;
    const srcW = srcImg.width;
    for (let y = y0; y < y1; y++) {
      const sy = y - oy;
      const dRow = y * dstW;
      const sRow = sy * srcW;
      for (let x = x0; x < x1; x++) {
        const sx = x - ox;
        const a = maskData[sRow + sx];
        if (a === 0) continue;
        const dOff = (dRow + x) * dstCh;
        const sOff = (sRow + sx) * dstCh;
        if (a === 255) {
          for (let c = 0; c < dstCh; c++) dstData[dOff + c] = srcData[sOff + c];
        } else {
          const inv = 255 - a;
          for (let c = 0; c < dstCh; c++) {
            dstData[dOff + c] = Math.trunc((srcData[sOff + c] * a + dstData[dOff + c] * inv + 127) / 255);
          }
        }
      }
    }
  }

  /**
   * Port of Pillow Image.split() -> array of 'L' PilImages.
   */
  split() {
    const ch = channelsFor(this.mode);
    const n = this.width * this.height;
    const bands = [];
    for (let c = 0; c < ch; c++) {
      const b = new Uint8Array(n);
      for (let p = 0, i = c; p < n; p++, i += ch) {
        b[p] = this.data[i];
      }
      bands.push(new PilImage(this.width, this.height, 'L', b));
    }
    return bands;
  }

  /**
   * Port of Pillow Image.putalpha(alpha).
   */
  putalpha(alpha) {
    if (this.mode !== 'RGBA') {
      const conv = this.convert('RGBA');
      this.mode = 'RGBA';
      this.data = conv.data;
    }
    const n = this.width * this.height;
    if (typeof alpha === 'number') {
      const v = Math.max(0, Math.min(255, Math.trunc(alpha)));
      for (let i = 3; i < this.data.length; i += 4) this.data[i] = v;
    } else {
      const aImg = alpha.mode === 'L' ? alpha : alpha.convert('L');
      for (let p = 0, i = 3; p < n; p++, i += 4) {
        this.data[i] = aImg.data[p];
      }
    }
  }

  /**
   * Port of Pillow Image.getbbox() -> [left, upper, right, lower] or null.
   */
  getbbox() {
    const ch = channelsFor(this.mode);
    let minX = this.width;
    let minY = this.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < this.height; y++) {
      const rowOff = y * this.width * ch;
      for (let x = 0; x < this.width; x++) {
        const off = rowOff + x * ch;
        let nonZero = false;
        for (let c = 0; c < ch; c++) {
          if (this.data[off + c] !== 0) {
            nonZero = true;
            break;
          }
        }
        if (nonZero) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return [minX, minY, maxX + 1, maxY + 1];
  }

  /**
   * Port of Pillow Image.point(fnOrLut).
   */
  point(fnOrLut) {
    let lut;
    if (typeof fnOrLut === 'function') {
      lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        const v = fnOrLut(i);
        lut[i] = v <= 0 ? 0 : v >= 255 ? 255 : Math.trunc(v);
      }
    } else {
      lut = fnOrLut;
    }
    const out = new Uint8Array(this.data.length);
    for (let i = 0; i < this.data.length; i++) {
      out[i] = lut[this.data[i]];
    }
    return new PilImage(this.width, this.height, this.mode, out);
  }

  /**
   * Port of Pillow Image.filter(filterObj).
   */
  filter(filterObj) {
    if (filterObj === 'SHARPEN' || filterObj?.type === 'SHARPEN') {
      return sharpenFilter(this);
    }
    if (filterObj?.type === 'BoxBlur') {
      return boxBlur(this, filterObj.radius);
    }
    throw new Error(`Unsupported filter: ${JSON.stringify(filterObj)}`);
  }

  /**
   * Encode to Buffer (JPEG / PNG / WEBP) via sharp.
   */
  async toBuffer(format = 'JPEG', opts = {}) {
    const ch = channelsFor(this.mode);
    let pipe = sharp(Buffer.from(this.data.buffer, this.data.byteOffset, this.data.byteLength), {
      raw: { width: this.width, height: this.height, channels: ch },
      limitInputPixels: false,
    });
    const fmt = String(format).toUpperCase();
    if (fmt === 'PNG') {
      return pipe.png({ compressionLevel: opts.optimize ? 9 : 6 }).toBuffer();
    }
    if (fmt === 'WEBP') {
      return pipe.webp({ quality: opts.quality ?? 95 }).toBuffer();
    }
    // JPEG
    if (ch === 4) pipe = pipe.removeAlpha();
    const quality = opts.quality ?? 95;
    const chromaSubsampling = opts.subsampling === 0 || quality === 100 ? '4:4:4' : '4:2:0';
    return pipe.jpeg({ quality, chromaSubsampling }).toBuffer();
  }

  /**
   * Save to disk matching Pillow Image.save(path, format, ...).
   */
  async save(filePath, format = null, opts = {}) {
    let fmt = format;
    if (!fmt) {
      const ext = path.extname(String(filePath)).toLowerCase();
      fmt = ext === '.png' ? 'PNG' : ext === '.webp' ? 'WEBP' : 'JPEG';
    }
    const buf = await this.toBuffer(fmt, opts);
    fs.mkdirSync(path.dirname(String(filePath)), { recursive: true });
    fs.writeFileSync(filePath, buf);
  }
}

export function newImage(mode, size, color = 0) {
  const [w, h] = [Math.trunc(size[0]), Math.trunc(size[1])];
  const img = new PilImage(w, h, mode);
  if (mode === 'L') {
    if (color) img.data.fill(color & 0xff);
  } else if (mode === 'RGB') {
    const [r, g, b] = Array.isArray(color) ? color : [color, color, color];
    if (r || g || b) {
      for (let i = 0; i < img.data.length; i += 3) {
        img.data[i] = r & 0xff;
        img.data[i + 1] = g & 0xff;
        img.data[i + 2] = b & 0xff;
      }
    }
  } else if (mode === 'RGBA') {
    const [r, g, b, a = 255] = Array.isArray(color) ? color : [color, color, color, 255];
    if (r || g || b || a) {
      for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = r & 0xff;
        img.data[i + 1] = g & 0xff;
        img.data[i + 2] = b & 0xff;
        img.data[i + 3] = a & 0xff;
      }
    }
  }
  return img;
}

export function fromBytes(mode, size, buf) {
  return new PilImage(size[0], size[1], mode, new Uint8Array(buf));
}

/**
 * Decode image file or Buffer into PilImage using sharp WITHOUT EXIF auto-rotation
 * (matching Pillow Image.open()), with decompression-bomb / pixel-flood protection.
 */
export async function openImage(
  input,
  { maxPixels = 180_000_000, maxWidth = 16000, maxHeight = 32000 } = {}
) {
  const safeMaxPixels = Math.max(100_000, Number(maxPixels) || 180_000_000);
  const inst = sharp(input, { limitInputPixels: safeMaxPixels, failOn: 'none' });
  let meta;
  try {
    meta = await inst.metadata();
  } catch {
    const err = new Error('Không thể giải mã tệp ảnh hợp lệ.');
    err.status = 400;
    err.code = 'INVALID_IMAGE';
    throw err;
  }

  if (!meta || !meta.width || !meta.height || meta.format === 'svg') {
    const err = new Error('Định dạng ảnh không hợp lệ hoặc không được hỗ trợ.');
    err.status = 400;
    err.code = 'INVALID_IMAGE';
    throw err;
  }

  if (
    meta.width > maxWidth ||
    meta.height > maxHeight ||
    meta.width * meta.height > safeMaxPixels
  ) {
    const err = new Error(
      `Kích thước ảnh quá lớn (${meta.width}x${meta.height}), vượt giới hạn an toàn.`
    );
    err.status = 400;
    err.code = 'IMAGE_TOO_LARGE';
    throw err;
  }

  const hasAlpha = Boolean(meta.hasAlpha);
  const { data, info } = await inst
    .toColourspace(meta.channels === 1 && !hasAlpha ? 'b-w' : 'srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });

  let mode;
  if (info.channels === 1) {
    mode = 'L';
  } else if (info.channels === 4) {
    mode = 'RGBA';
  } else if (info.channels === 3) {
    mode = 'RGB';
  } else if (info.channels === 2) {
    // LA -> RGBA
    const rgba = new Uint8Array(info.width * info.height * 4);
    for (let i = 0, j = 0; i < data.length; i += 2, j += 4) {
      const v = data[i];
      rgba[j] = v;
      rgba[j + 1] = v;
      rgba[j + 2] = v;
      rgba[j + 3] = data[i + 1];
    }
    return new PilImage(info.width, info.height, 'RGBA', rgba);
  } else {
    throw new Error(`Unexpected channel count from sharp: ${info.channels}`);
  }

  return new PilImage(info.width, info.height, mode, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}
