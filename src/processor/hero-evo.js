import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { l1Dist } from '../np/index.js';
import { runWindowsOcrOnPil } from '../ocr/win-ocr.js';
import { Resampling, newImage, openImage } from '../pil/index.js';
import { pyRound, sequenceMatcherRatio } from '../py/index.js';
import {
  EVO_FAMILY_ALIASES,
  STD_CARD_H,
  STD_CARD_W,
  STD_SCREEN_H,
  STD_SCREEN_W,
  cropPctBox,
  evoFamilyKey,
  normViAlnum,
  saveCropJpg,
} from './constants.js';
import { SkinMatcher } from './matcher.js';
import { ocrCurrencyBar } from './profile.js';
import {
  formatSkinMatchResult,
  lookupCatalogEvo,
  normalizeShopEvoSkin,
} from './shop.js';

const EVO_STONES_DIR = path.join(DATA_DIR, 'evo_stones');
const EVO_STONE_SPECS = [
  { file: 'butterfly_cyan.png', family: 'butterfly_tanthe' },
  { file: 'butterfly_gold.png', family: 'butterfly_tanthe' },
  { file: 'ngokhong_face.png', family: 'ngokhong_nhocti' },
  { file: 'ngokhong_fire.png', family: 'ngokhong_nhocti' },
  { file: 'nakroth_hex.png', family: 'nakroth_sieuviet' },
  { file: 'valhein_hex.png', family: 'valhein_xathan' },
];
const STONE_SZ = 20;
let cachedStoneTemplates = null;

async function getEvoStoneTemplates() {
  if (cachedStoneTemplates) return cachedStoneTemplates;
  const loaded = [];
  for (const spec of EVO_STONE_SPECS) {
    const fp = path.join(EVO_STONES_DIR, spec.file);
    if (!fs.existsSync(fp)) continue;
    try {
      const im = (await openImage(fp)).convert('RGB').resize([STONE_SZ, STONE_SZ], Resampling.BILINEAR);
      const bytes = im.tobytes();
      loaded.push({ ...spec, bytes });
    } catch {
      // skip corrupt template
    }
  }
  cachedStoneTemplates = loaded;
  return loaded;
}

function rgbNcc(a, b) {
  const n = Math.min(a.length, b.length);
  if (n === 0) return -1;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i] - ma;
    const xb = b[i] - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const denom = Math.sqrt(da * db);
  return denom > 1e-6 ? num / denom : 0;
}

function isRubyIconCrop(crop) {
  // Ruby icon in top currency bar is distinctly crimson/pinkish-red (high R, much lower G & B)
  let redPts = 0;
  let colorPts = 0;
  for (let y = 0; y < crop.height; y++) {
    for (let x = 0; x < crop.width; x++) {
      const [r, g, b] = crop.getpixel(x, y);
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx > 75 && mx - mn > 30) {
        colorPts++;
        if (r > 155 && r - g > 55 && b < 135) redPts++;
      }
    }
  }
  return colorPts > 10 && redPts / colorPts >= 0.65;
}

