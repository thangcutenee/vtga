import { runWindowsOcrOnPil, runWindowsOcrWords } from '../ocr/win-ocr.js';
import { Resampling, autocontrast, enhanceContrast, invert } from '../pil/index.js';
import { pyRound, sequenceMatcherRatio } from '../py/index.js';
import { getThumb1024, normViAlnum, saveCropJpg } from './constants.js';
import { ocrCurrencyBar } from './profile.js';

export const EFFECT_HERO_ALIASES = {
  alice: ['alice'],
  airi: ['airi'],
  aoi: ['aoi'],
  aya: ['aya'],
  bijan: ['bijan'],
  billow: ['billow'],
  biron: ['biron'],
  'bolt baron': ['bolt baron', 'boltbaron', 'baron'],
  butterfly: ['butterfly', 'but'],
  capheny: ['capheny', 'cap'],
  cresht: ['cresht'],
  'dieu thuyen': ['dieu thuyen', 'dieuthuyen', 'diaochan', 'diao chan', 'dt'],
  dolia: ['dolia'],
  elandorr: ['elandorr', 'eland orr', 'eland or', 'elandor', 'elan'],
  enzo: ['enzo'],
  florentino: ['florentino', 'flo'],
  gildur: ['gildur'],
  hayate: ['hayate', 'hyt'],
  iggy: ['iggy'],
  ilumia: ['ilumia', 'ilu'],
  krixi: ['krixi'],
  lauriel: ['lauriel'],
  liliana: ['liliana', 'lili'],
  marja: ['marja', 'maria'],
  murad: ['murad', 'mu'],
  nakroth: ['nakroth', 'nak'],
  natalya: ['natalya'],
  paine: ['paine'],
  qi: ['qi'],
  raz: ['raz'],
  rouie: ['rouie'],
  telannas: ['telannas', 'tel annas', 'tel anas', 'telanas', 'tel'],
  tulen: ['tulen'],
  valhein: ['valhein', 'val'],
  veera: ['veera'],
  veres: ['veres'],
  violet: ['violet', 'vio'],
  yena: ['yena'],
  yorn: ['yorn'],
  yue: ['yue'],
  zephys: ['zephys'],
};

const EFFECT_REPL = [
  ['đ', 'd'], ['Đ', 'd'],
  ['å', 'a'], ['ä', 'a'], ['á', 'a'], ['à', 'a'], ['ả', 'a'], ['ã', 'a'], ['ạ', 'a'],
  ['ö', 'o'], ['ó', 'o'], ['ò', 'o'], ['ỏ', 'o'], ['õ', 'o'], ['ọ', 'o'], ['ô', 'o'], ['ơ', 'o'],
  ['ü', 'u'], ['ú', 'u'], ['ù', 'u'], ['ủ', 'u'], ['ũ', 'u'], ['ụ', 'u'], ['ư', 'u'],
  ['é', 'e'], ['è', 'e'], ['ẻ', 'e'], ['ẽ', 'e'], ['ẹ', 'e'], ['ê', 'e'],
  ['í', 'i'], ['ì', 'i'], ['ỉ', 'i'], ['ĩ', 'i'], ['ị', 'i'],
  ['ý', 'y'], ['ỳ', 'y'], ['ỷ', 'y'], ['ỹ', 'y'], ['ỵ', 'y'],
  ['$', 's'], ['!', 'i'], ['|', 'l'], ["'", ' '], ['’', ' '], ['-', ' '], ['—', ' '], ['_', ' '],
];

