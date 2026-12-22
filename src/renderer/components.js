import {
  drawOpsOnPilImage,
  getBoldFontSpec,
  getRegularFontSpec,
  makeRoundedRectMask,
  measureCanvasInkBBox,
  measurePilTextBBox,
  measureTrueDigitVerticalBounds,
} from '../pil/draw.js';
import {
  Resampling,
  darker,
  fromBytes,
  newImage,
} from '../pil/index.js';
import { pyRound } from '../py/index.js';
import { getCachedFittedBadge, openCachedLocalAsset } from './asset-cache.js';

export const BG_COLOR = [83, 83, 134]; // #535386
export const PANEL_BG = [42, 54, 99]; // Info panel navy matching trgphuctuong.jpg
export const GRAD_LEFT = [92, 255, 255]; // #5cffff
export const GRAD_RIGHT = [255, 156, 250]; // #ff9cfa

export async function openLocalAsset(relUrl) {
  return openCachedLocalAsset(relUrl);
}

export function flattenToRgb(im, bgRgb = PANEL_BG) {
  if (im.mode === 'RGBA') {
    const bg = newImage('RGBA', [im.width, im.height], [...bgRgb, 255]);
    bg.paste(im, [0, 0], im);
    return bg.convert('RGB');
  }
  return im.convert('RGB');
}

export function fitCover(im, targetW, targetH) {
  const tw = Math.max(1, Math.trunc(targetW));
  const th = Math.max(1, Math.trunc(targetH));
  const rgbSrc = flattenToRgb(im);
  const srcW = rgbSrc.width;
  const srcH = rgbSrc.height;
  const scale = Math.max(tw / srcW, th / srcH);
  const nw = Math.max(1, Math.trunc(pyRound(srcW * scale)));
  const nh = Math.max(1, Math.trunc(pyRound(srcH * scale)));
  const resized = rgbSrc.resize([nw, nh], Resampling.LANCZOS);
  const left = Math.floor((nw - tw) / 2);
  const top = Math.floor((nh - th) / 2);
  return resized.crop([left, top, left + tw, top + th]);
}

export function fitContainRgba(im, maxW, maxH) {
  const srcW = im.width;
  const srcH = im.height;
  const scale = Math.min(maxW / Math.max(srcW, 1), maxH / Math.max(srcH, 1));
  const nw = Math.max(1, Math.trunc(pyRound(srcW * scale)));
  const nh = Math.max(1, Math.trunc(pyRound(srcH * scale)));
  return im.convert('RGBA').resize([nw, nh], Resampling.LANCZOS);
}

export function makeHorizontalGradientRow(width) {
  const rowBytes = new Uint8Array(width * 3);
  const denom = Math.max(width - 1, 1);
  const [r1, g1, b1] = GRAD_LEFT;
  const [r2, g2, b2] = GRAD_RIGHT;
  for (let x = 0; x < width; x++) {
    const t = x / denom;
    const idx = x * 3;
    rowBytes[idx] = Math.trunc(pyRound(r1 + (r2 - r1) * t));
    rowBytes[idx + 1] = Math.trunc(pyRound(g1 + (g2 - g1) * t));
    rowBytes[idx + 2] = Math.trunc(pyRound(b1 + (b2 - b1) * t));
  }
  return rowBytes;
}

export function makeHorizontalGradient(width, height) {
  const rowBytes = makeHorizontalGradientRow(width);
  const strip = fromBytes('RGB', [width, 1], rowBytes);
  return strip.resize([width, height], Resampling.NEAREST);
}

export function renderVipTile(im, targetW, targetH, labelText) {
  const tile = fitCover(im, targetW, targetH).convert('RGBA');
  const txt = String(labelText || '').trim();
  if (txt) {
    const maxTw = Math.trunc(targetW * 0.90);
    let fsize = Math.max(14, Math.trunc(targetH * 0.145));
    let font = getBoldFontSpec(fsize);
    let bbox = measurePilTextBBox(txt, font);
    let tw = bbox[2] - bbox[0];
    let th = bbox[3] - bbox[1];
    while (tw > maxTw && fsize > 11) {
      fsize--;
      font = getBoldFontSpec(fsize);
      bbox = measurePilTextBBox(txt, font);
      tw = bbox[2] - bbox[0];
      th = bbox[3] - bbox[1];
    }
    const tx = Math.floor((targetW - tw) / 2) - bbox[0];
    let ty = Math.trunc(pyRound(targetH * 0.895)) - Math.floor(th / 2) - bbox[1];
    ty = Math.max(4, Math.min(ty, targetH - th - Math.max(6, Math.trunc(targetH * 0.03)) - bbox[1]));
    drawOpsOnPilImage(tile, [
      { type: 'text', x: tx + 1, y: ty + 2, text: txt, font, fill: [20, 12, 10, 140] },
      { type: 'text', x: tx, y: ty, text: txt, font, fill: [255, 255, 255, 255] },
    ]);
  }
  return tile.convert('RGB');
}

export function renderRankTagTile(im, targetW, targetH) {
  const tile = newImage('RGBA', [targetW, targetH], [...BG_COLOR, 255]);
  if (!im) return tile.convert('RGB');
  const fitted = fitContainRgba(im.convert('RGBA'), targetW, targetH);
  const ox = Math.floor((targetW - fitted.width) / 2);
  const oy = Math.floor((targetH - fitted.height) / 2);
  tile.paste(fitted, [ox, oy], fitted);
  return tile.convert('RGB');
}

