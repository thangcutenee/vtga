import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { runWindowsOcrWords } from '../ocr/win-ocr.js';
import { drawTextOnPilImage, getOcrAnchorFontSpec } from '../pil/draw.js';
import { Resampling, enhanceContrast, newImage, openImage } from '../pil/index.js';
import { pyMod, pyRound } from '../py/index.js';
import { ocrCurrencyBar } from './profile.js';

function cleanRefItemRgba(refIm) {
  const rgba = refIm.convert('RGBA');
  const wI = rgba.width;
  const hI = rgba.height;
  if (wI < 8 || hI < 8) return rgba;
  if (rgba.getpixel(0, 0)[3] <= 200) return rgba;

  const xsEdge = [0, 4, Math.max(0, wI - 5), wI - 1].map((x) => Math.min(wI - 1, x));
  const topPts = xsEdge.map((x) => rgba.getpixel(x, 0));
  const btmPts = xsEdge.map((x) => rgba.getpixel(x, hI - 1));
  const med1 = (arr) => [...arr].sort((a, b) => a - b)[1];
  const tr = med1(topPts.map((p) => p[0]));
  const tg = med1(topPts.map((p) => p[1]));
  const tb = med1(topPts.map((p) => p[2]));
  const br = med1(btmPts.map((p) => p[0]));
  const bg = med1(btmPts.map((p) => p[1]));
  const bbC = med1(btmPts.map((p) => p[2]));
  const denY = Math.max(1, hI - 1);

  const rowBg = new Array(hI);
  for (let y = 0; y < hI; y++) {
    const f = y / denY;
    rowBg[y] = [tr * (1.0 - f) + br * f, tg * (1.0 - f) + bg * f, tb * (1.0 - f) + bbC * f];
  }

  const visited = new Uint8Array(wI * hI);
  const q = [];
  let qHead = 0;

  function isBg(xI, yI, tol = 44) {
    const [rI, gI, bI, aI] = rgba.getpixel(xI, yI);
    if (aI <= 40) return true;
    if (rI > 115 || gI > 115 || rI > bI || bI - rI < 16) return false;
    const [rr, rg, rb] = rowBg[yI];
    return Math.abs(rI - rr) + Math.abs(gI - rg) + Math.abs(bI - rb) <= tol;
  }

  const seed = (xI, yI) => {
    const idx = yI * wI + xI;
    if (!visited[idx] && isBg(xI, yI, 48)) {
      visited[idx] = 1;
      rgba.putpixel(xI, yI, [0, 0, 0, 0]);
      q.push(xI, yI);
    }
  };

  for (let xI = 0; xI < wI; xI++) {
    seed(xI, 0);
    seed(xI, hI - 1);
  }
  for (let yI = 1; yI < hI - 1; yI++) {
    seed(0, yI);
    seed(wI - 1, yI);
  }

  while (qHead < q.length) {
    const cxI = q[qHead++];
    const cyI = q[qHead++];
    for (const [dxI, dyI] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const nxI = cxI + dxI;
      const nyI = cyI + dyI;
      if (nxI >= 0 && nxI < wI && nyI >= 0 && nyI < hI) {
        const idx = nyI * wI + nxI;
        if (!visited[idx]) {
          visited[idx] = 1;
          if (isBg(nxI, nyI, 44)) {
            rgba.putpixel(nxI, nyI, [0, 0, 0, 0]);
            q.push(nxI, nyI);
          }
        }
      }
    }
  }
  return rgba;
}

function prepBagRefVariants(refRgba) {
  const variants = [];
  for (const sc of [0.84, 0.92, 1.00]) {
    const sz = Math.max(12, Math.trunc(pyRound(24 * sc)));
    const canv = newImage('RGBA', [24, 24], [0, 0, 0, 0]);
    const rsz = refRgba.resize([sz, sz], Resampling.BILINEAR);
    const off = Math.floor((24 - sz) / 2);
    canv.paste(rsz, [off, off], rsz);

    const xs = [];
    const ys = [];
    const vals = [];
    for (let y = 2; y < 22; y++) {
      for (let x = 2; x < 22; x++) {
        if (y < 7 && x < 15) continue;
        if (y >= 17 && x >= 15) continue;
        const [r, g, b, a] = canv.getpixel(x, y);
        if (a > 150) {
          xs.push(x);
          ys.push(y);
          vals.push(r, g, b);
        }
      }
    }
    const n = vals.length;
    if (n >= 30) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += vals[i];
      const mx = sum / n;
      const xc = new Float32Array(n);
      let dx2 = 0;
      for (let i = 0; i < n; i++) {
        const d = vals[i] - mx;
        xc[i] = d;
        dx2 += d * d;
      }
      variants.push({
        xs: Int32Array.from(xs),
        ys: Int32Array.from(ys),
        xc,
        dx2,
        n,
      });
    }
  }
  return variants;
}