function extractTopBarEvoStones(imStd) {
  const ew = imStd.width;
  const eh = imStd.height;
  const xStart = Math.trunc(ew * 0.56);
  const xEnd = Math.trunc(ew * 0.90);
  const yStart = Math.trunc(eh * 0.008);
  const yEnd = Math.trunc(eh * 0.078);
  const strip = imStd.crop([xStart, yStart, xEnd, yEnd]);
  const minRunW = Math.max(6, Math.trunc(pyRound((8 * ew) / 1024)));
  const minColEnergy = Math.max(3, Math.trunc(pyRound((3 * eh) / 472)));
  const minIconH = Math.max(8, Math.trunc(pyRound((11 * eh) / 472)));

  const colEnergy = new Int32Array(strip.width);
  for (let x = 0; x < strip.width; x++) {
    let e = 0;
    for (let y = 0; y < strip.height; y++) {
      const [r, g, b] = strip.getpixel(x, y);
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx > 72 && mx - mn > 26) e++;
    }
    colEnergy[x] = e;
  }

  const runs = [];
  let s = -1;
  for (let x = 0; x < strip.width; x++) {
    if (colEnergy[x] >= minColEnergy) {
      if (s === -1) s = x;
    } else if (s !== -1) {
      if (x - s >= minRunW) runs.push([s, x]);
      s = -1;
    }
  }
  if (s !== -1 && strip.width - s >= minRunW) runs.push([s, strip.width]);

  // Drop the rightmost icon (Quân Huy near x >= 0.815*ew) and filter out tiny noise/plus signs
  const qhThresh = Math.trunc(ew * 0.815) - xStart;
  const nonQhRuns = runs.filter(([rx1, rx2]) => {
    if (rx1 >= qhThresh) return false;
    const rw = rx2 - rx1;
    return rw >= minRunW && rw <= Math.trunc(ew * 0.045);
  });
  if (nonQhRuns.length === 0) return [];

  const crops = [];
  // Take up to the 2 rightmost non-QH colorful icons (primary stone + optional secondary stone)
  const candRuns = nonQhRuns.slice(-2).reverse();
  for (let i = 0; i < candRuns.length; i++) {
    const [rx1, rx2] = candRuns[i];
    let minY = strip.height;
    let maxY = -1;
    for (let y = 0; y < strip.height; y++) {
      for (let x = rx1; x < rx2; x++) {
        const [r, g, b] = strip.getpixel(x, y);
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        if (mx > 72 && mx - mn > 26) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxY - minY + 1 < minIconH) continue;
    const crop = strip.crop([
      Math.max(0, rx1 - 1),
      Math.max(0, minY - 1),
      Math.min(strip.width, rx2 + 1),
      Math.min(strip.height, maxY + 2),
    ]);
    // Skip Ruby icon (always to the left of single stone)
    if (i > 0 && isRubyIconCrop(crop)) continue;
    crops.push(crop);
  }
  return crops;
}

async function matchEvoFamilyByStones(imStd) {
  const templates = await getEvoStoneTemplates();
  if (templates.length === 0) return { family: null, dist: 999, score: -1 };
  const stoneCrops = extractTopBarEvoStones(imStd);
  if (stoneCrops.length === 0) return { family: null, dist: 999, score: -1 };

  const famScores = new Map();
  let globalBestDist = 999;
  for (let ci = 0; ci < stoneCrops.length; ci++) {
    const weight = ci === 0 ? 1.0 : 0.75; // primary stone right next to QH carries primary weight
    const patchBytes = stoneCrops[ci].resize([STONE_SZ, STONE_SZ], Resampling.BILINEAR).tobytes();
    const perFamBest = new Map();
    for (const tpl of templates) {
      const dist = l1Dist(patchBytes, tpl.bytes) / patchBytes.length;
      const ncc = rgbNcc(patchBytes, tpl.bytes);
      // Higher combined score = better match (ncc in [-1..1], dist normalized around 0..80)
      const combined = ncc - dist / 95.0;
      const prev = perFamBest.get(tpl.family);
      if (!prev || combined > prev.combined) {
        perFamBest.set(tpl.family, { combined, dist, ncc });
      }
    }
    for (const [fam, info] of perFamBest.entries()) {
      const cur = famScores.get(fam) || { total: 0, bestDist: 999, bestNcc: -1 };
      cur.total += info.combined * weight;
      if (info.dist < cur.bestDist) cur.bestDist = info.dist;
      if (info.ncc > cur.bestNcc) cur.bestNcc = info.ncc;
      famScores.set(fam, cur);
    }
  }

  let bestFam = null;
  let bestScore = -999;
  let bestNcc = -1;
  for (const [fam, st] of famScores.entries()) {
    if (st.total > bestScore) {
      bestScore = st.total;
      bestFam = fam;
      globalBestDist = st.bestDist;
      bestNcc = st.bestNcc;
    }
  }
  if (bestFam && (bestNcc >= 0.45 || globalBestDist <= 38.0)) {
    return { family: bestFam, dist: pyRound(globalBestDist, 2), score: pyRound(bestScore, 3) };
  }
  return { family: null, dist: pyRound(globalBestDist, 2), score: pyRound(bestScore, 3) };
}

