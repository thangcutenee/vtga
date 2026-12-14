import { extractBagItems } from './bag.js';
import { classifyScreenshot } from './classify.js';
import { resizeAvatarStandard, saveCropJpg } from './constants.js';
import { extractEffectScreen, extractWaveAccessory } from './effect-wave.js';
import { extractEvoScreen, extractHeroSkin } from './hero-evo.js';
import { extractProfile } from './profile.js';
import { extractShopGrid, formatSkinMatchResult, normalizeShopEvoSkin } from './shop.js';
import { extractTopTinh, extractUaThich } from './ut-toptinh.js';
import { extractRankStars, extractVipRecharge } from './vip-rank.js';

/**
 * Port of Python scan_screenshot_one(im, matcher, mode="auto", read_curr=False).
 */
export async function scanScreenshotOne(im, matcher, mode = 'auto', readCurr = false, ocrPool = undefined) {
  if (mode === 'custom_avatar') {
    const avatarIm = resizeAvatarStandard(im);
    return {
      ok: true,
      type: 'custom_avatar',
      profile: {
        avatar_url: await saveCropJpg(avatarIm, 'custom_avatar', 95),
      },
    };
  }

  const imRgb = im.mode === 'RGB' ? im : im.convert('RGB');
  const detected = mode === 'auto' ? await classifyScreenshot(imRgb, ocrPool) : mode;
  const result = { ok: true, type: detected };

  if (detected === 'profile') {
    result.profile = await extractProfile(imRgb, ocrPool);
  } else if (detected === 'shop_grid') {
    const [skins, curr] = await extractShopGrid(imRgb, matcher, readCurr, ocrPool);
    result.skins = skins;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'hero_skin') {
    const [skins, curr] = await extractHeroSkin(imRgb, matcher, readCurr, ocrPool);
    result.skins = skins;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'evo_screen') {
    const [skins, evoWheel, curr] = await extractEvoScreen(imRgb, matcher, readCurr, ocrPool);
    result.skins = skins;
    if (evoWheel) result.evo_wheel = evoWheel;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'bag_items') {
    const [bagItems, curr] = await extractBagItems(imRgb, readCurr, ocrPool);
    result.bag_items = bagItems;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'vip_recharge') {
    const [vipInfo, curr] = await extractVipRecharge(imRgb, readCurr, ocrPool);
    if (vipInfo) result.vip = vipInfo;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'rank_stars') {
    const rsInfo = await extractRankStars(imRgb, ocrPool);
    if (rsInfo) result.rank_stars = rsInfo;
  } else if (detected === 'effect_modal' || detected === 'effect_customize') {
    const [effScan, curr] = await extractEffectScreen(imRgb, matcher, detected, readCurr, ocrPool);
    if (effScan) result.effect_scan = effScan;
    if (curr && Object.keys(curr).length > 0) result.currency = curr;
  } else if (detected === 'wave_accessory') {
    const waInfo = await extractWaveAccessory(imRgb, ocrPool);
    if (waInfo) result.wave_accessory = waInfo;
  } else if (detected === 'ua_thich') {
    result.ua_thich = await extractUaThich(imRgb, matcher, ocrPool);
  } else if (detected === 'top_tinh') {
    result.top_tinh = await extractTopTinh(imRgb, matcher, ocrPool);
  } else if (detected === 'ignored') {
    // no-op
  } else if (detected === 'single_cropped_card') {
    let [matchedSkin, dist] = await matcher.matchCard(imRgb);
    matchedSkin = await normalizeShopEvoSkin(matchedSkin, matcher, imRgb);
    result.skins = [await formatSkinMatchResult(imRgb, matchedSkin, dist, false, matcher)];
    result.type = 'shop_grid';
  }

  return result;
}
