import { SKIN_OVERRIDES_BY_UNI_ID, classifySkinFlags, formatSkinDisplayName } from './skin-tiers.js';

export const BAG_ITEM_IDS = {
  da_quy: new Set([13020]),
  the_doi_ten: new Set([10033, 11017386]),
  gts_xanh: new Set([11001396]), // Giấy cuộn S (Giấy vẽ bùa S / giấy xanh)
  gts_hong: new Set([11005180, 11005449]), // Giấy cuộn Tuyệt sắc (Giấy tuyệt sắc S / giấy đỏ-hồng)
};

export function extractKeyBagItems(bagList = []) {
  const out = { da_quy: 0, the_doi_ten: 0, gts_xanh: 0, gts_hong: 0 };
  for (const raw of bagList || []) {
    const id = Number(raw?.item_id || 0);
    const cnt = Number(raw?.count || 0);
    if (!id || cnt <= 0) continue;
    for (const [key, idSet] of Object.entries(BAG_ITEM_IDS)) {
      if (idSet.has(id)) out[key] += cnt;
    }
  }
  return out;
}

export function formatGoldDisplay(gold) {
  const n = Math.max(0, Math.floor(Number(gold) || 0));
  if (n >= 100000) return `${Math.floor(n / 1000)}K`;
  return String(n);
}

