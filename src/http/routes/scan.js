import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { BUILD_VERSION, CATALOG_PATH, PROJECT_ROOT } from '../../config.js';
import { openImage } from '../../pil/index.js';
import { scanScreenshotOne } from '../../processor/scan.js';
import { sequenceMatcherRatio, stripVietnameseDiacritics } from '../../py/index.js';
import { getJsonBody, requireAuth } from '../policy.js';
import { UPLOAD_IMAGE_LIMITS, validateImageMagicBytes } from '../upload-guard.js';
import { getQueryParam, sendJson } from '../utils.js';

const SCAN_CACHE_MAX = 512;
const scanCache = new Map();

function scanCacheKey(rawBytes, mode, readCurr) {
  const sha1 = crypto.createHash('sha1').update(rawBytes).digest('hex');
  let catMt = '0';
  try {
    catMt = fs.statSync(CATALOG_PATH, { bigint: true }).mtimeNs.toString();
  } catch {
    // ignore
  }
  return `${sha1}|${mode}|${Boolean(readCurr)}|${catMt}|${BUILD_VERSION}`;
}

function scanCacheCropsValid(res) {
  const chk = (url) => {
    if (typeof url === 'string' && url.startsWith('/data/session_crops/')) {
      const fp = path.join(PROJECT_ROOT, url.replace(/^\/+/, ''));
      try {
        return fs.statSync(fp).isFile();
      } catch {
        return false;
      }
    }
    return true;
  };
  if (res.profile && typeof res.profile === 'object') {
    for (const k of ['full_screen_url', 'avatar_url', 'rank_full_url', 'rank_url']) {
      if (!chk(res.profile[k])) return false;
    }
  }
  for (const arrK of ['skins', 'ua_thich', 'top_tinh']) {
    for (const item of res[arrK] || []) {
      if (item && typeof item === 'object' && !chk(item.image)) return false;
    }
  }
  if (res.evo_wheel && typeof res.evo_wheel === 'object' && !chk(res.evo_wheel.image)) return false;
  if (res.effect_scan && typeof res.effect_scan === 'object' && !chk(res.effect_scan.preview_url)) return false;
  return true;
}

function scanCacheGet(key) {
  const cached = scanCache.get(key);
  if (!cached) return null;
  if (!scanCacheCropsValid(cached)) {
    scanCache.delete(key);
    return null;
  }
  scanCache.delete(key);
  scanCache.set(key, cached);
  return structuredClone(cached);
}

function scanCachePut(key, result) {
  scanCache.delete(key);
  scanCache.set(key, structuredClone(result));
  while (scanCache.size > SCAN_CACHE_MAX) {
    const oldest = scanCache.keys().next().value;
    scanCache.delete(oldest);
  }
}

const HERO_ALIASES = {
  'ton ngo khong': 'ngo khong',
  wukong: 'ngo khong',
  diaochan: 'dieu thuyen',
  'diao chan': 'dieu thuyen',
  lubu: 'lu bo',
  'lu bu': 'lu bo',
  zanis: 'trieu van',
  joker: 'stuart',
  batman: 'kaine',
  payna: 'helen',
  telannas: 'tel annas',
  elandorr: 'eland orr',
  darcy: 'd arcy',
  kilgroth: 'kil groth',
  ybneth: 'y bneth',
  azzenka: 'azzen ka',
  volkath: 'vol kath',
  'vol kath': 'vol kath',
  teemee: 'teemee',
  ilumia: 'ilumia',
  illumia: 'ilumia',
  'mộc lan': 'yena',
  'moc lan': 'yena',
};

const ROMAN_TO_NUM = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', '6': 'max' };
const CANONICAL_EVO_MAP = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', max: '6', '6': '6' };

function parseCanonicalEvoToken(str) {
  const m = /\bbac\s+(max|iv|iii|ii|i|v|[1-6])\b/i.exec(str);
  if (!m) return '';
  const k = m[1].toLowerCase();
  return CANONICAL_EVO_MAP[k] || k;
}