function detectEvoLevelFromGoldBar(imStd) {
  const ew = imStd.width;
  const eh = imStd.height;
  const stepY = Math.max(1, Math.trunc(pyRound((2 * eh) / 472)));
  const stepX = Math.max(1, Math.trunc(pyRound((2 * ew) / 1024)));

  // Check bottom gold "Mở" unlock button
  let moGold = 0;
  let moTot = 0;
  for (let y = Math.trunc(eh * 0.875); y < Math.trunc(eh * 0.935); y += stepY) {
    for (let x = Math.trunc(ew * 0.455); x < Math.trunc(ew * 0.545); x += stepX) {
      moTot++;
      const [r, g, b] = imStd.getpixel(x, y);
      if (r > 155 && g > 120 && r - b > 45) moGold++;
    }
  }
  const hasUnlockBtn = moTot > 0 && moGold / moTot >= 0.20;

  // Scan left level bar for the bright GOLD selected circle (I..V)
  const xLo = Math.trunc(ew * 0.085);
  const xHi = Math.trunc(ew * 0.170);
  const yLo = Math.trunc(eh * 0.15);
  const yHi = Math.trunc(eh * 0.80);
  const rowCounts = [];
  for (let y = yLo; y < yHi; y += stepY) {
    let cnt = 0;
    for (let x = xLo; x < xHi; x += stepX) {
      const [r, g, b] = imStd.getpixel(x, y);
      if (r > 165 && g > 130 && r - b > 35 && g - b > 15) cnt++;
    }
    rowCounts.push([y, cnt]);
  }

  // Find contiguous vertical cluster with largest total gold mass
  const minRowGold = Math.max(4, Math.trunc(pyRound((6 * ew) / 1024)));
  let bestCluster = null;
  let curSum = 0;
  let curWeightedY = 0;
  let curGap = 0;
  const flush = () => {
    if (curSum > 0 && (!bestCluster || curSum > bestCluster.sum)) {
      bestCluster = { sum: curSum, avgYFrac: curWeightedY / curSum / eh };
    }
    curSum = 0;
    curWeightedY = 0;
    curGap = 0;
  };
  for (const [y, cnt] of rowCounts) {
    if (cnt >= minRowGold) {
      curSum += cnt;
      curWeightedY += y * cnt;
      curGap = 0;
    } else if (curSum > 0) {
      curGap++;
      if (curGap > 2) flush();
    }
  }
  flush();

  if (bestCluster && bestCluster.sum >= minRowGold * 3) {
    // Exact linear centers of selected gold circle: I=0.244, II=0.357, III=0.470, IV=0.583, V=0.696
    const goldCenters = [0.244, 0.357, 0.470, 0.583, 0.696];
    let bestLvl = 1;
    let bestDiff = 999;
    for (let i = 0; i < goldCenters.length; i++) {
      const diff = Math.abs(bestCluster.avgYFrac - goldCenters[i]);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestLvl = i + 1;
      }
    }
    // Level V gold circle with NO bottom "Mở" unlock button = Bậc MAX (6)
    if (bestLvl === 5 && !hasUnlockBtn) {
      return { level: 6, hasUnlockBtn, goldYFrac: bestCluster.avgYFrac };
    }
    return { level: bestLvl, hasUnlockBtn, goldYFrac: bestCluster.avgYFrac };
  }

  return { level: 1, hasUnlockBtn, goldYFrac: -1 };
}

const EVO_FAMILY_SHORT_LABEL = Object.freeze({
  butterfly_tanthe: 'Butterfly',
  nakroth_sieuviet: 'Nakroth',
  valhein_xathan: 'Valhein',
  ngokhong_nhocti: 'Ngộ Không',
});