export async function renderBagItemsTile(items, targetW, targetH) {
  const active = (items || [])
    .filter((it) => it && it.image && !['', '0'].includes(String(it.qty ?? '').trim()))
    .slice(0, 4);
  const tile = newImage('RGBA', [targetW, targetH], [...BG_COLOR, 255]);
  if (active.length === 0) return tile.convert('RGB');
  const batchedOps = [];

  async function drawSlot(itObj, slotX, slotY, slotW, slotH, iconRatio = 0.62, fontRatio = 0.24) {
    const iconIm = await openLocalAsset(itObj.image);
    if (!iconIm) return;
    const maxIcW = Math.max(16, Math.floor(slotW * 0.86));
    const maxIcH = Math.max(16, Math.floor(slotH * iconRatio));
    const ic = getCachedFittedBadge(itObj.image, 'bag_tile_item', maxIcW, maxIcH, () => {
      const f = fitContainRgba(iconIm.convert('RGBA'), maxIcW, maxIcH);
      const rad = Math.max(4, Math.min(10, Math.floor(Math.min(f.width, f.height) / 11)));
      const rmask = makeRoundedRectMask(f.width, f.height, rad);
      const alpha = f.split()[3];
      f.putalpha(darker(alpha, rmask));
      return f;
    });

    const qty = String(itObj.qty || '').trim();
    let gh = 0;
    let gw = 0;
    let qb = [0, 0, 0, 0];
    let font = null;
    if (qty) {
      let fsize = Math.max(13, Math.trunc(slotH * fontRatio));
      font = getBoldFontSpec(fsize);
      qb = measureCanvasInkBBox(qty, font);
      gw = Math.max(1, qb[2] - qb[0]);
      gh = Math.max(1, qb[3] - qb[1]);
      const maxQw = slotW * 0.92;
      while (gw > maxQw && fsize > 10) {
        fsize--;
        font = getBoldFontSpec(fsize);
        qb = measureCanvasInkBBox(qty, font);
        gw = Math.max(1, qb[2] - qb[0]);
        gh = Math.max(1, qb[3] - qb[1]);
      }
    }

    const gap = Math.max(3, Math.trunc(slotH * 0.05));
    const totalContentH = ic.height + gap + gh;
    const startY = slotY + Math.max(0, Math.floor((slotH - totalContentH) / 2));
    const ix = slotX + Math.floor((slotW - ic.width) / 2);
    tile.paste(ic, [ix, startY], ic);

    if (qty && font) {
      const qx = slotX + Math.floor((slotW - gw) / 2) - qb[0];
      const qy = startY + ic.height + gap - qb[1];
      const offsets = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      for (const [dx, dy] of offsets) {
        batchedOps.push({
          type: 'text',
          x: qx + dx,
          y: qy + dy,
          text: qty,
          font,
          fill: [24, 26, 56, 200],
        });
      }
      batchedOps.push({
        type: 'text',
        x: qx,
        y: qy,
        text: qty,
        font,
        fill: [255, 255, 255, 255],
      });
    }
  }

  const n = active.length;
  if (n === 1) {
    const padX = Math.max(6, Math.trunc(targetW * 0.08));
    const padY = Math.max(8, Math.trunc(targetH * 0.10));
    await drawSlot(active[0], padX, padY, targetW - 2 * padX, targetH - 2 * padY, 0.56, 0.19);
  } else if (n === 2) {
    const padX = Math.max(6, Math.trunc(targetW * 0.08));
    const padY = Math.max(6, Math.trunc(targetH * 0.05));
    const gapY = Math.max(4, Math.trunc(targetH * 0.03));
    const slotH = Math.floor((targetH - 2 * padY - gapY) / 2);
    const slotW = targetW - 2 * padX;
    await drawSlot(active[0], padX, padY, slotW, slotH, 0.62, 0.25);
    await drawSlot(active[1], padX, padY + slotH + gapY, slotW, slotH, 0.62, 0.25);
  } else if (n === 3) {
    const padX = Math.max(6, Math.trunc(targetW * 0.05));
    const padY = Math.max(6, Math.trunc(targetH * 0.05));
    const gapX = Math.max(4, Math.trunc(targetW * 0.04));
    const gapY = Math.max(4, Math.trunc(targetH * 0.03));
    const colW = Math.floor((targetW - 2 * padX - gapX) / 2);
    const slotH = Math.floor((targetH - 2 * padY - gapY) / 2);
    const leftY = Math.floor((targetH - slotH) / 2);
    await drawSlot(active[0], padX, leftY, colW, slotH, 0.60, 0.25);
    await drawSlot(active[1], padX + colW + gapX, padY, colW, slotH, 0.60, 0.25);
    await drawSlot(active[2], padX + colW + gapX, padY + slotH + gapY, colW, slotH, 0.60, 0.25);
  } else if (n === 4) {
    const padX = Math.max(6, Math.trunc(targetW * 0.05));
    const padY = Math.max(6, Math.trunc(targetH * 0.05));
    const gapX = Math.max(4, Math.trunc(targetW * 0.04));
    const gapY = Math.max(4, Math.trunc(targetH * 0.03));
    const colW = Math.floor((targetW - 2 * padX - gapX) / 2);
    const slotH = Math.floor((targetH - 2 * padY - gapY) / 2);
    await drawSlot(active[0], padX, padY, colW, slotH, 0.62, 0.25);
    await drawSlot(active[1], padX + colW + gapX, padY, colW, slotH, 0.62, 0.25);
    await drawSlot(active[2], padX, padY + slotH + gapY, colW, slotH, 0.62, 0.25);
    await drawSlot(active[3], padX + colW + gapX, padY + slotH + gapY, colW, slotH, 0.62, 0.25);
  }

  if (batchedOps.length > 0) {
    drawOpsOnPilImage(tile, batchedOps);
  }
  return tile.convert('RGB');
}

export async function renderTopTinhTile(
  im,
  targetW,
  targetH,
  badgeType,
  topBadgesMap,
  bigTopEnabled = true,
  badgeScale = 0.76
) {
  let tile = fitCover(im, targetW, targetH);
  if (bigTopEnabled && badgeType && badgeType !== 'off') {
    const bUrl = topBadgesMap[badgeType] || topBadgesMap.khu_vuc;
    if (bUrl) {
      const bIm = await openLocalAsset(bUrl);
      if (bIm) {
        const rgbaTile = tile.convert('RGBA');
        const scale = Math.max(0.30, Math.min(0.95, Number(badgeScale)));
        const diam = Math.trunc(pyRound(targetW * scale));
        const bFit = getCachedFittedBadge(bUrl, 'contain', diam, diam, () => fitContainRgba(bIm, diam, diam));
        const bx = Math.floor((targetW - bFit.width) / 2);
        const cyFrac = 0.670 - (scale - 0.46) * 0.28;
        let by = Math.trunc(pyRound(targetH * cyFrac)) - Math.floor(bFit.height / 2);
        by = Math.max(4, Math.min(by, Math.trunc(pyRound(targetH * 0.832)) - bFit.height));
        rgbaTile.paste(bFit, [bx, by], bFit);
        tile = rgbaTile.convert('RGB');
      }
    }
  }
  return tile;
}