function znccItemScore(cellRgb, refVariants) {
  const c24 = cellRgb.resize([24, 24], Resampling.BILINEAR);
  const data = c24.data;

  function evalShift(v, dx, dy) {
    const { xs, ys, xc, dx2, n } = v;
    const m = xs.length;
    const buf = new Float32Array(n);
    let sumY = 0;
    for (let i = 0, j = 0; i < m; i++, j += 3) {
      const off = ((ys[i] + dy) * 24 + (xs[i] + dx)) * 3;
      const r = data[off];
      const g = data[off + 1];
      const b = data[off + 2];
      buf[j] = r;
      buf[j + 1] = g;
      buf[j + 2] = b;
      sumY += r + g + b;
    }
    const my = sumY / n;
    let num = 0;
    let dy2 = 0;
    for (let i = 0; i < n; i++) {
      const bd = buf[i] - my;
      num += xc[i] * bd;
      dy2 += bd * bd;
    }
    const den = Math.sqrt(dx2 * dy2);
    return den > 1e-5 ? num / den : -1.0;
  }

  let bestR = -1.0;
  for (const v of refVariants) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const r = evalShift(v, dx, dy);
        if (r > bestR) bestR = r;
      }
    }
  }
  if (bestR >= 0.52) {
    for (const v of refVariants) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1) continue;
          const r = evalShift(v, dx, dy);
          if (r > bestR) bestR = r;
        }
      }
    }
  }
  return bestR;
}

function findCellRarityBarY(imRgb, x1, y1, x2, y2) {
  const bw = imRgb.width;
  const bh = imRgb.height;
  const cw = Math.max(1, x2 - x1);
  const ch = Math.max(1, y2 - y1);
  const yLo = Math.max(0, Math.trunc(y2 - ch * 0.14));
  const yHi = Math.min(bh - 1, Math.trunc(y2 + ch * 0.16));
  const step = Math.max(1, Math.floor(cw / 24));
  const xs = [];
  for (let x = Math.max(0, x1 + Math.trunc(cw * 0.10)); x < Math.min(bw, x2 - Math.trunc(cw * 0.10)); x += step) {
    xs.push(x);
  }
  if (xs.length === 0) return null;

  let bestY = null;
  let bestCnt = 0;
  for (let y = yLo; y <= yHi; y++) {
    let cnt = 0;
    for (let k = 0; k < xs.length; k++) {
      const [r, g, b] = imRgb.getpixel(xs[k], y);
      if ((r > 155 && g > 75 && r - b > 65) || (r > 120 && b > 140 && g < 115) || (b > 150 && g > 115 && r < 110)) {
        cnt++;
      }
    }
    if (cnt > bestCnt) {
      bestCnt = cnt;
      bestY = y;
    }
  }
  if (bestY !== null && bestCnt >= Math.max(5, Math.trunc(xs.length * 0.40))) return bestY;
  return null;
}