function oneLine(val) {
  return String(val || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveSkinHeroAndTitle(sk) {
  const uni = Number(sk.uni_id || Number(sk.hero_id || 0) * 100 + Number(sk.skin_id || 0));
  const ov = SKIN_OVERRIDES_BY_UNI_ID[uni];
  if (ov) {
    return [String(ov.hero_name), String(ov.skin_name)];
  }
  return [String(sk.hero_name || ''), String(sk.skin_name || '')];
}

export function skinDisplayName(sk) {
  const [hname, sname] = resolveSkinHeroAndTitle(sk);
  if (sname && hname) {
    return formatSkinDisplayName(hname, sname);
  }
  const disp = String(sk.display_name || '').trim();
  if (disp) return disp;
  return formatSkinDisplayName(hname, sname);
}

export function buildSkinReport(state, catalog) {
  catalog.ensureLoaded();
  const gp = state.garena_profile || {};
  const heroesSorted = [...(state.heroes || [])]
    .map((h) => ({
      hero_id: Number(h.hero_id),
      name: String(h.name || catalog.getHeroName(Number(h.hero_id))),
      level: Number(h.level || 1),
      proficiency_lv: Number(h.proficiency_lv || 0),
      wear_skin_id: Number(h.wear_skin_id || 0),
      win: Number(h.win || 0),
      lose: Number(h.lose || 0),
      rank_games: Number(h.rank_games || 0),
      rank_wins: Number(h.rank_wins || 0),
    }))
    .sort((a, b) => {
      const diff = b.win + b.lose - (a.win + a.lose);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });

  const evoSkins = Object.values(state.skin_wakes || {})
    .filter((w) => Number(w.wake_level || 0) > 0)
    .map((w) => {
      const wakeSkinId = Number(w.wake_skin_id || 0);
      const spec = catalog.getSkinByUniId(wakeSkinId);
      return {
        hero_id: Number(w.hero_id || 0),
        hero_name: catalog.getHeroName(Number(w.hero_id || 0)),
        wake_skin_id: wakeSkinId,
        skin_name: spec ? spec.skin_name : `Evo #${wakeSkinId}`,
        wake_level: Number(w.wake_level || 0),
        wear_level: Number(w.wear_level || 0),
      };
    });

  const goldNum = Math.max(0, Math.floor(Number(state.gold || 0)));
  const bagItems = extractKeyBagItems(state.bag_list || []);
  const headUrl = String(state.head_url || gp.avatar_url || '').trim();

  let totalWins = 0;
  let totalMatches = 0;
  for (const h of heroesSorted) {
    const w = Math.max(0, Number(h.win || 0));
    const l = Math.max(0, Number(h.lose || 0));
    totalWins += w;
    totalMatches += w + l;
  }
  const winRatePct = totalMatches > 0 ? Number(((totalWins / totalMatches) * 100).toFixed(1)) : 0;

  return {
    generated_at: Math.floor(Date.now() / 1000),
    account: {
      role_exists: Boolean(state.role_exists),
      role_name: String(state.role_name || ''),
      head_url: /^https?:\/\//i.test(headUrl) ? headUrl : '',
      uid: String(state.uid || '0'),
      obj_id: Number(state.obj_id || 0),
      world_id: Number(state.world_id || 0),
      level: Number(state.level || 1),
      pvp_level: Number(state.pvp_level || 1),
      rank_grade: Number(state.rank_grade || 0),
      rank_class: Number(state.rank_class || 0),
      garena_username: String(gp.username || ''),
      garena_uid: Number(gp.uid || 0),
    },
    stats: {
      total_matches: totalMatches,
      total_wins: totalWins,
      win_rate_pct: winRatePct,
    },
    currency: {
      gold: goldNum,
      gold_text: formatGoldDisplay(goldNum),
      ruby: Math.max(0, Math.floor(Number(state.ruby || 0))),
      coupons: Math.max(0, Math.floor(Number(state.coupons || 0))),
      qh_text:
        state.coupons_synced || Number(state.coupons || 0) > 0
          ? String(Math.max(0, Math.floor(Number(state.coupons || 0))))
          : '',
      limit_coupons: Math.max(0, Math.floor(Number(state.limit_coupons || 0))),
      total_save_coupons: Math.max(0, Math.floor(Number(state.total_save_coupons || 0))),
      coupons_synced: Boolean(state.coupons_synced),
    },
    vip: {
      vip_level: Math.max(0, Math.floor(Number(state.vip_level || 0))),
      vip_max_level: Math.max(0, Math.floor(Number(state.vip_max_level || 0))),
      vip_score: Math.max(0, Math.floor(Number(state.vip_score || 0))),
      last_recharge_ts: Math.max(0, Math.floor(Number(state.last_recharge_ts || 0))),
    },
    bag_items: bagItems,
    counts: {
      heroes: heroesSorted.length,
      permanent_skins: (state.skins || []).length,
      limit_skins: (state.limit_skins || []).length,
      default_skins: Number(state.default_skins_count || 0),
      evo_skins: evoSkins.length,
    },
    skins: [...(state.skins || [])],
    evo_skins: evoSkins,
    heroes: heroesSorted,
    warnings: [...(state.parse_warnings || [])],
  };
}

export function classifyReportSkinBuckets(report) {
  const skins = [...(report.skins || [])];
  const heroOrder = new Map();
  let idx = 0;
  for (const h of report.heroes || []) {
    const hid = Number(h.hero_id || 0);
    if (hid && !heroOrder.has(hid)) heroOrder.set(hid, idx++);
  }
  for (const sk of skins) {
    const hid = Number(sk.hero_id || 0);
    if (!heroOrder.has(hid)) heroOrder.set(hid, idx++);
  }

  const ordered = skins.sort((a, b) => {
    const oa = heroOrder.has(Number(a.hero_id || 0)) ? heroOrder.get(Number(a.hero_id || 0)) : 1e6;
    const ob = heroOrder.has(Number(b.hero_id || 0)) ? heroOrder.get(Number(b.hero_id || 0)) : 1e6;
    if (oa !== ob) return oa - ob;
    return Number(a.skin_id || 0) - Number(b.skin_id || 0);
  });

  const buckets = {
    all: [],
    ss: [],
    sss: [],
    anime_vip: [],
    anime_total: [],
  };
  const matchTokens = [];
  const seenKeys = new Set();

  for (const sk of ordered) {
    const hid = Number(sk.hero_id || 0);
    const sid = Number(sk.skin_id || 0);
    if (sid === 0 && hid !== 0 && !sk.skin_name) continue;
    const display = skinDisplayName(sk);
    const dedupKey = `${hid}|${sid}|${display}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const [hname, sname] = resolveSkinHeroAndTitle(sk);
    const flags = classifySkinFlags(hname, sname, {
      limitLabel: String(sk.limit_label || ''),
      limitQualPic: String(sk.limit_qual_pic || ''),
      limitLabelUrl: String(sk.limit_label_url || ''),
      couponsPrice: Number(sk.coupons_price || 0),
      getPath: String(sk.get_path || ''),
      rankLimitType: Number(sk.rank_limit_type || 0),
    });

    buckets.all.push(display);
    const wakeLv = Number(sk.wake_level || 0);
    matchTokens.push(
      wakeLv >= 6
        ? `${display} Bậc MAX`
        : wakeLv >= 1 && wakeLv <= 5
          ? `${display} Bậc ${wakeLv}`
          : display
    );

    if (flags.is_ss) buckets.ss.push(display);
    if (flags.is_sss) buckets.sss.push(display);
    if (flags.is_anime_vip) buckets.anime_vip.push(display);
    if (flags.is_anime) buckets.anime_total.push(display);
  }

  return { buckets, matchTokens };
}

export function formatSkinPipeLine(report, { username = '', password = '' } = {}) {
  const acc = report.account || {};
  const { buckets } = classifyReportSkinBuckets(report);
  const tk = oneLine(username || acc.garena_username || '');
  const mk = String(password || '').replace(/[\r\n]+/g, '');
  const uidRaw = acc.uid;
  const uid = !uidRaw || uidRaw === '0' || uidRaw === 0 ? '' : oneLine(String(uidRaw));
  const coupons = Math.max(0, Math.floor(Number(report.currency?.coupons || 0)));
  const vipScore = Math.max(0, Math.floor(Number(report.vip?.vip_score || 0)));
  const totalSave = Math.max(0, Math.floor(Number(report.currency?.total_save_coupons || 0)));
  const rechargedQh = vipScore > 0 ? vipScore : totalSave;
  const gold = Math.max(0, Math.floor(Number(report.currency?.gold || 0)));
  const bag = report.bag_items || {};
  const daQuy = Math.max(0, Math.floor(Number(bag.da_quy || 0)));
  const theDoiTen = Math.max(0, Math.floor(Number(bag.the_doi_ten || 0)));
  const gtsXanh = Math.max(0, Math.floor(Number(bag.gts_xanh || 0)));
  const gtsHong = Math.max(0, Math.floor(Number(bag.gts_hong || 0)));
  return [
    tk,
    mk,
    '',
    uid,
    '',
    `TẤT CẢ SKIN: ${buckets.all.join(', ')}`,
    `CÁC SKIN SS: ${buckets.ss.join(', ')}`,
    `CÁC SKIN SSS: ${buckets.sss.join(', ')}`,
    `CÁC SKIN ANIME VIP: ${buckets.anime_vip.join(', ')}`,
    `ANIME TỔNG: ${buckets.anime_total.join(', ')}`,
    `QUÂN HUY HIỆN TẠI: ${coupons}`,
    `QUÂN HUY ĐÃ NẠP: ${rechargedQh}`,
    `VÀNG: ${gold}`,
    `ĐÁ QUÝ: ${daQuy}`,
    `THẺ ĐỔI TÊN: ${theDoiTen}`,
    `GIẤY TUYỆT SẮC XANH: ${gtsXanh}`,
    `GIẤY TUYỆT SẮC HỒNG: ${gtsHong}`,
  ].join('|');
}