export function stripDividerLinesOcd(im) {
  let rgb = flattenToRgb(im);
  const rw = rgb.width;
  const rh = rgb.height;
  if (rw < 40 || rh < 40) return [rgb, PANEL_BG];

  const sampleCoords = [
    [0.02, 0.50], [0.02, 0.80], [0.50, 0.48], [0.50, 0.95], [0.98, 0.50], [0.98, 0.80],
  ];
  const samplePts = sampleCoords.map(([xp, yp]) =>
    rgb.getpixel(Math.max(0, Math.min(rw - 1, Math.trunc(rw * xp))), Math.max(0, Math.min(rh - 1, Math.trunc(rh * yp))))
  );
  const midIdx = Math.floor(samplePts.length / 2);
  let bgR = [...samplePts.map((p) => p[0])].sort((a, b) => a - b)[midIdx];
  let bgG = [...samplePts.map((p) => p[1])].sort((a, b) => a - b)[midIdx];
  let bgB = [...samplePts.map((p) => p[2])].sort((a, b) => a - b)[midIdx];

  const xs = [];
  const stepX = Math.max(1, Math.floor(rw / 40));
  for (let x = Math.trunc(rw * 0.08); x < Math.trunc(rw * 0.92); x += stepX) xs.push(x);

  function isUniformHLine(yIdx) {
    if (xs.length < 6) return false;
    const bs = xs.map((x) => rgb.getpixel(x, yIdx)[2]).sort((a, b) => a - b);
    const rs = xs.map((x) => rgb.getpixel(x, yIdx)[0]).sort((a, b) => a - b);
    const loI = Math.trunc(xs.length * 0.15);
    const hiI = Math.max(loI, Math.trunc(xs.length * 0.85) - 1);
    if (bs[hiI] - bs[loI] > 18 || rs[hiI] - rs[loI] > 18) return false;
    let hits = 0;
    for (const x of xs) {
      const [r, g, b] = rgb.getpixel(x, yIdx);
      if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 16) hits++;
    }
    return hits >= Math.trunc(xs.length * 0.78);
  }

  const maxHBand = Math.max(2, Math.trunc(rh * 0.045));
  let topCut = 0;
  for (let y = 0; y < maxHBand; y++) {
    if (isUniformHLine(y)) topCut = y + 3;
  }
  let btmCut = rh;
  for (let y = rh - 1; y > Math.max(0, rh - 1 - maxHBand); y--) {
    if (isUniformHLine(y)) btmCut = y - 3;
  }

  const ys = [];
  const stepY = Math.max(1, Math.floor(rh / 28));
  for (let y = Math.max(topCut, Math.trunc(rh * 0.12)); y < Math.min(btmCut, Math.trunc(rh * 0.88)); y += stepY) {
    ys.push(y);
  }

  const maxVBand = Math.max(2, Math.trunc(rw * 0.03));
  let leftCut = 0;
  for (let x = 0; x < maxVBand; x++) {
    if (ys.length > 0) {
      const bs = ys.map((y) => rgb.getpixel(x, y)[2]).sort((a, b) => a - b);
      const loI = Math.trunc(ys.length * 0.15);
      const hiI = Math.max(loI, Math.trunc(ys.length * 0.85) - 1);
      let hits = 0;
      for (const y of ys) {
        const [r, g, b] = rgb.getpixel(x, y);
        if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 16) hits++;
      }
      if (bs[hiI] - bs[loI] <= 18 && hits >= Math.trunc(ys.length * 0.78)) leftCut = x + 3;
    }
  }

  let rightCut = rw;
  for (let x = rw - 1; x > Math.max(0, rw - 1 - maxVBand); x--) {
    if (ys.length > 0) {
      const bs = ys.map((y) => rgb.getpixel(x, y)[2]).sort((a, b) => a - b);
      const loI = Math.trunc(ys.length * 0.15);
      const hiI = Math.max(loI, Math.trunc(ys.length * 0.85) - 1);
      let hits = 0;
      for (const y of ys) {
        const [r, g, b] = rgb.getpixel(x, y);
        if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 16) hits++;
      }
      if (bs[hiI] - bs[loI] <= 18 && hits >= Math.trunc(ys.length * 0.78)) rightCut = x - 3;
    }
  }

  if (rightCut - leftCut >= 40 && btmCut - topCut >= 40) {
    rgb = rgb.crop([leftCut, topCut, rightCut, btmCut]);
  }
  const cwC = rgb.width;
  const chC = rgb.height;
  if (cwC >= 12 && chC >= 12) {
    const edgePts = [
      rgb.getpixel(2, 2),
      rgb.getpixel(cwC - 3, 2),
      rgb.getpixel(2, chC - 3),
      rgb.getpixel(cwC - 3, chC - 3),
      rgb.getpixel(2, Math.floor(chC / 2)),
      rgb.getpixel(cwC - 3, Math.floor(chC / 2)),
      rgb.getpixel(Math.floor(cwC / 2), chC - 3),
    ];
    const eMid = Math.floor(edgePts.length / 2);
    bgR = [...edgePts.map((p) => p[0])].sort((a, b) => a - b)[eMid];
    bgG = [...edgePts.map((p) => p[1])].sort((a, b) => a - b)[eMid];
    bgB = [...edgePts.map((p) => p[2])].sort((a, b) => a - b)[eMid];
  }
  return [rgb, [bgR, bgG, bgB]];
}