const EVO_ROMAN_SHORT = Object.freeze({
  1: 'I',
  2: 'II',
  3: 'III',
  4: 'IV',
  5: 'V',
  6: 'MAX',
});

function hasUnlockedBlueWheelNodes(imStd) {
  const ew = imStd.width;
  const eh = imStd.height;
  const stepX = Math.max(1, Math.trunc(pyRound((2 * ew) / 1024)));
  const stepY = Math.max(1, Math.trunc(pyRound((2 * eh) / 472)));
  const x1 = Math.trunc(ew * 0.63);
  const x2 = Math.trunc(ew * 0.96);
  const y1 = Math.trunc(eh * 0.14);
  const y2 = Math.trunc(eh * 0.76);
  let bluePx = 0;
  let totPx = 0;
  for (let y = y1; y < y2; y += stepY) {
    for (let x = x1; x < x2; x += stepX) {
      totPx++;
      const [r, g, b] = imStd.getpixel(x, y);
      if (b >= 175 && g >= 100 && b - r >= 85 && g - r >= 35) {
        bluePx++;
      }
    }
  }
  return totPx > 0 && bluePx / totPx >= 0.0015;
}

function cropEvoWheelSquare(imStd) {
  const ew = imStd.width;
  const eh = imStd.height;
  const side = Math.min(ew, Math.trunc(eh * 0.635));
  const cx = Math.trunc(ew * 0.788);
  const cy = Math.trunc(eh * 0.445);
  let x1 = Math.max(0, cx - Math.floor(side / 2));
  let y1 = Math.max(0, cy - Math.floor(side / 2));
  if (x1 + side > ew) x1 = Math.max(0, ew - side);
  if (y1 + side > eh) y1 = Math.max(0, eh - side);
  return imStd.crop([x1, y1, x1 + side, y1 + side]);
}

export function detectDynamicHeroCardBox(im) {
  const rgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const w = rgb.width;
  const h = rgb.height;
  const stepY = Math.max(2, Math.trunc(pyRound((8 * h) / STD_SCREEN_H)));
  const stepX = Math.max(2, Math.trunc(pyRound((8 * w) / STD_SCREEN_W)));
  const yLo = Math.trunc(h * 0.36);
  const yHi = Math.trunc(h * 0.64);
  const xScanLo = Math.trunc(w * 0.04);
  const xScanHi = Math.trunc(w * 0.24);

  const ys = [];
  for (let y = yLo; y < yHi; y += stepY) ys.push(y);
  const goldCols = [];
  const threshY = Math.trunc(ys.length * 0.72);
  for (let x = xScanLo; x < xScanHi; x++) {
    let cnt = 0;
    for (let k = 0; k < ys.length; k++) {
      const [r, g, b] = rgb.getpixel(x, ys[k]);
      if (r > 195 && g > 155 && r - b > 50) cnt++;
    }
    if (cnt >= threshY) goldCols.push(x);
  }

  if (goldCols.length > 0) {
    const x1Cands = goldCols.filter((x) => x < Math.trunc(w * 0.13));
    if (x1Cands.length > 0) {
      const x1Outer = Math.min(...x1Cands);
      const padX = Math.max(1, Math.trunc(pyRound((2 * w) / STD_SCREEN_W)));
      const x1 = Math.max(...x1Cands) + padX;
      const x2Cands = goldCols.filter((x) => x - x1Outer >= Math.trunc(w * 0.090) && x - x1Outer <= Math.trunc(w * 0.128));
      if (x2Cands.length > 0) {
        const x2 = Math.min(...x2Cands) - padX;
        const inset = Math.max(4, Math.trunc(pyRound((12 * w) / STD_SCREEN_W)));
        const xsLo = x1 + inset;
        const xsHi = Math.max(x1 + inset + stepX, x2 - inset);
        const xs = [];
        for (let x = xsLo; x < xsHi; x += stepX) xs.push(x);
        const threshX = Math.trunc(xs.length * 0.70);

        const topYs = [];
        for (let y = Math.trunc(h * 0.24); y < Math.trunc(h * 0.36); y++) {
          let cnt = 0;
          for (let k = 0; k < xs.length; k++) {
            const [r, g, b] = rgb.getpixel(xs[k], y);
            if (r > 195 && g > 155 && r - b > 50) cnt++;
          }
          if (cnt >= threshX) topYs.push(y);
        }

        const btmYs = [];
        for (let y = Math.trunc(h * 0.63); y < Math.trunc(h * 0.76); y++) {
          let cnt = 0;
          for (let k = 0; k < xs.length; k++) {
            const [r, g, b] = rgb.getpixel(xs[k], y);
            if (r > 195 && g > 155 && r - b > 50) cnt++;
          }
          if (cnt >= threshX) btmYs.push(y);
        }

        if (topYs.length > 0 && btmYs.length > 0) {
          const y1 = Math.min(...topYs) + Math.max(2, Math.trunc(pyRound(h * 0.004)));
          const y2 = Math.max(...btmYs) - Math.max(2, Math.trunc(pyRound(h * 0.004)));
          return [x1, y1, x2, y2];
        }
      }
    }
  }

  return [Math.trunc(w * 0.0815), Math.trunc(h * 0.3225), Math.trunc(w * 0.1885), Math.trunc(h * 0.6830)];
}

