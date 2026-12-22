import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EXPORTS_DIR } from '../config.js';
import { getPosterDefaults } from '../db/server-settings.js';
import {
  drawEditPreviewWatermarkOnPilImage,
  drawOpsOnPilImage,
  drawTrialWatermarkOnPilImage,
  getBoldFontSpec,
  makeRoundedRectMask,
  measurePilTextBBox,
} from '../pil/draw.js';
import { Resampling, darker, newImage } from '../pil/index.js';
import { applyLightroomPresetToBuffer, normalizeLightroomPreset } from '../processor/lightroom-presets.js';
import { alignUtCardOcd, makeHorizontalUtCard } from '../processor/ut-toptinh.js';
import { pyRound } from '../py/index.js';
import {
  getCachedCompositeCard,
  getCachedFittedBadge,
  getCachedFittedCard,
  isImmutableLibraryAsset,
  normalizeAssetRelPath,
  peekCachedFittedBadge,
  peekCachedFittedCard,
} from './asset-cache.js';
import {
  BG_COLOR,
  PANEL_BG,
  fitContainRgba,
  fitCover,
  flattenToRgb,
  makeHorizontalGradientRow,
  openLocalAsset,
  renderAvatarBox,
  renderBagItemsTile,
  renderInfoBox,
  renderRankTagTile,
  renderTopTinhTile,
  renderVipTile,
} from './components.js';

const PREVIEW_PANEL_CACHE_MAX = 96;
const previewPanelCache = new Map();

function readPreviewCache(key) {
  const hit = previewPanelCache.get(key);
  if (!hit) return null;
  previewPanelCache.delete(key);
  previewPanelCache.set(key, hit);
  return hit;
}

function storePreviewCache(key, val) {
  if (!val) return val;
  if (previewPanelCache.size >= PREVIEW_PANEL_CACHE_MAX) {
    const oldest = previewPanelCache.keys().next().value;
    if (oldest !== undefined) previewPanelCache.delete(oldest);
  }
  previewPanelCache.set(key, val);
  return val;
}

function getPreviewCached(key, computeFn) {
  return readPreviewCache(key) || storePreviewCache(key, computeFn());
}

async function getPreviewCachedAsync(key, computeAsyncFn) {
  const hit = readPreviewCache(key);
  if (hit) return hit;
  return storePreviewCache(key, await computeAsyncFn());
}

function fitCoverFast(im, targetW, targetH) {
  const tw = Math.max(1, Math.trunc(targetW));
  const th = Math.max(1, Math.trunc(targetH));
  const rgbSrc = flattenToRgb(im);
  const srcW = rgbSrc.width;
  const srcH = rgbSrc.height;
  const scale = Math.max(tw / srcW, th / srcH);
  const nw = Math.max(1, Math.trunc(pyRound(srcW * scale)));
  const nh = Math.max(1, Math.trunc(pyRound(srcH * scale)));
  const resized = rgbSrc.resize([nw, nh], Resampling.BILINEAR);
  const left = Math.floor((nw - tw) / 2);
  const top = Math.floor((nh - th) / 2);
  return resized.crop([left, top, left + tw, top + th]);
}

export const DEFAULT_TOP_ZONE_ORDER = Object.freeze([
  'vip_card',
  'rank_tag',
  'top_tinh',
  'bag_items',
  'effect',
  'evo_wheel',
]);

export function normalizeTopZoneOrder(rawOrder) {
  const valid = new Set(DEFAULT_TOP_ZONE_ORDER);
  const seen = new Set();
  const out = [];
  if (Array.isArray(rawOrder)) {
    for (const z of rawOrder) {
      const key = String(z || '').trim();
      if (valid.has(key) && !seen.has(key)) {
        seen.add(key);
        out.push(key);
      }
    }
  }
  for (const z of DEFAULT_TOP_ZONE_ORDER) {
    if (!seen.has(z)) out.push(z);
  }
  return out;
}

export async function collectTopItems(
  topTinhList,
  effectsList,
  evoWheelsList = null,
  vipCard = null,
  bagItemsList = [],
  topZoneOrder = DEFAULT_TOP_ZONE_ORDER,
  rankTag = null
) {
  const byZone = {
    top_tinh: [],
    vip_card: [],
    rank_tag: [],
    bag_items: [],
    effect: [],
    evo_wheel: [],
  };
  if (rankTag && rankTag.image) {
    const rim = await openLocalAsset(rankTag.image);
    if (rim) {
      byZone.rank_tag.push({
        im: rim,
        url: rankTag.image,
        aspect: rim.width / Math.max(rim.height, 1),
        zone: 'rank_tag',
      });
    }
  }
  for (const t of topTinhList || []) {
    const im = await openLocalAsset(t.image);
    if (im) {
      byZone.top_tinh.push({
        im,
        url: t.image,
        aspect: im.width / Math.max(im.height, 1),
        zone: 'top_tinh',
        badge_type: t.badge_type || 'khu_vuc',
      });
    }
  }
  if (vipCard && vipCard.image) {
    const vim = await openLocalAsset(vipCard.image);
    if (vim) {
      byZone.vip_card.push({
        im: vim,
        url: vipCard.image,
        aspect: vim.width / Math.max(vim.height, 1),
        zone: 'vip_card',
        text: String(vipCard.text || '').trim(),
      });
    }
  }
  const validBag = (bagItemsList || [])
    .filter((it) => it && it.image && !['', '0'].includes(String(it.qty ?? '').trim()))
    .slice(0, 4);
  if (validBag.length > 0) {
    byZone.bag_items.push({
      zone: 'bag_items',
      items: validBag,
      aspect: validBag.length <= 2 ? 0.71 : 1.06,
    });
  }
  for (const e of effectsList || []) {
    const im = await openLocalAsset(e.image);
    if (im) {
      byZone.effect.push({
        im,
        url: e.image,
        aspect: im.width / Math.max(im.height, 1),
        zone: 'effect',
      });
    }
  }
  for (const w of evoWheelsList || []) {
    const im = await openLocalAsset(w.image);
    if (im) {
      byZone.evo_wheel.push({
        im,
        url: w.image,
        aspect: 1.0,
        zone: 'evo_wheel',
      });
    }
  }
  const combined = [];
  for (const z of normalizeTopZoneOrder(topZoneOrder)) {
    combined.push(...byZone[z]);
  }
  return combined;
}