export async function overlayRankStarsOnRk(rkRgba, rkBg, starsStr) {
  const digits = String(starsStr || '').replace(/\D+/g, '');
  if (!digits) return rkRgba;
  const out = rkRgba.convert('RGBA');
  const rw = out.width;
  const rh = out.height;

  const bgSamples = [];
  for (const y of [Math.trunc(rh * 0.37), Math.trunc(rh * 0.545)]) {
    for (let x = Math.trunc(rw * 0.02); x < Math.trunc(rw * 0.32); x += Math.max(2, Math.floor(rw / 60))) {
      const [r, g, b] = out.getpixel(x, y);
      if (r < 95 && g < 105 && b < 155 && b > r) bgSamples.push([r, g, b]);
    }
  }
  let bgR;
  let bgG;
  let bgB;
  if (bgSamples.length > 0) {
    bgSamples.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
    [bgR, bgG, bgB] = bgSamples[Math.floor(bgSamples.length / 2)];
  } else {
    [bgR, bgG, bgB] = rkBg;
  }
  const bgLuma = bgR + bgG + bgB;

  const yT1 = Math.trunc(rh * 0.335);
  const yT2 = Math.trunc(rh * 0.545);
  const colHasTxt = [];
  for (let x = Math.trunc(rw * 0.02); x < Math.trunc(rw * 0.36); x++) {
    let bright = 0;
    for (let y = yT1; y < yT2; y++) {
      const [r, g, b] = out.getpixel(x, y);
      if (r + g + b - bgLuma > 75) bright++;
    }
    colHasTxt.push([x, bright >= 2]);
  }

  const maxWordGap = Math.max(6, Math.trunc(rw * 0.036));
  const clusters = [];
  let curS = null;
  let curE = null;
  let gap = 0;
  for (const [x, has] of colHasTxt) {
    if (has) {
      if (curS === null) curS = curE = x;
      else curE = x;
      gap = 0;
    } else if (curS !== null) {
      gap++;
      if (gap > maxWordGap) {
        if (curE - curS >= Math.trunc(rw * 0.06)) clusters.push([curS, curE]);
        curS = curE = null;
        gap = 0;
      }
    }
  }
  if (curS !== null && curE - curS >= Math.trunc(rw * 0.06)) clusters.push([curS, curE]);

  let tx1;
  let tx2;
  if (clusters.length > 0) {
    [tx1, tx2] = clusters[0];
    if (tx2 - tx1 > Math.trunc(rw * 0.27)) tx2 = tx1 + Math.trunc(rw * 0.22);
  } else {
    tx1 = Math.trunc(rw * 0.06);
    tx2 = Math.trunc(rw * 0.28);
  }

  let ty1 = yT2;
  let ty2 = yT1;
  for (let y = yT1; y < yT2; y++) {
    for (let x = tx1; x <= tx2; x++) {
      const [r, g, b] = out.getpixel(x, y);
      if (r + g + b - bgLuma > 65) {
        if (y < ty1) ty1 = y;
        if (y > ty2) ty2 = y;
      }
    }
  }
  if (ty2 <= ty1) {
    ty1 = Math.trunc(rh * 0.38);
    ty2 = Math.trunc(rh * 0.52);
  }

  const cx = Math.floor((tx1 + tx2) / 2);
  const cy = Math.floor((ty1 + ty2) / 2);

  const padX = Math.max(5, Math.trunc(rw * 0.018));
  const padY = Math.max(3, Math.trunc(rh * 0.014));
  const ex1 = Math.max(0, tx1 - padX);
  const ex2 = Math.min(rw - 1, tx2 + padX);
  const ey1 = Math.max(Math.trunc(rh * 0.328), ty1 - padY);
  const ey2 = Math.min(Math.trunc(rh * 0.560), ty2 + padY);

  const eraseOps = [];
  for (let yy = ey1; yy <= ey2; yy++) {
    const rowPts = [];
    for (const sx of [Math.max(0, ex1 - 4), Math.max(0, ex1 - 2), Math.min(rw - 1, ex2 + 2), Math.min(rw - 1, ex2 + 4)]) {
      const [rr, gg, bb] = out.getpixel(sx, yy);
      if (Math.abs(rr + gg + bb - bgLuma) < 35) rowPts.push([rr, gg, bb]);
    }
    let cFill;
    if (rowPts.length > 0) {
      cFill = [
        Math.floor(rowPts.reduce((a, p) => a + p[0], 0) / rowPts.length),
        Math.floor(rowPts.reduce((a, p) => a + p[1], 0) / rowPts.length),
        Math.floor(rowPts.reduce((a, p) => a + p[2], 0) / rowPts.length),
        255,
      ];
    } else {
      cFill = [bgR, bgG, bgB, 255];
    }
    eraseOps.push({ type: 'line', x1: ex1, y1: yy, x2: ex2, y2: yy, fill: cFill, width: 1 });
  }
  drawOpsOnPilImage(out, eraseOps);

  const starIm = await openLocalAsset('/data/items/rank_star.png');
  const targetH = Math.max(18, Math.trunc(pyRound(rh * 0.145)));
  const maxBadgeW = Math.max(Math.trunc((tx2 - tx1) * 1.12), Math.trunc(rw * 0.22));

  let numFs = Math.max(16, Math.trunc(pyRound(targetH * 1.04)));
  let xFs = Math.max(13, Math.trunc(pyRound(numFs * 0.80)));
  let fNum;
  let fX;
  let bn;
  let bx;
  let nw;
  let nh;
  let xw;
  let starH;
  let starW;
  let gapSx;
  let gapXn;
  let totalW;

  while (true) {
    fNum = getBoldFontSpec(numFs);
    fX = getRegularFontSpec(xFs);
    bn = measurePilTextBBox(digits, fNum);
    bx = measurePilTextBBox('x', fX);
    nw = bn[2] - bn[0];
    nh = bn[3] - bn[1];
    xw = bx[2] - bx[0];
    starH = Math.max(16, Math.trunc(pyRound(nh * 1.18)));
    starW = starIm ? Math.trunc(pyRound(starH * (starIm.width / Math.max(starIm.height, 1)))) : starH;
    gapSx = Math.max(2, Math.trunc(pyRound(starH * 0.10)));
    gapXn = Math.max(1, Math.trunc(pyRound(starH * 0.06)));
    totalW = starW + gapSx + xw + gapXn + nw;
    if (totalW <= maxBadgeW || numFs <= 12) break;
    numFs--;
    xFs = Math.max(10, Math.trunc(pyRound(numFs * 0.80)));
  }

  const xStart = Math.max(4, Math.min(rw - totalW - 4, cx - Math.floor(totalW / 2)));
  if (starIm) {
    const stRsz = getCachedFittedBadge('/data/items/rank_star.png', 'rgba', starW, starH, () =>
      starIm.convert('RGBA').resize([starW, starH], Resampling.LANCZOS)
    );
    const sy = Math.max(0, cy - Math.floor(starH / 2));
    out.paste(stRsz, [xStart, sy], stRsz);
  }

  const numY = cy - Math.floor(nh / 2) - bn[1];
  const baseY = numY + bn[3];
  const xY = baseY - bx[3];
  const xxPos = xStart + starW + gapSx - bx[0];
  const nnPos = xStart + starW + gapSx + xw + gapXn - bn[0];

  drawOpsOnPilImage(out, [
    { type: 'text', x: xxPos + 1, y: xY + 1, text: 'x', font: fX, fill: [16, 20, 44, 150] },
    { type: 'text', x: xxPos, y: xY, text: 'x', font: fX, fill: [255, 255, 255, 255] },
    { type: 'text', x: nnPos + 1, y: numY + 1, text: digits, font: fNum, fill: [16, 20, 44, 150] },
    { type: 'text', x: nnPos, y: numY, text: digits, font: fNum, fill: [255, 255, 255, 255] },
  ]);
  return out;
}