async function readBagCellQtyBox(imRgb, x1, y1, x2, y2, ocrPool = undefined) {
  const bw = imRgb.width;
  const bh = imRgb.height;
  const cw = Math.max(1, x2 - x1);
  const ch = Math.max(1, y2 - y1);

  const barY = findCellRarityBarY(imRgb, x1, y1, x2, y2);
  const digitBtm =
    barY !== null
      ? Math.min(bh, Math.max(y1 + Math.trunc(ch * 0.72), barY - Math.max(1, Math.trunc(ch * 0.018))))
      : Math.min(bh, y2);
  const digitTop = Math.max(0, digitBtm - Math.trunc(pyRound(ch * 0.245)));

  let rx2 = Math.min(bw, x2 + Math.max(2, Math.trunc(pyRound(cw * 0.04))));
  const selY1 = Math.max(0, y1 + Math.trunc(ch * 0.15));
  const selY2 = Math.min(bh, y2 - Math.trunc(ch * 0.15));
  const selH = Math.max(1, selY2 - selY1);
  let borderX = null;
  const scanXLo = Math.max(x1 + Math.trunc(cw * 0.80), x2 - Math.max(4, Math.trunc(pyRound(cw * 0.10))));
  const scanXHi = Math.min(bw - 1, rx2 - 1);
  for (let sx = scanXLo; sx <= scanXHi; sx++) {
    let wHits = 0;
    for (let sy = selY1; sy < selY2; sy++) {
      const [r, g, b] = imRgb.getpixel(sx, sy);
      if (r >= 185 && g >= 185 && b >= 185 && Math.max(r, g, b) - Math.min(r, g, b) <= 48) wHits++;
    }
    if (wHits >= Math.trunc(selH * 0.72)) {
      borderX = sx;
      break;
    }
  }
  if (borderX !== null) {
    rx2 = Math.max(x1 + Math.trunc(cw * 0.65), borderX - Math.max(1, Math.trunc(pyRound(cw * 0.025))));
  }

  const rx1Wide = Math.max(0, x2 - Math.trunc(pyRound(cw * 0.62)));
  const rx1Tight = Math.max(0, x2 - Math.trunc(pyRound(cw * 0.48)));

  const qWide = imRgb.crop([rx1Wide, digitTop, rx2, digitBtm]).convert('RGB');
  const qTight = imRgb.crop([rx1Tight, digitTop, rx2, digitBtm]).convert('RGB');

  const qw = qTight.width;
  const qh = qTight.height;
  let whiteCnt = 0;
  for (let yy = Math.trunc(qh * 0.12); yy < Math.trunc(qh * 0.95); yy++) {
    for (let xx = Math.trunc(qw * 0.20); xx < qw; xx++) {
      const [r, g, b] = qTight.getpixel(xx, yy);
      if (r >= 185 && g >= 185 && b >= 185 && Math.max(r, g, b) - Math.min(r, g, b) <= 45) whiteCnt++;
    }
  }
  const minWhite = Math.max(6, Math.trunc((qw * qh) / 110.0));
  if (whiteCnt < minWhite) return 1;

  const font = getOcrAnchorFontSpec(36);

  function makeCleanMask(img, thr, spread) {
    const w2 = img.width;
    const h2 = img.height;
    const mask = new Uint8Array(w2 * h2);
    for (let yy = 0; yy < h2; yy++) {
      for (let xx = 0; xx < w2; xx++) {
        const [r, g, b] = img.getpixel(xx, yy);
        if (r >= thr && g >= thr && b >= thr - 6 && Math.max(r, g, b) - Math.min(r, g, b) <= spread) {
          mask[yy * w2 + xx] = 1;
        }
      }
    }
    const visited = new Uint8Array(w2 * h2);
    const keep = new Uint8Array(w2 * h2);
    for (let yy = 0; yy < h2; yy++) {
      for (let xx = 0; xx < w2; xx++) {
        const idx = yy * w2 + xx;
        if (mask[idx] && !visited[idx]) {
          const stack = [[xx, yy]];
          visited[idx] = 1;
          const pts = [];
          let minx = xx;
          let maxx = xx;
          let miny = yy;
          let maxy = yy;
          while (stack.length > 0) {
            const [cx, cy] = stack.pop();
            pts.push([cx, cy]);
            if (cx < minx) minx = cx;
            if (cx > maxx) maxx = cx;
            if (cy < miny) miny = cy;
            if (cy > maxy) maxy = cy;
            for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx >= 0 && nx < w2 && ny >= 0 && ny < h2) {
                const nIdx = ny * w2 + nx;
                if (mask[nIdx] && !visited[nIdx]) {
                  visited[nIdx] = 1;
                  stack.push([nx, ny]);
                }
              }
            }
          }
          const compH = maxy - miny + 1;
          const compW = maxx - minx + 1;
          if (maxy >= Math.trunc(h2 * 0.60) && compH >= Math.trunc(h2 * 0.28) && pts.length >= Math.max(8, Math.trunc(h2 * 0.25))) {
            if (maxx < Math.trunc(w2 * 0.45) && compW > Math.trunc(h2 * 1.1)) continue;
            for (const [pxX, pxY] of pts) keep[pxY * w2 + pxX] = 1;
          }
        }
      }
    }
    const out = newImage('RGB', [w2, h2], [20, 25, 42]);
    for (let yy = 0; yy < h2; yy++) {
      for (let xx = 0; xx < w2; xx++) {
        if (keep[yy * w2 + xx]) out.putpixel(xx, yy, [255, 255, 255]);
      }
    }
    return out;
  }

  async function runOcr(qroi, targetH, mode) {
    const tw = Math.max(36, Math.trunc(pyRound(qroi.width * (targetH / Math.max(qroi.height, 1)))));
    const rsz = qroi.resize([tw, targetH], Resampling.BICUBIC);
    let work;
    if (mode.startsWith('mask')) {
      const [, thrS, sprS] = mode.split('_');
      work = makeCleanMask(rsz, Number.parseInt(thrS, 10), Number.parseInt(sprS, 10));
    } else if (mode === 'contrast') {
      work = enhanceContrast(rsz, 1.6);
    } else {
      work = rsz;
    }
    const padY = 28;
    const canvH = targetH + padY * 2;
    const canv = newImage('RGB', [work.width + 220, canvH], [20, 25, 42]);
    const ty = padY + Math.max(0, Math.floor((targetH - 34) / 2));
    canv.paste(work, [110, padY]);
    drawTextOnPilImage(canv, [
      { text: 'TOP', x: 16, y: ty, font, fill: [255, 255, 255] },
      { text: 'END', x: 110 + work.width + 16, y: ty, font, fill: [255, 255, 255] },
    ]);
    const nums = [];
    for (const [wx, , wt] of await runWindowsOcrWords(canv, ocrPool)) {
      const up = wt.toUpperCase();
      if (up === 'TOP' || up === 'END') continue;
      let cleaned = wt.replace(/O/g, '0').replace(/o/g, '0');
      if (/^[0-9Il|]{1,5}$/.test(cleaned)) {
        cleaned = cleaned.replace(/[Il|]/g, '1');
      }
      let m = /^(\d{1,5})$/.exec(cleaned);
      if (!m) m = /(\d{1,5})$/.exec(cleaned);
      if (m) {
        const val = Number.parseInt(m[1], 10);
        if (val >= 1 && val <= 99999) nums.push([wx, val]);
      }
    }
    if (nums.length === 0) return null;
    nums.sort((a, b) => a[0] - b[0]);
    return nums[nums.length - 1][1];
  }

  const votes = [];
  for (const [qroi, th, mode, weight] of [
    [qWide, 46, 'mask_190_36', 3],
    [qTight, 46, 'mask_190_36', 2],
    [qWide, 54, 'mask_205_32', 3],
    [qWide, 52, 'raw', 2],
    [qTight, 52, 'raw', 2],
    [qWide, 46, 'contrast', 2],
  ]) {
    const val = await runOcr(qroi, th, mode);
    if (val !== null) {
      votes.push([val, weight]);
      if (votes.length >= 2 && votes[0][0] === votes[1][0]) return votes[0][0];
    }
  }

  if (votes.length === 0) return 1;
  const scoreByVal = new Map();
  for (const [v, wV] of votes) {
    scoreByVal.set(v, (scoreByVal.get(v) || 0) + wV);
  }
  let bestVal = 1;
  let bestScore = -1;
  for (const [v, sc] of scoreByVal.entries()) {
    if (
      sc > bestScore ||
      (sc === bestScore && (String(v).length > String(bestVal).length || (String(v).length === String(bestVal).length && v > bestVal)))
    ) {
      bestScore = sc;
      bestVal = v;
    }
  }
  return Math.max(1, bestVal);
}