function countZoneBreaks(itemsList) {
  let breaks = 0;
  for (let i = 1; i < itemsList.length; i++) {
    if (itemsList[i].zone !== itemsList[i - 1].zone) breaks++;
  }
  return breaks;
}

export function planTopPlacement(combined, evoWheelsList, innerW, cardW, cardH, blockSep, row1Cols, showProfile) {
  const inlineKeep = combined.filter((x) => ['vip_card', 'bag_items', 'evo_wheel'].includes(x.zone));
  const topBarZones = combined.filter((x) => ['rank_tag', 'top_tinh', 'effect'].includes(x.zone));
  const effGap = 6;

  const countEffGaps = (lst) => {
    let c = 0;
    for (let i = 1; i < lst.length; i++) {
      if (lst[i].zone === 'effect' && lst[i - 1].zone === 'effect') c++;
    }
    return c;
  };

  if (combined.length === 0) return [false, 0, [], []];

  const zbAll = countZoneBreaks(combined);
  const egAll = countEffGaps(combined);
  const natWidthsAll = combined.map((it) =>
    it.zone === 'evo_wheel' ? cardH : Math.max(24, Math.trunc(pyRound(cardH * it.aspect)))
  );
  const natWAll = natWidthsAll.reduce((a, b) => a + b, 0) + zbAll * blockSep + egAll * effGap;
  const inlineKAll = Math.max(1, Math.ceil((natWAll + 2 * blockSep) / Math.max(cardW, 1)));

  if (showProfile && natWAll < innerW * 0.78 && inlineKAll <= Math.max(1, row1Cols - 2)) {
    return [true, inlineKAll, combined.map((it, i) => [it, natWidthsAll[i]]), []];
  }

  const useSplitOverflow = showProfile && inlineKeep.length > 0 && topBarZones.length > 0;
  const topBarsInput = useSplitOverflow ? topBarZones : combined;
  const renderedRows = [];
  if (topBarsInput.length > 0) {
    const zbTe = countZoneBreaks(topBarsInput);
    const egTe = countEffGaps(topBarsInput);
    const totalAspect = topBarsInput.reduce((a, it) => a + it.aspect, 0);
    const idealSingleH = (innerW - zbTe * blockSep - egTe * effGap) / Math.max(totalAspect, 0.1);
    let numRows = 1;
    if (idealSingleH < cardH * 0.72 && topBarsInput.length >= 8) {
      numRows = Math.max(2, pyRound((cardH * 0.92) / Math.max(idealSingleH, 1)));
    }

    const targetAspectPerRow = totalAspect / numRows;
    const rows = [];
    let curRow = [];
    let curAsp = 0.0;
    for (let idx = 0; idx < topBarsInput.length; idx++) {
      const it = topBarsInput[idx];
      curRow.push(it);
      curAsp += it.aspect;
      const remItems = topBarsInput.length - idx - 1;
      const remRows = numRows - rows.length - 1;
      if (remRows > 0 && (curAsp >= targetAspectPerRow * 0.92 || remItems === remRows)) {
        rows.push(curRow);
        curRow = [];
        curAsp = 0.0;
      }
    }
    if (curRow.length > 0) rows.push(curRow);

    for (const rItems of rows) {
      const zb = countZoneBreaks(rItems);
      const eg = countEffGaps(rItems);
      const sumAsp = rItems.reduce((a, x) => a + x.aspect, 0);
      const availW = Math.max(80, innerW - zb * blockSep - eg * effGap);
      let rowH = Math.max(60, Math.min(cardH, Math.floor(availW / Math.max(sumAsp, 0.1))));
      let widths = rItems.map((x) => Math.max(20, Math.trunc(pyRound(rowH * x.aspect))));
      while (widths.reduce((a, b) => a + b, 0) > availW && rowH > 60) {
        rowH--;
        widths = rItems.map((x) => Math.max(20, Math.trunc(pyRound(rowH * x.aspect))));
      }
      renderedRows.push([rowH, rItems.map((it, i) => [it, widths[i]])]);
    }
  }

  if (useSplitOverflow) {
    const zbInl = countZoneBreaks(inlineKeep);
    const inlWidths = inlineKeep.map((it) =>
      it.zone === 'evo_wheel' ? cardH : Math.max(24, Math.trunc(pyRound(cardH * it.aspect)))
    );
    const inlNatW = inlWidths.reduce((a, b) => a + b, 0) + zbInl * blockSep;
    const inlCols = Math.min(
      max1(row1Cols - 2),
      max1(Math.ceil((inlNatW + 2 * blockSep) / Math.max(cardW, 1)))
    );
    return [true, inlCols, inlineKeep.map((it, i) => [it, inlWidths[i]]), renderedRows];
  }
  return [false, 0, [], renderedRows];
}

function max1(x) {
  return Math.max(1, x);
}

export function splitSkinsRule8(skins, baseN, showProfile, inlineTopCols = 0) {
  const row1SkinCap = Math.max(0, baseN + 3 - inlineTopCols);
  const fullCols = baseN + 4;
  if (!showProfile) {
    const rows = [];
    for (let i = 0; i < skins.length; i += fullCols) rows.push(skins.slice(i, i + fullCols));
    return [[], [], rows];
  }
  const r2Skins = skins.slice(0, baseN);
  const r1Skins = skins.slice(baseN, baseN + row1SkinCap);
  const rem = skins.slice(baseN + row1SkinCap);
  const fullRows = [];
  for (let i = 0; i < rem.length; i += fullCols) fullRows.push(rem.slice(i, i + fullCols));
  return [r1Skins, r2Skins, fullRows];
}