export async function renderInfoBox(boxW, boxH, profileCfg, selectedItems) {
  const box = newImage('RGBA', [boxW, boxH], [...PANEL_BG, 255]);
  const tpl = await openLocalAsset('/data/templates/trgphuctuong.jpg');
  let leftW = Math.trunc(boxH * (191 / 225));
  if (tpl) {
    const tplResized = getCachedFittedBadge('/data/templates/trgphuctuong.jpg', 'rgba', leftW, boxH, () =>
      tpl.convert('RGBA').resize([leftW, boxH], Resampling.LANCZOS)
    );
    box.paste(tplResized, [0, 0]);
  } else {
    leftW = Math.trunc(boxW * 0.24);
  }

  const heroesStr = String(profileCfg.heroes_count || '').trim();
  const skinsStr = String(profileCfg.skins_count || '').trim();
  const calibriFont = getRegularFontSpec(Math.max(22, Math.trunc(boxH * 0.210)));
  const batchedOps = [];

  if (heroesStr) {
    const bbox = measurePilTextBBox(heroesStr, calibriFont);
    const tw = bbox[2] - bbox[0];
    const th = bbox[3] - bbox[1];
    batchedOps.push({
      type: 'text',
      x: Math.trunc(leftW * 0.64 - tw / 2),
      y: Math.trunc(boxH * 0.29 - th / 2),
      text: heroesStr,
      font: calibriFont,
      fill: [246, 249, 255, 255],
    });
  }
  if (skinsStr) {
    const bbox = measurePilTextBBox(skinsStr, calibriFont);
    const tw = bbox[2] - bbox[0];
    const th = bbox[3] - bbox[1];
    batchedOps.push({
      type: 'text',
      x: Math.trunc(leftW * 0.64 - tw / 2),
      y: Math.trunc(boxH * 0.77 - th / 2),
      text: skinsStr,
      font: calibriFont,
      fill: [246, 249, 255, 255],
    });
  }

  const activeItems = (selectedItems || []).filter(
    (it) => it && it.image && !['', '0'].includes(String(it.qty || '').trim())
  );
  const nIt = activeItems.length;
  let icW = 0;
  let icH = 0;
  if (nIt === 1) {
    icH = Math.trunc(boxH * 0.54);
    icW = icH;
  } else if (nIt > 1) {
    icH = Math.max(36, Math.floor((boxH - 14) / 2));
    icW = icH;
  }

  const rightW = Math.max(80, boxW - leftW);
  const rankUrl = profileCfg.rank_url || profileCfg.rank_full_url;
  if (rankUrl) {
    const rankIm = await openLocalAsset(rankUrl);
    if (rankIm) {
      const [cleanRk, rkBg] = stripDividerLinesOcd(rankIm);
      let rkFill = cleanRk.convert('RGBA').resize([rightW, boxH], Resampling.LANCZOS);
      const rankStarsStr = String(profileCfg.rank_stars || '').trim();
      if (rankStarsStr) {
        rkFill = await overlayRankStarsOnRk(rkFill, rkBg, rankStarsStr);
      }
      box.paste(rkFill, [leftW, 0]);
    }
  }

  if (nIt > 0) {
    async function drawItemAt(itObj, slotX, slotY, maxW, maxH, qFont) {
      const iconIm = await openLocalAsset(itObj.image);
      if (!iconIm) return;
      const ic = getCachedFittedBadge(itObj.image, 'rounded_item', maxW, maxH, () => {
        const fitted = fitContainRgba(iconIm.convert('RGBA'), maxW, maxH);
        const rad = Math.max(4, Math.min(10, Math.floor(Math.min(fitted.width, fitted.height) / 12)));
        const rmask = makeRoundedRectMask(fitted.width, fitted.height, rad);
        const alpha = fitted.split()[3];
        fitted.putalpha(darker(alpha, rmask));
        return fitted;
      });
      const ix = slotX + Math.floor((maxW - ic.width) / 2);
      const iy = slotY + Math.floor((maxH - ic.height) / 2);
      box.paste(ic, [ix, iy], ic);

      const qty = String(itObj.qty || '').trim();
      const qb = measureCanvasInkBBox(qty, qFont);
      const gw = qb[2] - qb[0];
      const gh = qb[3] - qb[1];
      const targetRight = Math.min(boxW - 6, slotX + maxW + 1);
      const targetBottom = Math.min(boxH - 6, slotY + maxH + 1);
      const qx = Math.max(slotX, targetRight - gw) - qb[0];
      const qy = Math.max(slotY, targetBottom - gh) - qb[1];
      for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        batchedOps.push({ type: 'text', x: qx + ox, y: qy + oy, text: qty, font: qFont, fill: [14, 18, 42, 220] });
      }
      batchedOps.push({ type: 'text', x: qx, y: qy, text: qty, font: qFont, fill: [255, 255, 255, 255] });
    }

    if (nIt <= 2) {
      const qtyFont = getRegularFontSpec(Math.max(18, Math.trunc(icH * 0.31)));
      const sx = boxW - icW - 5;
      if (nIt === 1) {
        await drawItemAt(activeItems[0], sx, boxH - icH - 5, icW, icH, qtyFont);
      } else {
        const gapY = 4;
        const totalHIt = 2 * icH + gapY;
        const y0 = Math.max(4, Math.floor((boxH - totalHIt) / 2));
        await drawItemAt(activeItems[0], sx, y0, icW, icH, qtyFont);
        await drawItemAt(activeItems[1], sx, y0 + icH + gapY, icW, icH, qtyFont);
      }
    } else {
      const qtyFont = getRegularFontSpec(Math.max(16, Math.trunc(icH * 0.29)));
      const gapX = 4;
      const gapY = 4;
      const col0X = boxW - 2 * icW - gapX - 5;
      const col1X = boxW - icW - 5;
      const totalHIt = 2 * icH + gapY;
      const row0Y = Math.max(4, Math.floor((boxH - totalHIt) / 2));
      const row1Y = row0Y + icH + gapY;
      const slots = [
        [col0X, row0Y],
        [col1X, row0Y],
        nIt === 3 ? [col1X, row1Y] : [col0X, row1Y],
        [col1X, row1Y],
      ];
      for (let idx = 0; idx < Math.min(4, activeItems.length); idx++) {
        await drawItemAt(activeItems[idx], slots[idx][0], slots[idx][1], icW, icH, qtyFont);
      }
    }
  }

  if (batchedOps.length > 0) {
    drawOpsOnPilImage(box, batchedOps);
  }
  return box.convert('RGB');
}