function stripEvoToken(str) {
  return String(str || '')
    .replace(/\bbac\s+(?:max|iv|iii|ii|i|v|[1-6])\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normMatchText(v) {
  let s = stripVietnameseDiacritics(String(v || '').toLowerCase());
  s = s.replace(/[^a-z0-9+]+/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/\b(?:bac|evo|cap|lv)\s*(i{1,3}|iv|v|[1-6]|max)\b/g, (_, g1) => `bac ${ROMAN_TO_NUM[g1] || g1}`);
  if (!/\bbac\s+(?:max|iv|iii|ii|i|v|[1-6])$/.test(s)) {
    s = s.replace(/\s+(i{1,3}|iv|v|max)$/, (_, g1) => ` bac ${ROMAN_TO_NUM[g1] || g1}`);
  }
  for (const [alias, canon] of Object.entries(HERO_ALIASES)) {
    if (s === alias) s = canon;
    else if (s.startsWith(alias + ' ')) s = canon + s.slice(alias.length);
  }
  return s;
}

function parseQhNumber(rawStr) {
  if (rawStr === null || rawStr === undefined) return null;
  let s = String(rawStr).trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/\s+/g, '');
  if (s.endsWith('k')) {
    const body = s.slice(0, -1).replace(/,/g, '.');
    const val = parseFloat(body);
    if (!Number.isFinite(val) || val < 0) return null;
    return Math.round(val * 1000);
  }
  const cleaned = s.replace(/[.,]/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const num = parseInt(cleaned, 10);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export function matchTextSkinList(rawText, matcher) {
  matcher.reload();
  let parsedAccountName = '';
  let currentQh = null;
  let rechargedQh = null;
  let goldVal = null;
  let daQuyVal = null;
  let theDoiTenVal = null;
  let gtsXanhVal = null;
  let gtsHongVal = null;

  const RECHARGED_QH_RE = /^(?:quân\s*huy\s*(?:đã\s*nạp|nạp)|quan\s*huy\s*(?:da\s*nap|nap)|qh\s*(?:đã\s*nạp|da\s*nap|nạp|nap)|tổng\s*(?:qh|quân\s*huy|quan\s*huy)(?:\s*(?:đã\s*nạp|da\s*nap|nạp|nap))?|đã\s*nạp|da\s*nap|nạp(?:\s*(?:vip|qh|quân\s*huy|quan\s*huy))?|nap(?:\s*(?:vip|qh|quan\s*huy))?|vip\s*(?:qh|quân\s*huy|quan\s*huy|đã\s*nạp|da\s*nap|điểm|diem))\s*[:=\-]?\s*([0-9][0-9.,]*\s*[kK]?)(?:\s*(?:qh|quân\s*huy|quan\s*huy|điểm|diem))?$/i;
  const CURRENT_QH_RE = /^(?:(?:số|so)\s+)?(?:quân\s*huy|quan\s*huy|qh)(?:\s*(?:hiện\s*tại|hien\s*tai|hiện\s*có|hien\s*co|còn|con))?\s*[:=\-]?\s*([0-9][0-9.,]*\s*[kK]?)(?:\s*(?:qh|quân\s*huy|quan\s*huy))?$/i;
  const GOLD_RE = /^(?:(?:số|so)\s+)?(?:vàng|vang|gold)(?:\s*(?:hiện\s*tại|hien\s*tai|hiện\s*có|hien\s*co))?\s*[:=\-]?\s*([0-9][0-9.,]*\s*[kK]?)(?:\s*(?:vàng|vang|gold))?$/i;
  const DA_QUY_RE = /^(?:(?:số|so)\s+(?:lượng\s+|luong\s+)?)?(?:đá\s*quý|da\s*quy)\s*[:=\-]?\s*([0-9][0-9.,]*)(?:\s*(?:viên|vien|cái|cai))?$/i;
  const THE_DOI_TEN_RE = /^(?:(?:số|so)\s+(?:lượng\s+|luong\s+)?)?(?:thẻ\s*đổi\s*tên|the\s*doi\s*ten|đổi\s*tên|doi\s*ten)\s*[:=\-]?\s*([0-9][0-9.,]*)(?:\s*(?:thẻ|the|cái|cai))?$/i;
  const GTS_XANH_RE = /^(?:(?:số|so)\s+(?:lượng\s+|luong\s+)?)?(?:giấy\s*(?:tuyệt\s*sắc|tuyet\s*sac)\s*xanh|giay\s*(?:tuyet\s*sac)\s*xanh|giấy\s*(?:vẽ\s*bùa|ve\s*bua)\s*(?:bậc\s*|bac\s*)?s|giay\s*(?:ve\s*bua)\s*(?:bac\s*)?s|giấy\s*cuộn\s*s|giay\s*cuon\s*s|giấy\s*xanh|giay\s*xanh|gts\s*xanh)\s*[:=\-]?\s*([0-9][0-9.,]*)(?:\s*(?:tờ|to|cuộn|cuon|cái|cai))?$/i;
  const GTS_HONG_RE = /^(?:(?:số|so)\s+(?:lượng\s+|luong\s+)?)?(?:giấy\s*(?:tuyệt\s*sắc|tuyet\s*sac)\s*(?:hồng|hong|đỏ|do)?|giay\s*tuyet\s*sac\s*(?:hong|do)?|giấy\s*(?:vẽ\s*bùa|ve\s*bua)\s*(?:tuyệt\s*sắc|tuyet\s*sac)|giay\s*ve\s*bua\s*tuyet\s*sac|giấy\s*cuộn\s*(?:tuyệt\s*sắc|tuyet\s*sac)|giay\s*cuon\s*tuyet\s*sac|giấy\s*(?:hồng|hong)|giay\s*hong|gts\s*(?:hồng|hong|đỏ|do))\s*[:=\-]?\s*([0-9][0-9.,]*)(?:\s*(?:tờ|to|cuộn|cuon|cái|cai))?$/i;

  function tryParseMetaSegment(seg) {
    let m = RECHARGED_QH_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        rechargedQh = num;
        return true;
      }
    }
    m = CURRENT_QH_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        currentQh = num;
        return true;
      }
    }
    m = GOLD_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        goldVal = num;
        return true;
      }
    }
    m = DA_QUY_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        daQuyVal = num;
        return true;
      }
    }
    m = THE_DOI_TEN_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        theDoiTenVal = num;
        return true;
      }
    }
    m = GTS_XANH_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        gtsXanhVal = num;
        return true;
      }
    }
    m = GTS_HONG_RE.exec(seg);
    if (m) {
      const num = parseQhNumber(m[1]);
      if (num !== null) {
        gtsHongVal = num;
        return true;
      }
    }
    return false;
  }

  const rawParts = [];
  for (const line of String(rawText || '').split(/\r?\n/)) {
    if (line.includes('|') && /TẤT CẢ SKIN\s*:/i.test(line)) {
      const pipeCols = line.split('|');
      const skinStartIdx = pipeCols.findIndex((c) =>
        /^\s*(?:TẤT CẢ SKIN|CÁC SKIN SS|CÁC SKIN SSS|CÁC SKIN ANIME VIP|ANIME TỔNG)\s*:/i.test(c)
      );
      if (skinStartIdx > 0) {
        const tkCand = String(pipeCols[0] || '').trim();
        if (!parsedAccountName && tkCand && !tkCand.includes(':')) {
          parsedAccountName = tkCand;
        }
        for (let ci = skinStartIdx; ci < pipeCols.length; ci += 1) {
          const cellRaw = String(pipeCols[ci] || '').trim();
          if (!cellRaw) continue;
          if (tryParseMetaSegment(cellRaw)) {
            continue;
          }
          const subParts = cellRaw.split(/(?:;+|,(?!\d{1,3}(?:\s*[kK]\b|\d*\b)))/);
          for (const sp of subParts) {
            const t = sp.trim();
            if (t) rawParts.push(t);
          }
        }
        continue;
      }
    }
    const lineParts = line.split(/(?:[;|]+|(?<!\d),|,(?!\d))/);
    for (const p of lineParts) {
      const t = p.trim();
      if (t) rawParts.push(t);
    }
  }

  const tokens = [];
  for (const p of rawParts) {
    const strippedBullet = p.replace(/^\s*(?:\d+[.\)\-:]|[-\*•+–—])\s*/, '').trim();

    if (tryParseMetaSegment(strippedBullet) || tryParseMetaSegment(p)) {
      continue;
    }

    let cleaned = strippedBullet;
    cleaned = cleaned.replace(/^(?:TẤT CẢ SKIN|CÁC SKIN SS|CÁC SKIN SSS|CÁC SKIN ANIME VIP|ANIME TỔNG)\s*:\s*/i, '').trim();
    cleaned = cleaned
      .replace(
        /[\[\(]\s*(?:sss\+?|sss\s*vip|ss\+?|s\+?\s*(?:hữu hạn|huu han)?|bậc\s*[sa]\+?|bac\s*[sa]\+?|hữu hạn|huu han|tuyệt sắc|tuyet sac|ssm|sổ sứ mệnh|so su menh|sự kiện|su kien|hữu hạn sk|limited)\s*[\]\)]/gi,
        ' '
      )
      .trim();
    if (cleaned) tokens.push(cleaned);
  }

  const catalogSkins = matcher.catalog.skins || [];
  const knownHeroes = new Set();
  for (const sk of catalogSkins) {
    const hn = sk.hero ? normMatchText(sk.hero) : '';
    if (hn) knownHeroes.add(hn);
  }
  const knownHeroesSorted = [...knownHeroes].sort((a, b) => b.length - a.length);

  function splitHeroSkin(ntStr) {
    for (const hCand of knownHeroesSorted) {
      if (ntStr === hCand) return [hCand, ''];
      if (ntStr.startsWith(hCand + ' ')) return [hCand, ntStr.slice(hCand.length).trim()];
    }
    return ['', ntStr];
  }

  const indexed = [];
  // Group all tier === 'EVO' catalog skins by their base name (hero + skin without "Bậc X")
  // so EVO tokens (with or without explicit level, or minor typos like "nhóc tỳ") ALWAYS resolve to real tier='EVO' entries.
  const evoFamilies = new Map();
  for (const sk of catalogSkins) {
    const fn = normMatchText(sk.name || '');
    let hn = sk.hero ? normMatchText(sk.hero) : '';
    let sn = hn && fn.startsWith(hn + ' ') ? fn.slice(hn.length).trim() : fn;
    if (!hn) {
      const [inferredH, inferredS] = splitHeroSkin(fn);
      if (inferredH && inferredS) {
        hn = inferredH;
        sn = inferredS;
      }
    }
    indexed.push([sk, fn, hn, sn]);

    if (sk.tier === 'EVO') {
      const baseFn = stripEvoToken(fn);
      const baseSn = stripEvoToken(sn);
      const famKey = `${hn}|${baseSn}`;
      const lvl = Number(sk.evo_level || 0) || Number(parseCanonicalEvoToken(fn) || 0) || 1;
      if (!evoFamilies.has(famKey)) {
        evoFamilies.set(famKey, {
          famKey,
          baseFn,
          hero: hn,
          baseSkin: baseSn,
          byLevel: new Map(),
        });
      }
      evoFamilies.get(famKey).byLevel.set(lvl, sk);
    }
  }

  function pickEvoVariantFromFamily(fam, requestedLvl) {
    if (requestedLvl && fam.byLevel.has(requestedLvl)) {
      return fam.byLevel.get(requestedLvl);
    }
    // When no explicit level was provided, default to Bậc V (level 5) so the EVO skin
    // is visible on the poster immediately and editable in the Editor EVO selector.
    for (const pref of [5, 4, 3, 6, 2, 1]) {
      if (fam.byLevel.has(pref)) return fam.byLevel.get(pref);
    }
    return fam.byLevel.values().next().value || null;
  }

  function matchEvoFamily(ntStr) {
    const reqEvoStr = parseCanonicalEvoToken(ntStr);
    const reqLvl = reqEvoStr ? Number(reqEvoStr) : 0;
    const baseNt = stripEvoToken(ntStr);
    const [tokHero, tokBaseSkin] = splitHeroSkin(baseNt);

    let bestFam = null;
    let bestScore = 0;
    for (const fam of evoFamilies.values()) {
      if (baseNt === fam.baseFn) {
        bestFam = fam;
        bestScore = 2.0;
        break;
      }
      if (!tokHero && baseNt === fam.baseSkin) {
        bestFam = fam;
        bestScore = 1.5;
        break;
      }
      if (tokHero && tokHero === fam.hero && tokBaseSkin) {
        if (tokBaseSkin === fam.baseSkin) {
          bestFam = fam;
          bestScore = 1.9;
          break;
        }
        const r = sequenceMatcherRatio(tokBaseSkin, fam.baseSkin);
        if (r >= 0.85 && r > bestScore) {
          bestFam = fam;
          bestScore = r;
        }
      }
    }
    if (!bestFam) return null;
    const chosen = pickEvoVariantFromFamily(bestFam, reqLvl);
    return chosen ? { skin: chosen, famKey: bestFam.famKey } : null;
  }

  const matchedOut = [];
  const unmatchedTokens = [];
  const seenIds = new Set();
  const seenEvoFamIdx = new Map();

  for (const tok of tokens) {
    const nt = normMatchText(tok);
    if (!nt || nt.length < 2) continue;
    let best = null;
    let matchedEvoFamKey = '';

    // 1. Always match EVO families first so legacy non-EVO duplicates (e.g. skin_0114 / skin_0134)
    //    never shadow real tier='EVO' skins when input omits "Bậc X".
    const evoHit = matchEvoFamily(nt);
    if (evoHit) {
      best = evoHit.skin;
      matchedEvoFamKey = evoHit.famKey;
    }

    if (!best) {
      for (const [sk, fn] of indexed) {
        if (seenIds.has(sk.id)) continue;
        if (fn === nt) {
          best = sk;
          break;
        }
      }
    }

    if (!best) {
      const [tokHero, tokSkin] = splitHeroSkin(nt);
      if (tokHero && tokSkin) {
        let bestRatio = 0.0;
        for (const [sk, , hn, sn] of indexed) {
          if (seenIds.has(sk.id) || hn !== tokHero) continue;
          if (sn === tokSkin) {
            best = sk;
            bestRatio = 1.0;
            break;
          }
          if (parseCanonicalEvoToken(tokSkin) !== parseCanonicalEvoToken(sn)) continue;
          const r = sequenceMatcherRatio(tokSkin, sn);
          if (r >= 0.88 && r > bestRatio) {
            best = sk;
            bestRatio = r;
          }
        }
      } else if (!tokHero) {
        const exactSkinCands = indexed.filter(([sk, , , sn]) => !seenIds.has(sk.id) && sn === nt).map((x) => x[0]);
        if (exactSkinCands.length > 0) best = exactSkinCands[0];
      }
    }

    if (best) {
      const lvl =
        Number(best.evo_level || 0) ||
        (best.tier === 'EVO' ? Number(parseCanonicalEvoToken(normMatchText(best.name || '')) || 1) : 0);
      const entry = {
        matched: true,
        skin_id: best.id,
        library_id: best.id,
        name: best.name,
        hero: best.hero || splitHeroSkin(normMatchText(best.name || ''))[0] || '',
        tier: best.tier || '',
        evo_level: lvl,
        evo_badge: best.tier === 'EVO' && lvl ? (lvl >= 6 ? 'evo_max' : `evo_${lvl}`) : '',
        yellow_ss_tag: Boolean(best.yellow_ss_tag),
        learned_order: best.learned_order ?? 9999,
        is_low_tier: best.tier === 'A',
        image: best.image,
      };
      if (matchedEvoFamKey) {
        if (seenEvoFamIdx.has(matchedEvoFamKey)) {
          const prevIdx = seenEvoFamIdx.get(matchedEvoFamKey);
          if (lvl > Number(matchedOut[prevIdx]?.evo_level || 0)) {
            matchedOut[prevIdx] = entry;
          }
          seenIds.add(best.id);
          continue;
        }
        seenEvoFamIdx.set(matchedEvoFamKey, matchedOut.length);
      }
      if (seenIds.has(best.id)) continue;
      seenIds.add(best.id);
      matchedOut.push(entry);
    } else {
      unmatchedTokens.push(tok);
    }
  }

  return {
    ok: true,
    skins: matchedOut,
    unmatched: unmatchedTokens,
    total_input: tokens.length,
    account_name: parsedAccountName,
    currency: {
      coupons: currentQh,
      qh_text: currentQh !== null ? String(currentQh) : '',
      recharged_coupons: rechargedQh,
      gold: goldVal,
      gold_text: goldVal !== null ? (goldVal >= 100000 ? `${Math.floor(goldVal / 1000)}K` : String(goldVal)) : '',
    },
    bag_items: {
      da_quy: daQuyVal,
      the_doi_ten: theDoiTenVal,
      gts_xanh: gtsXanhVal,
      gts_hong: gtsHongVal,
    },
  };
}