export function normEffectText(s) {
  if (!s) return '';
  let out = String(s).toLowerCase();
  for (const [a, b] of EFFECT_REPL) out = out.replaceAll(a, b);
  out = out.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  out = out.replace(/[^a-z0-9\s]/g, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function inferEffectMetadata(name, effId = '') {
  const nNorm = normEffectText(name);
  const idNorm = normEffectText(effId);
  const combined = `${nNorm} ${idNorm}`.trim();
  const nWords = nNorm ? nNorm.split(' ') : [];

  const hasNut = nNorm.includes('nut') || idNorm.includes('nuthw') || idNorm.includes('nut');
  const hasHa =
    nWords.includes('ha') ||
    nNorm.includes('thong bao') ||
    nNorm.includes('hieu ung ha') ||
    idNorm.includes('nuthwha') ||
    idNorm.includes('hwha');
  const hasNhay = combined.includes('nhay') || combined.includes('hanh dong');

  let ekind = 'nut_ha';
  if (hasNhay && !hasNut) ekind = 'nhay';
  else if (hasNut && hasHa) ekind = 'nut_ha';
  else if (hasNut) ekind = 'nut';
  else if (hasHa) ekind = 'ha';

  let hero = '';
  const mPar = /\(([^)]+)\)/.exec(name || '');
  const parNorm = mPar ? normEffectText(mPar[1]) : '';
  const parWords = parNorm ? parNorm.split(' ') : [];
  for (const [canon, aliases] of Object.entries(EFFECT_HERO_ALIASES)) {
    if (parNorm && aliases.some((al) => parNorm === al || parWords.includes(al))) {
      hero = canon;
      break;
    }
  }
  if (!hero) {
    const toks = new Set(nWords);
    for (const [canon, aliases] of Object.entries(EFFECT_HERO_ALIASES)) {
      for (const al of aliases) {
        if (al.length >= 3 && (toks.has(al) || (al.includes(' ') && nNorm.includes(al)))) {
          hero = canon;
          break;
        }
      }
      if (hero) break;
    }
  }

  let rem = nNorm;
  for (const pref of [
    'hieu ung thong bao', 'thong bao ha', 'nut hieu ung ha', 'nut hieu ung',
    'nut bam', 'hieu ung ha', 'hieu ung', 'dieu nhay', 'nut',
  ]) {
    rem = rem.replace(new RegExp(`\\b${escapeRegExp(pref)}\\b`, 'g'), ' ');
  }
  if (hero) {
    for (const al of EFFECT_HERO_ALIASES[hero] || [hero]) {
      if (al.length >= 3) rem = rem.replace(new RegExp(`\\b${escapeRegExp(al)}\\b`, 'g'), ' ');
    }
  }
  rem = rem.replace(/\s+/g, ' ').trim();
  const kws = rem.length >= 3 ? [rem] : [];
  return { hero, effect_kind: ekind, skin_keywords: kws };
}

export function fuzzyPhraseScore(phrase, text) {
  const p = normEffectText(phrase);
  const t = normEffectText(text);
  if (!p || !t) return 0.0;
  if (t.includes(p)) return 1.0;
  const pCompact = p.replace(/ /g, '');
  const tCompact = t.replace(/ /g, '');
  if (pCompact.length >= 4 && tCompact.includes(pCompact)) return 0.96;

  const pToks = p.split(' ').filter((w) => w.length >= 2);
  const tToks = t.split(' ').filter((w) => w.length >= 2);
  if (pToks.length === 0 || tToks.length === 0) {
    return sequenceMatcherRatio(pCompact, tCompact);
  }

  let sumTok = 0.0;
  for (const pw of pToks) {
    let bestW = 0.0;
    for (const tw of tToks) {
      if (pw === tw) {
        bestW = 1.0;
        break;
      }
      if (pw.length >= 3 && (tw.includes(pw) || (tw.length >= 3 && pw.includes(tw)))) {
        bestW = Math.max(bestW, 0.88);
      } else {
        const r = sequenceMatcherRatio(pw, tw);
        if (r > bestW) bestW = r;
      }
    }
    sumTok += bestW;
  }
  const avgTok = sumTok / pToks.length;

  let winBest = 0.0;
  const plen = pCompact.length;
  if (plen >= 4 && tCompact.length >= plen - 2) {
    const step = Math.max(1, Math.floor(plen / 6));
    const end = Math.max(1, tCompact.length - plen + 3);
    for (let st = 0; st < end; st += step) {
      const seg = tCompact.slice(st, st + plen + 2);
      const r = sequenceMatcherRatio(pCompact, seg);
      if (r > winBest) winBest = r;
    }
  }
  return Math.max(avgTok, winBest);
}

export function detectHeroFromText(text) {
  const t = normEffectText(text);
  if (!t) return ['', 0.0];
  const tToks = t.split(' ');
  let bestH = '';
  let bestS = 0.0;
  for (const [canon, aliases] of Object.entries(EFFECT_HERO_ALIASES)) {
    for (const al of aliases) {
      let sc = 0.0;
      if (al.length <= 2) {
        if (tToks.includes(al)) sc = tToks[0] === al ? 0.96 : 0.85;
      } else if (` ${t} `.includes(` ${al} `)) {
        sc = 1.0;
      } else {
        const alN = al.split(' ').length;
        for (let i = 0; i < Math.max(1, tToks.length - alN + 1); i++) {
          const cand = tToks.slice(i, i + alN).join(' ');
          const r = sequenceMatcherRatio(al, cand);
          if (r > sc) sc = r;
        }
      }
      if (sc > bestS) {
        bestH = canon;
        bestS = sc;
      }
    }
  }
  return bestS >= 0.72 ? [bestH, bestS] : ['', 0.0];
}

export function matchEffectInCatalog(subjectText, detectedKind, catalogEffects) {
  const normSub = normEffectText(subjectText);
  const [detHero, detHeroSc] = detectHeroFromText(normSub);

  let skinQueryOnly = normSub;
  if (detHero) {
    for (const al of EFFECT_HERO_ALIASES[detHero] || [detHero]) {
      if (al.length >= 3) {
        skinQueryOnly = skinQueryOnly.replace(new RegExp(`\\b${escapeRegExp(al)}\\b`, 'g'), ' ');
      }
    }
    skinQueryOnly = skinQueryOnly.replace(/\s+/g, ' ').trim() || normSub;
  }

  let bestEf = null;
  let bestTotal = 0.0;
  let bestDetail = {};

  for (const ef of catalogEffects || []) {
    const meta = inferEffectMetadata(ef.name || '', ef.id || '');
    const efHero = normEffectText(ef.hero || meta.hero);
    const efKind = String(ef.effect_kind || meta.effect_kind || 'nut_ha').toLowerCase();
    const efKws = ef.skin_keywords && ef.skin_keywords.length > 0 ? ef.skin_keywords : meta.skin_keywords || [];

    const heroSc = detHero && efHero && detHero === efHero ? detHeroSc : 0.0;

    let skinSc = 0.0;
    let matchedKw = '';
    for (const kw of efKws) {
      const sc = fuzzyPhraseScore(kw, skinQueryOnly);
      if (sc > skinSc) {
        skinSc = sc;
        matchedKw = kw;
      }
    }

    if (heroSc >= 0.72) {
      if (skinSc < 0.65) continue;
    } else {
      if (skinSc < 0.80 || matchedKw.replace(/ /g, '').length < 4) continue;
    }

    let kindBonus;
    if (efKind === detectedKind) kindBonus = 0.30;
    else if (detectedKind === 'nut' && efKind === 'nut_ha' && skinSc >= 0.70) kindBonus = 0.08;
    else if (detectedKind === 'nut_ha' && efKind === 'nut' && skinSc >= 0.75) kindBonus = 0.05;
    else if (detectedKind === 'ha' && efKind === 'nut_ha' && skinSc >= 0.75) kindBonus = 0.04;
    else continue;

    const total = skinSc + 0.25 * heroSc + kindBonus;
    if (total > bestTotal) {
      bestTotal = total;
      bestEf = ef;
      bestDetail = {
        hero_sc: pyRound(heroSc, 3),
        skin_sc: pyRound(skinSc, 3),
        ef_kind: efKind,
        kw: matchedKw,
      };
    }
  }

  if (bestEf) {
    return {
      matched: true,
      effect: bestEf,
      effect_id: bestEf.id,
      hero: detHero || bestEf.hero || '',
      score: pyRound(bestTotal, 3),
      debug: bestDetail,
    };
  }
  return {
    matched: false,
    effect: null,
    effect_id: '',
    hero: detHero,
    score: 0.0,
    debug: {},
  };
}

export async function ocrCleanWhiteText(crop, tryContrast = false, ocrPool = undefined) {
  let rgb = crop.convert('RGB');
  if (rgb.height < 95) {
    rgb = rgb.resize([rgb.width * 2, rgb.height * 2], Resampling.BICUBIC);
  }
  const t1 = await runWindowsOcrOnPil(rgb, ocrPool);
  if (tryContrast && normEffectText(t1).length < 6) {
    const t2 = await runWindowsOcrOnPil(enhanceContrast(rgb, 1.55), ocrPool);
    if (normEffectText(t2).length > normEffectText(t1).length) return t2;
  }
  return t1;
}

export async function extractEffectScreen(im, matcher, screenType = 'effect_modal', readCurrency = false, ocrPool = undefined) {
  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const w = imRgb.width;
  const h = imRgb.height;
  const catalogEffects = matcher.catalog.effects || [];

  let detectedKind = 'nut_ha';
  let subjectText = '';
  let rawTitle = '';
  let unlocked = true;
  let previewIm = null;

  if (screenType === 'effect_modal') {
    const cHi = imRgb.crop([Math.trunc(w * 0.130), Math.trunc(h * 0.042), Math.trunc(w * 0.815), Math.trunc(h * 0.148)]);
    const cMid = imRgb.crop([Math.trunc(w * 0.130), Math.trunc(h * 0.062), Math.trunc(w * 0.790), Math.trunc(h * 0.162)]);
    const cSub = imRgb.crop([Math.trunc(w * 0.135), Math.trunc(h * 0.128), Math.trunc(w * 0.720), Math.trunc(h * 0.205)]);
    const cands = [
      await ocrCleanWhiteText(cHi, false, ocrPool),
      await ocrCleanWhiteText(cMid, false, ocrPool),
      await ocrCleanWhiteText(cSub, false, ocrPool),
    ];
    const titleRank = (s) => {
      const ns = normEffectText(s);
      const hasPref = ['nut', 'hieu', 'hisu', 'thong', 'dieu nhay'].some((k) => ns.includes(k)) ? 1 : 0;
      return [hasPref, ns.length];
    };
    rawTitle = cands[0];
    let bestRk = titleRank(rawTitle);
    for (let i = 1; i < cands.length; i++) {
      const rk = titleRank(cands[i]);
      if (rk[0] > bestRk[0] || (rk[0] === bestRk[0] && rk[1] > bestRk[1])) {
        bestRk = rk;
        rawTitle = cands[i];
      }
    }
    const nTitle = normEffectText(rawTitle);

    if (['hieu ung thong', 'thong bao', 'thong do', 'thong ao', 'hieu ung ha'].some((p) => nTitle.includes(p))) {
      detectedKind = 'ha';
      subjectText = nTitle
        .replace(/^.*?(?:hieu\s*ung\s*thong\s*\w+|thong\s*bao\s*ha|hieu\s*ung\s*ha|thong\s*(?:bao|do|ao|b\w*))\s*/, '')
        .trim();
    } else if (['nut bam', 'nut hieu ung', 'nut hisu', 'nut'].some((p) => nTitle.includes(p))) {
      detectedKind = 'nut';
      subjectText = nTitle
        .replace(/^.*?(nut\s*hieu\s*ung|nut\s*hisu\s*ung|nut\s*hieu\s*ong|nut\s*bam|nut\s*hieu\s*u\s*ng|nut)\s*/, '')
        .trim();
    } else if (['dieu nhay', 'hanh dong'].some((p) => nTitle.includes(p))) {
      detectedKind = 'nhay';
      subjectText = nTitle.replace(/^.*?(dieu\s*nhay|hanh\s*dong)\s*/, '').trim();
    } else {
      subjectText = nTitle;
    }

    subjectText = subjectText.replace(/^(?:hieu|hisu|hi|u\s*ng|ung|ong|ng)\s+/, '').trim();

    const stCrop = imRgb.crop([Math.trunc(w * 0.65), Math.trunc(h * 0.79), Math.trunc(w * 0.87), Math.trunc(h * 0.94)]);
    const stTxt = normEffectText(await ocrCleanWhiteText(stCrop, false, ocrPool));
    const stCompact = stTxt.replace(/ /g, '');
    const isExplicitUnlocked = ['damo', 'dakhoa', 'dakhaa', 'dangdung', 'sudung', 'trangbi', 'khoa'].some((ok) =>
      stCompact.includes(ok)
    );
    if (['mua', 'quanhuy'].some((lk) => stCompact.includes(lk)) && !isExplicitUnlocked) {
      unlocked = false;
    } else {
      const m1024 = getThumb1024(imRgb);
      let modLockW = 0;
      for (let x = 838; x < 862; x++) {
        for (let y = 82; y < 108; y++) {
          const [r, g, b] = m1024.getpixel(x, y);
          if (r > 215 && g > 215 && b > 215 && Math.max(r, g, b) - Math.min(r, g, b) < 25) modLockW++;
        }
      }
      if (modLockW >= 8) unlocked = false;
    }
    previewIm = imRgb.crop([Math.trunc(w * 0.13), Math.trunc(h * 0.06), Math.trunc(w * 0.87), Math.trunc(h * 0.93)]);
  } else {
    const hsCrop = imRgb.crop([Math.trunc(w * 0.115), Math.trunc(h * 0.105), Math.trunc(w * 0.365), Math.trunc(h * 0.235)]);
    rawTitle = await ocrCleanWhiteText(hsCrop, true, ocrPool);
    subjectText = normEffectText(rawTitle);

    const nutTxt = normEffectText(
      await ocrCleanWhiteText(imRgb.crop([Math.trunc(w * 0.11), Math.trunc(h * 0.77), Math.trunc(w * 0.23), Math.trunc(h * 0.92)]), false, ocrPool)
    );
    const nutCompact = nutTxt.replace(/ /g, '');
    let hasNut = !nutCompact.includes('chuamo') && !nutCompact.includes('chua');

    const haTxt = normEffectText(
      await ocrCleanWhiteText(imRgb.crop([Math.trunc(w * 0.78), Math.trunc(h * 0.27), Math.trunc(w * 0.97), Math.trunc(h * 0.43)]), false, ocrPool)
    );
    const haCompact = haTxt.replace(/ /g, '');
    let hasHa = !haCompact.includes('chuamo') && !haCompact.includes('chua');

    const lockThumb = getThumb1024(imRgb);
    let nutLockW = 0;
    for (let x = 171; x < 187; x++) {
      for (let y = 376; y < 396; y++) {
        const [r, g, b] = lockThumb.getpixel(x, y);
        if (r > 215 && g > 215 && b > 215 && Math.max(r, g, b) - Math.min(r, g, b) < 25) nutLockW++;
      }
    }
    let haLockW = 0;
    for (let x = 948; x < 966; x++) {
      for (let y = 144; y < 165; y++) {
        const [r, g, b] = lockThumb.getpixel(x, y);
        if (r > 215 && g > 215 && b > 215 && Math.max(r, g, b) - Math.min(r, g, b) < 25) haLockW++;
      }
    }
    if (nutLockW >= 8) hasNut = false;
    if (haLockW >= 6) hasHa = false;

    const haCard = imRgb
      .crop([Math.trunc(w * 0.81), Math.trunc(h * 0.30), Math.trunc(w * 0.95), Math.trunc(h * 0.41)])
      .resize([48, 20], Resampling.BILINEAR);
    let satSum = 0;
    for (let y = 0; y < 20; y++) {
      for (let x = 0; x < 48; x++) {
        const [r, g, b] = haCard.getpixel(x, y);
        satSum += Math.max(r, g, b) - Math.min(r, g, b);
      }
    }
    if (satSum / (48 * 20) < 14 && !['thong bao', 'kill', 'ha'].some((k) => haTxt.includes(k))) {
      hasHa = false;
    }

    if (hasNut && hasHa) detectedKind = 'nut_ha';
    else if (hasNut) detectedKind = 'nut';
    else if (hasHa) detectedKind = 'ha';
    else unlocked = false;

    previewIm = imRgb.copy();
  }

  let currency = {};
  if (readCurrency) {
    const [gTxt, qhTxt] = await ocrCurrencyBar(imRgb, 0.58, ocrPool);
    currency = { gold: gTxt, quanhuy: qhTxt, gold_text: gTxt, qh_text: qhTxt };
  }

  if (!unlocked || !subjectText) {
    return [
      {
        matched: false,
        unlocked,
        ignored_locked: !unlocked,
        screen_type: screenType,
        kind: detectedKind,
        detected_title: rawTitle.trim(),
        subject_text: subjectText,
      },
      currency,
    ];
  }

  const matchRes = matchEffectInCatalog(subjectText, detectedKind, catalogEffects);
  const kindLabelVi =
    {
      nut: 'Nút hiệu ứng',
      ha: 'Hiệu ứng hạ',
      nut_ha: 'Nút, hiệu ứng hạ',
      nhay: 'Hiệu ứng điệu nhảy',
    }[detectedKind] || 'Nút, hiệu ứng hạ';

  let previewUrl = '';
  if (!matchRes.matched && previewIm) {
    const pv = previewIm.copy();
    pv.thumbnail([520, 320], Resampling.LANCZOS);
    previewUrl = await saveCropJpg(pv, 'eff_missing', 90);
  }

  const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  let cleanLabel = rawTitle.trim() || `${kindLabelVi} (${titleCase(subjectText)})`;
  if (screenType === 'effect_customize') {
    cleanLabel = `${kindLabelVi} (${rawTitle.trim()})`;
  }

  return [
    {
      matched: matchRes.matched,
      unlocked: true,
      screen_type: screenType,
      kind: detectedKind,
      kind_label: kindLabelVi,
      detected_title: cleanLabel,
      raw_title: rawTitle.trim(),
      subject_text: subjectText,
      hero: matchRes.hero || '',
      effect_id: matchRes.effect_id || '',
      effect: matchRes.effect,
      score: matchRes.score || 0.0,
      preview_url: previewUrl,
    },
    currency,
  ];
}

export async function ocrWaveModalHeader(im, ocrPool = undefined) {
  const imRgb = im.convert('RGB');
  const iw = imRgb.width;
  const ih = imRgb.height;
  const tRoi = imRgb.crop([Math.trunc(iw * 0.125), Math.trunc(ih * 0.055), Math.trunc(iw * 0.470), Math.trunc(ih * 0.220)]);
  const tw = Math.max(80, Math.trunc(pyRound(tRoi.width * (120.0 / Math.max(tRoi.height, 1)))));
  let g = tRoi.convert('L').resize([tw, 120], Resampling.BICUBIC);
  g = autocontrast(g, 2);
  g = invert(g);
  g = enhanceContrast(g, 2.0).convert('RGB');
  const words = (await runWindowsOcrWords(g, ocrPool)).map((t) => t[2]);
  return normViAlnum(words.join(' '));
}

export function matchWaveAccessoryKey(normTxt) {
  if (!normTxt) return [null, null];
  const hasWave = normTxt.includes('wave') || normTxt.includes('trang phuc');
  if (!hasWave) return [null, null];

  const toks = normTxt.split(' ');
  const head2 = toks.length >= 2 ? `${toks[0]} ${toks[1]}` : normTxt;
  const compact = normTxt.replace(/ /g, '');

  if (
    ['hong cam', 'hbng cam', 'h0ng cam', 'yena'].some((k) => normTxt.includes(k)) ||
    compact.includes('hongcam') ||
    (normTxt.includes('wave') && toks.includes('cam')) ||
    sequenceMatcherRatio(head2, 'hong cam') >= 0.68
  ) {
    return ['wave_yena', 'PK Yena WaVe (Hồng cam)'];
  }

  if (
    ['van hai', 'van hal', 'sinestrea'].some((k) => normTxt.includes(k)) ||
    compact.includes('vanhai') ||
    (normTxt.includes('wave') && (toks.includes('hai') || toks.includes('van'))) ||
    sequenceMatcherRatio(head2, 'van hai') >= 0.68
  ) {
    return ['wave_sinestrea', 'PK Sinestrea WaVe (Vân hải)'];
  }

  if (
    ['cuc quang', 'cvc quang', 'liliana'].some((k) => normTxt.includes(k)) ||
    compact.includes('cucquang') ||
    (normTxt.includes('wave') && toks.includes('quang')) ||
    sequenceMatcherRatio(head2, 'cuc quang') >= 0.68
  ) {
    return ['wave_liliana', 'PK Liliana WaVe (Cực quang)'];
  }

  return [null, null];
}

export async function isWaveAccessoryModal(im, ocrPool = undefined) {
  const [key] = matchWaveAccessoryKey(await ocrWaveModalHeader(im, ocrPool));
  return key !== null;
}

export async function extractWaveAccessory(im, ocrPool = undefined) {
  const imRgb = im.convert('RGB');
  const normTxt = await ocrWaveModalHeader(imRgb, ocrPool);
  const [key, label] = matchWaveAccessoryKey(normTxt);
  if (!key) return null;

  const iw = imRgb.width;
  const ih = imRgb.height;
  const chkRoi = imRgb
    .crop([Math.trunc(iw * 0.640), Math.trunc(ih * 0.170), Math.trunc(iw * 0.680), Math.trunc(ih * 0.240)])
    .resize([24, 24], Resampling.BILINEAR);
  let greenHits = 0;
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      const [r, g, b] = chkRoi.getpixel(x, y);
      if (g > 135 && g - r > 25 && g - b > 15) greenHits++;
    }
  }

  const btnRoi = imRgb.crop([Math.trunc(iw * 0.650), Math.trunc(ih * 0.810), Math.trunc(iw * 0.850), Math.trunc(ih * 0.930)]);
  const btnTxt = normViAlnum(await ocrCleanWhiteText(btnRoi, false, ocrPool));
  const btnCompact = btnTxt.replace(/ /g, '');
  const lockedBtn = ['chuamo', 'mua', 'quanhuy', 'nhantu', 'khoa'].some((k) => btnCompact.includes(k));
  const unlocked = greenHits >= 6 || !lockedBtn;

  return { key, name: label, unlocked, raw_text: normTxt };
}