function splitWordToFit(word, fontSpec, maxW) {
  const out = [];
  let cur = '';
  for (const ch of String(word)) {
    const next = cur + ch;
    const tb = measureCanvasInkBBox(next, fontSpec);
    if (tb[2] - tb[0] <= maxW || cur.length === 0) {
      cur = next;
    } else {
      out.push(cur);
      cur = ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function wrapMemoTextLines(text, fontSpec, maxW) {
  const paragraphs = String(text || '').split(/\r?\n/);
  const lines = [];
  for (const rawPara of paragraphs) {
    const para = rawPara.trim();
    if (!para) continue;
    const words = para.split(/\s+/);
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      const tb = measureCanvasInkBBox(cand, fontSpec);
      if (tb[2] - tb[0] <= maxW) {
        cur = cand;
      } else if (!cur) {
        const chunks = splitWordToFit(w, fontSpec, maxW);
        for (let i = 0; i < chunks.length - 1; i++) lines.push(chunks[i]);
        cur = chunks[chunks.length - 1] || '';
      } else {
        lines.push(cur);
        const wTb = measureCanvasInkBBox(w, fontSpec);
        if (wTb[2] - wTb[0] <= maxW) {
          cur = w;
        } else {
          const chunks = splitWordToFit(w, fontSpec, maxW);
          for (let i = 0; i < chunks.length - 1; i++) lines.push(chunks[i]);
          cur = chunks[chunks.length - 1] || '';
        }
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

export function layoutMemoText(text, maxW, maxH, maxFontPx, minFontPx = 14) {
  const safeMaxW = Math.max(24, maxW);
  const safeMaxH = Math.max(18, maxH);
  const hi = Math.max(minFontPx, Math.trunc(maxFontPx));
  const lo = Math.max(10, Math.trunc(minFontPx));

  let best = null;
  for (let fs = hi; fs >= lo; fs--) {
    const font = getBoldFontSpec(fs);
    const lines = wrapMemoTextLines(text, font, safeMaxW);
    if (lines.length === 0) continue;
    const lineGap = Math.max(2, Math.round(fs * 0.16));
    const measured = lines.map((ln) => {
      const tb = measureCanvasInkBBox(ln, font);
      return { text: ln, tb, w: tb[2] - tb[0], h: Math.max(1, tb[3] - tb[1]) };
    });
    const maxLineW = Math.max(...measured.map((m) => m.w));
    const totalH = measured.reduce((acc, m) => acc + m.h, 0) + Math.max(0, measured.length - 1) * lineGap;
    best = { fontPx: fs, font, lines: measured, lineGap, totalH };
    if (maxLineW <= safeMaxW && totalH <= safeMaxH) {
      return best;
    }
  }

  // Fallback if text is extremely long even at minFontPx: trim trailing lines with ellipsis
  if (best && best.totalH > safeMaxH) {
    const kept = [];
    let accH = 0;
    for (const m of best.lines) {
      const nextH = accH + (kept.length > 0 ? best.lineGap : 0) + m.h;
      if (nextH > safeMaxH && kept.length > 0) break;
      kept.push(m);
      accH = nextH;
    }
    if (kept.length < best.lines.length && kept.length > 0) {
      let lastTxt = kept[kept.length - 1].text;
      while (lastTxt.length > 1) {
        const cand = `${lastTxt.slice(0, -1).trimEnd()}…`;
        const tb = measureCanvasInkBBox(cand, best.font);
        if (tb[2] - tb[0] <= safeMaxW) {
          kept[kept.length - 1] = { text: cand, tb, w: tb[2] - tb[0], h: Math.max(1, tb[3] - tb[1]) };
          break;
        }
        lastTxt = lastTxt.slice(0, -1);
      }
      best.lines = kept;
      best.totalH = kept.reduce((acc, m) => acc + m.h, 0) + Math.max(0, kept.length - 1) * best.lineGap;
    }
  }
  return best;
}

function trimTransparentRgba(im, alphaMin = 20) {
  const rgba = im.mode === 'RGBA' ? im : im.convert('RGBA');
  const { width: w, height: h, data } = rgba;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > alphaMin) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX >= minX && maxY >= minY && (minX > 0 || minY > 0 || maxX < w - 1 || maxY < h - 1)) {
    return rgba.crop([minX, minY, maxX + 1, maxY + 1]);
  }
  return rgba;
}

export async function renderAvatarBox(
  slotW,
  slotH,
  avatarUrl,
  goldText = '',
  qhText = '',
  memoText = '',
  { memoOnTop = false } = {}
) {
  let avIm = avatarUrl ? await openLocalAsset(avatarUrl) : null;
  let avBg = PANEL_BG;
  if (avIm) {
    let rgbAv = flattenToRgb(avIm);
    let aw = rgbAv.width;
    let ah = rgbAv.height;
    if (aw >= 16 && ah >= 16) {
      const step = Math.max(1, Math.floor(ah / 16));
      for (let xTrim = 0; xTrim < 3; xTrim++) {
        let sum = 0;
        let cnt = 0;
        for (let y = 0; y < ah; y += step) {
          const [r, g, b] = rgbAv.getpixel(xTrim, y);
          sum += r + g + b;
          cnt++;
        }
        if (sum / Math.max(1, cnt) > 240) {
          rgbAv = rgbAv.crop([xTrim + 1, 0, aw, ah]);
          aw = rgbAv.width;
          ah = rgbAv.height;
          break;
        }
      }
      const cPts = [
        rgbAv.getpixel(Math.max(0, aw - 3), Math.max(0, Math.floor(ah / 4))),
        rgbAv.getpixel(Math.max(0, aw - 3), Math.min(ah - 1, Math.floor((ah * 3) / 4))),
        rgbAv.getpixel(Math.floor(aw / 2), 2),
        rgbAv.getpixel(Math.floor(aw / 2), Math.max(0, ah - 3)),
      ];
      const navyPts = cPts.filter((p) => p[2] > p[0] + 10 && Math.max(p[0], p[1], p[2]) < 130);
      if (navyPts.length > 0) {
        const mid = Math.floor(navyPts.length / 2);
        avBg = [
          [...navyPts.map((p) => p[0])].sort((a, b) => a - b)[mid],
          [...navyPts.map((p) => p[1])].sort((a, b) => a - b)[mid],
          [...navyPts.map((p) => p[2])].sort((a, b) => a - b)[mid],
        ];
      }
    }
    avIm = rgbAv;
  }

  const box = newImage('RGBA', [slotW, slotH], [...avBg, 255]);
  const cleanMemo = String(memoText || '').trim();
  const hasMemo = Boolean(cleanMemo);
  const rawQh = String(qhText || '').trim();
  const rawGold = String(goldText || '').trim();
  // Top-memo 3-band mode triggers only when Memo + non-empty QH are active (optionally with Gold too)
  const useTopMemo = Boolean(hasMemo && memoOnTop && rawQh);
  const effQh = !hasMemo || useTopMemo ? rawQh : '';
  const effGold = !hasMemo || useTopMemo ? rawGold : '';
  const hasBoth = Boolean(effGold && effQh);
  const hasSub = Boolean(effGold || effQh);

  const refW = Math.min(slotW, Math.trunc(pyRound(slotH * (382 / 539) * 1.08)));
  let memoTopZoneH = Math.trunc(slotH * 0.66);
  let topMemoBandH = 0;
  let memoLayout = null;
  let memoBoxRect = null;

  if (useTopMemo) {
    const scaleRatio = Math.min(1, refW / 220);
    const padX = Math.max(2, Math.trunc(slotW * 0.02));
    const padTop = Math.max(2, Math.trunc(slotH * 0.01));
    topMemoBandH = Math.max(26, Math.trunc(slotH * (hasBoth ? 0.175 : 0.195)));
    const boxW = Math.max(20, slotW - padX * 2);
    const boxH = Math.max(20, topMemoBandH - padTop * 2);
    const innerPadX = Math.max(Math.round(6 * scaleRatio), Math.trunc(refW * 0.035));
    const innerPadY = Math.max(Math.round(2 * scaleRatio), Math.trunc(boxH * 0.06));
    const maxFontPx = Math.max(Math.round(26 * scaleRatio), Math.trunc(boxH * 0.80));
    const minFontPx = Math.max(8, Math.round(11 * scaleRatio));
    memoLayout = layoutMemoText(
      cleanMemo,
      Math.max(12, boxW - innerPadX * 2),
      Math.max(10, boxH - innerPadY * 2),
      maxFontPx,
      minFontPx
    );
    memoBoxRect = [padX, padTop, padX + boxW, padTop + boxH];
  } else if (hasMemo) {
    const scaleRatio = Math.min(1, refW / 220);
    const padX = Math.max(2, Math.trunc(slotW * 0.025));
    const padBottom = Math.max(2, Math.trunc(slotH * 0.018));
    const innerPadX = Math.max(Math.round(10 * scaleRatio), Math.trunc(refW * 0.06));
    const innerPadY = Math.max(Math.round(6 * scaleRatio), Math.trunc(slotH * 0.02));
    const maxFontPx = Math.max(Math.round(30 * scaleRatio), Math.trunc(refW * 0.332));
    const minFontCompact = Math.max(8, Math.round(16 * scaleRatio));
    const minFontMulti = Math.max(7, Math.round(15 * scaleRatio));

    // Try compact single-line zone first so Avatar stays as large as possible
    const compactTopH = Math.trunc(slotH * 0.66);
    const availW = Math.max(20, slotW - padX * 2);
    const compactAvailH = Math.max(16, slotH - padBottom - (compactTopH + 2));
    const compactTry = layoutMemoText(
      cleanMemo,
      availW - innerPadX * 2,
      compactAvailH - innerPadY * 2,
      maxFontPx,
      minFontCompact
    );

    const preferMultiZone =
      cleanMemo.includes('\n') ||
      !compactTry ||
      compactTry.lines.length > 1 ||
      compactTry.fontPx < Math.max(Math.round(24 * scaleRatio), Math.trunc(refW * 0.245));

    let zoneTopY;
    let availH;
    if (preferMultiZone) {
      memoTopZoneH = Math.trunc(slotH * 0.56);
      zoneTopY = memoTopZoneH + 2;
      availH = Math.max(20, slotH - padBottom - zoneTopY);
      memoLayout = layoutMemoText(
        cleanMemo,
        availW - innerPadX * 2,
        availH - innerPadY * 2,
        Math.max(Math.round(28 * scaleRatio), Math.trunc(refW * 0.305)),
        minFontMulti
      );
    } else {
      memoTopZoneH = compactTopH;
      zoneTopY = compactTopH + 2;
      availH = compactAvailH;
      memoLayout = compactTry;
    }

    if (memoLayout && memoLayout.lines.length > 0) {
      const maxLineW = Math.max(...memoLayout.lines.map((l) => l.w));
      const boxPadX = Math.max(Math.round(12 * scaleRatio), Math.round(memoLayout.fontPx * 0.32));
      const boxPadY = Math.max(Math.round(8 * scaleRatio), Math.round(memoLayout.fontPx * 0.22));
      const tightW = Math.min(availW, maxLineW + boxPadX * 2);
      const tightH = Math.min(availH, memoLayout.totalH + boxPadY * 2);
      const bx1 = Math.floor((slotW - tightW) / 2);
      const by1 = zoneTopY + Math.floor((availH - tightH) / 2);
      memoBoxRect = [bx1, by1, bx1 + tightW, by1 + tightH];
    }
  }

  const subZoneStartY = useTopMemo
    ? slotH - Math.max(24, Math.trunc(slotH * (hasBoth ? 0.305 : 0.22)))
    : Math.trunc(slotH * (hasBoth ? 0.60 : 0.73));

  if (avIm) {
    let avFit;
    let ax;
    let ay;
    if (!hasSub && !hasMemo) {
      avFit = fitContainRgba(avIm, Math.trunc(slotW * 0.96), Math.trunc(slotH * 0.94));
      ax = Math.floor((slotW - avFit.width) / 2);
      ay = Math.floor((slotH - avFit.height) / 2);
    } else if (useTopMemo) {
      const avZoneTop = topMemoBandH + 2;
      const avZoneH = Math.max(24, subZoneStartY - avZoneTop - 2);
      avFit = fitContainRgba(avIm, Math.trunc(slotW * 0.95), avZoneH);
      ax = Math.floor((slotW - avFit.width) / 2);
      ay = avZoneTop + Math.max(0, Math.floor((avZoneH - avFit.height) / 2));
    } else {
      const topZoneH = hasMemo ? memoTopZoneH : subZoneStartY;
      avFit = fitContainRgba(avIm, Math.trunc(slotW * 0.95), Math.max(24, topZoneH - 6));
      ax = Math.floor((slotW - avFit.width) / 2);
      ay = Math.max(3, Math.floor((topZoneH - avFit.height) / 2));
    }
    box.paste(avFit, [ax, ay], avFit);
  }

  if (hasMemo && memoLayout && memoBoxRect) {
    const [bx1, by1, bx2, by2] = memoBoxRect;
    const boxW = Math.max(1, bx2 - bx1);
    const boxH = Math.max(1, by2 - by1);
    const rad = useTopMemo
      ? Math.max(4, Math.min(8, Math.round(boxH * 0.16)))
      : Math.max(6, Math.min(12, Math.round(boxH * 0.22)));
    const drawOps = [
      {
        type: 'roundedRect',
        x1: bx1,
        y1: by1,
        x2: bx2,
        y2: by2,
        radius: rad,
        fill: [255, 255, 255, 255],
      },
    ];
    let curY = by1 + Math.floor((boxH - memoLayout.totalH) / 2);
    for (const ln of memoLayout.lines) {
      const tx = bx1 + Math.floor((boxW - ln.w) / 2) - ln.tb[0];
      const ty = curY - ln.tb[1];
      drawOps.push({
        type: 'text',
        x: tx,
        y: ty,
        text: ln.text,
        font: memoLayout.font,
        fill: [0, 0, 0, 255],
      });
      curY += ln.h + memoLayout.lineGap;
    }
    drawOpsOnPilImage(box, drawOps);
  }

  if (hasSub) {
    const rowsToDraw = [];
    if (effGold) {
      const cleanG = effGold.replace(/^(?:vàng|vang)\s*:\s*/i, '');
      rowsToDraw.push(['/data/items/vang_icon.png', cleanG]);
    }
    if (effQh) {
      const cleanQ = effQh.replace(/^qh\s*:\s*/i, '');
      rowsToDraw.push(['/data/items/quanhuy.png', cleanQ]);
    }

    const baseRatio = useTopMemo
      ? rowsToDraw.length === 2
        ? 0.185
        : 0.235
      : rowsToDraw.length === 2
        ? 0.215
        : 0.275;
    const subZoneH = Math.max(20, slotH - subZoneStartY);
    const maxRowH = Math.max(16, Math.floor((subZoneH / rowsToDraw.length) * 0.86));
    const drawOps = [];

    // Mở sẵn icon cho từng dòng và cắt viền trong suốt
    const rowData = [];
    for (let iR = 0; iR < rowsToDraw.length; iR++) {
      const [icPath, txt] = rowsToDraw[iR];
      const icIm = await openLocalAsset(icPath);
      const trimmedIc = icIm ? trimTransparentRgba(icIm, 20) : null;
      rowData.push({ icPath, txt, trimmedIc });
    }

    // Dùng chung 1 cỡ chữ và 1 chiều cao icon cho tất cả các dòng
    let fontPx = Math.min(maxRowH, Math.max(18, Math.trunc(refW * baseRatio)));
    let valFont = getBoldFontSpec(fontPx);
    let vBounds = measureTrueDigitVerticalBounds(valFont);
    let icTargetH = Math.min(maxRowH, Math.max(12, Math.round(vBounds.height * 1.12)));
    let gap = Math.max(4, Math.round(vBounds.height * 0.22));

    const measureRow = (txt, trimmedIc) => {
      const tb = measureCanvasInkBBox(txt, valFont);
      const tw = tb[2] - tb[0];
      const estIcW = trimmedIc
        ? Math.max(1, Math.round(icTargetH * (trimmedIc.width / Math.max(1, trimmedIc.height))))
        : 0;
      const total = trimmedIc ? estIcW + gap + tw : tw;
      return { tb, tw, total };
    };

    while (fontPx > 12) {
      let overflow = false;
      for (const rd of rowData) {
        const m = measureRow(rd.txt, rd.trimmedIc);
        if (m.total > Math.trunc(slotW * 0.94)) {
          overflow = true;
          break;
        }
      }
      if (!overflow) break;
      fontPx -= 2;
      valFont = getBoldFontSpec(fontPx);
      vBounds = measureTrueDigitVerticalBounds(valFont);
      icTargetH = Math.min(maxRowH, Math.max(12, Math.round(vBounds.height * 1.12)));
      gap = Math.max(4, Math.round(vBounds.height * 0.22));
    }

    for (let iR = 0; iR < rowData.length; iR++) {
      const { icPath, txt, trimmedIc } = rowData[iR];
      const rowCenterY = subZoneStartY + Math.round(((iR + 0.5) * subZoneH) / rowData.length);
      const tb = measureCanvasInkBBox(txt, valFont);
      const tw = tb[2] - tb[0];

      let icRgba = null;
      if (trimmedIc) {
        const targetIcW = Math.max(1, Math.round(icTargetH * (trimmedIc.width / Math.max(1, trimmedIc.height))));
        icRgba = getCachedFittedBadge(icPath + '#trim', 'contain', targetIcW, icTargetH, () =>
          fitContainRgba(trimmedIc, targetIcW, icTargetH)
        );
      }
      const totalRw = icRgba ? icRgba.width + gap + tw : tw;
      let rx = Math.max(3, Math.floor((slotW - totalRw) / 2));
      if (icRgba) {
        const iyIc = Math.round(rowCenterY - icRgba.height / 2);
        box.paste(icRgba, [rx, iyIc], icRgba);
        rx += icRgba.width + gap;
      }
      const txTxt = rx - tb[0];
      const tyTxt = Math.round(rowCenterY - vBounds.mid);
      drawOps.push({ type: 'text', x: txTxt, y: tyTxt, text: txt, font: valFont, fill: [248, 250, 255, 255] });
    }
    drawOpsOnPilImage(box, drawOps);
  }

  return [box.convert('RGB'), null];
}