export async function renderPoster(payload) {
  const skins = payload.skins || [];
  const topTinh = payload.top_tinh || [];
  const rawVipCard = payload.vip_card || null;
  let vipCard = rawVipCard;
  if (rawVipCard && typeof rawVipCard === 'object') {
    const qhFromField = rawVipCard.qh !== undefined && rawVipCard.qh !== null ? Number(rawVipCard.qh) : NaN;
    const qhFromText = Number.parseInt(String(rawVipCard.text || '').split('/')[0].replace(/[^0-9]/g, ''), 10);
    const qhNum = Number.isFinite(qhFromField) ? qhFromField : qhFromText;
    if (Number.isFinite(qhNum) && qhNum < 10000) {
      vipCard = null;
    }
  }
  const effects = payload.effects || [];
  const evoWheels = payload.evo_wheels || [];
  const uaThich = payload.ua_thich || [];
  const items = payload.items || [];
  const profile = payload.profile || {};
  const evoBadgesMap = payload.evo_badges_by_id || {};
  const topBadgesMap = payload.top_badges_by_id || {};

  const showProfile = payload.show_profile !== undefined ? Boolean(payload.show_profile) : true;
  const topProfileBanner = Boolean(payload.top_profile_banner);
  const customAvatarActive =
    Boolean(payload.custom_avatar_active) ||
    /\/custom_avatar_[0-9a-f]+\.jpg$/i.test(String(profile.avatar_url || ''));
  const bigTopEnabled = payload.big_top_enabled !== undefined ? Boolean(payload.big_top_enabled) : true;
  const bigSssLogo = Boolean(payload.big_sss_logo);
  const sssBigIm = bigSssLogo ? await openLocalAsset('/data/items/sss_big_logo.png') : null;
  const srvDef =
    payload.top_badge_scale === undefined ||
    payload.row_gap_px === undefined ||
    payload.block_gap_px === undefined ||
    payload.tlt_gap_px === undefined ||
    payload.outer_margin_px === undefined
      ? getPosterDefaults()
      : null;
  const topBadgeScale = Math.max(
    0.30,
    Math.min(0.95, Number(payload.top_badge_scale ?? (srvDef ? srvDef.top_badge_scale / 100 : 0.60)))
  );
  const baseN = Math.max(5, Math.min(32, Number.parseInt(payload.base_n ?? 12, 10)));
  const row1Cols = baseN + 3;
  const fullCols = baseN + 4;

  const previewMode = Boolean(payload.preview_mode);
  const previewScale = previewMode
    ? Math.max(0.28, Math.min(0.65, Number(payload.preview_scale ?? 0.375)))
    : 1;
  const previewResample = previewMode ? Resampling.BILINEAR : Resampling.LANCZOS;

  const rawCardW = Math.max(150, Math.min(320, Number.parseInt(payload.card_width ?? 220, 10)));
  const cardW = previewMode ? Math.max(58, Math.trunc(pyRound(rawCardW * previewScale))) : rawCardW;
  const cardH = Math.trunc(pyRound(cardW * (539 / 382)));

  const rowBorderW = previewMode ? Math.max(2, Math.trunc(pyRound(6 * previewScale))) : 6;
  const outerW = previewMode ? Math.max(3, Math.trunc(pyRound(8 * previewScale))) : 8;
  const cornerR = previewMode ? Math.max(2, Math.trunc(pyRound(7 * previewScale))) : 7;
  const rawRowGap = Math.max(0, Math.min(100, Number.parseInt(payload.row_gap_px ?? srvDef?.row_gap_px ?? 24, 10)));
  const rawBlockGap = Math.max(0, Math.min(60, Number.parseInt(payload.block_gap_px ?? srvDef?.block_gap_px ?? 9, 10)));
  const rawTltGap = Math.max(0, Math.min(100, Number.parseInt(payload.tlt_gap_px ?? srvDef?.tlt_gap_px ?? 24, 10)));
  const rawOuterMargin = Math.max(0, Math.min(60, Number.parseInt(payload.outer_margin_px ?? srvDef?.outer_margin_px ?? 12, 10)));
  const rowGapPx = previewMode ? Math.trunc(pyRound(rawRowGap * previewScale)) : rawRowGap;
  const blockGapPx = previewMode ? Math.trunc(pyRound(rawBlockGap * previewScale)) : rawBlockGap;
  const tltGapPx = previewMode ? Math.trunc(pyRound(rawTltGap * previewScale)) : rawTltGap;
  const outerMarginPx = previewMode ? Math.trunc(pyRound(rawOuterMargin * previewScale)) : rawOuterMargin;

  const blockSep = blockGapPx + 2 * rowBorderW;
  const rowSep = rowGapPx + 2 * rowBorderW;
  const tltSep = tltGapPx + 2 * rowBorderW;
  const pad = outerW + outerMarginPx + rowBorderW;
  const innerW = fullCols * cardW;

  const rankTag = payload.rank_tag && payload.rank_tag.image ? payload.rank_tag : null;
  const combinedTop = await collectTopItems(
    topTinh,
    effects,
    evoWheels,
    vipCard,
    items,
    payload.top_zone_order,
    rankTag
  );
  const [isInlineTop, inlineTopCols, inlineTopItems, topBars] = planTopPlacement(
    combinedTop,
    evoWheels,
    innerW,
    cardW,
    cardH,
    blockSep,
    row1Cols,
    showProfile
  );

  let r1Skins;
  let r2Skins;
  let fullSkinRows;
  if (payload.pre_sliced_rows) {
    r1Skins = payload.r1_skins || [];
    r2Skins = payload.r2_skins || [];
    fullSkinRows = payload.full_skin_rows || [];
  } else {
    [r1Skins, r2Skins, fullSkinRows] = splitSkinsRule8(
      skins,
      baseN,
      showProfile,
      isInlineTop ? inlineTopCols : 0
    );
  }

  let bannerIm = null;
  let bannerH = 0;
  if (topProfileBanner && profile.full_screen_url) {
    const rawBanner = await openLocalAsset(profile.full_screen_url);
    if (rawBanner) {
      bannerIm = flattenToRgb(rawBanner);
      bannerH = Math.max(120, Math.trunc(pyRound(innerW * (bannerIm.height / Math.max(bannerIm.width, 1)))));
    }
  }

  let yGridOnly = pad;
  for (const [th] of topBars) yGridOnly += th + rowSep;

  let hasRow2 = false;
  if (showProfile) {
    yGridOnly += cardH + rowSep;
    if (
      r2Skins.length > 0 ||
      profile.rank_url ||
      profile.rank_full_url ||
      profile.heroes_count ||
      items.length > 0
    ) {
      hasRow2 = true;
      yGridOnly += cardH + rowSep;
    }
  }
  for (let i = 0; i < fullSkinRows.length; i++) yGridOnly += cardH + rowSep;

  const gridNonUtTotal = Math.max(cardH + 2 * pad, yGridOnly - rowSep + pad);
  const bannerExtraH = bannerIm ? bannerH + rowSep : 0;
  const nonUtTotal = gridNonUtTotal + bannerExtraH;

  const tltHorizontal = Boolean(payload.tlt_horizontal);
  const utOpened = [];
  const utMeta = [];
  for (const u of uaThich) {
    const uim = await openLocalAsset(u.image);
    if (uim) {
      const aligned = previewMode
        ? getPreviewCached(`ut_align|${u.image}|${uim.width}x${uim.height}`, () =>
            alignUtCardOcd(flattenToRgb(uim))
          )
        : alignUtCardOcd(flattenToRgb(uim));
      const utCard = tltHorizontal
        ? previewMode
          ? getPreviewCached(`ut_horiz|${u.image}|${aligned.width}x${aligned.height}`, () =>
              makeHorizontalUtCard(aligned, { resample: Resampling.BILINEAR })
            )
          : makeHorizontalUtCard(aligned, { resample: Resampling.BICUBIC })
        : aligned;
      utOpened.push(utCard);
      utMeta.push(u);
    }
  }

  let utH = 0;
  let utFillFullRow = false;
  let totalH;
  if (utOpened.length > 0) {
    const sumUtAsp = utOpened.reduce((a, im) => a + im.width / Math.max(im.height, 1), 0);
    if (tltHorizontal) {
      const maxHorizH = Math.trunc(pyRound(cardH * 1.35));
      const fitH = Math.max(80, Math.trunc(pyRound(innerW / Math.max(sumUtAsp, 0.1))));
      if (fitH <= maxHorizH) {
        utH = fitH;
        utFillFullRow = true;
      } else {
        utH = maxHorizH;
        utFillFullRow = false;
      }
    } else if (utOpened.length >= 3) {
      utH = Math.max(80, Math.trunc(pyRound(innerW / Math.max(sumUtAsp, 0.1))));
      utFillFullRow = true;
    } else {
      utH = Math.trunc(pyRound(cardH * 1.35));
      utFillFullRow = false;
    }
    totalH = nonUtTotal + tltSep + utH;
  } else {
    totalH = nonUtTotal;
  }

  const totalW = innerW + pad * 2;
  if (
    totalW <= 0 ||
    totalH <= 0 ||
    totalW > 14000 ||
    totalH > 32000 ||
    totalW * totalH > 180_000_000
  ) {
    const err = new Error(`Kích thước poster (${totalW}x${totalH}) vượt quá giới hạn an toàn.`);
    err.status = 400;
    throw err;
  }
  let canvas = newImage('RGB', [totalW, totalH], BG_COLOR);
  const contentMask = newImage('L', [totalW, totalH], 0);
  const gradMask = newImage('L', [totalW, totalH], 0);
  const gradMaskOps = [];
  const skinBoxes = [];
  const tltBoxes = [];

  function fillMaskRect(maskImg, x0, y0, w, h, val) {
    const xStart = Math.max(0, x0);
    const yStart = Math.max(0, y0);
    const xEnd = Math.min(maskImg.width, x0 + w);
    const yEnd = Math.min(maskImg.height, y0 + h);
    for (let y = yStart; y < yEnd; y++) {
      maskImg.data.fill(val, y * maskImg.width + xStart, y * maskImg.width + xEnd);
    }
  }

  function pasteTile(tileIm, pos, customMask = null) {
    const [x0, y0] = pos;
    canvas.paste(tileIm, [x0, y0]);
    if (customMask) {
      contentMask.paste(customMask, [x0, y0]);
    } else {
      fillMaskRect(contentMask, x0, y0, tileIm.width, tileIm.height, 255);
    }
  }

  function markRowFrame(x1, y1, x2, y2) {
    const off = rowBorderW;
    gradMaskOps.push({
      type: 'roundedRect',
      x1: x1 - off,
      y1: y1 - off,
      x2: x2 + off - 1,
      y2: y2 + off - 1,
      radius: cornerR,
      outline: 255,
      width: rowBorderW,
    });
  }

  async function renderSkinCard(skinObj, wPx, hPx) {
    const evoBadgeUrl = skinObj.evo_badge_url || evoBadgesMap[skinObj.evo_badge || ''] || '';
    const waveAccUrl = skinObj.wave_acc_image || '';
    const wantBigSss = Boolean(
      bigSssLogo &&
        sssBigIm &&
        (skinObj.is_sss_big || String(skinObj.tier || '').trim().toUpperCase().startsWith('SSS'))
    );

    async function buildCardUncached() {
      let baseCard = peekCachedFittedCard(skinObj.image, wPx, hPx);
      if (!baseCard) {
        const im = await openLocalAsset(skinObj.image);
        baseCard = im
          ? getCachedFittedCard(skinObj.image, wPx, hPx, () =>
              previewMode ? fitCoverFast(im, wPx, hPx) : fitCover(im, wPx, hPx)
            )
          : newImage('RGB', [wPx, hPx], PANEL_BG);
      }

      // Clone via convert('RGBA') before any overlay so cached baseCard is NEVER mutated in place
      let rgbaCard = null;
      const ensureRgba = () => {
        if (!rgbaCard) rgbaCard = baseCard.convert('RGBA');
        return rgbaCard;
      };

      if (evoBadgeUrl) {
        const diam = Math.trunc(pyRound(wPx * 0.56));
        let ebFit = peekCachedFittedBadge(evoBadgeUrl, 'contain', diam, diam);
        if (!ebFit) {
          const eb = await openLocalAsset(evoBadgeUrl);
          if (eb) {
            ebFit = getCachedFittedBadge(evoBadgeUrl, 'contain', diam, diam, () =>
              fitContainRgba(eb, diam, diam)
            );
          }
        }
        if (ebFit) {
          const dst = ensureRgba();
          const ex = Math.floor((wPx - ebFit.width) / 2);
          const ey = Math.trunc(pyRound(hPx * 0.635)) - Math.floor(ebFit.height / 2);
          dst.paste(ebFit, [ex, ey], ebFit);
        }
      }

      if (waveAccUrl) {
        const maxAw = Math.trunc(pyRound(wPx * 0.38));
        const maxAh = Math.trunc(pyRound(hPx * 0.33));
        let waFit = peekCachedFittedBadge(waveAccUrl, 'wave_acc', maxAw, maxAh);
        if (!waFit) {
          const waIm = await openLocalAsset(waveAccUrl);
          if (waIm) {
            waFit = getCachedFittedBadge(waveAccUrl, 'wave_acc', maxAw, maxAh, () => {
              const fitted = fitContainRgba(waIm.convert('RGBA'), maxAw, maxAh);
              const rad = Math.max(3, Math.min(8, Math.floor(Math.min(fitted.width, fitted.height) / 10)));
              const rmask = makeRoundedRectMask(fitted.width, fitted.height, rad);
              fitted.putalpha(darker(fitted.split()[3], rmask));
              return fitted;
            });
          }
        }
        if (waFit) {
          const dst = ensureRgba();
          const rad = Math.max(3, Math.min(8, Math.floor(Math.min(waFit.width, waFit.height) / 10)));
          const wx = Math.floor((wPx - waFit.width) / 2);
          let wy = Math.trunc(pyRound(hPx * 0.655)) - Math.floor(waFit.height / 2);
          wy = Math.max(6, Math.min(wy, Math.trunc(pyRound(hPx * 0.835)) - waFit.height));
          const bwPad = Math.max(1, Math.floor(wPx / 120));
          drawOpsOnPilImage(dst, [
            {
              type: 'roundedRect',
              x1: wx - bwPad,
              y1: wy - bwPad,
              x2: wx + waFit.width + bwPad - 1,
              y2: wy + waFit.height + bwPad - 1,
              radius: rad + bwPad,
              fill: [245, 236, 198, 235],
            },
          ]);
          dst.paste(waFit, [wx, wy], waFit);
        }
      }

      if (wantBigSss) {
        const tw = Math.max(16, Math.trunc(pyRound(wPx * 0.75)));
        const th = Math.max(10, Math.trunc(pyRound(tw * (sssBigIm.height / Math.max(sssBigIm.width, 1)))));
        let lgFit = peekCachedFittedBadge('/data/items/sss_big_logo.png', 'rgba', tw, th);
        if (!lgFit) {
          lgFit = getCachedFittedBadge('/data/items/sss_big_logo.png', 'rgba', tw, th, () =>
            sssBigIm.convert('RGBA').resize([tw, th], Resampling.LANCZOS)
          );
        }
        if (lgFit) {
          const dst = ensureRgba();
          const lx = wPx - tw - Math.max(1, Math.trunc(pyRound(wPx * 0.008)));
          const ly = Math.max(1, Math.trunc(pyRound(hPx * 0.006)));
          dst.paste(lgFit, [lx, ly], lgFit);
        }
      }

      return rgbaCard ? rgbaCard.convert('RGB') : baseCard;
    }

    if (
      isImmutableLibraryAsset(skinObj.image) &&
      (!evoBadgeUrl || isImmutableLibraryAsset(evoBadgeUrl)) &&
      (!waveAccUrl || isImmutableLibraryAsset(waveAccUrl))
    ) {
      const compKey = `${previewMode ? 'p' : 'h'}|${normalizeAssetRelPath(skinObj.image)}|${wPx}x${hPx}|${normalizeAssetRelPath(evoBadgeUrl)}|${normalizeAssetRelPath(waveAccUrl)}|${wantBigSss ? 1 : 0}`;
      return getCachedCompositeCard(compKey, buildCardUncached);
    }
    return buildCardUncached();
  }

  async function drawTopSequence(itemsWithW, startX, yTop, targetH) {
    let cxT = startX;
    const zoneSpans = [];
    let prevZ = null;
    for (const [itemInfo, wPx] of itemsWithW) {
      const ztype = itemInfo.zone;
      if (prevZ !== null) {
        if (ztype !== prevZ) cxT += blockSep;
        else if (ztype === 'effect') cxT += 6;
      }
      let tile;
      if (ztype === 'top_tinh') {
        tile = await renderTopTinhTile(
          itemInfo.im,
          wPx,
          targetH,
          itemInfo.badge_type || 'khu_vuc',
          topBadgesMap,
          bigTopEnabled,
          topBadgeScale
        );
      } else if (ztype === 'vip_card') {
        tile = renderVipTile(itemInfo.im, wPx, targetH, itemInfo.text || '');
      } else if (ztype === 'bag_items') {
        tile = await renderBagItemsTile(itemInfo.items, wPx, targetH);
      } else if (ztype === 'rank_tag') {
        tile = renderRankTagTile(itemInfo.im, wPx, targetH);
      } else if (ztype === 'evo_wheel') {
        tile = fitCover(itemInfo.im, wPx, targetH);
      } else {
        tile = getCachedFittedCard(itemInfo.url, wPx, targetH, () =>
          flattenToRgb(itemInfo.im).resize([wPx, targetH], previewResample)
        );
      }
      pasteTile(tile, [cxT, yTop]);
      if (zoneSpans.length > 0 && zoneSpans[zoneSpans.length - 1][0] === ztype && !['effect', 'vip_card', 'bag_items', 'rank_tag'].includes(ztype)) {
        zoneSpans[zoneSpans.length - 1][2] = cxT + wPx;
      } else {
        zoneSpans.push([ztype, cxT, cxT + wPx]);
      }
      cxT += wPx;
      prevZ = ztype;
    }
    for (const [ztype, zx1, zx2] of zoneSpans) {
      if (['top_tinh', 'evo_wheel', 'vip_card', 'bag_items'].includes(ztype)) {
        markRowFrame(zx1, yTop, zx2, yTop + targetH);
      }
    }
    return cxT;
  }

  let currY = pad;

  if (bannerIm && bannerH > 0) {
    const bannerTile = previewMode
      ? getPreviewCached(`banner|${profile.full_screen_url}|${bannerIm.width}x${bannerIm.height}|${innerW}x${bannerH}`, () =>
          bannerIm.resize([innerW, bannerH], Resampling.BILINEAR)
        )
      : bannerIm.resize([innerW, bannerH], Resampling.LANCZOS);
    pasteTile(bannerTile, [pad, currY]);
    markRowFrame(pad, currY, pad + innerW, currY + bannerH);
    currY += bannerH + rowSep;
  }

  for (const [rowH, itemsWithW] of topBars) {
    const zb = countZoneBreaks(itemsWithW.map((x) => x[0]));
    let effGaps = 0;
    for (let i = 1; i < itemsWithW.length; i++) {
      if (itemsWithW[i][0].zone === 'effect' && itemsWithW[i - 1][0].zone === 'effect') effGaps++;
    }
    const rowSpanW = itemsWithW.reduce((a, x) => a + x[1], 0) + zb * blockSep + effGaps * 6;
    const startX = pad + Math.max(0, Math.floor((innerW - rowSpanW) / 2));
    await drawTopSequence(itemsWithW, startX, currY, rowH);
    currY += rowH + rowSep;
  }

  const allRenderSkins = [
    ...r1Skins,
    ...r2Skins,
    ...fullSkinRows.flat(),
  ].filter(Boolean);
  if (allRenderSkins.length > 1) {
    const PREWARM_CONC = 16;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(PREWARM_CONC, allRenderSkins.length) }, async () => {
      while (cursor < allRenderSkins.length) {
        const sk = allRenderSkins[cursor++];
        await renderSkinCard(sk, cardW, cardH);
      }
    });
    await Promise.all(workers);
  }

  if (showProfile) {
    const defaultAvW = cardW + Math.max(0, blockSep - 7);
    let avW = defaultAvW;
    let topXStart = pad + cardW + blockSep;
    let r1SxStart;

    if (isInlineTop && inlineTopItems.length > 0) {
      const zbInl = countZoneBreaks(inlineTopItems.map((x) => x[0]));
      let egInl = 0;
      for (let i = 1; i < inlineTopItems.length; i++) {
        if (inlineTopItems[i][0].zone === 'effect' && inlineTopItems[i - 1][0].zone === 'effect') egInl++;
      }
      const inlineSpanW = inlineTopItems.reduce((a, x) => a + x[1], 0) + zbInl * blockSep + egInl * 6;
      const inlineEndX = pad + cardW + inlineTopCols * cardW;

      if (r1Skins.length > 0) {
        r1SxStart = Math.max(inlineEndX, pad + innerW - r1Skins.length * cardW);
        const lastZone = inlineTopItems[inlineTopItems.length - 1][0].zone;
        const rightSep = ['top_tinh', 'evo_wheel', 'vip_card', 'bag_items'].includes(lastZone) ? blockSep : rowBorderW + blockGapPx;
        const pushedTopX = r1SxStart - rightSep - inlineSpanW;
        if (pushedTopX > topXStart) topXStart = pushedTopX;
        const firstZone = inlineTopItems[0][0].zone;
        const leftMargin = ['top_tinh', 'evo_wheel', 'vip_card', 'bag_items'].includes(firstZone) ? rowBorderW + 1 : blockGapPx;
        avW = Math.max(defaultAvW, topXStart - pad - leftMargin);
      } else {
        r1SxStart = inlineEndX;
      }
    } else {
      if (r1Skins.length > 0) {
        r1SxStart = Math.max(pad + cardW, pad + innerW - r1Skins.length * cardW);
        avW = Math.max(cardW - (rowBorderW + 1), r1SxStart - pad - (rowBorderW + 1));
      } else {
        r1SxStart = pad + cardW + blockSep;
      }
    }

    const memoForAvatar = payload.print_memo
      ? String(payload.memo_text || payload.account_name || '').trim()
      : '';
    const rawAvQh = String(profile.qh_text || '').trim();
    const rawAvGold = String(profile.gold_text || '').trim();
    // Memo + QH (or all 3: Gold + QH + Memo): move memo badge to top of Avatar box (never on top full-screen banner)
    // Memo + Gold only (without QH): render memo below Avatar and skip Gold
    const memoOnTop = Boolean(memoForAvatar && rawAvQh);
    const avQh = !memoForAvatar || memoOnTop ? rawAvQh : '';
    const avGold = !memoForAvatar || memoOnTop ? rawAvGold : '';
    const [avBox, avMask] = previewMode
      ? await getPreviewCachedAsync(
          `av|${avW}x${cardH}|${profile.avatar_url || ''}|${avGold}|${avQh}|${memoForAvatar}|${memoOnTop ? 'top' : 'btm'}`,
          () => renderAvatarBox(avW, cardH, profile.avatar_url, avGold, avQh, memoForAvatar, { memoOnTop })
        )
      : await renderAvatarBox(avW, cardH, profile.avatar_url, avGold, avQh, memoForAvatar, { memoOnTop });
    pasteTile(avBox, [pad, currY], avMask);

    if (isInlineTop && inlineTopItems.length > 0) {
      await drawTopSequence(inlineTopItems, topXStart, currY, cardH);
    }

    if (r1Skins.length > 0) {
      let cx = r1SxStart;
      for (const sk of r1Skins) {
        pasteTile(await renderSkinCard(sk, cardW, cardH), [cx, currY]);
        if (previewMode) {
          skinBoxes.push({ uid: sk.uid || '', x: cx, y: currY, w: cardW, h: cardH });
        }
        cx += cardW;
      }
      markRowFrame(r1SxStart, currY, cx, currY + cardH);
    }
    currY += cardH + rowSep;

    if (hasRow2) {
      const infoW = Math.max(120, 4 * cardW - blockSep);
      const infoKey = previewMode
        ? `info|${infoW}x${cardH}|${profile.rank_url || ''}|${profile.rank_full_url || ''}|${profile.heroes_count || ''}|${profile.skins_count || ''}|${profile.rank_stars || ''}`
        : '';
      const infoBox = previewMode
        ? await getPreviewCachedAsync(infoKey, () => renderInfoBox(infoW, cardH, profile, []))
        : await renderInfoBox(infoW, cardH, profile, []);
      pasteTile(infoBox, [pad, currY]);
      markRowFrame(pad, currY, pad + infoW, currY + cardH);

      if (r2Skins.length > 0) {
        const sxStart = pad + infoW + blockSep;
        let cx = sxStart;
        for (const sk of r2Skins) {
          pasteTile(await renderSkinCard(sk, cardW, cardH), [cx, currY]);
          if (previewMode) {
            skinBoxes.push({ uid: sk.uid || '', x: cx, y: currY, w: cardW, h: cardH });
          }
          cx += cardW;
        }
        markRowFrame(sxStart, currY, cx, currY + cardH);
      }
      currY += cardH + rowSep;
    }
  }

  for (const rowSkins of fullSkinRows) {
    if (!rowSkins || rowSkins.length === 0) continue;
    let cx = pad;
    for (const sk of rowSkins) {
      pasteTile(await renderSkinCard(sk, cardW, cardH), [cx, currY]);
      if (previewMode) {
        skinBoxes.push({ uid: sk.uid || '', x: cx, y: currY, w: cardW, h: cardH });
      }
      cx += cardW;
    }
    markRowFrame(pad, currY, cx, currY + cardH);
    currY += cardH + rowSep;
  }

  if (utOpened.length > 0) {
    currY = currY - rowSep + tltSep;
    const uWidths = utOpened.map((im) => Math.max(30, Math.trunc(pyRound(utH * (im.width / Math.max(im.height, 1))))));
    let startUx;
    let spanUw;
    if (utFillFullRow) {
      const diffU = innerW - uWidths.reduce((a, b) => a + b, 0);
      for (let iU = 0; iU < Math.abs(diffU); iU++) {
        uWidths[iU % uWidths.length] += diffU > 0 ? 1 : -1;
      }
      startUx = pad;
      spanUw = innerW;
    } else {
      spanUw = uWidths.reduce((a, b) => a + b, 0);
      startUx = pad + Math.max(0, Math.floor((innerW - spanUw) / 2));
    }

    const utModeTag = tltHorizontal ? 'h' : 'v';
    let cx = startUx;
    for (let i = 0; i < utOpened.length; i++) {
      const utTile = previewMode
        ? getPreviewCached(`ut_fit|${utModeTag}|${utMeta[i]?.image || i}|${uWidths[i]}x${utH}`, () =>
            utOpened[i].resize([uWidths[i], utH], Resampling.BILINEAR)
          )
        : utOpened[i].resize([uWidths[i], utH], previewResample);
      pasteTile(utTile, [cx, currY]);
      if (previewMode && utMeta[i]) {
        tltBoxes.push({ uid: utMeta[i].uid || '', x: cx, y: currY, w: uWidths[i], h: utH });
      }
      cx += uWidths[i];
    }
    markRowFrame(startUx, currY, startUx + spanUw, currY + utH);
  }

  {
    const [bgR, bgG, bgB] = BG_COLOR;
    const cDataMask = canvas.data;
    const mData = contentMask.data;
    const totalPx = totalW * totalH;
    for (let p = 0, i = 0; p < totalPx; p++, i += 3) {
      const m = mData[p];
      if (m === 255) continue;
      if (m === 0) {
        cDataMask[i] = bgR;
        cDataMask[i + 1] = bgG;
        cDataMask[i + 2] = bgB;
      } else {
        const invM = 255 - m;
        cDataMask[i] = Math.trunc((cDataMask[i] * m + bgR * invM + 127) / 255);
        cDataMask[i + 1] = Math.trunc((cDataMask[i + 1] * m + bgG * invM + 127) / 255);
        cDataMask[i + 2] = Math.trunc((cDataMask[i + 2] * m + bgB * invM + 127) / 255);
      }
    }
  }

  gradMaskOps.push({
    type: 'roundedRect',
    x1: 0,
    y1: 0,
    x2: totalW - 1,
    y2: totalH - 1,
    radius: 16,
    outline: 255,
    width: outerW,
  });
  drawOpsOnPilImage(gradMask, gradMaskOps);
  const gradRow = makeHorizontalGradientRow(totalW);
  const cData = canvas.data;
  const gmData = gradMask.data;
  for (let y = 0; y < totalH; y++) {
    const mRow = y * totalW;
    const cRow = mRow * 3;
    for (let x = 0; x < totalW; x++) {
      const a = gmData[mRow + x];
      if (a === 0) continue;
      const dOff = cRow + x * 3;
      const sOff = x * 3;
      if (a === 255) {
        cData[dOff] = gradRow[sOff];
        cData[dOff + 1] = gradRow[sOff + 1];
        cData[dOff + 2] = gradRow[sOff + 2];
      } else {
        const inv = 255 - a;
        cData[dOff] = Math.trunc((gradRow[sOff] * a + cData[dOff] * inv + 127) / 255);
        cData[dOff + 1] = Math.trunc((gradRow[sOff + 1] * a + cData[dOff + 1] * inv + 127) / 255);
        cData[dOff + 2] = Math.trunc((gradRow[sOff + 2] * a + cData[dOff + 2] * inv + 127) / 255);
      }
    }
  }

  const memoTxt = String(payload.memo_text || payload.account_name || '').trim();
  if (!showProfile && payload.print_memo && memoTxt) {
    const mfont = getBoldFontSpec(Math.max(18, Math.trunc(cardW * 0.12)));
    const tb = measurePilTextBBox(memoTxt, mfont);
    const tw = tb[2] - tb[0];
    const th = tb[3] - tb[1];
    const mx2 = totalW - pad - 6;
    const my2 = totalH - pad - 6;
    const mx1 = mx2 - tw - 22;
    const my1 = my2 - th - 14;
    drawOpsOnPilImage(canvas, [
      { type: 'roundedRect', x1: mx1, y1: my1, x2: mx2, y2: my2, radius: 8, fill: [255, 255, 255] },
      { type: 'text', x: mx1 + 11 - tb[0], y: my1 + 7 - tb[1], text: memoTxt, font: mfont, fill: [0, 0, 0] },
    ]);
  }

  if (payload.lightroom_enabled !== false) {
    const preset = normalizeLightroomPreset(payload.lightroom_preset, 'classic');
    const defaultEv = preset === 'aov_glow' ? 0.0 : 0.40;
    const defaultSat = preset === 'aov_glow' ? 0.0 : 30.0;
    const expEv = Number(payload.exposure_ev ?? defaultEv);
    const satPct = Number(payload.saturation_pct ?? defaultSat);
    applyLightroomPresetToBuffer(canvas.data, {
      preset,
      exposureEv: expEv,
      saturationPct: satPct,
      stride: 3,
    });
  }

  const actualInlineK = isInlineTop ? inlineTopCols : 0;

  if (previewMode) {
    const wmCfg = payload.preview_watermark;
    if (wmCfg && (wmCfg.line1 || wmCfg.line2)) {
      drawEditPreviewWatermarkOnPilImage(canvas, wmCfg.line1, wmCfg.line2, cardW);
    }
    const jpegBuf = await canvas.toBuffer('JPEG', { quality: 55 });
    const normBox = (b) => ({
      uid: b.uid,
      xPct: Number(((b.x / Math.max(1, totalW)) * 100).toFixed(4)),
      yPct: Number(((b.y / Math.max(1, totalH)) * 100).toFixed(4)),
      wPct: Number(((b.w / Math.max(1, totalW)) * 100).toFixed(4)),
      hPct: Number(((b.h / Math.max(1, totalH)) * 100).toFixed(4)),
    });
    return {
      preview_data_url: `data:image/jpeg;base64,${jpegBuf.toString('base64')}`,
      width: totalW,
      height: totalH,
      base_n: baseN,
      inline_top_cols: actualInlineK,
      row1_cap: Math.max(0, row1Cols - actualInlineK),
      full_cols: fullCols,
      formula: showProfile ? `${baseN}-${row1Cols}-${fullCols}` : `${fullCols} cột đều`,
      skin_boxes: skinBoxes.map(normBox),
      tlt_boxes: tltBoxes.map(normBox),
    };
  }

  const wmText = typeof payload.watermark_text === 'string' ? payload.watermark_text.trim() : '';
  if (wmText) {
    drawTrialWatermarkOnPilImage(canvas, wmText);
  }

  const fmt = String(payload.format || 'jpg').toLowerCase();
  const ext = fmt === 'png' ? 'png' : fmt === 'webp' ? 'webp' : 'jpg';
  const outName = `AoV_Anh_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}.${ext}`;
  fs.mkdirSync(EXPORTS_DIR, { recursive: true });
  const outPath = path.join(EXPORTS_DIR, outName);

  if (ext === 'png') {
    await canvas.save(outPath, 'PNG');
  } else if (ext === 'webp') {
    await canvas.save(outPath, 'WEBP', { quality: 95 });
  } else {
    await canvas.save(outPath, 'JPEG', { quality: 96, subsampling: 0 });
  }

  return {
    export_url: `/data/exports/${outName}`,
    filename: outName,
    width: totalW,
    height: totalH,
    base_n: baseN,
    inline_top_cols: actualInlineK,
    row1_cap: Math.max(0, row1Cols - actualInlineK),
    full_cols: fullCols,
    formula: showProfile ? `${baseN}-${row1Cols}-${fullCols}` : `${fullCols} cột đều`,
  };
}