export function findBagGrid(imRgb) {
  const bw = imRgb.width;
  const bh = imRgb.height;
  const th = 240;
  const tw = Math.max(240, Math.trunc(pyRound(bw * (th / Math.max(bh, 1)))));
  const small = imRgb.resize([tw, th], Resampling.BILINEAR);

  const yA = Math.trunc(th * 0.12);
  const yB = Math.trunc(th * 0.92);
  const hAct = new Float64Array(tw);
  for (let x = Math.trunc(tw * 0.10); x < Math.trunc(tw * 0.80); x++) {
    let s = 0.0;
    let c = 0;
    for (let y = yA; y < yB - 3; y += 2) {
      const [r1, g1, b1] = small.getpixel(x, y);
      const [r2, g2, b2] = small.getpixel(x, y + 3);
      s += Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
      c++;
    }
    hAct[x] = s / Math.max(c, 1);
  }

  const barX = new Float64Array(tw);
  for (let y = Math.trunc(th * 0.14); y < Math.trunc(th * 0.96); y++) {
    for (let x = Math.trunc(tw * 0.12); x < Math.trunc(tw * 0.78); x++) {
      const [r, g, b] = small.getpixel(x, y);
      if ((r > 155 && g > 75 && r - b > 75) || (r > 125 && b > 145 && g < 115)) {
        barX[x] += 1.0;
      }
    }
  }

  const colSig = new Float64Array(tw);
  for (let x = 0; x < tw; x++) colSig[x] = hAct[x] + Math.min(barX[x], 6.0) * 4.5;

  const sliceMean = (a, b) => {
    const lo = Math.max(0, a);
    const hi = Math.min(tw, b);
    let s = 0;
    for (let i = lo; i < hi; i++) s += colSig[i];
    return s / Math.max(1, hi - lo);
  };

  let bestColCfg = [Math.trunc(tw * 0.255), th * 0.138, th * 0.138 * 1.275];
  let bestColSc = -1e18;
  const xMinSearch = Math.trunc(tw * 0.12);
  const xMaxSearch = Math.trunc(tw * 0.36);
  for (const szF of [0.126, 0.132, 0.138, 0.144, 0.150]) {
    const cellSz = th * szF;
    for (const pitchRatio of [1.24, 1.275, 1.31]) {
      const colPitch = cellSz * pitchRatio;
      const span = 4 * colPitch + cellSz;
      const gapW = colPitch - cellSz;
      for (let x0 = xMinSearch; x0 < xMaxSearch; x0 += 2) {
        if (x0 + span >= tw * 0.80) break;
        let sc = 0.0;
        for (let k = 0; k < 5; k++) {
          const cx1 = Math.trunc(pyRound(x0 + k * colPitch + cellSz * 0.10));
          const cx2 = Math.trunc(pyRound(x0 + k * colPitch + cellSz * 0.90));
          sc += sliceMean(cx1, cx2);
        }
        for (let k = 0; k < 4; k++) {
          const gx = Math.trunc(pyRound(x0 + k * colPitch + cellSz + gapW * 0.5));
          let gs = 0;
          for (let i = Math.max(0, gx - 1); i < Math.min(tw, gx + 2); i++) gs += colSig[i];
          sc -= (gs / 3.0) * 2.8;
        }
        const lx = Math.max(0, Math.trunc(pyRound(x0 - gapW * 0.5)));
        const rx = Math.min(tw - 1, Math.trunc(pyRound(x0 + span + gapW * 0.5)));
        sc -= colSig[lx] * 1.6 + colSig[rx] * 1.6;
        if (sc > bestColSc) {
          bestColSc = sc;
          bestColCfg = [x0, cellSz, colPitch];
        }
      }
    }
  }

  let [x0, cellSz, colPitch] = bestColCfg;
  let bestX0 = x0;
  let bestFsc = bestColSc;
  const gapW = colPitch - cellSz;
  for (const dx of [-2, -1, 0, 1, 2]) {
    const tx0 = x0 + dx;
    let sc = 0.0;
    for (let k = 0; k < 5; k++) {
      const cx1 = Math.trunc(pyRound(tx0 + k * colPitch + cellSz * 0.08));
      const cx2 = Math.trunc(pyRound(tx0 + k * colPitch + cellSz * 0.92));
      sc += sliceMean(cx1, cx2);
    }
    for (let k = 0; k < 4; k++) {
      const gx = Math.trunc(pyRound(tx0 + k * colPitch + cellSz + gapW * 0.5));
      let gs = 0;
      for (let i = Math.max(0, gx - 1); i < Math.min(tw, gx + 2); i++) gs += colSig[i];
      sc -= (gs / 3.0) * 2.8;
    }
    if (sc > bestFsc) {
      bestFsc = sc;
      bestX0 = tx0;
    }
  }
  x0 = bestX0;

  const colsPx = [];
  const gapXs = [];
  for (let k = 0; k < 5; k++) {
    const cx1 = x0 + k * colPitch;
    const cx2 = cx1 + cellSz;
    colsPx.push([cx1, cx2]);
    if (k < 4) gapXs.push(Math.max(0, Math.min(tw - 1, Math.trunc(pyRound(cx2 + gapW * 0.5)))));
  }

  const refGx = gapXs[0];
  const vProf = [];
  for (let y = Math.trunc(th * 0.07); y < Math.trunc(th * 0.97); y++) {
    const [gr, gg, gb] = small.getpixel(refGx, y);
    let s = 0.0;
    for (const [cx1, cx2] of colsPx) {
      const sx = Math.max(0, Math.min(tw - 1, Math.trunc(pyRound(cx1 + (cx2 - cx1) * 0.65))));
      const [r, g, b] = small.getpixel(sx, y);
      s += Math.abs(r - gr) + Math.abs(g - gg) + Math.abs(b - gb);
    }
    vProf.push([y, s / 5.0]);
  }

  let bestRowCfg = [Math.trunc(th * 0.095), cellSz * 1.29];
  let bestRowSc = -1e18;
  for (const rpRatio of [1.25, 1.275, 1.295, 1.315, 1.34]) {
    const rp = cellSz * rpRatio;
    for (let y0 = Math.trunc(th * 0.06); y0 < Math.trunc(th * 0.06 + rp); y0++) {
      let sc = 0.0;
      for (const [yv, d] of vProf) {
        const rel = pyMod(yv - y0, rp);
        if (rel >= cellSz * 0.10 && rel <= cellSz * 0.92) sc += d;
        else if (rel >= cellSz * 1.06 && rel <= rp - cellSz * 0.06) sc -= d * 2.4;
      }
      if (sc > bestRowSc) {
        bestRowSc = sc;
        bestRowCfg = [y0, rp];
      }
    }
  }

  const [y0, rp] = bestRowCfg;
  const rowsPx = [];
  let y = y0;
  while (y + cellSz * 0.85 <= th * 0.985) {
    if (y >= th * 0.065) rowsPx.push([y, Math.min(th - 1, y + cellSz)]);
    y += rp;
  }

  const sxF = bw / tw;
  const syF = bh / th;
  const gridCols = colsPx.map(([cx1, cx2]) => [
    Math.max(0, Math.trunc(pyRound(cx1 * sxF))),
    Math.min(bw, Math.trunc(pyRound(cx2 * sxF))),
  ]);
  const gridRows = rowsPx.map(([ry1, ry2]) => [
    Math.max(0, Math.trunc(pyRound(ry1 * syF))),
    Math.min(bh, Math.trunc(pyRound(ry2 * syF))),
  ]);
  return [gridCols, gridRows];
}