export async function extractHeroSkin(im, matcher, readCurrency = false, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const box = detectDynamicHeroCardBox(imRgb);
  const cardRaw = imRgb.crop(box);
  let [matchedSkin, dist] = await matcher.matchCard(cardRaw);
  matchedSkin = await normalizeShopEvoSkin(matchedSkin, matcher, cardRaw);
  let sugName = '';
  if (!matchedSkin) {
    const titleRoi = cropPctBox(imRgb, [0.725, 0.220, 0.935, 0.285]);
    sugName = await runWindowsOcrOnPil(titleRoi, ocrPool);
  }
  let currency = {};
  if (readCurrency) {
    const [gTxt, qhTxt] = await ocrCurrencyBar(imRgb, 0.44, ocrPool);
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }
  return [[await formatSkinMatchResult(cardRaw, matchedSkin, dist, false, matcher, sugName)], currency];
}

export async function extractEvoScreen(im, matcher, readCurrency = false, ocrPool = undefined) {
  const imStd = im.mode === 'RGB' ? im : im.convert('RGB');
  const ew = imStd.width;
  const eh = imStd.height;

  // 1. Detect current EVO level directly from the GOLD selected circle on the left I..V bar
  //    (I..IV -> exact Bậc I..IV; V + no bottom "Mở" button -> Bậc MAX, V + "Mở" button -> Bậc V)
  const { level: unlockedLvl } = detectEvoLevelFromGoldBar(imStd);

  // 2. Primary skin identification: match EVO upgrade stone icon(s) in top currency bar
  //    Works on BOTH portrait view AND in-game gameplay preview clips!
  let familyKey = null;
  let bestD = 8.0;
  const stoneMatch = await matchEvoFamilyByStones(imStd);
  if (stoneMatch.family) {
    familyKey = stoneMatch.family;
    bestD = stoneMatch.dist;
  }

  // 3. Secondary identification: OCR subtitle & wheel labels (e.g. "Kagutsuchi", "Shipper soái", "72 phép", "Viền cao cấp")
  if (!familyKey) {
    const ocrChunks = [];
    for (const box of [
      [Math.trunc(ew * 0.62), Math.trunc(eh * 0.16), Math.trunc(ew * 0.96), Math.trunc(eh * 0.88)],
      [Math.trunc(ew * 0.15), Math.trunc(eh * 0.015), Math.trunc(ew * 0.65), Math.trunc(eh * 0.14)],
    ]) {
      const txt = await runWindowsOcrOnPil(imStd.crop(box), ocrPool);
      if (txt) ocrChunks.push(txt);
    }
    const fullOcr = ocrChunks.join(' ');
    const normOcr = normViAlnum(fullOcr);

    const extraHints = [
      ['valhein_xathan', ['kagutsuchi', 'xathan']],
      ['ngokhong_nhocti', ['shippersoai', '72phep', 'nkhhoa', 'netpo', 'nhocti']],
      ['butterfly_tanthe', ['viencaocap', 'binhminhtanthe', 'artworkmoi']],
      ['nakroth_sieuviet', ['nakrothsieuviet']],
    ];
    for (const [fam, keys] of [...EVO_FAMILY_ALIASES, ...extraHints]) {
      if (keys.some((k) => normOcr.includes(k))) {
        familyKey = fam;
        break;
      }
    }

    if (!familyKey && normOcr) {
      let bestRat = 0.0;
      for (const s of matcher.catalog.skins || []) {
        if (s.tier !== 'EVO') continue;
        const fk = evoFamilyKey(s);
        if (fk && fk.length >= 5 && normOcr.includes(fk)) {
          familyKey = fk;
          break;
        }
        const rat = fk ? sequenceMatcherRatio(fk, normOcr) : 0.0;
        if (rat > bestRat && rat >= 0.55) {
          bestRat = rat;
          familyKey = fk;
        }
      }
    }
  }

  // 4. Tertiary fallback: center portrait matching when a static portrait card is shown
  if (!familyKey) {
    const portrait = imStd
      .crop([Math.trunc(ew * 0.316), Math.trunc(eh * 0.195), Math.trunc(ew * 0.468), Math.trunc(eh * 0.742)])
      .resize([STD_CARD_W, STD_CARD_H], Resampling.LANCZOS);
    const pSig = SkinMatcher.computeArtSig(portrait);
    const sigMap = new Map(matcher.sigs.map((e) => [e.id, e.art_sig]));
    let bestEvo = null;
    bestD = 999.0;
    for (const s of matcher.catalog.skins || []) {
      if (s.tier !== 'EVO') continue;
      const sSig = sigMap.get(s.id);
      if (!sSig) continue;
      const d = l1Dist(pSig, sSig) / Math.max(pSig.length, 1);
      if (d < bestD) {
        bestD = d;
        bestEvo = s;
      }
    }
    if (bestEvo && bestD <= 33.0) {
      familyKey = evoFamilyKey(bestEvo);
    }
  }

  const chosenSkin = familyKey ? lookupCatalogEvo(matcher, familyKey, unlockedLvl) : null;

  // Auto-crop the right EVO Wheel (1:1 square) whenever level >= IV and >= 1 small circle is bright blue
  let evoWheel = null;
  if (unlockedLvl >= 4 && hasUnlockedBlueWheelNodes(imStd)) {
    const wheelCrop = cropEvoWheelSquare(imStd);
    const wheelUrl = await saveCropJpg(wheelCrop, 'evo_wheel', 94);
    const heroShort = EVO_FAMILY_SHORT_LABEL[familyKey] || '';
    const lvlShort = EVO_ROMAN_SHORT[unlockedLvl] || String(unlockedLvl);
    evoWheel = {
      image: wheelUrl,
      dedup_vec: SkinMatcher.computeDedupVec(wheelCrop),
      family: familyKey || '',
      evo_level: unlockedLvl,
      label: heroShort ? `EVO ${heroShort} ${lvlShort}` : `Vòng EVO ${lvlShort}`,
    };
  }

  let currency = {};
  if (readCurrency) {
    const [gTxt, qhTxt] = await ocrCurrencyBar(imStd, 0.44, ocrPool);
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }

  if (chosenSkin) {
    const dummyIm = newImage('RGB', [STD_CARD_W, STD_CARD_H], [20, 25, 42]);
    const resItem = await formatSkinMatchResult(dummyIm, chosenSkin, pyRound(bestD, 2), false, matcher);
    resItem.evo_level = unlockedLvl;
    resItem.evo_badge = unlockedLvl >= 6 ? 'evo_max' : `evo_${unlockedLvl}`;
    resItem.from_evo_screen = true;
    return [[resItem], evoWheel, currency];
  }
  return [[], evoWheel, currency];
}