export function registerScanRoutes(app, { matcher, withImageSlot, runScanJob = null, renderQueue = null }) {
  const router = express.Router({ caseSensitive: true, strict: false });

  router.post('/api/scan-one', async (req, res) => {
    if (!requireAuth(req, res)) return;
    const rawBytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const magic = validateImageMagicBytes(rawBytes);
    if (!magic.ok) {
      sendJson(res, { ok: false, error: magic.error }, magic.status || 400);
      return;
    }

    const mode = (getQueryParam(req, 'mode', 'auto') || 'auto').toLowerCase();
    const readCurr = getQueryParam(req, 'currency', '0') === '1';

    const ckey = scanCacheKey(rawBytes, mode, readCurr);
    const cached = scanCacheGet(ckey);
    if (cached !== null) {
      sendJson(res, cached);
      return;
    }

    const executeScan = async () => {
      const cached2 = scanCacheGet(ckey);
      if (cached2 !== null) return cached2;
      if (typeof runScanJob === 'function') {
        return runScanJob(rawBytes, mode, readCurr);
      }
      const im = await openImage(rawBytes, UPLOAD_IMAGE_LIMITS);
      return scanScreenshotOne(im, matcher, mode, readCurr);
    };

    try {
      const result = renderQueue
        ? await renderQueue.withScanGate(executeScan)
        : await withImageSlot(executeScan);

      scanCachePut(ckey, result);
      sendJson(res, result);
    } catch (err) {
      if (err?.status === 400 || err?.code === 'INVALID_IMAGE' || err?.code === 'IMAGE_TOO_LARGE') {
        sendJson(res, { ok: false, error: err.message || 'Ảnh tải lên không hợp lệ.' }, 400);
        return;
      }
      throw err;
    }
  });

  router.post('/api/match-text-list', (req, res) => {
    if (!requireAuth(req, res)) return;
    const payload = getJsonBody(req);
    const result = matchTextSkinList(String(payload.text || ''), matcher);
    sendJson(res, result);
  });

  app.use(router);
}