let bagRefCache = null;

async function getBagRefVariants() {
  if (bagRefCache !== null) return bagRefCache;
  const refDefs = [
    ['the_doi_ten', path.join(DATA_DIR, 'items', 'the_doi_ten.png')],
    ['da_quy', path.join(DATA_DIR, 'items', 'da_quy.png')],
    ['gts_xanh', path.join(DATA_DIR, 'items', 'gts_xanh.png')],
    ['gts_hong', path.join(DATA_DIR, 'items', 'gts_hong.png')],
  ];
  const loaded = [];
  for (const [k, p] of refDefs) {
    if (fs.existsSync(p)) {
      const refIm = await openImage(p);
      loaded.push([k, prepBagRefVariants(cleanRefItemRgba(refIm))]);
    }
  }
  bagRefCache = loaded;
  return loaded;
}

export async function extractBagItems(im, readCurrency = false, ocrPool = undefined) {
  const imRgb = im.convert('RGB');
  const [gridCols, gridRows] = findBagGrid(imRgb);
  const loadedRefs = await getBagRefVariants();

  const outItems = { da_quy: 0, the_doi_ten: 0, gts_xanh: 0, gts_hong: 0 };
  for (const [y1, y2] of gridRows) {
    for (const [x1, x2] of gridCols) {
      const cell = imRgb.crop([x1, y1, x2, y2]);
      let bestKey = null;
      let bestR = -1.0;
      let secondR = -1.0;
      for (const [k, refVars] of loadedRefs) {
        const r = znccItemScore(cell, refVars);
        if (r > bestR) {
          secondR = bestR;
          bestR = r;
          bestKey = k;
        } else if (r > secondR) {
          secondR = r;
        }
      }
      if (bestKey && (bestR >= 0.785 || (bestR >= 0.76 && bestR - secondR >= 0.16))) {
        const qty = await readBagCellQtyBox(imRgb, x1, y1, x2, y2, ocrPool);
        outItems[bestKey] = Math.max(outItems[bestKey], qty);
      }
    }
  }

  let currency = {};
  if (readCurrency) {
    const [gTxt, qhTxt] = await ocrCurrencyBar(imRgb, 0.44, ocrPool);
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }
  return [outItems, currency];
}
