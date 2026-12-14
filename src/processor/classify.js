import { runWindowsOcrOnPil } from '../ocr/win-ocr.js';
import { Resampling } from '../pil/index.js';
import { SHOP_GAPS_X, UT_GAPS_X, getThumb1024 } from './constants.js';
import { isWaveAccessoryModal, normEffectText } from './effect-wave.js';

export async function classifyScreenshot(im, ocrPool = undefined) {
  const w = im.width;
  const h = im.height;
  if (w < h * 1.15) return 'single_cropped_card';

  const tw = 1024;
  const th = 472;
  const thumb = getThumb1024(im);

  // 1. Evolution Screen (handles all 5 selected levels I..V including grey locked circles)
  let evoCircles = 0;
  for (const yp of [0.212, 0.326, 0.440, 0.570]) {
    const pC = thumb.getpixel(Math.trunc(tw * 0.116), Math.trunc(th * yp));
    const pL = thumb.getpixel(Math.trunc(tw * 0.04), Math.trunc(th * yp));
    if ((pC[2] > 95 || pC[0] > 140) && pL[0] < 45 && pL[2] < 80) evoCircles++;
  }
  let leftGoldRows = 0;
  for (let y = Math.trunc(th * 0.18); y < Math.trunc(th * 0.76); y += 3) {
    let gRow = 0;
    for (let x = Math.trunc(tw * 0.095); x < Math.trunc(tw * 0.160); x += 3) {
      const p = thumb.getpixel(x, y);
      if (p[0] > 165 && p[1] > 130 && p[0] - p[2] > 35 && p[1] - p[2] > 15) gRow++;
    }
    if (gRow >= 4) leftGoldRows++;
  }
  let leftDarkHits = 0;
  for (const yp of [0.24, 0.40, 0.58, 0.72]) {
    const pL = thumb.getpixel(Math.trunc(tw * 0.04), Math.trunc(th * yp));
    if (pL[0] < 45 && pL[2] < 85) leftDarkHits++;
  }
  let evoRightWheel = 0;
  for (const [xp, yp] of [[0.76, 0.30], [0.85, 0.45], [0.78, 0.60], [0.72, 0.50], [0.86, 0.35]]) {
    const p = thumb.getpixel(Math.trunc(tw * xp), Math.trunc(th * yp));
    if (p[0] > 55 && p[1] > 50) evoRightWheel++;
  }
  const midDark = thumb.getpixel(Math.trunc(tw * 0.20), Math.trunc(th * 0.50))[2] < 95 ||
    thumb.getpixel(Math.trunc(tw * 0.22), Math.trunc(th * 0.50))[2] < 85;
  if ((evoCircles >= 3 || (leftGoldRows >= 4 && leftDarkHits >= 3)) && evoRightWheel >= 2 && midDark) {
    return 'evo_screen';
  }

  // 1a. VIP Recharge Screen
  let vipBtnHit = false;
  for (const bxStart of [0.23, 0.27, 0.31]) {
    let bPts = 0;
    let bGold = 0;
    for (let x = Math.trunc(tw * bxStart); x < Math.trunc(tw * (bxStart + 0.12)); x += 4) {
      for (let y = Math.trunc(th * 0.82); y < Math.trunc(th * 0.89); y += 3) {
        const [r, g, b] = thumb.getpixel(x, y);
        bPts++;
        if (r > 135 && g > 95 && r - b > 35) bGold++;
      }
    }
    if (bPts > 0 && bGold / bPts >= 0.50) {
      vipBtnHit = true;
      break;
    }
  }
  let vipGridPts = 0;
  let vipGridWarm = 0;
  for (let x = Math.trunc(tw * 0.45); x < Math.trunc(tw * 0.88); x += 8) {
    for (let y = Math.trunc(th * 0.32); y < Math.trunc(th * 0.86); y += 8) {
      const [r, g, b] = thumb.getpixel(x, y);
      vipGridPts++;
      if (r > 140 && g > 105 && r - b > 28) vipGridWarm++;
    }
  }
  let vipSbPts = 0;
  let vipSbDark = 0;
  for (let x = Math.trunc(tw * 0.03); x < Math.trunc(tw * 0.15); x += 6) {
    for (let y = Math.trunc(th * 0.45); y < Math.trunc(th * 0.80); y += 8) {
      const [r, , b] = thumb.getpixel(x, y);
      vipSbPts++;
      if (b > r + 15 && r < 105 && b < 170) vipSbDark++;
    }
  }
  const vipGridRatio = vipGridPts > 0 ? vipGridWarm / vipGridPts : 0.0;
  const vipSbRatio = vipSbPts > 0 ? vipSbDark / vipSbPts : 0.0;
  if ((vipBtnHit && vipGridRatio >= 0.42 && vipSbRatio >= 0.65) || (vipGridRatio >= 0.50 && vipSbRatio >= 0.65)) {
    return 'vip_recharge';
  }

  // 1b. Profile ("Thông tin kiện tướng")
  const ratioWh = w / Math.max(h, 1);
  const rangeArr = (a, b, s) => {
    const out = [];
    for (let v = a; v < b; v += s) out.push(v);
    return out;
  };
  const [b1Xs, gapX, b2Xs] =
    ratioWh < 1.92
      ? [rangeArr(45, 160, 8), 172, rangeArr(184, 295, 8)]
      : [rangeArr(95, 185, 8), 198, rangeArr(210, 295, 8)];
  const btnYs = rangeArr(436, 456, 4);

  function btnStats(xsR) {
    let sumB = 0;
    let hit = 0;
    let cnt = 0;
    for (const y of btnYs) {
      for (const x of xsR) {
        const [r, g, b] = thumb.getpixel(x, y);
        sumB += b;
        if (b >= 172 && g >= 105 && b - r >= 40) hit++;
        cnt++;
      }
    }
    return [sumB / Math.max(cnt, 1), hit / Math.max(cnt, 1)];
  }
  const [b1B, b1Hit] = btnStats(b1Xs);
  const [b2B, b2Hit] = btnStats(b2Xs);
  let gapBSum = 0;
  for (const y of btnYs) gapBSum += thumb.getpixel(gapX, y)[2];
  const gapB = gapBSum / Math.max(btnYs.length, 1);
  if (b1Hit >= 0.65 && b2Hit >= 0.65 && b1B - gapB >= 35 && b2B - gapB >= 35 && gapB < 155) {
    return 'profile';
  }

  // 2. Danh hiệu (Top Tỉnh)
  let goldHits = 0;
  let totalPts = 0;
  for (let x = Math.trunc(tw * 0.78); x < Math.trunc(tw * 0.92); x += 6) {
    for (let y = Math.trunc(th * 0.88); y < Math.trunc(th * 0.96); y += 4) {
      const [r, g, b] = thumb.getpixel(x, y);
      totalPts++;
      if (r > 150 && g > 110 && r - b > 42) goldHits++;
    }
  }
  if (totalPts > 0 && goldHits / totalPts > 0.55 && thumb.getpixel(Math.trunc(tw * 0.04), Math.trunc(th * 0.30))[2] > 80) {
    return 'top_tinh';
  }

  // 2b. Effect Modal
  let arrowW = 0;
  for (let x = 74; x < 118; x += 2) {
    for (let y = 12; y < 42; y += 2) {
      const [r, g, b] = thumb.getpixel(x, y);
      if (r > 200 && g > 200 && b > 200) arrowW++;
    }
  }
  let yellowX = 0;
  for (let x = 845; x < 882; x++) {
    for (let y = 40; y < 65; y++) {
      const [r, g, b] = thumb.getpixel(x, y);
      if (r > 180 && g > 140 && r - b > 70) yellowX++;
    }
  }
  let dimLSum = 0;
  for (let x = 20; x < 95; x += 10) {
    for (let y = 120; y < 380; y += 20) {
      const [r, g, b] = thumb.getpixel(x, y);
      dimLSum += r + g + b;
    }
  }
  const dimL = dimLSum / (8 * 13 * 3);
  let dimRSum = 0;
  for (let x = 930; x < 1005; x += 10) {
    for (let y = 120; y < 380; y += 20) {
      const [r, g, b] = thumb.getpixel(x, y);
      dimRSum += r + g + b;
    }
  }
  const dimR = dimRSum / (8 * 13 * 3);
  let modalTopB = 0;
  for (let x = 200; x < 800; x += 12) {
    const [r, , b] = thumb.getpixel(x, 42);
    if (b > r + 15 && b > 70) modalTopB++;
  }
  if (yellowX >= 45 && dimL < 72 && dimR < 72 && modalTopB >= 22 && arrowW < 18) {
    return 'effect_modal';
  }

  // 2c. WaVe Accessory Modal
  let yellowXSoft = 0;
  for (let x = 840; x < 886; x++) {
    for (let y = 36; y < 68; y++) {
      const [r, g, b] = thumb.getpixel(x, y);
      if (r > 165 && g > 125 && r - b > 45) yellowXSoft++;
    }
  }
  if (yellowXSoft >= 20 && dimL < 72 && dimR < 72 && arrowW < 18) {
    if (await isWaveAccessoryModal(im, ocrPool)) return 'wave_accessory';
  }

  // 3. Bag / Inventory Screen
  const bagGapSets = [[[0.325, 0.406, 0.487, 0.568], 0.665, 0.285]];
  if (ratioWh < 1.95) {
    bagGapSets.push([[0.287, 0.386, 0.485, 0.584], 0.705, 0.240]);
  }
  for (const [gapXs, rdivXp, col0Xp] of bagGapSets) {
    let bagGapOk = 0;
    for (const xp of gapXs) {
      const gx = Math.trunc(tw * xp);
      let gdiffSum = 0;
      for (let y = Math.trunc(th * 0.20); y < Math.trunc(th * 0.78); y += 6) {
        const p1 = thumb.getpixel(gx, y);
        const p2 = thumb.getpixel(gx, y + 4);
        gdiffSum += Math.abs(p1[0] - p2[0]) + Math.abs(p1[1] - p2[1]) + Math.abs(p1[2] - p2[2]);
      }
      if (gdiffSum / 48.0 < 10.5) bagGapOk++;
    }
    let rightDivSum = 0;
    const rdivX = Math.trunc(tw * rdivXp);
    for (let y = Math.trunc(th * 0.20); y < Math.trunc(th * 0.80); y += 8) {
      rightDivSum += Math.abs(thumb.getpixel(rdivX, y)[2] - thumb.getpixel(rdivX, y + 6)[2]);
    }
    const rightDivSmooth = rightDivSum / 36.0;

    const col0X = Math.trunc(tw * col0Xp);
    const refP = thumb.getpixel(col0X, Math.trunc(th * 0.22));
    let col0Sum = 0;
    for (let y = Math.trunc(th * 0.16); y < Math.trunc(th * 0.28); y += 4) {
      const p = thumb.getpixel(col0X, y);
      col0Sum += Math.abs(p[0] - refP[0]) + Math.abs(p[1] - refP[1]) + Math.abs(p[2] - refP[2]);
    }
    const col0Var = col0Sum / 14.0;
    if (bagGapOk >= 3 && rightDivSmooth < 11.5 && col0Var > 6.5) {
      if (rdivXp > 0.68) {
        let sbBlue = 0;
        const sbX = Math.trunc(tw * 0.06);
        for (let y = Math.trunc(th * 0.22); y < Math.trunc(th * 0.82); y += 14) {
          const [r, , b] = thumb.getpixel(sbX, y);
          if (b > r + 15 && r < 95) sbBlue++;
        }
        if (sbBlue < 14) continue;
      }
      return 'bag_items';
    }
  }

  // 3c. Effect Customize ("< Tùy chỉnh")
  let pillRSum = 0;
  let pillBSum = 0;
  let pillCnt = 0;
  for (let x = 472; x < 552; x += 8) {
    for (let y = 436; y < 456; y += 4) {
      const [r, , b] = thumb.getpixel(x, y);
      pillRSum += r;
      pillBSum += b;
      pillCnt++;
    }
  }
  const pillR = pillRSum / Math.max(pillCnt, 1);
  const pillB = pillBSum / Math.max(pillCnt, 1);
  if (pillR >= 50 && pillR <= 80 && pillB >= 92 && pillB <= 126 && pillB - pillR >= 28 && pillB - pillR <= 56 && arrowW >= 32) {
    const probeOcr = async (box) => {
      let c = im.crop(box).convert('RGB');
      if (h < 900) c = c.resize([c.width * 2, c.height * 2], Resampling.BICUBIC);
      return normEffectText(await runWindowsOcrOnPil(c, ocrPool));
    };
    const probeNut = await probeOcr([Math.trunc(w * 0.08), Math.trunc(h * 0.70), Math.trunc(w * 0.28), Math.trunc(h * 0.90)]);
    const probeHa = await probeOcr([Math.trunc(w * 0.76), Math.trunc(h * 0.22), Math.trunc(w * 0.97), Math.trunc(h * 0.44)]);
    const probeHdr = await probeOcr([Math.trunc(w * 0.08), Math.trunc(h * 0.01), Math.trunc(w * 0.30), Math.trunc(h * 0.12)]);
    const probePill = await probeOcr([Math.trunc(w * 0.43), Math.trunc(h * 0.90), Math.trunc(w * 0.57), Math.trunc(h * 0.99)]);
    const badHdr = ['thong tin', 'kien tuong', 'kien tur', 'danh hieu', 'tui do', 'quan huy'].some((b) => probeHdr.includes(b));
    if (!badHdr) {
      const joinedProbe = `${probeNut} ${probeHa} ${probeHdr} ${probePill}`;
      if (
        [
          'nut', 'hieu', 'hisu', 'hiew', 'hiet', 'th bao', 'thbao', 'th b', 'thong bao',
          'tuy chinh', 'tuychinh', 'doi tr', 'tr phuc', 'trph', 'phvc', 'phu kien', 'dieu nhay',
        ].some((tok) => joinedProbe.includes(tok))
      ) {
        return 'effect_customize';
      }
    }
  }

  // 3d. Ranked Lobby Screen ("Đấu hạng")
  const rkBtnX1 = ratioWh < 1.92 ? 0.75 : 0.725;
  const rkBtnX2 = ratioWh < 1.92 ? 0.93 : 0.885;
  let rkPts = 0;
  let rkGold = 0;
  for (let x = Math.trunc(tw * rkBtnX1); x < Math.trunc(tw * rkBtnX2); x += 4) {
    for (let y = Math.trunc(th * 0.825); y < Math.trunc(th * 0.895); y += 3) {
      const [r, g, b] = thumb.getpixel(x, y);
      rkPts++;
      if (r > 170 && g > 140 && r - b > 50) rkGold++;
    }
  }
  let rkArrow = 0;
  for (let x = 24; x < 120; x += 2) {
    for (let y = 12; y < 44; y += 2) {
      const [r, g, b] = thumb.getpixel(x, y);
      if (r > 205 && g > 205 && b > 205) rkArrow++;
    }
  }
  if (rkPts > 0 && rkGold / rkPts >= 0.58 && rkArrow >= 14) {
    const rkProbeOcr = async (box) => {
      let c = im.crop(box).convert('RGB');
      if (c.height < 85) c = c.resize([c.width * 2, c.height * 2], Resampling.BICUBIC);
      return normEffectText(await runWindowsOcrOnPil(c, ocrPool));
    };
    const bTxt = await rkProbeOcr([
      Math.trunc(w * (rkBtnX1 - 0.02)),
      Math.trunc(h * 0.805),
      Math.trunc(w * Math.min(0.99, rkBtnX2 + 0.02)),
      Math.trunc(h * 0.915),
    ]);
    const rTxt = await rkProbeOcr([
      Math.trunc(w * (rkBtnX1 - 0.02)),
      Math.trunc(h * 0.500),
      Math.trunc(w * Math.min(0.99, rkBtnX2 + 0.03)),
      Math.trunc(h * 0.680),
    ]);
    const joinedRk = `${bTxt} ${rTxt}`;
    if (
      [
        'dau han', 'dauhang', 'cao thu', 'cao thi', 'chien tuong', 'chien than',
        'thach dau', 'tinh anh', 'kim cuong', 'bach kim',
      ].some((k) => joinedRk.includes(k)) ||
      /\bx\s*\d{1,4}\b/.test(joinedRk)
    ) {
      return 'rank_stars';
    }
  }

  // 4. Hero Detail Screen
  let dungBlue = 0;
  for (let x = 478; x < 546; x += 4) {
    for (let y = 430; y < 450; y += 4) {
      const [r, , b] = thumb.getpixel(x, y);
      if (b > 140 && b - r > 35) dungBlue++;
    }
  }
  let profBtns = 0;
  for (let x = 95; x < 295; x += 8) {
    const [r, , b] = thumb.getpixel(x, 446);
    if (b > 135 && b - r > 35) profBtns++;
  }
  const goldCardEdges = [];
  const yMid = Math.trunc(th * 0.50);
  for (let x = Math.trunc(tw * 0.06); x < Math.trunc(tw * 0.21); x++) {
    const [r, g, b] = thumb.getpixel(x, yMid);
    if (r > 200 && g > 160 && r - b > 55) goldCardEdges.push(x);
  }
  const hasGoldSkinFrame =
    goldCardEdges.length >= 2 &&
    goldCardEdges[goldCardEdges.length - 1] - goldCardEdges[0] >= Math.trunc(tw * 0.08) &&
    goldCardEdges[goldCardEdges.length - 1] - goldCardEdges[0] <= Math.trunc(tw * 0.14);
  if ((dungBlue >= 32 || hasGoldSkinFrame) && profBtns <= 6) {
    return 'hero_skin';
  }

  // 5. Shop Grid vs Ua Thich
  function verticalSmoothScore(xPcts) {
    let score = 0;
    for (const xp of xPcts) {
      const x = Math.trunc(tw * xp);
      let diffSum = 0;
      let cnt = 0;
      for (let y = Math.trunc(th * 0.32); y < Math.trunc(th * 0.82); y += 6) {
        const p1 = thumb.getpixel(x, y);
        const p2 = thumb.getpixel(x, y + 4);
        diffSum += Math.abs(p1[0] - p2[0]) + Math.abs(p1[1] - p2[1]) + Math.abs(p1[2] - p2[2]);
        cnt++;
      }
      score += diffSum / cnt;
    }
    return score / xPcts.length;
  }

  const shopGapDiff = verticalSmoothScore(SHOP_GAPS_X);
  const utGapDiff = verticalSmoothScore(UT_GAPS_X);
  let leftSidebarDark = 0;
  const xSb = Math.trunc(tw * 0.04);
  for (let y = Math.trunc(th * 0.25); y < Math.trunc(th * 0.85); y += 12) {
    const [r, , b] = thumb.getpixel(xSb, y);
    if (r < 85 && b < 165) leftSidebarDark++;
  }

  if (shopGapDiff < 8.5 && shopGapDiff < utGapDiff * 0.65 && leftSidebarDark >= 15) return 'shop_grid';
  if (utGapDiff < 10.0 && utGapDiff < shopGapDiff * 0.75 && leftSidebarDark >= 15) return 'ua_thich';

  // 6. Profile fallback
  const profPanelOk = [Math.trunc(th * 0.32), Math.trunc(th * 0.36), Math.trunc(th * 0.83)].every((y) => {
    const [r, , b] = thumb.getpixel(Math.trunc(tw * 0.26), y);
    return r >= 30 && r <= 85 && b >= 72 && b <= 155;
  });
  if (profPanelOk && profBtns >= 12 && vipGridRatio < 0.30) return 'profile';

  if (shopGapDiff < 12.0 && leftSidebarDark >= 15) return 'shop_grid';
  if (utGapDiff < 13.0 && leftSidebarDark >= 15) return 'ua_thich';
  return 'ignored';
}
