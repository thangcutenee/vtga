import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { apiFetch } from '../api/client.js';
import { encodeDataUrlPath, makeDefaultAccountName, sanitizeDownloadName } from '../utils/formatters.js';
import { prepareUploadImageBuffer, prepareUploadImageWithMeta } from '../utils/imageCompress.js';
import {
  autoCalculateOptimalBaseN,
  buildVisualSkinRows,
  computeInlineTopCols,
  computeKeepFormLastRowPlan,
  computeMaxHorizontalTltCount,
  generateLayoutCandidates,
  getQuickChipsForShape,
  getShapeLabel,
  moveVisualSkinsRule8Flow,
  normalizeFrameShape,
  nudgeVisualSkinsRule8Flow,
  snapToExactFitLayout,
  splitSkinsForLayout,
  visualOrderToRule8Order,
} from '../utils/posterLayout.js';
import {
  getEvoFamilyKey,
  getWaveAccForSkin,
  isEvoSkin,
  isProtectedVipSkin,
  isSpecialSplitEvoSkin,
  isSssOrAboveSkin,
  resolveSkinEvoLevel,
  resolveRankTagInfo,
  resolveVipInfo,
  sortSkinsList,
  vecL1Dist,
} from '../utils/skinRules.js';
import { useAccountsStore } from './accounts.js';
import { useAuthStore } from './auth.js';
import { useCatalogStore } from './catalog.js';
import { useUiStore } from './ui.js';

const CFG_STORAGE_KEY = 'aov_studio_cfg_v5';

let uidSeq = 1;
function makeLocalUid(prefix = 'uid') {
  return `${prefix}_${Date.now().toString(36)}_${(uidSeq++).toString(36)}`;
}

export const useStudioStore = defineStore('studio', () => {
  // Persisted global configuration
  const cfg = reactive({
    minEvoLevel: 3,
    format: 'jpg',
    bigSSSLogo: false,
    cardWidth: 225,
    lightroom: true,
    lightroomPreset: 'aov_glow',
    exposureEv: 0,
    saturationPct: 0,
    rowGapPx: 24,
    blockGapPx: 9,
    tltGapPx: 24,
    outerMarginPx: 12,
    topBadgeScale: 60,
  });

  // Active Merge / Editor Session
  const isEditingSavedAccount = ref(false);
  const accountId = ref('');
  const accountName = ref('');
  const lastExportUrl = ref('');
  const lastPosterMeta = reactive({
    width: 0,
    height: 0,
    formula: '',
    stamp: 0,
  });

  // Billing & 24h-edit-allowance metadata for the active saved order
  const orderBilling = reactive({
    paidImageCount: 0,
    unitPriceVnd: 0,
    paidTotalVnd: 0,
    editCount: 0,
    editExpiresAt: '',
  });

  const profile = reactive({
    full_screen_url: '',
    avatar_url: '',
    custom_avatar_url: '',
    scanned_avatar_url: '',
    rank_url: '',
    rank_full_url: '',
    rank_stars: '',
    heroes_count: '',
    skins_count: '',
    gold_text: '',
    qh_text: '',
  });

  const skins = ref([]);
  const topTinh = ref([]);
  const evoWheels = ref([]);
  const uaThich = ref([]);
  const selectedEffectIds = ref([]);
  const missingEffects = ref([]);
  const newlyUnmatched = ref([]);

  const waveAccs = reactive({
    wave_liliana: false,
    wave_sinestrea: false,
    wave_yena: false,
  });

  // Processing options
  const optAutoTLT = ref(false);
  const minTLTPct = ref(50);
  const optTltHorizontal = ref(false);
  const optAutoGold = ref(false);
  const goldManual = ref('');
  const detectedGold = ref('');
  const optAutoQH = ref(false);
  const qhManual = ref('');
  const detectedQH = ref('');
  const optKeepLowEvo = ref(false);
  const optKeepLowSkin = ref(false);
  const optTopBannerProfile = ref(false);
  const optCustomAvatar = ref(false);
  const optVipCard = ref(false);
  const vipQh = ref('');
  const rankTag = ref('');
  const optPrintMemo = ref(false);

  // Bag Items
  const optShowItems = ref(true);
  const daQuyQty = ref(0);
  const theDoiTenQty = ref(0);
  const gtsXanhQty = ref(0);
  const gtsHongQty = ref(0);
  const itemVis = reactive({
    da_quy: true,
    the_doi_ten: true,
    gts_xanh: false,
    gts_hong: false,
  });

  const DEFAULT_TOP_ZONE_ORDER = ['vip_card', 'rank_tag', 'top_tinh', 'bag_items', 'effect', 'evo_wheel'];
  const DEFAULT_BAG_ITEM_ORDER = ['the_doi_ten', 'da_quy', 'gts_xanh', 'gts_hong'];
  const topZoneOrder = ref([...DEFAULT_TOP_ZONE_ORDER]);
  const bagItemOrder = ref([...DEFAULT_BAG_ITEM_ORDER]);

  function normalizeTopZoneOrder(raw) {
    const valid = new Set(DEFAULT_TOP_ZONE_ORDER);
    const seen = new Set();
    const out = [];
    if (Array.isArray(raw)) {
      for (const z of raw) {
        const k = String(z || '').trim();
        if (valid.has(k) && !seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      }
    }
    for (const z of DEFAULT_TOP_ZONE_ORDER) {
      if (!seen.has(z)) out.push(z);
    }
    return out;
  }

  function normalizeBagItemOrder(raw) {
    const valid = new Set(DEFAULT_BAG_ITEM_ORDER);
    const seen = new Set();
    const out = [];
    if (Array.isArray(raw)) {
      for (const k of raw) {
        const s = String(k || '').trim();
        if (valid.has(s) && !seen.has(s)) {
          seen.add(s);
          out.push(s);
        }
      }
    }
    for (const k of DEFAULT_BAG_ITEM_ORDER) {
      if (!seen.has(k)) out.push(k);
    }
    return out;
  }

  // Layout controls
  const layoutMode = ref('limit'); // 'limit' | 'formula'
  const targetLimit = ref('');
  const formulaPreset = ref('16');
  const customBaseN = ref(16);
  const baseN = ref(16);
  const frameShape = ref('chu_nhat');

  // Scan progress & render busy state
  const scanProgress = reactive({
    active: false,
    status: 'idle', // 'idle' | 'reading' | 'scanning' | 'success' | 'warn' | 'error'
    source: 'upload', // 'upload' | 'drop' | 'paste'
    done: 0,
    total: 0,
    currentFile: '',
    message: '',
  });
  let activeScanQueue = [];
  let activeScanPromise = null;
  let activeScanSpawnWorker = null;
  let activeScanRunningWorkers = 0;

  function setScanFeedback(status, message = '', { source = 'paste' } = {}) {
    if (scanProgress.active && status !== 'scanning') {
      if (status === 'error' || status === 'warn') {
        const ui = useUiStore();
        if (message) ui.showToast(message);
      }
      return;
    }
    scanProgress.status = status || 'idle';
    scanProgress.source = source || 'upload';
    scanProgress.message = message || '';
    if (status === 'idle') {
      scanProgress.done = 0;
      scanProgress.total = 0;
      scanProgress.currentFile = '';
    } else if (status === 'reading') {
      scanProgress.done = 0;
      scanProgress.total = 0;
      scanProgress.currentFile = '';
    }
  }

  function clearScanFeedback() {
    if (scanProgress.active) return;
    scanProgress.status = 'idle';
    scanProgress.message = '';
    scanProgress.done = 0;
    scanProgress.total = 0;
    scanProgress.currentFile = '';
  }
  const renderBusy = ref(false);

  // 60-level Editor Undo / Redo Stacks
  const editorUndoStack = ref([]);
  const editorRedoStack = ref([]);

  // Adaptive FIFO Render Queue tracking
  const activeRenderJob = ref(null);
  const userRenderJobs = ref([]);
  const cancelJobBusy = ref(false);
  let activeJobPollTimer = null;
  let activeJobPollToken = 0;

  function loadSettings() {
    try {
      const raw = localStorage.getItem(CFG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          Object.assign(cfg, parsed);
        }
        if ((parsed.exposureEv !== undefined || parsed.saturationPct !== undefined) && !parsed.lightroomPreset) {
          cfg.lightroomPreset = 'classic';
        }
        if (cfg.lightroomPreset !== 'aov_glow' && cfg.lightroomPreset !== 'classic') {
          cfg.lightroomPreset = 'classic';
        }
      }
      if (!localStorage.getItem('aov_fmt_jpg_migrated')) {
        cfg.format = 'jpg';
        localStorage.setItem('aov_fmt_jpg_migrated', '1');
      }
      if (!localStorage.getItem('aov_top_badge_60_migrated')) {
        if (Number(cfg.topBadgeScale) === 76) {
          cfg.topBadgeScale = 60;
        }
        localStorage.setItem('aov_top_badge_60_migrated', '1');
      }
      // bigSSSLogo always resets to false per session
      cfg.bigSSSLogo = false;
      cfg.minEvoLevel = Math.max(1, Math.min(5, Math.trunc(Number(cfg.minEvoLevel) || 3)));
      optKeepLowEvo.value = cfg.minEvoLevel <= 1;
      saveSettings();
    } catch {
      cfg.bigSSSLogo = false;
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify({ ...cfg }));
    } catch {
      // ignore quota error
    }
  }

  const serverPosterDefaults = reactive({
    row_gap_px: 24,
    block_gap_px: 9,
    tlt_gap_px: 24,
    outer_margin_px: 12,
    top_badge_scale: 60,
    lightroom_enabled: true,
    lightroom_preset: 'aov_glow',
    exposure_ev: 0,
    saturation_pct: 0,
    editor_color_enabled: false,
    version: 1,
  });

  function applyServerPosterDefaults(def, { force = false } = {}) {
    if (!def || typeof def !== 'object') return;
    const nextVer = Math.max(1, Number(def.version || 1));
    serverPosterDefaults.row_gap_px = Number(def.row_gap_px ?? 24);
    serverPosterDefaults.block_gap_px = Number(def.block_gap_px ?? 9);
    serverPosterDefaults.tlt_gap_px = Number(def.tlt_gap_px ?? 24);
    serverPosterDefaults.outer_margin_px = Number(def.outer_margin_px ?? 12);
    serverPosterDefaults.top_badge_scale = Number(def.top_badge_scale ?? 60);
    serverPosterDefaults.lightroom_enabled = def.lightroom_enabled ?? true;
    const srvPreset = def.lightroom_preset === 'aov_glow' ? 'aov_glow' : 'classic';
    serverPosterDefaults.lightroom_preset = srvPreset;
    serverPosterDefaults.exposure_ev = Number(def.exposure_ev ?? (srvPreset === 'aov_glow' ? 0 : 0.4));
    serverPosterDefaults.saturation_pct = Number(def.saturation_pct ?? (srvPreset === 'aov_glow' ? 0 : 30));
    serverPosterDefaults.editor_color_enabled = def.editor_color_enabled === true;
    serverPosterDefaults.version = nextVer;

    let appliedVer = 0;
    try {
      appliedVer = Number(localStorage.getItem('aov_server_defaults_ver') || 0);
    } catch {
      appliedVer = 0;
    }

    if (force || nextVer > appliedVer) {
      cfg.rowGapPx = serverPosterDefaults.row_gap_px;
      cfg.blockGapPx = serverPosterDefaults.block_gap_px;
      cfg.tltGapPx = serverPosterDefaults.tlt_gap_px;
      cfg.outerMarginPx = serverPosterDefaults.outer_margin_px;
      cfg.topBadgeScale = serverPosterDefaults.top_badge_scale;
      cfg.lightroom = serverPosterDefaults.lightroom_enabled;
      cfg.lightroomPreset = serverPosterDefaults.lightroom_preset;
      cfg.exposureEv = serverPosterDefaults.exposure_ev;
      cfg.saturationPct = serverPosterDefaults.saturation_pct;
      saveSettings();
      try {
        localStorage.setItem('aov_server_defaults_ver', String(nextVer));
      } catch {
        // ignore
      }
    }
  }

  // Automatically sync global Admin poster defaults whenever /api/auth/me updates them
  const authStoreRef = useAuthStore();
  watch(
    () => authStoreRef.posterDefaults,
    (def) => {
      if (def) applyServerPosterDefaults(def, { force: false });
    },
    { immediate: true }
  );

  function resetSpacingDefaults() {
    cfg.rowGapPx = serverPosterDefaults.row_gap_px;
    cfg.blockGapPx = serverPosterDefaults.block_gap_px;
    cfg.tltGapPx = serverPosterDefaults.tlt_gap_px;
    cfg.outerMarginPx = serverPosterDefaults.outer_margin_px;
    cfg.topBadgeScale = serverPosterDefaults.top_badge_scale;
    saveSettings();
  }

  const hasActiveProfileData = computed(() =>
    Boolean(
      profile.avatar_url ||
        profile.rank_url ||
        profile.rank_full_url ||
        String(profile.heroes_count || '').trim() ||
        String(profile.skins_count || '').trim() ||
        String(profile.rank_stars || '').trim() ||
        (optAutoGold.value && String(goldManual.value || profile.gold_text || '').trim()) ||
        (optAutoQH.value && String(qhManual.value || profile.qh_text || '').trim()) ||
        optPrintMemo.value
    )
  );

  const hasProfileScreenshot = computed(() =>
    Boolean(String(profile.rank_full_url || '').trim() || String(profile.rank_url || '').trim())
  );

  const activeVipPayload = computed(() => {
    if (!optVipCard.value) return null;
    return resolveVipInfo(vipQh.value);
  });
  const activeRankTagPayload = computed(() => resolveRankTagInfo(rankTag.value));

  function getEffectiveMinEvoLevel() {
    if (optKeepLowEvo.value) return 1;
    const raw = Number(cfg.minEvoLevel);
    if (!Number.isFinite(raw)) return 3;
    return Math.max(1, Math.min(6, Math.trunc(raw)));
  }

  function isSkinEligibleByFilter(s) {
    if (!s) return false;
    const isLowTier = s.tier === 'A' || Boolean(s.is_low_tier);
    if (isLowTier && !optKeepLowSkin.value) return false;
    if (isEvoSkin(s) && s.evo_unverified && !s.from_evo_screen && !s.manual_restored) return false;
    const minEvo = getEffectiveMinEvoLevel();
    if (isEvoSkin(s) && resolveSkinEvoLevel(s) < minEvo) return false;
    return true;
  }

  function setMinEvoLevel(levelVal, { syncOpt = true } = {}) {
    const clamped = Math.max(1, Math.min(5, Math.trunc(Number(levelVal) || 3)));
    cfg.minEvoLevel = clamped;
    if (syncOpt) {
      optKeepLowEvo.value = clamped === 1;
    }
    saveSettings();
    if (skins.value.length > 0) {
      applyAutoFiltersAndLimit();
    }
  }

  const activeSkins = computed(() => skins.value.filter((s) => s.selected !== false));
  const hiddenSkins = computed(() => skins.value.filter((s) => s.selected === false));

  const eligibleHiddenSkins = computed(() =>
    hiddenSkins.value.filter((s) => isSkinEligibleByFilter(s))
  );

  const activeTopTinh = computed(() => topTinh.value.filter((t) => t.selected !== false));
  const activeEvoWheels = computed(() => evoWheels.value.filter((w) => w.selected !== false));
  const activeUaThich = computed(() => uaThich.value.filter((u) => u.selected !== false));
  const hiddenUaThich = computed(() => uaThich.value.filter((u) => u.selected === false));

  const activeEffects = computed(() => {
    const cat = useCatalogStore();
    return selectedEffectIds.value
      .map((id) => cat.effects.find((e) => e.id === id))
      .filter(Boolean);
  });

  const activeItemsPayload = computed(() => {
    if (!optShowItems.value) return [];
    const itemMap = {
      the_doi_ten: { id: 'the_doi_ten', name: 'Thẻ Đổi Tên', image: '/data/items/the_doi_ten.png', qty: Number(theDoiTenQty.value) },
      da_quy: { id: 'da_quy', name: 'Đá Quý', image: '/data/items/da_quy.png', qty: Number(daQuyQty.value) },
      gts_xanh: { id: 'gts_xanh', name: 'Giấy Tuyệt Sắc Xanh', image: '/data/items/gts_xanh.png', qty: Number(gtsXanhQty.value) },
      gts_hong: { id: 'gts_hong', name: 'Giấy Tuyệt Sắc Hồng', image: '/data/items/gts_hong.png', qty: Number(gtsHongQty.value) },
    };
    const list = [];
    for (const key of normalizeBagItemOrder(bagItemOrder.value)) {
      const item = itemMap[key];
      if (itemVis[key] !== false && item && item.qty > 0) {
        list.push(item);
      }
    }
    return list;
  });

  // Cache exact backend-measured inline_top_cols keyed by (baseN + showProfile + top items + spacing)
  const measuredInlineTop = reactive({ key: '', cols: null });

  const inlineTopStateKey = computed(() =>
    JSON.stringify([
      Math.max(5, Math.min(32, Number(baseN.value) || 16)),
      Boolean(hasActiveProfileData.value),
      activeTopTinh.value.map((t) => [t.uid, t.image || '', Number(t.aspect) || 0]),
      activeVipPayload.value ? [activeVipPayload.value.image || '', activeVipPayload.value.text || ''] : null,
      activeRankTagPayload.value ? activeRankTagPayload.value.id : '',
      activeEffects.value.map((e) => [e.id, e.image || '']),
      activeEvoWheels.value.map((w) => [w.uid, w.image || '']),
      activeItemsPayload.value.map((it) => [it.id, it.qty]),
      [...topZoneOrder.value],
      Number(cfg.cardWidth) || 225,
      Number(cfg.blockGapPx ?? 9),
    ])
  );

  function setMeasuredInlineTopCols(stateKey, cols) {
    if (!stateKey || !Number.isFinite(Number(cols))) return;
    measuredInlineTop.key = stateKey;
    measuredInlineTop.cols = Math.max(0, Math.trunc(Number(cols)));
  }

  function calcInlineColsForN(nVal) {
    const n = Math.max(5, Math.min(32, Number(nVal) || 16));
    if (
      n === Math.max(5, Math.min(32, Number(baseN.value) || 16)) &&
      measuredInlineTop.key &&
      measuredInlineTop.key === inlineTopStateKey.value &&
      measuredInlineTop.cols !== null
    ) {
      return measuredInlineTop.cols;
    }
    return computeInlineTopCols(nVal, {
      activeTop: activeTopTinh.value,
      activeVip: activeVipPayload.value,
      activeRankTag: activeRankTagPayload.value,
      activeEffCount: activeEffects.value.length,
      activeWheelsCount: activeEvoWheels.value.length,
      activeBagItemsCount: activeItemsPayload.value.length,
      topZoneOrder: topZoneOrder.value,
      optShowProfile: hasActiveProfileData.value,
      cardWidth: cfg.cardWidth,
      blockGapPx: cfg.blockGapPx,
    });
  }

  const layoutGeoOpts = computed(() => ({
    showProfile: hasActiveProfileData.value,
    activeTop: activeTopTinh.value,
    activeVip: activeVipPayload.value,
    activeRankTag: activeRankTagPayload.value,
    activeEffCount: activeEffects.value.length,
    activeWheelsCount: activeEvoWheels.value.length,
    activeBagItemsCount: activeItemsPayload.value.length,
    topZoneOrder: topZoneOrder.value,
    cardWidth: cfg.cardWidth,
    blockGapPx: cfg.blockGapPx,
    rowGapPx: cfg.rowGapPx,
    tltGapPx: cfg.tltGapPx,
    outerMarginPx: cfg.outerMarginPx,
    hasTopBanner: Boolean(optTopBannerProfile.value && profile.full_screen_url),
    uaThichCount: activeUaThich.value.length,
    tltHorizontal: Boolean(optTltHorizontal.value),
  }));

  const maxHorizontalTltCount = computed(() => computeMaxHorizontalTltCount(baseN.value));

  const inlineTopCols = computed(() => calcInlineColsForN(baseN.value));

  const skinLayoutSplit = computed(() =>
    splitSkinsForLayout(
      activeSkins.value,
      baseN.value,
      hasActiveProfileData.value,
      inlineTopCols.value
    )
  );

  const visualSkinRows = computed(() =>
    buildVisualSkinRows(skinLayoutSplit.value, hasActiveProfileData.value)
  );

  const totalEligiblePoolCount = computed(
    () => activeSkins.value.length + eligibleHiddenSkins.value.length
  );

  // Count of valid catalog skins passing current Tier A / minEvoLevel filter (for Hub display)
  const eligibleCatalogSkinCount = computed(
    () =>
      skins.value.filter(
        (s) => (s.matched !== false || Boolean(s.library_id)) && isSkinEligibleByFilter(s)
      ).length
  );

  const quickChipsForCurrentShape = computed(() =>
    getQuickChipsForShape(frameShape.value, layoutGeoOpts.value)
  );

  function getLayoutCandidatesForShape(shapeMode = frameShape.value, extraOpts = {}) {
    return generateLayoutCandidates(shapeMode, { ...layoutGeoOpts.value, ...extraOpts });
  }

  const validExactFitSliderSteps = computed(() => {
    const poolMax = totalEligiblePoolCount.value;
    if (poolMax <= 0) return [];
    let cands = generateLayoutCandidates(frameShape.value, layoutGeoOpts.value).filter(
      (c) => c.skinSlots <= poolMax
    );
    if (cands.length === 0) {
      cands = generateLayoutCandidates('tu_dong', layoutGeoOpts.value).filter(
        (c) => c.skinSlots <= poolMax
      );
    }
    return cands;
  });

  const currentLayoutRowsCount = computed(() => {
    const sp = skinLayoutSplit.value;
    if (hasActiveProfileData.value) {
      return (sp.r1Skins.length > 0 ? 1 : 0) + (sp.r2Skins.length > 0 ? 1 : 0) + sp.fullRows.length;
    }
    return sp.fullRows.length;
  });

  const currentShapeLabel = computed(() => getShapeLabel(frameShape.value));

  function computeDiscountedTotal(baseTotal, discount) {
    const base = Math.max(0, Math.trunc(Number(baseTotal || 0)));
    if (base <= 0 || !discount) return base;
    if (discount.type === 'percent') {
      const pct = Math.max(0, Math.min(100, Number(discount.value || 0)));
      return Math.max(0, Math.round((base * (100 - pct)) / 100));
    }
    if (discount.type === 'fixed') {
      return Math.max(0, base - Math.max(0, Math.trunc(Number(discount.value || 0))));
    }
    return base;
  }

  function parseLocalDateTimeMs(str) {
    const s = String(str || '').trim();
    if (!s) return 0;
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s);
    if (!m) return 0;
    return new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6])
    ).getTime();
  }

  function buildBillingPreview({ isReedit = Boolean(accountId.value), skinCount = activeSkins.value.length } = {}) {
    const auth = useAuthStore();
    const q = auth.quota || {};
    const isAdmin = Boolean(auth.isAdmin || q.is_admin);
    const limitEnabled = Boolean(q.limit_enabled);
    const credits = Math.max(0, Number(q.poster_credits || 0));
    const balanceVnd = Math.max(0, Math.trunc(Number(q.balance_vnd || 0)));
    const activeDiscount = isAdmin ? null : q.active_discount || null;
    const count = Math.max(1, Math.trunc(Number(skinCount || 0)));

    if (!isReedit) {
      const unitPriceVnd = Math.max(0, Math.trunc(Number(q.render_price_vnd || 0)));
      const baseTotalVnd = count * unitPriceVnd;
      const finalVnd = computeDiscountedTotal(baseTotalVnd, activeDiscount);
      const needsPay = limitEnabled && !isAdmin;
      return {
        isReedit: false,
        isAdmin,
        limitEnabled,
        hasDailyFree: false,
        dailyRemaining: 0,
        credits,
        balanceVnd,
        activeDiscount,
        skinCount: count,
        paidBaseline: 0,
        diffSkins: count,
        deltaSkins: count,
        unitPriceVnd,
        baseTotalVnd,
        finalVnd,
        needsPay,
        canChoosePayment: needsPay,
        canUseCredit: needsPay && credits > 0,
        canUseWallet: needsPay && unitPriceVnd > 0 && balanceVnd >= finalVnd,
        walletShortfall: needsPay && unitPriceVnd > 0 ? Math.max(0, finalVnd - balanceVnd) : 0,
        editLimitReached: false,
        editExpired: false,
        editRemainingMs: 0,
        maxEdits: Number(q.free_edit_max_count ?? 1),
        editCount: 0,
        editWindowHours: Number(q.free_edit_window_hours ?? 24),
      };
    }

    const paidBaseline = Math.max(0, Number(orderBilling.paidImageCount || 0));
    const diffSkins = count - paidBaseline;
    const deltaSkins = Math.max(0, diffSkins);
    const unitPriceVnd = Math.max(
      0,
      Math.trunc(
        Number(orderBilling.unitPriceVnd > 0 ? orderBilling.unitPriceVnd : q.render_price_vnd || 0)
      )
    );
    const baseTotalVnd = deltaSkins * unitPriceVnd;
    const finalVnd = baseTotalVnd;
    const maxEdits = Math.max(0, Number(q.free_edit_max_count ?? 1));
    const editWindowHours = Math.max(1, Number(q.free_edit_window_hours ?? 24));
    const editCount = Math.max(0, Number(orderBilling.editCount || 0));
    const expMs = parseLocalDateTimeMs(orderBilling.editExpiresAt);
    const remainingMs = expMs > 0 ? Math.max(0, expMs - Date.now()) : 0;
    const editExpired = Boolean(limitEnabled && !isAdmin && expMs > 0 && remainingMs <= 0);
    const editLimitReached = Boolean(limitEnabled && !isAdmin && editCount >= maxEdits);
    const needsPay = Boolean(
      limitEnabled && !isAdmin && deltaSkins > 0 && (unitPriceVnd > 0 || credits > 0)
    );

    return {
      isReedit: true,
      isAdmin,
      limitEnabled,
      hasDailyFree: false,
      dailyRemaining: 0,
      credits,
      balanceVnd,
      activeDiscount: null,
      skinCount: count,
      paidBaseline,
      diffSkins,
      deltaSkins,
      unitPriceVnd,
      baseTotalVnd,
      finalVnd,
      needsPay,
      canChoosePayment: needsPay,
      canUseCredit: needsPay && credits > 0,
      canUseWallet: needsPay && unitPriceVnd > 0 && balanceVnd >= finalVnd,
      walletShortfall: needsPay && unitPriceVnd > 0 ? Math.max(0, finalVnd - balanceVnd) : 0,
      editLimitReached,
      editExpired,
      editRemainingMs: remainingMs,
      maxEdits,
      editCount,
      editWindowHours,
    };
  }

  const editBillingPreview = computed(() =>
    buildBillingPreview({ isReedit: Boolean(accountId.value), skinCount: activeSkins.value.length })
  );

  const hubBillingPreview = computed(() =>
    buildBillingPreview({ isReedit: false, skinCount: activeSkins.value.length })
  );

  const formulaLabel = computed(() => {
    const n = Math.max(5, Math.min(32, Number(baseN.value) || 16));
    if (hasActiveProfileData.value) {
      return `${n} - ${n + 3} - ${n + 4}`;
    }
    return `${n + 4} cột đều`;
  });

  const limitValidation = computed(() => {
    if (layoutMode.value !== 'limit') {
      return { exceeded: false, limitNum: 0, detected: skins.value.length };
    }
    const raw = String(targetLimit.value ?? '').trim();
    if (!raw) return { exceeded: false, limitNum: 0, detected: skins.value.length };
    const limitNum = parseInt(raw, 10);
    if (!Number.isFinite(limitNum) || limitNum <= 0) {
      return { exceeded: false, limitNum: 0, detected: skins.value.length };
    }
    const eligibleCount = skins.value.filter((s) => isSkinEligibleByFilter(s)).length;
    return {
      exceeded: eligibleCount > 0 && limitNum > eligibleCount,
      limitNum,
      detected: eligibleCount,
    };
  });

  const downloadPosterUrl = computed(() => {
    if (!lastExportUrl.value) return '';
    const fmt = String(cfg.format || 'jpg').toLowerCase();
    const clean = sanitizeDownloadName(
      (accountName.value || 'AoV_Anh').replace(/\.(png|jpe?g|webp)$/i, '')
    );
    const filename = `${clean}.${fmt}`;
    const sep = lastExportUrl.value.includes('?') ? '&' : '?';
    return `${lastExportUrl.value}${sep}dl=${encodeURIComponent(filename)}&fmt=${encodeURIComponent(fmt)}&t=${lastPosterMeta.stamp || Date.now()}`;
  });

  const downloadPosterFilename = computed(() => {
    const fmt = String(cfg.format || 'jpg').toLowerCase();
    const clean = sanitizeDownloadName(
      (accountName.value || 'AoV_Anh').replace(/\.(png|jpe?g|webp)$/i, '')
    );
    return `${clean}.${fmt}`;
  });

  // Undo / Redo Snapshot Helpers
  function captureEditorSnapshot() {
    return JSON.stringify({
      skins: skins.value,
      topTinh: topTinh.value,
      evoWheels: evoWheels.value,
      uaThich: uaThich.value,
      optTltHorizontal: optTltHorizontal.value,
      selectedEffectIds: selectedEffectIds.value,
      optVipCard: optVipCard.value,
      vipQh: vipQh.value,
      rankTag: rankTag.value,
      baseN: baseN.value,
      frameShape: frameShape.value,
      topZoneOrder: [...topZoneOrder.value],
      bagItemOrder: [...bagItemOrder.value],
      optShowItems: optShowItems.value,
      daQuyQty: daQuyQty.value,
      theDoiTenQty: theDoiTenQty.value,
      gtsXanhQty: gtsXanhQty.value,
      gtsHongQty: gtsHongQty.value,
      itemVis: { ...itemVis },
    });
  }

  function applyEditorSnapshot(rawJson) {
    let snap;
    try {
      snap = JSON.parse(rawJson);
    } catch {
      return;
    }
    if (!snap || typeof snap !== 'object') return;
    skins.value = snap.skins || [];
    topTinh.value = snap.topTinh || [];
    evoWheels.value = snap.evoWheels || [];
    uaThich.value = snap.uaThich || [];
    if (snap.optTltHorizontal !== undefined) {
      optTltHorizontal.value = Boolean(snap.optTltHorizontal);
    }
    selectedEffectIds.value = snap.selectedEffectIds || [];
    optVipCard.value = Boolean(snap.optVipCard);
    vipQh.value = String(snap.vipQh ?? '');
    if (snap.rankTag !== undefined) rankTag.value = String(snap.rankTag || '');
    if (Number.isFinite(Number(snap.baseN)) && Number(snap.baseN) >= 5) {
      baseN.value = Number(snap.baseN);
    }
    if (snap.frameShape) {
      frameShape.value = normalizeFrameShape(snap.frameShape);
    }
    if (Array.isArray(snap.topZoneOrder)) {
      topZoneOrder.value = normalizeTopZoneOrder(snap.topZoneOrder);
    }
    if (Array.isArray(snap.bagItemOrder)) {
      bagItemOrder.value = normalizeBagItemOrder(snap.bagItemOrder);
    }
    if (snap.optShowItems !== undefined) {
      optShowItems.value = Boolean(snap.optShowItems);
    }
    if (snap.daQuyQty !== undefined) {
      daQuyQty.value = snap.daQuyQty;
    }
    if (snap.theDoiTenQty !== undefined) {
      theDoiTenQty.value = snap.theDoiTenQty;
    }
    if (snap.gtsXanhQty !== undefined) {
      gtsXanhQty.value = snap.gtsXanhQty;
    }
    if (snap.gtsHongQty !== undefined) {
      gtsHongQty.value = snap.gtsHongQty;
    }
    if (snap.itemVis && typeof snap.itemVis === 'object') {
      itemVis = { ...snap.itemVis };
    }
  }

  function pushUndoSnapshot() {
    editorUndoStack.value.push(captureEditorSnapshot());
    if (editorUndoStack.value.length > 60) {
      editorUndoStack.value.shift();
    }
    editorRedoStack.value = [];
  }

  function undoEditor() {
    const ui = useUiStore();
    if (editorUndoStack.value.length === 0) return;
    editorRedoStack.value.push(captureEditorSnapshot());
    const prev = editorUndoStack.value.pop();
    applyEditorSnapshot(prev);
    ui.showToast('↩️ Đã hoàn tác thao tác.');
  }

  function redoEditor() {
    const ui = useUiStore();
    if (editorRedoStack.value.length === 0) return;
    editorUndoStack.value.push(captureEditorSnapshot());
    const next = editorRedoStack.value.pop();
    applyEditorSnapshot(next);
    ui.showToast('↪️ Đã làm lại thao tác.');
  }

  function syncActiveSessionSkinsFromCatalog() {
    const cat = useCatalogStore();
    skins.value = skins.value.map((sk) => {
      const lib = sk.library_id ? cat.skinsById.get(sk.library_id) : null;
      if (!lib) return sk;
      const resolvedEvoLvl =
        Number.isFinite(Number(sk.evo_level)) && Number(sk.evo_level) >= 1
          ? Number(sk.evo_level)
          : lib.evo_level;
      return {
        ...sk,
        name: lib.name || sk.name,
        tier: lib.tier ?? sk.tier,
        yellow_ss_tag: Boolean(lib.yellow_ss_tag),
        learned_order: lib.learned_order ?? sk.learned_order,
        image: lib.image || sk.image,
        ...(resolvedEvoLvl ? { evo_level: resolvedEvoLvl } : {}),
      };
    });
  }

  function sortSkinsByLearnedRules() {
    const cat = useCatalogStore();
    syncActiveSessionSkinsFromCatalog();
    skins.value = sortSkinsList(skins.value, cat.catalogContext);
  }

  function recalculateLayoutBaseN() {
    if (layoutMode.value === 'formula') {
      if (formulaPreset.value === 'custom') {
        baseN.value = Math.max(5, Math.min(32, Number(customBaseN.value) || 16));
      } else {
        baseN.value = Math.max(5, Math.min(32, Number(formulaPreset.value) || 16));
      }
      return;
    }
    const curCount = activeSkins.value.length;
    if (curCount <= 0) {
      baseN.value = 12;
      return;
    }
    const snap = snapToExactFitLayout(curCount, frameShape.value, layoutGeoOpts.value);
    if (snap && snap.baseN) {
      baseN.value = snap.baseN;
    } else {
      baseN.value = autoCalculateOptimalBaseN(
        curCount,
        hasActiveProfileData.value,
        frameShape.value,
        calcInlineColsForN,
        layoutGeoOpts.value
      );
    }
  }

  /**
   * Trims or fills active skins (without pushing undo) so activeSkins.length === exactTarget
   * while preserving user's existing active ordering.
   */
  function adjustActiveSkinCountNoUndo(
    exactTarget,
    { preserveOrder = true, protectUids = [] } = {}
  ) {
    const cat = useCatalogStore();
    const desired = Math.max(0, Math.trunc(Number(exactTarget || 0)));
    const cur = activeSkins.value.length;
    if (desired === cur) return;

    const protectSet = new Set(Array.isArray(protectUids) ? protectUids.filter(Boolean) : []);

    if (desired < cur) {
      let toRemove = cur - desired;
      for (let i = skins.value.length - 1; i >= 0 && toRemove > 0; i--) {
        const sk = skins.value[i];
        if (sk.selected === false) continue;
        if (protectSet.has(sk.uid)) continue;
        if (isProtectedVipSkin(sk, cat.skinTags)) continue;
        sk.selected = false;
        toRemove--;
      }
      for (let i = skins.value.length - 1; i >= 0 && toRemove > 0; i--) {
        const sk = skins.value[i];
        if (sk.selected === false) continue;
        if (protectSet.has(sk.uid)) continue;
        sk.selected = false;
        toRemove--;
      }
      for (let i = skins.value.length - 1; i >= 0 && toRemove > 0; i--) {
        const sk = skins.value[i];
        if (sk.selected === false) continue;
        sk.selected = false;
        toRemove--;
      }
    } else {
      const need = desired - cur;
      const pool = sortSkinsList(eligibleHiddenSkins.value, cat.catalogContext);
      const toAdd = pool.slice(0, need);
      if (preserveOrder && toAdd.length > 0) {
        const addSet = new Set(toAdd.map((s) => s.uid));
        for (const sk of toAdd) {
          sk.selected = true;
          sk.manual_excluded = false;
          sk.manual_restored = true;
        }
        // Append newly restored skins to the end of active list so existing order is untouched
        const activeRest = skins.value.filter((s) => s.selected !== false && !addSet.has(s.uid));
        const hiddenRest = skins.value.filter((s) => s.selected === false);
        skins.value = [...activeRest, ...toAdd, ...hiddenRest];
      } else {
        for (const sk of toAdd) {
          sk.selected = true;
          sk.manual_excluded = false;
          sk.manual_restored = true;
        }
        sortSkinsByLearnedRules();
      }
    }
  }

  /**
   * Keeps the current Form (baseN) intact and guarantees 0 trailing empty slots on the last row:
   * - If the last row is nearly full (missing <= 40% of a row), prefers filling from eligible hidden skins
   *   as long as total does NOT exceed paidImageCount when editing a saved/paid order.
   * - Otherwise trims trailing uneven skins cleanly from the end (protecting newly added skins if specified).
   */
  function fitLastRowKeepingCurrentForm({
    pushUndo = false,
    notify = false,
    protectUids = [],
    overrideInlineTopCols = null,
  } = {}) {
    const curCount = activeSkins.value.length;
    if (curCount <= 0) return { action: 'none', alreadyFit: true, delta: 0, before: 0, after: 0 };

    const n = Math.max(5, Math.min(32, Number(baseN.value) || 16));
    const showProf = hasActiveProfileData.value;
    const inlineK = showProf
      ? overrideInlineTopCols !== null && Number.isFinite(Number(overrideInlineTopCols))
        ? Math.max(0, Math.trunc(Number(overrideInlineTopCols)))
        : calcInlineColsForN(n)
      : 0;
    const paidCap =
      accountId.value && Number(orderBilling.paidImageCount || 0) > 0
        ? Number(orderBilling.paidImageCount)
        : Infinity;

    const plan = computeKeepFormLastRowPlan({
      activeCount: curCount,
      eligibleHiddenCount: eligibleHiddenSkins.value.length,
      baseN: n,
      showProfile: showProf,
      inlineTopCols: inlineK,
      paidCap,
    });

    if (plan.action === 'none' || plan.targetCount === curCount || plan.targetCount <= 0) {
      return { action: 'none', alreadyFit: plan.alreadyFit, delta: 0, before: curCount, after: curCount };
    }

    if (pushUndo) {
      pushUndoSnapshot();
    }
    adjustActiveSkinCountNoUndo(plan.targetCount, { preserveOrder: true, protectUids });
    const after = activeSkins.value.length;
    const delta = Math.abs(after - curCount);

    if (notify && delta > 0) {
      const ui = useUiStore();
      const msg =
        plan.action === 'fill'
          ? `Đã tự bù ${delta} skin dự bị cho khít hàng cuối (${after} tấm).`
          : `Đã tự cắt ${delta} skin lẻ ở hàng cuối cho khít bố cục (${after} tấm).`;
      ui.showToast(msg, { undoHandler: () => undoEditor() });
    }

    return { action: plan.action, alreadyFit: true, delta, before: curCount, after };
  }

  /**
   * Guarantees 100% exact-fit layout (zero empty trailing slots) for current activeSkins or targetMax.
   */
  function enforceExactFitLayout({
    shape = frameShape.value,
    targetMax = null,
    preserveOrder = true,
  } = {}) {
    const normShape = normalizeFrameShape(shape);
    frameShape.value = normShape;
    const cap =
      targetMax !== null && targetMax !== undefined
        ? Math.min(totalEligiblePoolCount.value, Math.max(0, Math.trunc(Number(targetMax))))
        : activeSkins.value.length;
    if (cap <= 0) return null;

    const snap = snapToExactFitLayout(cap, normShape, layoutGeoOpts.value);
    if (!snap) return null;
    baseN.value = snap.baseN;
    adjustActiveSkinCountNoUndo(snap.skinSlots, { preserveOrder });
    return snap;
  }

  function applyTltFilterAndHorizontalBalance() {
    const minWr = Number(minTLTPct.value || 50);
    for (const u of uaThich.value) {
      if (u.manual_excluded) {
        u.selected = false;
        continue;
      }
      if (u.manual_restored) {
        u.selected = true;
        continue;
      }
      if (optAutoTLT.value && u.win_rate != null && Number.isFinite(Number(u.win_rate))) {
        u.selected = Number(u.win_rate) >= minWr;
      } else {
        u.selected = true;
      }
    }

    if (optTltHorizontal.value) {
      const cap = computeMaxHorizontalTltCount(baseN.value);
      const restored = [];
      const autoEligible = [];
      for (let i = 0; i < uaThich.value.length; i++) {
        const u = uaThich.value[i];
        if (!u.selected) continue;
        if (u.manual_restored) {
          restored.push({ u, idx: i });
        } else {
          autoEligible.push({ u, idx: i });
        }
      }

      const remainingSlots = Math.max(0, cap - restored.length);
      if (autoEligible.length > remainingSlots) {
        const ranked = [...autoEligible].sort((a, b) => {
          const ma = a.u.matches != null && Number.isFinite(Number(a.u.matches)) ? Number(a.u.matches) : -1;
          const mb = b.u.matches != null && Number.isFinite(Number(b.u.matches)) ? Number(b.u.matches) : -1;
          if (mb !== ma) return mb - ma;
          return a.idx - b.idx;
        });
        const keepSet = new Set(ranked.slice(0, remainingSlots).map((x) => x.u.uid));
        for (const { u } of autoEligible) {
          u.selected = keepSet.has(u.uid);
        }
      }
    }
  }

  function setTltHorizontal(enabled) {
    const next = Boolean(enabled);
    if (optTltHorizontal.value === next) return;
    pushUndoSnapshot();
    optTltHorizontal.value = next;
    if (next) {
      const hasAnyMatches = uaThich.value.some(
        (u) => u.matches != null && Number.isFinite(Number(u.matches))
      );
      if (hasAnyMatches) {
        const indexed = uaThich.value.map((u, idx) => ({ u, idx }));
        indexed.sort((a, b) => {
          const ma = a.u.matches != null && Number.isFinite(Number(a.u.matches)) ? Number(a.u.matches) : -1;
          const mb = b.u.matches != null && Number.isFinite(Number(b.u.matches)) ? Number(b.u.matches) : -1;
          if (mb !== ma) return mb - ma;
          return a.idx - b.idx;
        });
        uaThich.value = indexed.map((x) => x.u);
      }
    }
    applyTltFilterAndHorizontalBalance();
  }

  watch(baseN, () => {
    if (optTltHorizontal.value && uaThich.value.length > 0) {
      applyTltFilterAndHorizontalBalance();
    }
  });

  function applyAutoFiltersAndLimit() {
    const minEvo = getEffectiveMinEvoLevel();

    // Filter TLT (includes Hub % filter + horizontal auto-balance when enabled)
    applyTltFilterAndHorizontalBalance();

    // Sync fresh tier / learned_order / evo_level from Kho before checking show/hide conditions
    syncActiveSessionSkinsFromCatalog();

    // Base eligibility filter (EVO min level & Tier A filter ALWAYS enforced consistently)
    for (const sk of skins.value) {
      if (sk.manual_excluded) {
        sk.selected = false;
        continue;
      }
      const isLowTier = sk.tier === 'A' || Boolean(sk.is_low_tier);
      if (isLowTier && !optKeepLowSkin.value) {
        sk.selected = false;
        continue;
      }
      if (isEvoSkin(sk) && sk.evo_unverified && !sk.from_evo_screen && !sk.manual_restored) {
        sk.selected = false;
        continue;
      }
      if (isEvoSkin(sk) && resolveSkinEvoLevel(sk) < minEvo) {
        sk.selected = false;
        continue;
      }
      if (sk.manual_restored) {
        sk.selected = true;
        continue;
      }
      sk.selected = true;
    }

    // Sort AFTER selection so applySkinClusters() clusters only visible skins (sk.selected !== false)
    sortSkinsByLearnedRules();

    // Target skin limit + 100% exact-fit row snapping (zero trailing gaps!)
    if (layoutMode.value === 'limit') {
      const curActive = skins.value.filter((s) => s.selected !== false);
      const rawLim = parseInt(String(targetLimit.value || '').trim(), 10);
      const maxCap =
        Number.isFinite(rawLim) && rawLim > 0 ? Math.min(curActive.length, rawLim) : curActive.length;

      if (maxCap > 0) {
        const snap = snapToExactFitLayout(maxCap, frameShape.value, layoutGeoOpts.value);
        if (snap) {
          baseN.value = snap.baseN;
          adjustActiveSkinCountNoUndo(snap.skinSlots, { preserveOrder: false });
          return;
        }
      }
      if (Number.isFinite(rawLim) && rawLim > 0 && curActive.length > rawLim) {
        adjustActiveSkinCountNoUndo(rawLim, { preserveOrder: false });
      }
      recalculateLayoutBaseN();
      return;
    }

    // Fixed formula mode: still trim any uneven trailing cards if > 1 row so rows stay 100% exact-fit
    recalculateLayoutBaseN();
    const curLen = activeSkins.value.length;
    if (curLen > 0) {
      const n = Math.max(5, Math.min(32, Number(baseN.value) || 16));
      const fullCols = n + 4;
      if (hasActiveProfileData.value) {
        const topCap = n + Math.max(0, n + 3 - inlineTopCols.value);
        if (curLen > topCap) {
          const fullRowsCnt = Math.floor((curLen - topCap) / fullCols);
          const exactFitLen = topCap + fullRowsCnt * fullCols;
          if (exactFitLen < curLen) {
            adjustActiveSkinCountNoUndo(exactFitLen, { preserveOrder: false });
          }
        }
      } else if (curLen >= fullCols) {
        const exactFitLen = Math.floor(curLen / fullCols) * fullCols;
        if (exactFitLen < curLen) {
          adjustActiveSkinCountNoUndo(exactFitLen, { preserveOrder: false });
        }
      }
    }
  }

  function resetHubSessionState({ clearPosterPreview = false } = {}) {
    clearHdUpgradeQueue();
    if (!scanProgress.active) {
      clearScanFeedback();
    }
    isEditingSavedAccount.value = false;
    accountId.value = '';
    accountName.value = '';
    Object.assign(orderBilling, {
      paidImageCount: 0,
      unitPriceVnd: 0,
      paidTotalVnd: 0,
      editCount: 0,
      editExpiresAt: '',
    });
    skins.value = [];
    topTinh.value = [];
    evoWheels.value = [];
    uaThich.value = [];
    selectedEffectIds.value = [];
    missingEffects.value = [];
    newlyUnmatched.value = [];
    waveAccs.wave_liliana = false;
    waveAccs.wave_sinestrea = false;
    waveAccs.wave_yena = false;

    daQuyQty.value = 0;
    theDoiTenQty.value = 0;
    gtsXanhQty.value = 0;
    gtsHongQty.value = 0;
    optShowItems.value = true;
    itemVis.da_quy = true;
    itemVis.the_doi_ten = true;
    itemVis.gts_xanh = false;
    itemVis.gts_hong = false;
    topZoneOrder.value = [...DEFAULT_TOP_ZONE_ORDER];
    bagItemOrder.value = [...DEFAULT_BAG_ITEM_ORDER];

    optVipCard.value = false;
    vipQh.value = '';
    rankTag.value = '';
    optTltHorizontal.value = false;
    optAutoGold.value = false;
    goldManual.value = '';
    detectedGold.value = '';
    optAutoQH.value = false;
    qhManual.value = '';
    detectedQH.value = '';
    optPrintMemo.value = false;
    optTopBannerProfile.value = false;
    optCustomAvatar.value = false;
    targetLimit.value = '';
    cfg.bigSSSLogo = false;

    Object.assign(profile, {
      full_screen_url: '',
      avatar_url: '',
      custom_avatar_url: '',
      scanned_avatar_url: '',
      rank_url: '',
      rank_full_url: '',
      rank_stars: '',
      heroes_count: '',
      skins_count: '',
      gold_text: '',
      qh_text: '',
    });

    editorUndoStack.value = [];
    editorRedoStack.value = [];

    if (clearPosterPreview) {
      lastExportUrl.value = '';
      lastPosterMeta.width = 0;
      lastPosterMeta.height = 0;
      lastPosterMeta.formula = '';
    }
  }

  // Silent background Phase-2 HD upgrade queue (only for poster-cropped images: profile, ua_thich, top_tinh, evo_screen, admin unmatched)
  const HD_UPGRADE_TYPES = new Set(['profile', 'ua_thich', 'top_tinh', 'evo_screen']);
  let hdUpgradeToken = 0;
  let hdUpgradePending = [];
  let hdUpgradePromise = null;

  function clearHdUpgradeQueue() {
    hdUpgradeToken += 1;
    for (const it of hdUpgradePending) it.file = null;
    hdUpgradePending = [];
    hdUpgradePromise = null;
  }

  function hasAnyLiveItemsForSource(item) {
    if (item.mode === 'profile') return Boolean(profile.full_screen_url || profile.avatar_url || profile.rank_url);
    if (item.mode === 'ua_thich') return uaThich.value.length > 0;
    if (item.mode === 'top_tinh') return topTinh.value.length > 0;
    if (item.mode === 'evo_screen') return evoWheels.value.length > 0;
    if (item.wantUnmatched) return skins.value.some((s) => !s.library_id);
    return false;
  }

  function upgradeListImagesInPlace(localList, hdList, sourceKey, maxDist, extraUpdater = null) {
    if (!Array.isArray(hdList) || hdList.length === 0 || !Array.isArray(localList) || localList.length === 0) return;
    const usedUids = new Set();
    for (const hd of hdList) {
      if (!hd || !hd.image) continue;
      let bestItem = null;
      let bestScore = Infinity;
      for (const loc of localList) {
        if (!loc || usedUids.has(loc.uid)) continue;
        const sameSrc = Boolean(sourceKey && loc._hd_src === sourceKey);
        let dist = 999;
        if (loc.dedup_vec && hd.dedup_vec) {
          dist = vecL1Dist(loc.dedup_vec, hd.dedup_vec);
        } else if (sameSrc) {
          dist = 0;
        }
        if (dist > maxDist) continue;
        const rankScore = dist + (sameSrc ? 0 : 8);
        if (rankScore < bestScore) {
          bestScore = rankScore;
          bestItem = loc;
        }
      }
      if (bestItem) {
        usedUids.add(bestItem.uid);
        bestItem.image = hd.image;
        if (hd.dedup_vec) bestItem.dedup_vec = hd.dedup_vec;
        if (typeof extraUpdater === 'function') extraUpdater(bestItem, hd);
      }
    }
  }

  function applyHdUpgradeResult(res, sourceKey, { wantUnmatched = false } = {}) {
    if (!res || !res.ok) return;

    if (res.profile) {
      for (const k of ['full_screen_url', 'rank_url', 'rank_full_url']) {
        if (res.profile[k]) profile[k] = res.profile[k];
      }
      if (res.profile.avatar_url) {
        profile.scanned_avatar_url = res.profile.avatar_url;
        if (!optCustomAvatar.value || !profile.custom_avatar_url) {
          profile.avatar_url = res.profile.avatar_url;
        }
      }
    }

    if (Array.isArray(res.ua_thich)) {
      upgradeListImagesInPlace(uaThich.value, res.ua_thich, sourceKey, 18.0, (loc, hd) => {
        if (loc.win_rate == null && hd.win_rate != null) loc.win_rate = hd.win_rate;
        if (loc.matches == null && hd.matches != null) loc.matches = hd.matches;
      });
    }

    if (Array.isArray(res.top_tinh)) {
      upgradeListImagesInPlace(topTinh.value, res.top_tinh, sourceKey, 16.0);
    }

    if (res.evo_wheel) {
      const wheels = Array.isArray(res.evo_wheel) ? res.evo_wheel : [res.evo_wheel];
      upgradeListImagesInPlace(evoWheels.value, wheels, sourceKey, 15.0);
    }

    if (wantUnmatched && Array.isArray(res.skins)) {
      const hdUnmatched = res.skins.filter((s) => s && !s.matched && !s.library_id && s.image);
      const localUnmatched = skins.value.filter((s) => s && !s.library_id);
      upgradeListImagesInPlace(localUnmatched, hdUnmatched, sourceKey, 16.0, (loc) => {
        const nu = newlyUnmatched.value.find((x) => x.uid === loc.uid);
        if (nu) nu.image = loc.image;
      });
    }
  }

  function startSilentHdUpgradeQueue(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    hdUpgradePending.push(...items);
    if (hdUpgradePromise) return;

    const myToken = hdUpgradeToken;
    hdUpgradePromise = (async () => {
      try {
        while (hdUpgradePending.length > 0) {
          if (myToken !== hdUpgradeToken) return;
          const item = hdUpgradePending.shift();
          if (!item || !item.file) continue;
          const fileRef = item.file;
          item.file = null;
          if (!hasAnyLiveItemsForSource(item)) continue;

          try {
            const buf = await prepareUploadImageBuffer(fileRef, {
              maxLongEdge: 2200,
              quality: 0.92,
              skipBelowBytes: 800_000,
              keepSingleCard: false,
            });
            if (myToken !== hdUpgradeToken) return;
            const res = await scanSingleBuffer(buf, `mode=${encodeURIComponent(item.mode)}&currency=0`);
            if (myToken !== hdUpgradeToken) return;
            applyHdUpgradeResult(res, item.sourceKey, { wantUnmatched: item.wantUnmatched });
          } catch {
            // Non-fatal: Phase-1 crop remains usable on the poster
          }
        }
      } finally {
        if (myToken === hdUpgradeToken) {
          hdUpgradePromise = null;
        }
      }
    })();
  }

  async function waitForPendingHdUpgrades() {
    if (!hdUpgradePromise && hdUpgradePending.length === 0) return;
    const ui = useUiStore();
    const pendingCount = hdUpgradePending.length + (hdUpgradePromise ? 1 : 0);
    ui.showToast(`⏳ Đang hoàn tất nâng nét HD cho ${pendingCount} ảnh trước khi ghép...`);
    try {
      while (hdUpgradePromise) {
        await hdUpgradePromise;
      }
    } catch {
      // ignore
    }
  }

  function mergeOneScanResult(res, reportBatch, unmatchedCollector, missingEffCollector, { sourceKey = '' } = {}) {
    if (!res || !res.ok) return { hadUnmatched: false };
    let hadUnmatched = false;
    const ui = useUiStore();

    if (res.profile) {
      for (const k of ['full_screen_url', 'rank_url', 'rank_full_url', 'heroes_count', 'skins_count']) {
        if (res.profile[k]) profile[k] = res.profile[k];
      }
      if (res.profile.avatar_url) {
        profile.scanned_avatar_url = res.profile.avatar_url;
        if (!optCustomAvatar.value || !profile.custom_avatar_url) {
          profile.avatar_url = res.profile.avatar_url;
        }
      }
    }

    if (res.currency) {
      if (res.currency.gold_text && !detectedGold.value) {
        detectedGold.value = res.currency.gold_text;
        profile.gold_text = res.currency.gold_text;
        if (!goldManual.value) goldManual.value = res.currency.gold_text;
      }
      if (res.currency.qh_text && !detectedQH.value) {
        detectedQH.value = res.currency.qh_text;
        profile.qh_text = res.currency.qh_text;
        if (!qhManual.value) qhManual.value = res.currency.qh_text;
      }
    }

    if (res.vip && res.vip.vip_qh) {
      vipQh.value = String(res.vip.vip_qh);
    } else if (res.type === 'vip_recharge') {
      ui.showToast('⚠️ Đã nhận diện màn nạp VIP nhưng chữ số QH hơi mờ — bạn có thể nhập tay số QH.');
    }

    if (res.rank_stars && res.rank_stars.stars) {
      profile.rank_stars = String(res.rank_stars.stars);
    }

    if (res.bag_items) {
      if (Number(res.bag_items.da_quy) > 0) daQuyQty.value = Math.max(daQuyQty.value, Number(res.bag_items.da_quy));
      if (Number(res.bag_items.the_doi_ten) > 0) theDoiTenQty.value = Math.max(theDoiTenQty.value, Number(res.bag_items.the_doi_ten));
      if (Number(res.bag_items.gts_xanh) > 0) gtsXanhQty.value = Math.max(gtsXanhQty.value, Number(res.bag_items.gts_xanh));
      if (Number(res.bag_items.gts_hong) > 0) gtsHongQty.value = Math.max(gtsHongQty.value, Number(res.bag_items.gts_hong));
      optShowItems.value = true;
    }

    if (res.wave_accessory && res.wave_accessory.id) {
      const wId = res.wave_accessory.id;
      if (wId in waveAccs) {
        waveAccs[wId] = true;
        for (const sk of skins.value) {
          const wa = getWaveAccForSkin(sk);
          if (wa && wa.id === wId) sk.wave_acc_enabled = true;
        }
      }
    }

    if (res.effect_scan) {
      const effList = Array.isArray(res.effect_scan) ? res.effect_scan : [res.effect_scan];
      for (const ef of effList) {
        if (ef.matched && ef.effect_id) {
          if (!selectedEffectIds.value.includes(ef.effect_id)) {
            selectedEffectIds.value.push(ef.effect_id);
          }
        } else if (ef.preview_url || ef.detected_title) {
          const item = {
            uid: makeLocalUid('meff'),
            preview_url: ef.preview_url || '',
            detected_title: ef.detected_title || 'Hiệu ứng hạ chưa có trong Kho',
            hero: ef.hero || '',
            effect_kind: ef.effect_kind || 'kill',
            kind_label: ef.kind_label || 'Hiệu ứng hạ',
            subject_text: ef.subject_text || '',
          };
          missingEffects.value.push(item);
          missingEffCollector.push(item);
          reportBatch.push({
            kind: 'missing_effect',
            title: item.detected_title,
            image_url: item.preview_url,
            detail: item,
          });
        }
      }
    }

    if (Array.isArray(res.skins)) {
      for (const rawSk of res.skins) {
        if (rawSk.unowned_hint || rawSk.ignored) continue;
        const sk = {
          ...rawSk,
          uid: rawSk.uid || makeLocalUid('sk'),
          selected: true,
        };
        const wa = getWaveAccForSkin(sk);
        if (wa && waveAccs[wa.id]) sk.wave_acc_enabled = true;

        // EVO dedup: evo_screen screenshots are ALWAYS authoritative ground truth
        // (even if lower than a text-list default Bậc V); non-evo_screen never downgrades an evo_screen skin.
        const isAuthoritativeEvo = Boolean(sk.from_evo_screen || res.type === 'evo_screen');
        if (isAuthoritativeEvo) {
          sk.from_evo_screen = true;
          sk.evo_unverified = false;
          sk.selected = true;
          sk.manual_excluded = false;
        }
        if (isEvoSkin(sk)) {
          const fam = getEvoFamilyKey(sk);
          const existingIdx = skins.value.findIndex(
            (s) => isEvoSkin(s) && getEvoFamilyKey(s) === fam
          );
          if (existingIdx !== -1) {
            const existing = skins.value[existingIdx];
            if (isAuthoritativeEvo) {
              skins.value[existingIdx] = {
                ...sk,
                uid: existing.uid,
                from_evo_screen: true,
                evo_unverified: false,
                selected: true,
                manual_excluded: false,
              };
            } else if (
              !existing.from_evo_screen &&
              resolveSkinEvoLevel(sk) > resolveSkinEvoLevel(existing)
            ) {
              skins.value[existingIdx] = {
                ...sk,
                uid: existing.uid,
                evo_unverified: Boolean(existing.evo_unverified && !existing.manual_restored),
              };
            }
            continue;
          }
        }

        if (sk.matched && sk.library_id) {
          if (skins.value.some((s) => s.library_id === sk.library_id)) continue;
          skins.value.push(sk);
        } else {
          const isDup = skins.value.some(
            (s) => !s.library_id && s.dedup_vec && sk.dedup_vec && vecL1Dist(s.dedup_vec, sk.dedup_vec) < 10.5
          );
          if (isDup) continue;
          if (sourceKey) sk._hd_src = sourceKey;
          skins.value.push(sk);
          unmatchedCollector.push(sk);
          hadUnmatched = true;
          reportBatch.push({
            kind: 'missing_skin',
            title: sk.name || 'Skin mới chưa định danh',
            image_url: sk.image || '',
            detail: { tier: sk.tier || '' },
          });
        }
      }
    }

    if (res.evo_wheel) {
      const wheels = Array.isArray(res.evo_wheel) ? res.evo_wheel : [res.evo_wheel];
      for (const w of wheels) {
        if (!w || !w.image) continue;
        const famIdx = w.family
          ? evoWheels.value.findIndex((x) => x.family && x.family === w.family)
          : -1;
        if (famIdx !== -1) {
          evoWheels.value[famIdx] = {
            ...evoWheels.value[famIdx],
            ...w,
            uid: evoWheels.value[famIdx].uid,
            selected: true,
            _hd_src: sourceKey || evoWheels.value[famIdx]._hd_src || '',
          };
          continue;
        }
        const isDup = evoWheels.value.some(
          (x) => x.dedup_vec && w.dedup_vec && vecL1Dist(x.dedup_vec, w.dedup_vec) < 10.0
        );
        if (!isDup) {
          evoWheels.value.push({ ...w, uid: makeLocalUid('whl'), selected: true, _hd_src: sourceKey });
        }
      }
    }

    if (Array.isArray(res.top_tinh)) {
      for (const t of res.top_tinh) {
        const isDup = topTinh.value.some(
          (x) => x.dedup_vec && t.dedup_vec && vecL1Dist(x.dedup_vec, t.dedup_vec) < 11.5
        );
        if (!isDup) {
          topTinh.value.push({
            ...t,
            uid: makeLocalUid('top'),
            badge_type: t.badge_type || 'khu_vuc',
            selected: true,
            _hd_src: sourceKey,
          });
        }
      }
    }

    if (Array.isArray(res.ua_thich)) {
      for (const u of res.ua_thich) {
        const isDup = uaThich.value.some(
          (x) => x.dedup_vec && u.dedup_vec && vecL1Dist(x.dedup_vec, u.dedup_vec) < 12.0
        );
        if (!isDup) {
          uaThich.value.push({ ...u, uid: makeLocalUid('ut'), selected: true, _hd_src: sourceKey });
        }
      }
    }
    return { hadUnmatched };
  }

  async function scanSingleBuffer(buf, query = 'mode=auto') {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await apiFetch(`/api/scan-one?${query}`, {
          method: 'POST',
          rawBytes: buf,
          silentErrorToast: attempt === 0,
        });
        if (res.ok || res.status < 500) return res;
      } catch {
        // retry once
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    return { ok: false, error: 'Không thể quét ảnh.' };
  }

  async function scanImageFiles(fileList, { source = 'upload' } = {}) {
    const rawFiles = Array.from(fileList || []).filter((f) => f && f.type?.startsWith('image/'));
    if (rawFiles.length === 0) {
      setScanFeedback(
        'error',
        source === 'paste'
          ? 'Không dán được ảnh — không tìm thấy tệp ảnh hợp lệ trong Clipboard.'
          : 'Không tìm thấy tệp ảnh hợp lệ để quét.',
        { source }
      );
      return;
    }

    // Fast client-side deduplication within the same drop/select batch
    const seenKeys = new Set();
    const files = [];
    for (const f of rawFiles) {
      const k = `${f.name || ''}|${f.size || 0}|${f.lastModified || 0}`;
      if (rawFiles.length > 1 && f.size > 0 && seenKeys.has(k)) continue;
      seenKeys.add(k);
      files.push(f);
    }
    if (files.length === 0) return;

    // Rapid consecutive paste / upload: append into the running scan queue instead of rejecting!
    if (scanProgress.active && activeScanPromise) {
      for (const f of files) activeScanQueue.push(f);
      scanProgress.total += files.length;
      if (source === 'paste') scanProgress.source = 'paste';
      while (activeScanRunningWorkers < Math.min(3, activeScanQueue.length) && activeScanSpawnWorker) {
        activeScanSpawnWorker();
      }
      return activeScanPromise;
    }

    const auth = useAuthStore();
    const ui = useUiStore();

    scanProgress.active = true;
    scanProgress.status = 'scanning';
    scanProgress.source = source;
    scanProgress.done = 0;
    scanProgress.total = files.length;
    scanProgress.currentFile = files[0]?.name || (source === 'paste' ? 'Ảnh dán #1' : 'Ảnh #1');
    scanProgress.message = '';

    const reportBatch = [];
    const unmatchedBatch = [];
    const missingEffBatch = [];
    const hdCandidates = [];

    const batchStats = {
      okFiles: 0,
      failedFiles: 0,
      profiles: 0,
      skins: 0,
      evoUpdated: 0,
      evoWheels: 0,
      topTinh: 0,
      uaThich: 0,
      effects: 0,
      bagItems: 0,
      waveAcc: 0,
    };

    activeScanQueue = [...files];
    let fileCounter = 0;
    let currencyAttempts = 0;
    const MAX_CURRENCY_ATTEMPTS = 4;
    const workerPromises = [];

    const evoSigSnapshot = () =>
      skins.value
        .filter((s) => isEvoSkin(s))
        .map((s) => `${getEvoFamilyKey(s)}:${resolveSkinEvoLevel(s)}`)
        .sort()
        .join('|');

    async function worker() {
      activeScanRunningWorkers++;
      try {
        while (activeScanQueue.length > 0) {
          const file = activeScanQueue.shift();
          if (!file) continue;
          const idx = fileCounter++;
          const sourceKey = `f_${Date.now()}_${idx}`;
          scanProgress.currentFile =
            file.name || (scanProgress.source === 'paste' ? `Ảnh dán #${idx + 1}` : `Ảnh #${idx + 1}`);
          try {
            // Phase 1: fast lightweight scan (~1150px JPEG q=0.78 -> ~60-90 KB, ~3x less server resize CPU)
            const prep = await prepareUploadImageWithMeta(file, {
              maxLongEdge: 1150,
              quality: 0.78,
              skipBelowBytes: 220_000,
            });
            const needCurr = (!detectedGold.value || !detectedQH.value) && currencyAttempts < MAX_CURRENCY_ATTEMPTS;
            if (needCurr) currencyAttempts++;
            const wantCurr = needCurr ? '1' : '0';

            const prevSkins = skins.value.length;
            const prevTop = topTinh.value.length;
            const prevUt = uaThich.value.length;
            const prevEff = selectedEffectIds.value.length;
            const prevWheels = evoWheels.value.length;
            const prevEvoSig = evoSigSnapshot();

            const res = await scanSingleBuffer(prep.buffer, `mode=auto&currency=${wantCurr}`);
            if (res?.ok) {
              batchStats.okFiles++;
            } else {
              batchStats.failedFiles++;
            }

            const mergeMeta = mergeOneScanResult(res, reportBatch, unmatchedBatch, missingEffBatch, { sourceKey });

            if (res?.ok) {
              if (res.profile && (res.profile.full_screen_url || res.profile.avatar_url || res.profile.rank_url)) {
                batchStats.profiles++;
              }
              if (skins.value.length > prevSkins) batchStats.skins += skins.value.length - prevSkins;
              if (topTinh.value.length > prevTop) batchStats.topTinh += topTinh.value.length - prevTop;
              if (uaThich.value.length > prevUt) batchStats.uaThich += uaThich.value.length - prevUt;
              if (selectedEffectIds.value.length > prevEff) batchStats.effects += selectedEffectIds.value.length - prevEff;
              if (evoWheels.value.length > prevWheels) batchStats.evoWheels += evoWheels.value.length - prevWheels;
              if (res.type === 'evo_screen' && (evoSigSnapshot() !== prevEvoSig || evoWheels.value.length > prevWheels)) {
                batchStats.evoUpdated++;
              }
              if (res.bag_items) batchStats.bagItems++;
              if (res.wave_accessory?.id) batchStats.waveAcc++;
            }

            // Queue Phase-2 silent HD upgrade ONLY for poster-cropped screenshots (and Admin unmatched skins)
            if (res?.ok && prep.didDownscale) {
              const detType = String(res.type || '');
              const isPosterCropType = HD_UPGRADE_TYPES.has(detType);
              const isAdminUnmatchedShop =
                Boolean(auth.isAdmin) &&
                (detType === 'shop_grid' || detType === 'hero_skin') &&
                Boolean(mergeMeta?.hadUnmatched);
              if (isPosterCropType || isAdminUnmatchedShop) {
                hdCandidates.push({
                  file,
                  mode: detType,
                  sourceKey,
                  wantUnmatched: isAdminUnmatchedShop,
                });
              }
            }
          } catch {
            batchStats.failedFiles++;
          } finally {
            scanProgress.done++;
          }
        }
      } finally {
        activeScanRunningWorkers--;
      }
    }

    const spawnWorker = () => {
      const p = worker();
      workerPromises.push(p);
      return p;
    };
    activeScanSpawnWorker = spawnWorker;

    const runBatch = (async () => {
      try {
        const initialWorkers = Math.min(3, activeScanQueue.length);
        for (let i = 0; i < initialWorkers; i++) spawnWorker();
        while (workerPromises.length > 0) {
          const snapshot = workerPromises.splice(0, workerPromises.length);
          await Promise.all(snapshot);
          if (activeScanQueue.length > 0) {
            const need = Math.min(3, activeScanQueue.length);
            for (let i = 0; i < need; i++) spawnWorker();
          }
        }

        applyAutoFiltersAndLimit();

        if (hdCandidates.length > 0) {
          startSilentHdUpgradeQueue(hdCandidates);
        }

        if (!accountName.value && skins.value.length > 0) {
          accountName.value = makeDefaultAccountName(activeSkins.value.length);
        }

        if (auth.isAdmin) {
          if (unmatchedBatch.length > 0) {
            newlyUnmatched.value = unmatchedBatch;
            ui.newSkinsPromptOpen = true;
          } else if (missingEffBatch.length > 0) {
            ui.missingEffectsOpen = true;
          }
        } else {
          // Non-admin: silently drop unmatched skins & report to Admin inbox
          if (unmatchedBatch.length > 0) {
            const dropUids = new Set(unmatchedBatch.map((u) => u.uid));
            skins.value = skins.value.filter((s) => !dropUids.has(s.uid));
            batchStats.skins = Math.max(0, batchStats.skins - unmatchedBatch.length);
            applyAutoFiltersAndLimit();
          }
          missingEffects.value = [];
          if (reportBatch.length > 0) {
            apiFetch('/api/notifications/report', {
              method: 'POST',
              json: { items: reportBatch.slice(0, 50) },
              silentErrorToast: true,
            }).catch(() => {});
          }
        }

        // Build clear final status message on the bar
        const totalCount = scanProgress.total;
        const isPaste = scanProgress.source === 'paste';
        const verb = isPaste ? 'Đã dán & quét xong' : 'Đã quét xong';
        const parts = [];
        if (batchStats.profiles > 0) parts.push('Hồ sơ');
        if (batchStats.skins > 0) parts.push(`${batchStats.skins} trang phục`);
        if (batchStats.evoUpdated > 0 && batchStats.skins === 0) parts.push(`${batchStats.evoUpdated} bậc EVO`);
        if (batchStats.evoWheels > 0) parts.push(`${batchStats.evoWheels} vòng tiến hóa`);
        if (batchStats.uaThich > 0) parts.push(`${batchStats.uaThich} tỉ lệ thắng`);
        if (batchStats.topTinh > 0) parts.push(`${batchStats.topTinh} top khu vực`);
        if (batchStats.effects > 0) parts.push(`${batchStats.effects} hiệu ứng hạ`);
        if (batchStats.bagItems > 0) parts.push('túi đồ');
        if (batchStats.waveAcc > 0) parts.push('phụ kiện Wave');

        if (batchStats.okFiles === 0 && batchStats.failedFiles > 0) {
          scanProgress.status = 'error';
          scanProgress.message = isPaste
            ? `Không quét được ${totalCount} ảnh vừa dán — vui lòng thử dán lại.`
            : `Quét thất bại ${totalCount} ảnh — vui lòng kiểm tra mạng và thử lại.`;
        } else if (parts.length > 0) {
          const failNote = batchStats.failedFiles > 0 ? ` (${batchStats.failedFiles} ảnh lỗi)` : '';
          scanProgress.status = 'success';
          scanProgress.message = `${verb} ${totalCount} ảnh — nhận ${parts.join(', ')}${failNote}.`;
        } else {
          scanProgress.status = 'warn';
          scanProgress.message = isPaste
            ? `Đã dán & quét ${totalCount} ảnh nhưng không nhận thêm dữ liệu mới (ảnh trùng hoặc không phải ảnh game).`
            : `Đã quét ${totalCount} ảnh nhưng không nhận thêm dữ liệu mới (ảnh trùng hoặc không nhận diện được).`;
        }
      } finally {
        scanProgress.active = false;
        activeScanQueue = [];
        activeScanPromise = null;
        activeScanSpawnWorker = null;
      }
    })();

    activeScanPromise = runBatch;
    return runBatch;
  }

  async function uploadCustomProfileBanner(file, { preserveForm = false } = {}) {
    if (!file) return;
    const buf = await prepareUploadImageBuffer(file, {
      maxLongEdge: 2200,
      quality: 0.92,
      skipBelowBytes: 800_000,
      keepSingleCard: false,
    });
    const res = await scanSingleBuffer(buf, 'mode=profile&currency=1');
    if (res.ok && res.profile?.full_screen_url) {
      if (preserveForm) pushUndoSnapshot();
      for (const k of ['full_screen_url', 'rank_url', 'rank_full_url', 'heroes_count', 'skins_count']) {
        if (res.profile[k]) profile[k] = res.profile[k];
      }
      if (res.profile.avatar_url) {
        profile.scanned_avatar_url = res.profile.avatar_url;
        if (!optCustomAvatar.value || !profile.custom_avatar_url) {
          profile.avatar_url = res.profile.avatar_url;
        }
      }
      optTopBannerProfile.value = true;
      if (preserveForm) {
        fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
      } else {
        recalculateLayoutBaseN();
      }
    }
    return res;
  }

  async function uploadCustomAvatar(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const res = await scanSingleBuffer(buf, 'mode=custom_avatar');
    const url = res?.profile?.avatar_url;
    if (res?.ok && url) {
      if (!profile.scanned_avatar_url && profile.avatar_url && profile.avatar_url !== profile.custom_avatar_url) {
        profile.scanned_avatar_url = profile.avatar_url;
      }
      profile.custom_avatar_url = url;
      profile.avatar_url = url;
      optCustomAvatar.value = true;
      recalculateLayoutBaseN();
    }
    return res;
  }

  function onCustomAvatarToggle() {
    if (optCustomAvatar.value) {
      if (profile.custom_avatar_url) {
        profile.avatar_url = profile.custom_avatar_url;
      }
    } else {
      profile.avatar_url = profile.scanned_avatar_url || '';
    }
    recalculateLayoutBaseN();
  }

  async function matchTextSkinList(text) {
    const res = await apiFetch('/api/match-text-list', {
      method: 'POST',
      json: { text },
    });
    if (res.ok) {
      if (res.account_name && !accountName.value.trim()) {
        accountName.value = String(res.account_name).trim();
      }
      if (res.currency && res.currency.coupons !== null && res.currency.coupons !== undefined) {
        const qhNum = Math.max(0, Math.floor(Number(res.currency.coupons) || 0));
        detectedQH.value = String(qhNum);
        qhManual.value = String(qhNum);
        profile.qh_text = String(qhNum);
        optAutoQH.value = Boolean(qhNum > 200 && !optPrintMemo.value);
      }
      if (res.currency && res.currency.gold !== null && res.currency.gold !== undefined) {
        const goldStr = res.currency.gold_text || String(Math.max(0, Math.floor(Number(res.currency.gold) || 0)));
        detectedGold.value = goldStr;
        goldManual.value = goldStr;
        profile.gold_text = goldStr;
      }
      if (res.bag_items && typeof res.bag_items === 'object') {
        const daQuyVal = res.bag_items.da_quy;
        const theDoiTenVal = res.bag_items.the_doi_ten;
        const gtsXanhVal = res.bag_items.gts_xanh;
        const gtsHongVal = res.bag_items.gts_hong;
        if (daQuyVal !== null && daQuyVal !== undefined) {
          daQuyQty.value = Math.max(0, Math.floor(Number(daQuyVal) || 0));
        }
        if (theDoiTenVal !== null && theDoiTenVal !== undefined) {
          theDoiTenQty.value = Math.max(0, Math.floor(Number(theDoiTenVal) || 0));
        }
        if (gtsXanhVal !== null && gtsXanhVal !== undefined) {
          gtsXanhQty.value = Math.max(0, Math.floor(Number(gtsXanhVal) || 0));
        }
        if (gtsHongVal !== null && gtsHongVal !== undefined) {
          gtsHongQty.value = Math.max(0, Math.floor(Number(gtsHongVal) || 0));
        }
        if (
          daQuyQty.value > 0 ||
          theDoiTenQty.value > 0 ||
          gtsXanhQty.value > 0 ||
          gtsHongQty.value > 0
        ) {
          optShowItems.value = true;
        }
      }
      if (res.currency && res.currency.recharged_coupons !== null && res.currency.recharged_coupons !== undefined) {
        const rechNum = Math.max(0, Math.floor(Number(res.currency.recharged_coupons) || 0));
        if (rechNum > 0) {
          vipQh.value = String(rechNum);
        }
      }
      if (Array.isArray(res.skins) && res.skins.length > 0) {
        appendMatchedCatalogSkins(res.skins);
      }
      if (!accountName.value.trim() && activeSkins.value.length > 0) {
        accountName.value = makeDefaultAccountName(activeSkins.value.length);
      }
    }
    return res;
  }

  function appendMatchedCatalogSkins(incomingList, { hideUnverifiedEvo = true } = {}) {
    for (const raw of incomingList) {
      const libId = raw.library_id || raw.id;
      if (!libId) continue;
      const sk = {
        ...raw,
        library_id: libId,
        matched: true,
        selected: true,
        uid: makeLocalUid('sk'),
      };
      const wa = getWaveAccForSkin(sk);
      if (wa && waveAccs[wa.id]) sk.wave_acc_enabled = true;

      if (isEvoSkin(sk)) {
        if (hideUnverifiedEvo && !sk.from_evo_screen) {
          sk.evo_unverified = true;
          sk.selected = false;
        }
        const fam = getEvoFamilyKey(sk);
        const exIdx = skins.value.findIndex(
          (s) => isEvoSkin(s) && getEvoFamilyKey(s) === fam
        );
        if (exIdx !== -1) {
          const existing = skins.value[exIdx];
          // Never overwrite an authoritative evo_screen detection with text-list / Garena defaults
          if (!existing.from_evo_screen && resolveSkinEvoLevel(sk) > resolveSkinEvoLevel(existing)) {
            skins.value[exIdx] = {
              ...sk,
              uid: existing.uid,
              evo_unverified: Boolean(hideUnverifiedEvo && !existing.manual_restored),
              manual_restored: Boolean(existing.manual_restored),
              selected: Boolean(existing.manual_restored),
            };
          }
          continue;
        }
      }

      if (skins.value.some((s) => s.library_id === libId)) continue;
      skins.value.push(sk);
    }
    applyAutoFiltersAndLimit();
  }

  function importGarenaSkinsToSession(data, garenaUsername = '') {
    const hasUnsavedScannedExtras =
      !accountId.value &&
      !isEditingSavedAccount.value &&
      Boolean(
        profile.avatar_url ||
          profile.rank_url ||
          profile.rank_full_url ||
          profile.full_screen_url ||
          topTinh.value.length > 0 ||
          evoWheels.value.length > 0 ||
          uaThich.value.length > 0 ||
          selectedEffectIds.value.length > 0 ||
          optVipCard.value ||
          skins.value.some((s) => s.from_evo_screen)
      );

    const prevMemoChecked = Boolean(optPrintMemo.value);
    const prevAutoGold = Boolean(optAutoGold.value);
    const prevAutoQH = Boolean(optAutoQH.value);
    const prevManualTitle = accountName.value.trim();

    if (hasUnsavedScannedExtras) {
      targetLimit.value = '';
    } else {
      resetHubSessionState({ clearPosterPreview: true });
    }

    if (prevMemoChecked) optPrintMemo.value = true;
    if (prevAutoGold) optAutoGold.value = true;
    if (prevAutoQH) optAutoQH.value = true;

    if (Array.isArray(data.matched_skins)) {
      appendMatchedCatalogSkins(data.matched_skins);
    }

    const acc = data.account || {};
    const cleanGarenaUsername = String(garenaUsername || acc.garena_username || '').trim();
    accountName.value = prevManualTitle || cleanGarenaUsername || makeDefaultAccountName(activeSkins.value.length);

    if (acc.avatar_url) {
      profile.scanned_avatar_url = String(acc.avatar_url);
      if (!profile.avatar_url && (!optCustomAvatar.value || !profile.custom_avatar_url)) {
        profile.avatar_url = String(acc.avatar_url);
      }
    }

    if (data.counts?.heroes) profile.heroes_count = String(data.counts.heroes);
    if (data.counts?.skins) profile.skins_count = String(data.counts.skins);
    if (data.currency?.gold_text) {
      detectedGold.value = String(data.currency.gold_text);
      goldManual.value = String(data.currency.gold_text);
      profile.gold_text = String(data.currency.gold_text);
    }
    const rawQhText =
      data.currency?.qh_text !== undefined && data.currency?.qh_text !== ''
        ? String(data.currency.qh_text)
        : data.currency?.coupons_synced || Number(data.currency?.coupons) > 0
          ? String(Number(data.currency?.coupons || 0))
          : '';
    const qhNum = Math.max(0, Math.floor(Number(data.currency?.coupons ?? rawQhText) || 0));
    if (rawQhText !== '') {
      detectedQH.value = rawQhText;
      qhManual.value = rawQhText;
      profile.qh_text = rawQhText;
      optAutoQH.value = Boolean(qhNum > 200 && !optPrintMemo.value);
    }
    const vipScore = Number(data.vip?.vip_score || 0);
    const totalSaveQh = Number(data.currency?.total_save_coupons || 0);
    const vipQhVal = vipScore > 0 ? vipScore : totalSaveQh;
    if (vipQhVal > 0) {
      vipQh.value = String(vipQhVal);
    }
    if (data.bag_items) {
      daQuyQty.value = Number(data.bag_items.da_quy || 0);
      theDoiTenQty.value = Number(data.bag_items.the_doi_ten || 0);
      gtsXanhQty.value = Number(data.bag_items.gts_xanh || 0);
      gtsHongQty.value = Number(data.bag_items.gts_hong || 0);
      optShowItems.value = true;
    }
    applyAutoFiltersAndLimit();
  }

  // Editor Interactive Mutations
  function swapZoneItems(zone, idA, idB) {
    if (idA === idB) return;
    pushUndoSnapshot();
    if (zone === 'effect') {
      const arr = [...selectedEffectIds.value];
      const iA = arr.indexOf(idA);
      const iB = arr.indexOf(idB);
      if (iA !== -1 && iB !== -1) {
        [arr[iA], arr[iB]] = [arr[iB], arr[iA]];
        selectedEffectIds.value = arr;
      }
      return;
    }
    const refMap = { skin: skins, top_tinh: topTinh, evo_wheel: evoWheels, ua_thich: uaThich };
    const listRef = refMap[zone];
    if (!listRef) return;
    const arr = [...listRef.value];
    const iA = arr.findIndex((x) => x.uid === idA);
    const iB = arr.findIndex((x) => x.uid === idB);
    if (iA !== -1 && iB !== -1) {
      [arr[iA], arr[iB]] = [arr[iB], arr[iA]];
      listRef.value = arr;
    }
  }

  function moveZoneItem(zone, dragId, targetId) {
    if (dragId === targetId) return;
    pushUndoSnapshot();
    if (zone === 'effect') {
      const arr = [...selectedEffectIds.value];
      const from = arr.indexOf(dragId);
      const to = arr.indexOf(targetId);
      if (from !== -1 && to !== -1) {
        const [moved] = arr.splice(from, 1);
        arr.splice(to, 0, moved);
        selectedEffectIds.value = arr;
      }
      return;
    }
    const refMap = { skin: skins, top_tinh: topTinh, evo_wheel: evoWheels, ua_thich: uaThich };
    const listRef = refMap[zone];
    if (!listRef) return;
    const arr = [...listRef.value];
    const from = arr.findIndex((x) => x.uid === dragId);
    const to = arr.findIndex((x) => x.uid === targetId);
    if (from !== -1 && to !== -1) {
      const [moved] = arr.splice(from, 1);
      arr.splice(to, 0, moved);
      listRef.value = arr;
    }
  }

  function excludeOrRemoveZoneItem(zone, id) {
    pushUndoSnapshot();
    if (zone === 'skin') {
      const sk = skins.value.find((s) => s.uid === id);
      if (sk) {
        sk.selected = false;
        sk.manual_excluded = true;
        sk.manual_restored = false;
      }
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'rank_tag') {
      rankTag.value = '';
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'ua_thich') {
      const ut = uaThich.value.find((u) => u.uid === id);
      if (ut) {
        ut.selected = false;
        ut.manual_excluded = true;
        ut.manual_restored = false;
      }
      return { action: 'none', delta: 0, before: activeSkins.value.length, after: activeSkins.value.length };
    } else if (zone === 'top_tinh') {
      topTinh.value = topTinh.value.filter((t) => t.uid !== id);
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'evo_wheel') {
      evoWheels.value = evoWheels.value.filter((w) => w.uid !== id);
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'effect') {
      selectedEffectIds.value = selectedEffectIds.value.filter((eId) => eId !== id);
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'vip_card') {
      optVipCard.value = false;
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    } else if (zone === 'bag_items') {
      optShowItems.value = false;
      return fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
    }
    return { action: 'none', delta: 0, before: activeSkins.value.length, after: activeSkins.value.length };
  }

  function moveTopZone(srcZone, targetZone) {
    if (!srcZone || !targetZone || srcZone === targetZone) return;
    const cur = normalizeTopZoneOrder(topZoneOrder.value);
    const fromIdx = cur.indexOf(srcZone);
    const toIdx = cur.indexOf(targetZone);
    if (fromIdx === -1 || toIdx === -1) return;
    pushUndoSnapshot();
    const [moved] = cur.splice(fromIdx, 1);
    cur.splice(toIdx, 0, moved);
    topZoneOrder.value = cur;
  }

  function setBagItemOrder(nextOrder) {
    bagItemOrder.value = normalizeBagItemOrder(nextOrder);
  }

  function moveBagItem(srcKey, targetKey) {
    if (!srcKey || !targetKey || srcKey === targetKey) return;
    const cur = normalizeBagItemOrder(bagItemOrder.value);
    const fromIdx = cur.indexOf(srcKey);
    const toIdx = cur.indexOf(targetKey);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = cur.splice(fromIdx, 1);
    cur.splice(toIdx, 0, moved);
    bagItemOrder.value = cur;
  }

  function replaceActiveSkinsInPlace(nextActiveList) {
    const hidden = skins.value.filter((s) => s.selected === false);
    skins.value = [...nextActiveList, ...hidden];
  }

  function applyLayoutCandidate(candidate) {
    if (!candidate || !candidate.baseN || candidate.skinSlots == null) return false;
    const maxAvail = totalEligiblePoolCount.value;
    if (candidate.skinSlots > maxAvail) return false;
    pushUndoSnapshot();
    layoutMode.value = 'limit';
    if (candidate.shapeMode) {
      frameShape.value = normalizeFrameShape(candidate.shapeMode);
    }
    baseN.value = Math.max(5, Math.min(32, Number(candidate.baseN)));
    adjustActiveSkinCountNoUndo(candidate.skinSlots, { preserveOrder: true });
    return true;
  }

  /**
   * Swaps 2 skins directly in place on the visual poster grid (preserving Rule 8 mapping),
   * without shifting any other skins in between.
   */
  function swapVisualSkins(uidA, uidB) {
    if (!uidA || !uidB || uidA === uidB) return false;
    const showProf = hasActiveProfileData.value;
    const split = skinLayoutSplit.value;
    const visualFlat = buildVisualSkinRows(split, showProf).flatMap((r) => r.items);
    const iA = visualFlat.findIndex((s) => s.uid === uidA);
    const iB = visualFlat.findIndex((s) => s.uid === uidB);
    if (iA === -1 || iB === -1) return false;

    const next = [...visualFlat];
    [next[iA], next[iB]] = [next[iB], next[iA]];

    pushUndoSnapshot();
    const rule8Ordered = visualOrderToRule8Order(
      next,
      baseN.value,
      showProf,
      inlineTopCols.value
    );
    replaceActiveSkinsInPlace(rule8Ordered);
    return true;
  }

  /**
   * Moves 1 or a group of selected skins (in their numbered selection order) directly onto targetUid
   * in the visual top-to-bottom poster grid, then maps 1-to-1 back to Rule 8 storage order.
   */
  function moveVisualSkinsGroup(selectedUids, targetUid, position = 'auto') {
    const res = moveVisualSkinsRule8Flow({
      split: skinLayoutSplit.value,
      showProfile: hasActiveProfileData.value,
      selectedUids,
      targetUid,
      position,
      baseN: baseN.value,
      inlineTopCols: inlineTopCols.value,
    });
    if (!res || !res.changed) return false;
    pushUndoSnapshot();
    replaceActiveSkinsInPlace(res.rule8Order);
    return true;
  }

  /**
   * Nudges 1 or multiple selected skins by 1 step ('left' | 'right' | 'up' | 'down')
   * directly on the visual poster grid, preserving Rule 8 mapping.
   */
  function nudgeVisualSkins(selectedUids, direction) {
    const res = nudgeVisualSkinsRule8Flow({
      split: skinLayoutSplit.value,
      showProfile: hasActiveProfileData.value,
      selectedUids,
      direction,
      baseN: baseN.value,
      inlineTopCols: inlineTopCols.value,
    });
    if (!res || !res.changed) return false;
    pushUndoSnapshot();
    replaceActiveSkinsInPlace(res.rule8Order);
    return true;
  }

  /**
   * Deletes 1 or multiple skins from the poster while STRICTLY enforcing 100% exact-fit rows:
   * - Automatically pulls replacement skins from the unused scanned pool (appended at the end)
   * - If the pool doesn't have enough skins to refill, snaps layout down to the nearest 100%-exact-fit count
   */
  function deleteSkinsKeepingExactFit(uids) {
    const cleanUids = Array.isArray(uids) ? uids.filter(Boolean) : [];
    if (!cleanUids.length) return { removed: 0, refilled: 0, snapped: false };
    const cat = useCatalogStore();
    const dropSet = new Set(cleanUids);

    const prevCount = activeSkins.value.length;
    const willRemoveCount = activeSkins.value.filter((s) => dropSet.has(s.uid)).length;
    if (willRemoveCount === 0) return { removed: 0, refilled: 0, snapped: false };

    pushUndoSnapshot();

    // Candidate replacement pool BEFORE marking dropped items (so dropped items are not immediately re-picked)
    const replacementPool = sortSkinsList(
      eligibleHiddenSkins.value.filter((s) => !dropSet.has(s.uid)),
      cat.catalogContext
    );

    for (const sk of skins.value) {
      if (dropSet.has(sk.uid)) {
        sk.selected = false;
        sk.manual_excluded = true;
        sk.manual_restored = false;
      }
    }

    const toRefill = replacementPool.slice(0, willRemoveCount);
    if (toRefill.length > 0) {
      const refillSet = new Set(toRefill.map((s) => s.uid));
      for (const sk of toRefill) {
        sk.selected = true;
        sk.manual_excluded = false;
        sk.manual_restored = true;
      }
      const activeRest = skins.value.filter((s) => s.selected !== false && !refillSet.has(s.uid));
      const hiddenRest = skins.value.filter((s) => s.selected === false);
      skins.value = [...activeRest, ...toRefill, ...hiddenRest];
    }

    let snapped = false;
    if (activeSkins.value.length < prevCount) {
      // Not enough reserve skins to maintain old exact-fit slot count -> snap strictly to 100%-exact-fit
      const snap = enforceExactFitLayout({ shape: frameShape.value, preserveOrder: true });
      snapped = Boolean(snap);
    }

    return {
      removed: willRemoveCount,
      refilled: toRefill.length,
      snapped,
    };
  }

  function cloneOrderAsNew() {
    accountId.value = '';
    isEditingSavedAccount.value = false;
    Object.assign(orderBilling, {
      paidImageCount: 0,
      unitPriceVnd: 0,
      paidTotalVnd: 0,
      editCount: 0,
      editExpiresAt: '',
    });
  }

  function restoreHiddenSkin(uid) {
    pushUndoSnapshot();
    const sk = skins.value.find((s) => s.uid === uid);
    if (sk) {
      const prevActive = activeSkins.value;
      const prevLen = prevActive.length;
      sk.selected = true;
      sk.manual_excluded = false;
      sk.manual_restored = true;
      sk.evo_unverified = false;
      if (prevLen > 0) {
        const toDrop = [...prevActive].reverse().find((s) => s.uid !== sk.uid);
        if (toDrop) {
          toDrop.selected = false;
        }
      }
      fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true, protectUids: [sk.uid] });
    }
  }

  function restoreHiddenUaThich(uid) {
    pushUndoSnapshot();
    const ut = uaThich.value.find((u) => u.uid === uid);
    if (ut) {
      ut.selected = true;
      ut.manual_excluded = false;
      ut.manual_restored = true;
    }
  }

  function toggleCatalogSkinInSession(catSkin) {
    const cat = useCatalogStore();
    pushUndoSnapshot();
    const existingIdx = skins.value.findIndex((s) => s.library_id === catSkin.id);
    if (existingIdx !== -1) {
      const existing = skins.value[existingIdx];
      if (existing.selected !== false) {
        // Removing an active skin via QuickAdd -> refill 1-for-1 or fit current form cleanly
        existing.selected = false;
        existing.manual_excluded = true;
        existing.manual_restored = false;
        const pool = sortSkinsList(
          eligibleHiddenSkins.value.filter((s) => s.uid !== existing.uid),
          cat.catalogContext
        );
        if (pool.length > 0) {
          pool[0].selected = true;
          pool[0].manual_excluded = false;
          pool[0].manual_restored = true;
          fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true, protectUids: [pool[0].uid] });
        } else {
          const fit = fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
          if (!fit.alreadyFit && activeSkins.value.length > 0) {
            enforceExactFitLayout({ shape: frameShape.value, preserveOrder: true });
          }
        }
      } else {
        // Restoring/adding a skin -> swap out 1 lowest-priority active skin at the end & guarantee exact-fit
        const prevActive = activeSkins.value;
        const prevLen = prevActive.length;
        existing.selected = true;
        existing.manual_excluded = false;
        existing.manual_restored = true;
        // Move restored skin to front so it is immediately visible and never trimmed off the tail
        if (existingIdx > 0) {
          skins.value.splice(existingIdx, 1);
          skins.value.unshift(existing);
        }
        if (prevLen > 0) {
          const toDrop = [...prevActive].reverse().find((s) => s.uid !== existing.uid);
          if (toDrop) {
            toDrop.selected = false;
            toDrop.manual_excluded = true;
          }
        }
        fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true, protectUids: [existing.uid] });
      }
    } else {
      const prevActive = activeSkins.value;
      const prevLen = prevActive.length;
      const wa = getWaveAccForSkin(catSkin);
      const added = {
        ...catSkin,
        library_id: catSkin.id,
        matched: true,
        selected: true,
        manual_restored: true,
        wave_acc_enabled: Boolean(wa && waveAccs[wa.id]),
        uid: makeLocalUid('sk'),
      };
      skins.value.unshift(added);
      if (prevLen > 0) {
        const toDrop = [...prevActive].reverse()[0];
        if (toDrop) {
          toDrop.selected = false;
          toDrop.manual_excluded = true;
        }
      }
      fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true, protectUids: [added.uid] });
    }
  }

  function setSkinEvoLevel(uid, levelKey) {
    const cat = useCatalogStore();
    const idx = skins.value.findIndex((s) => s.uid === uid);
    if (idx === -1) return;
    pushUndoSnapshot();

    const sk = skins.value[idx];
    if (levelKey === 'off') {
      sk.evo_badge = '';
      return;
    }

    const numLvl = levelKey === 'max' ? 6 : Number(levelKey);
    const badgeId = levelKey === 'max' ? 'evo_max' : `evo_${numLvl}`;
    const fam = getEvoFamilyKey(sk);

    // Swap to matching catalog EVO variant if available
    const variant = cat.skins.find(
      (c) => c.tier === 'EVO' && getEvoFamilyKey(c) === fam && resolveSkinEvoLevel(c) === numLvl
    );
    const wasHidden = sk.selected === false;
    if (variant) {
      Object.assign(sk, {
        library_id: variant.id,
        name: variant.name,
        tier: 'EVO',
        image: variant.image,
        evo_level: numLvl,
        evo_badge: cat.evoBadgesById[badgeId] ? badgeId : `evo_${numLvl}`,
        ...(Number.isFinite(Number(variant.learned_order))
          ? { learned_order: Number(variant.learned_order) }
          : {}),
      });
    } else {
      sk.tier = 'EVO';
      sk.evo_level = numLvl;
      sk.evo_badge = cat.evoBadgesById[badgeId] ? badgeId : `evo_${numLvl}`;
    }

    // If user explicitly set a level on an EVO skin that was auto-hidden, restore it cleanly onto the poster
    sk.evo_unverified = false;
    if (wasHidden) {
      const prevActiveCount = activeSkins.value.length;
      sk.selected = true;
      sk.manual_excluded = false;
      sk.manual_restored = true;
      if (prevActiveCount > 0) {
        adjustActiveSkinCountNoUndo(prevActiveCount, { preserveOrder: true, protectUids: [sk.uid] });
      }
      fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true, protectUids: [sk.uid] });
    }

    // Unified EVO placement rule for all 4 EVO families:
    // - Bậc IV / V / MAX (> 3): auto-place at front of Row 1 (after pinned skins, sorted MAX -> V -> IV)
    // - Bậc I / II / III (<= 3): re-insert cleanly by Kho Skin (learned_order / tag sort score)
    const curIdx = skins.value.findIndex((s) => s.uid === uid);
    if (curIdx !== -1 && isSpecialSplitEvoSkin(sk)) {
      const arr = [...skins.value];
      const [item] = arr.splice(curIdx, 1);
      const sortCtx = {
        skinTags: cat.skinTags,
        customOrderActive: cat.customOrderActive,
        skins: cat.skins,
      };
      const itemScore = computeSkinSortScore(item, sortCtx);
      if (numLvl > 3) {
        // Place after pinned skins and any higher-priority high-EVO skins (MAX > V > IV)
        let insertAt = 0;
        while (insertAt < arr.length) {
          const other = arr[insertAt];
          if (other.pinned) {
            insertAt++;
            continue;
          }
          if (isSpecialSplitEvoSkin(other) && resolveSkinEvoLevel(other) > 3) {
            if (computeSkinSortScore(other, sortCtx) <= itemScore) {
              insertAt++;
              continue;
            }
          }
          break;
        }
        arr.splice(insertAt, 0, item);
      } else {
        // Re-insert according to Kho Skin sort score (preserving user's relative order for other skins)
        let insertAt = arr.length;
        for (let i = 0; i < arr.length; i++) {
          if (computeSkinSortScore(arr[i], sortCtx) > itemScore) {
            insertAt = i;
            break;
          }
        }
        arr.splice(insertAt, 0, item);
      }
      skins.value = arr;
    }
  }

  function buildFullSessionState() {
    return {
      layout_mode: layoutMode.value,
      target_limit: targetLimit.value,
      formula_preset: formulaPreset.value,
      base_n: Number(baseN.value) || 16,
      frame_shape: frameShape.value,
      top_profile_banner: Boolean(optTopBannerProfile.value),
      opt_custom_avatar: Boolean(optCustomAvatar.value),
      opt_auto_tlt: Boolean(optAutoTLT.value),
      min_tlt_pct: Number(minTLTPct.value ?? 50),
      opt_tlt_horizontal: Boolean(optTltHorizontal.value),
      opt_auto_gold: Boolean(optAutoGold.value),
      opt_auto_qh: Boolean(optAutoQH.value),
      opt_keep_low_skin: Boolean(optKeepLowSkin.value),
      opt_keep_low_evo: Boolean(optKeepLowEvo.value),
      opt_print_memo: Boolean(optPrintMemo.value),
      opt_vip_card: Boolean(optVipCard.value),
      vip_qh: String(vipQh.value ?? ''),
      rank_tag: String(rankTag.value || ''),
      opt_big_sss_logo: Boolean(cfg.bigSSSLogo),
      da_quy_qty: Number(daQuyQty.value) || 0,
      the_doi_ten_qty: Number(theDoiTenQty.value) || 0,
      gts_xanh_qty: Number(gtsXanhQty.value) || 0,
      gts_hong_qty: Number(gtsHongQty.value) || 0,
      opt_show_items: optShowItems.value !== false,
      item_vis: { ...itemVis },
      top_zone_order: [...topZoneOrder.value],
      bag_item_order: [...bagItemOrder.value],
      selected_effect_ids: [...selectedEffectIds.value],
      profile: {
        ...profile,
        gold_text: goldManual.value || profile.gold_text || '',
        qh_text: qhManual.value || profile.qh_text || '',
      },
      skins: skins.value.map((s) => ({ ...s })),
      top_tinh: topTinh.value.map((t) => ({ ...t })),
      wave_accs: { ...waveAccs },
      evo_wheels: evoWheels.value.map((w) => ({ ...w })),
      ua_thich: uaThich.value.map((u) => ({ ...u })),
    };
  }

  function restoreFullSessionState(accRecord) {
    clearHdUpgradeQueue();
    const st = accRecord.state || {};
    isEditingSavedAccount.value = true;
    accountId.value = accRecord.id || '';
    accountName.value = accRecord.account_name || 'Tai_Khoan';
    lastExportUrl.value = encodeDataUrlPath(accRecord.export_url || '');
    lastPosterMeta.width = Number(accRecord.width || 0);
    lastPosterMeta.height = Number(accRecord.height || 0);
    lastPosterMeta.formula = accRecord.formula || '';
    lastPosterMeta.stamp = Date.now();
    Object.assign(orderBilling, {
      paidImageCount: Number(accRecord.paid_image_count || accRecord.skin_count || 0),
      unitPriceVnd: Number(accRecord.unit_price_vnd || 0),
      paidTotalVnd: Number(accRecord.paid_total_vnd || 0),
      editCount: Number(accRecord.edit_count || 0),
      editExpiresAt: String(accRecord.edit_expires_at || ''),
    });

    layoutMode.value = st.layout_mode || 'limit';
    targetLimit.value = st.target_limit ?? '';
    formulaPreset.value = st.formula_preset || '16';
    baseN.value = Number(st.base_n || 16);
    customBaseN.value = baseN.value;
    frameShape.value = st.frame_shape || 'chu_nhat';
    optTopBannerProfile.value = Boolean(st.top_profile_banner);
    optCustomAvatar.value = Boolean(st.opt_custom_avatar || st.profile?.custom_avatar_url);
    optAutoTLT.value = Boolean(st.opt_auto_tlt);
    minTLTPct.value = st.min_tlt_pct != null ? Number(st.min_tlt_pct) : 50;
    optTltHorizontal.value = Boolean(st.opt_tlt_horizontal);
    optAutoGold.value = Boolean(st.opt_auto_gold);
    optAutoQH.value = Boolean(st.opt_auto_qh);
    optKeepLowSkin.value = Boolean(st.opt_keep_low_skin);
    optKeepLowEvo.value = Boolean(st.opt_keep_low_evo);
    optPrintMemo.value = Boolean(st.opt_print_memo);
    optVipCard.value = Boolean(st.opt_vip_card);
    vipQh.value = String(st.vip_qh ?? '');
    if (st.opt_big_sss_logo !== undefined) {
      cfg.bigSSSLogo = Boolean(st.opt_big_sss_logo);
    }

    daQuyQty.value = Number(st.da_quy_qty || 0);
    theDoiTenQty.value = Number(st.the_doi_ten_qty || 0);
    gtsXanhQty.value = Number(st.gts_xanh_qty || 0);
    gtsHongQty.value = Number(st.gts_hong_qty || 0);
    optShowItems.value = st.opt_show_items !== false;
    Object.assign(
      itemVis,
      { da_quy: true, the_doi_ten: true, gts_xanh: false, gts_hong: false },
      st.item_vis || {}
    );
    selectedEffectIds.value = Array.isArray(st.selected_effect_ids)
      ? [...st.selected_effect_ids]
      : [];

    Object.assign(
      profile,
      {
        full_screen_url: '',
        avatar_url: '',
        custom_avatar_url: '',
        scanned_avatar_url: '',
        rank_url: '',
        rank_full_url: '',
        rank_stars: '',
        heroes_count: '',
        skins_count: '',
        gold_text: '',
        qh_text: '',
      },
      st.profile || {}
    );
    if (optCustomAvatar.value && profile.custom_avatar_url) {
      profile.avatar_url = profile.custom_avatar_url;
    } else if (!optCustomAvatar.value && !profile.scanned_avatar_url && profile.avatar_url) {
      profile.scanned_avatar_url = profile.avatar_url;
    }
    goldManual.value = profile.gold_text || '';
    qhManual.value = profile.qh_text || '';

    rankTag.value = String(st.rank_tag || '');
    skins.value = Array.isArray(st.skins)
      ? st.skins.map((s) => ({ ...s, uid: s.uid || makeLocalUid('sk') }))
      : [];
    syncActiveSessionSkinsFromCatalog();

    topZoneOrder.value = normalizeTopZoneOrder(st.top_zone_order);
    bagItemOrder.value = normalizeBagItemOrder(st.bag_item_order);
    topTinh.value = Array.isArray(st.top_tinh)
      ? st.top_tinh.map((t) => ({ ...t, uid: t.uid || makeLocalUid('top') }))
      : [];
    Object.assign(
      waveAccs,
      { wave_liliana: false, wave_sinestrea: false, wave_yena: false },
      st.wave_accs || {}
    );
    evoWheels.value = Array.isArray(st.evo_wheels)
      ? st.evo_wheels.map((w) => ({ ...w, uid: w.uid || makeLocalUid('whl') }))
      : [];
    uaThich.value = Array.isArray(st.ua_thich)
      ? st.ua_thich.map((u) => ({ ...u, uid: u.uid || makeLocalUid('ut') }))
      : [];

    editorUndoStack.value = [];
    editorRedoStack.value = [];
  }

  async function loadSavedAccountIntoEditor(id) {
    const accountsStore = useAccountsStore();
    const res = await accountsStore.getAccountDetail(id);
    if (res.ok && res.account) {
      restoreFullSessionState(res.account);
    }
    return res;
  }

  function hideMultipleUaThich(uids) {
    const clean = Array.isArray(uids) ? uids.filter(Boolean) : [];
    if (clean.length === 0) return 0;
    const dropSet = new Set(clean);
    const matches = uaThich.value.filter((u) => u.selected !== false && dropSet.has(u.uid));
    if (matches.length === 0) return 0;
    pushUndoSnapshot();
    for (const ut of matches) {
      ut.selected = false;
      ut.manual_excluded = true;
      ut.manual_restored = false;
    }
    return matches.length;
  }

  function buildRenderPayload({ includeFullState = false, paymentMethod = 'auto', forceWatermark = false } = {}) {
    const cat = useCatalogStore();
    const customAvatarActive = Boolean(optCustomAvatar.value && profile.custom_avatar_url);
    const activeAvatarUrl = customAvatarActive
      ? profile.custom_avatar_url
      : profile.avatar_url || profile.scanned_avatar_url || '';

    const printMemoActive = Boolean(optPrintMemo.value);
    const rawTitle =
      accountName.value.trim() ||
      (printMemoActive ? makeDefaultAccountName(activeSkins.value.length) : '');
    const safeDbTitle = rawTitle.replace(/\.{2,}/g, '.');

    const rawQhVal = optAutoQH.value ? String(qhManual.value || profile.qh_text || '').trim() : '';
    const rawGoldVal = optAutoGold.value ? String(goldManual.value || profile.gold_text || '').trim() : '';
    // When Memo + non-empty QH are active (with or without Gold), keep currency below Avatar & move memo to top of Avatar box.
    // When Memo + Gold only (without QH), ignore Gold and keep memo below Avatar.
    const keepCurrencyWithTopMemo = Boolean(printMemoActive && rawQhVal);

    const profilePayload = {
      ...profile,
      avatar_url: activeAvatarUrl,
      heroes_count: String(profile.heroes_count || '').trim(),
      skins_count: String(profile.skins_count || '').trim(),
      rank_stars: String(profile.rank_stars || '').trim().replace(/[^0-9]/g, ''),
      gold_text: !printMemoActive || keepCurrencyWithTopMemo ? rawGoldVal : '',
      qh_text: !printMemoActive || keepCurrencyWithTopMemo ? rawQhVal : '',
    };

    const renderSkinsPayload = activeSkins.value.map((sk) => {
      const wa = getWaveAccForSkin(sk);
      const accImg = wa && sk.wave_acc_enabled ? wa.image : '';
      const isSssBig = isSssOrAboveSkin(sk, cat.skinTags);
      return {
        ...sk,
        wave_acc_image: accImg,
        is_sss_big: isSssBig,
      };
    });

    const payload = {
      account_id: accountId.value,
      account_name: safeDbTitle,
      save_db: includeFullState,
      payment_method:
        paymentMethod === 'credit' || paymentMethod === 'wallet' ? paymentMethod : 'auto',
      base_n: Math.max(5, Math.min(32, Number(baseN.value) || 16)),
      frame_shape: frameShape.value,
      show_profile: hasActiveProfileData.value,
      top_profile_banner: Boolean(optTopBannerProfile.value),
      custom_avatar_active: customAvatarActive,
      big_top_enabled: true,
      stretch_last_row: false,
      big_sss_logo: Boolean(cfg.bigSSSLogo),
      print_memo: printMemoActive,
      memo_text: rawTitle,
      card_width: Number(cfg.cardWidth) || 225,
      format: cfg.format || 'jpg',
      lightroom_enabled: Boolean(cfg.lightroom),
      lightroom_preset: cfg.lightroomPreset || 'classic',
      exposure_ev: Number(cfg.exposureEv),
      saturation_pct: Number(cfg.saturationPct),
      row_gap_px: Number(cfg.rowGapPx ?? 24),
      block_gap_px: Number(cfg.blockGapPx ?? 9),
      tlt_gap_px: Number(cfg.tltGapPx ?? 24),
      tlt_horizontal: Boolean(optTltHorizontal.value),
      outer_margin_px: Number(cfg.outerMarginPx ?? 12),
      top_badge_scale: Number(cfg.topBadgeScale ?? 60) / 100,
      profile: profilePayload,
      skins: renderSkinsPayload,
      effects: activeEffects.value,
      top_tinh: activeTopTinh.value,
      vip_card: activeVipPayload.value,
      evo_wheels: activeEvoWheels.value,
      ua_thich: activeUaThich.value,
      items: activeItemsPayload.value,
      top_zone_order: [...topZoneOrder.value],
    };

    if (includeFullState) {
      payload.full_state = buildFullSessionState();
    } else {
      payload.preview_watermark_force = Boolean(forceWatermark);
    }
    return payload;
  }

  async function renderFastPreview({ forceWatermark = false, signal } = {}) {
    if (
      activeSkins.value.length === 0 &&
      !profile.avatar_url &&
      activeTopTinh.value.length === 0
    ) {
      return { ok: false, empty: true };
    }
    const payload = buildRenderPayload({ includeFullState: false, forceWatermark });
    return apiFetch('/api/render/preview', {
      method: 'POST',
      json: payload,
      silentErrorToast: true,
      signal,
    });
  }

  function applyCompletedRenderData(data, { showToast = true } = {}) {
    if (!data || !data.ok) return;
    const ui = useUiStore();
    const accountsStore = useAccountsStore();

    if (data.account?.id) {
      accountId.value = data.account.id;
      isEditingSavedAccount.value = true;
    }
    if (data.account?.account_name) accountName.value = data.account.account_name;
    if (data.account) {
      Object.assign(orderBilling, {
        paidImageCount: Number(data.account.paid_image_count || data.billable_count || activeSkins.value.length),
        unitPriceVnd: Number(data.account.unit_price_vnd || data.unit_price_vnd || 0),
        paidTotalVnd: Number(data.account.paid_total_vnd || 0),
        editCount: Number(data.account.edit_count || 0),
        editExpiresAt: String(data.account.edit_expires_at || ''),
      });
    }
    // Sync persisted /data/saved_assets/ URLs back into session so TLT/avatar thumbnails never break
    if (data.persisted_state && typeof data.persisted_state === 'object') {
      const ps = data.persisted_state;
      if (ps.profile) {
        for (const k of ['full_screen_url', 'avatar_url', 'custom_avatar_url', 'scanned_avatar_url', 'rank_url', 'rank_full_url']) {
          if (ps.profile[k]) profile[k] = ps.profile[k];
        }
      }
      const syncImgMap = (localArr, savedArr) => {
        if (!Array.isArray(savedArr)) return;
        const byUid = new Map(savedArr.filter((x) => x?.uid && x?.image).map((x) => [x.uid, x.image]));
        for (const item of localArr) {
          if (item?.uid && byUid.has(item.uid)) {
            item.image = byUid.get(item.uid);
          }
        }
      };
      syncImgMap(skins.value, ps.skins);
      syncImgMap(topTinh.value, ps.top_tinh);
      syncImgMap(evoWheels.value, ps.evo_wheels);
      syncImgMap(uaThich.value, ps.ua_thich);
    }

    lastExportUrl.value = encodeDataUrlPath(data.export_url || data.account?.export_url || '');
    lastPosterMeta.width = Number(data.width || data.account?.width || 0);
    lastPosterMeta.height = Number(data.height || data.account?.height || 0);
    lastPosterMeta.formula = data.formula || data.account?.formula || formulaLabel.value;
    lastPosterMeta.stamp = Date.now();
    accountsStore.fetchAccounts();

    if (!showToast) return;
    if (data.charged_vnd > 0) {
      const vndStr = `${Math.round(Number(data.charged_vnd)).toLocaleString('vi-VN')}đ`;
      ui.showToast(`✅ Đã xuất ảnh & lưu thành công! (-${vndStr} từ ví VNĐ)`);
    } else if (data.used_credit) {
      ui.showToast('✅ Đã xuất ảnh & lưu thành công! (Dùng 1 lượt ghép)');
    } else if (data.used_source === 'free_edit') {
      ui.showToast('✅ Đã xuất ảnh chỉnh sửa thành công! (Miễn phí 0đ)');
    } else {
      ui.showToast('✅ Đã xuất ảnh chất lượng gốc & lưu thành công!');
    }
  }

  function stopActiveJobPolling() {
    activeJobPollToken++;
    if (activeJobPollTimer) {
      clearTimeout(activeJobPollTimer);
      activeJobPollTimer = null;
    }
  }

  function clearActiveRenderJob() {
    stopActiveJobPolling();
    activeRenderJob.value = null;
  }

  async function fetchUserRenderJobs() {
    const res = await apiFetch('/api/render/jobs?limit=15', {
      method: 'GET',
      silentErrorToast: true,
    });
    if (res?.ok && Array.isArray(res.jobs)) {
      userRenderJobs.value = res.jobs;
    }
    return res;
  }

  function startPollingActiveJob(jobId, fromHub, onComplete = null) {
    stopActiveJobPolling();
    const myToken = ++activeJobPollToken;

    const tick = async () => {
      if (myToken !== activeJobPollToken) return;
      const res = await apiFetch(`/api/render/jobs/get?id=${encodeURIComponent(jobId)}`, {
        method: 'GET',
        silentErrorToast: true,
      });
      if (myToken !== activeJobPollToken) return;
      if (!res?.ok || !res.job) {
        activeJobPollTimer = setTimeout(tick, 1500);
        return;
      }

      const authStore = useAuthStore();
      if (res.quota) {
        authStore.setQuota(res.quota);
      }

      const job = { ...res.job, fromHub: Boolean(fromHub) };
      activeRenderJob.value = job;

      // Sync into userRenderJobs list
      const idx = userRenderJobs.value.findIndex((j) => j.id === job.id);
      if (idx >= 0) userRenderJobs.value.splice(idx, 1, job);
      else userRenderJobs.value.unshift(job);

      if (job.status === 'done') {
        stopActiveJobPolling();
        if (job.result && job.result.ok) {
          applyCompletedRenderData(job.result, { showToast: true });
        }
        if (typeof onComplete === 'function') {
          onComplete(job);
        }
        return;
      }

      if (job.status === 'failed' || job.status === 'cancelled') {
        stopActiveJobPolling();
        const ui = useUiStore();
        if (job.status === 'failed') {
          ui.showToast(job.error_message || 'Ghép ảnh thất bại. Đã hoàn 100% lượt ghép / VNĐ.');
        }
        return;
      }

      activeJobPollTimer = setTimeout(tick, 900);
    };

    activeJobPollTimer = setTimeout(tick, 450);
  }

  async function enqueueRenderPoster({ fromHub = false, paymentMethod = 'auto', onComplete = null } = {}) {
    if (renderBusy.value) return { ok: false };
    const ui = useUiStore();
    const authStore = useAuthStore();

    if (!authStore.isAdmin && !hasProfileScreenshot.value) {
      ui.showToast('Vui lòng tải lên ảnh chụp màn hình hồ sơ tài khoản trước khi ghép ảnh.');
      return { ok: false, missingProfile: true };
    }

    if (
      activeSkins.value.length === 0 &&
      !profile.avatar_url &&
      activeTopTinh.value.length === 0
    ) {
      ui.showToast('Vui lòng nạp ảnh hoặc chọn trang phục trước khi ghép.');
      return { ok: false };
    }

    if (fromHub) {
      applyAutoFiltersAndLimit();
    } else {
      fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
    }
    saveSettings();

    if (!accountName.value.trim()) {
      accountName.value = makeDefaultAccountName(activeSkins.value.length);
    }

    renderBusy.value = true;
    try {
      await waitForPendingHdUpgrades();
      const payload = buildRenderPayload({ includeFullState: true, paymentMethod });
      const data = await apiFetch('/api/render/enqueue', {
        method: 'POST',
        json: payload,
        silentErrorToast: true,
      });
      if (data.quota) {
        authStore.setQuota(data.quota);
      }
      if (data.ok && data.job) {
        const job = { ...data.job, fromHub: Boolean(fromHub) };
        activeRenderJob.value = job;
        const idx = userRenderJobs.value.findIndex((j) => j.id === job.id);
        if (idx >= 0) userRenderJobs.value.splice(idx, 1, job);
        else userRenderJobs.value.unshift(job);
        startPollingActiveJob(job.id, fromHub, onComplete);
      } else {
        ui.showToast(data.error || 'Không thể đưa đơn vào hàng chờ xử lý.');
      }
      return data;
    } finally {
      renderBusy.value = false;
    }
  }

  async function cancelActiveRenderJob(jobId) {
    const targetId = String(jobId || activeRenderJob.value?.id || '').trim();
    if (!targetId || cancelJobBusy.value) return { ok: false };
    const ui = useUiStore();
    const authStore = useAuthStore();
    cancelJobBusy.value = true;
    try {
      const res = await apiFetch('/api/render/jobs/cancel', {
        method: 'POST',
        json: { id: targetId },
        silentErrorToast: true,
      });
      if (res.quota) {
        authStore.setQuota(res.quota);
      }
      if (res.ok && res.job) {
        if (activeRenderJob.value?.id === targetId) {
          stopActiveJobPolling();
          activeRenderJob.value = { ...res.job, fromHub: activeRenderJob.value.fromHub };
        }
        const idx = userRenderJobs.value.findIndex((j) => j.id === targetId);
        if (idx >= 0) userRenderJobs.value.splice(idx, 1, res.job);
        ui.showToast('Đã hủy đơn đang chờ và hoàn 100% lượt ghép / VNĐ.');
      } else {
        ui.showToast(res.error || 'Không thể hủy đơn này.');
      }
      return res;
    } finally {
      cancelJobBusy.value = false;
    }
  }

  async function renderAndSavePoster({ fromHub = false, paymentMethod = 'auto' } = {}) {
    if (renderBusy.value) return { ok: false };
    const ui = useUiStore();
    const authStore = useAuthStore();

    if (!authStore.isAdmin && !hasProfileScreenshot.value) {
      ui.showToast('Vui lòng tải lên ảnh chụp màn hình hồ sơ tài khoản trước khi ghép ảnh.');
      return { ok: false, missingProfile: true };
    }

    if (
      activeSkins.value.length === 0 &&
      !profile.avatar_url &&
      activeTopTinh.value.length === 0
    ) {
      ui.showToast('Vui lòng nạp ảnh hoặc chọn trang phục trước khi ghép.');
      return { ok: false };
    }

    if (fromHub) {
      applyAutoFiltersAndLimit();
    } else {
      fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
    }
    saveSettings();

    if (!accountName.value.trim()) {
      accountName.value = makeDefaultAccountName(activeSkins.value.length);
    }

    renderBusy.value = true;
    try {
      await waitForPendingHdUpgrades();
      const payload = buildRenderPayload({ includeFullState: true, paymentMethod });
      const data = await apiFetch('/api/render', {
        method: 'POST',
        json: payload,
        silentErrorToast: true,
      });
      if (data.quota) {
        authStore.setQuota(data.quota);
      }
      if (data.ok) {
        applyCompletedRenderData(data, { showToast: true });
      } else {
        ui.showToast(data.error || 'Không thể ghép ảnh.');
      }
      return data;
    } finally {
      renderBusy.value = false;
    }
  }

  return {
    cfg,
    rankTag,
    activeRankTagPayload,
    isEditingSavedAccount,
    accountId,
    accountName,
    lastExportUrl,
    lastPosterMeta,
    orderBilling,
    profile,
    skins,
    topTinh,
    evoWheels,
    uaThich,
    topZoneOrder,
    bagItemOrder,
    moveTopZone,
    setBagItemOrder,
    moveBagItem,
    selectedEffectIds,
    missingEffects,
    newlyUnmatched,
    waveAccs,
    optAutoTLT,
    minTLTPct,
    optTltHorizontal,
    maxHorizontalTltCount,
    optAutoGold,
    goldManual,
    detectedGold,
    optAutoQH,
    qhManual,
    detectedQH,
    optKeepLowEvo,
    optKeepLowSkin,
    optTopBannerProfile,
    optCustomAvatar,
    optVipCard,
    vipQh,
    optPrintMemo,
    optShowItems,
    daQuyQty,
    theDoiTenQty,
    gtsXanhQty,
    gtsHongQty,
    itemVis,
    layoutMode,
    targetLimit,
    formulaPreset,
    customBaseN,
    baseN,
    frameShape,
    scanProgress,
    setScanFeedback,
    clearScanFeedback,
    renderBusy,
    activeRenderJob,
    userRenderJobs,
    cancelJobBusy,
    editorUndoStack,
    editorRedoStack,
    hasActiveProfileData,
    hasProfileScreenshot,
    activeVipPayload,
    activeSkins,
    hiddenSkins,
    eligibleHiddenSkins,
    activeTopTinh,
    activeEvoWheels,
    activeUaThich,
    hiddenUaThich,
    activeEffects,
    activeItemsPayload,
    inlineTopCols,
    inlineTopStateKey,
    setMeasuredInlineTopCols,
    skinLayoutSplit,
    visualSkinRows,
    totalEligiblePoolCount,
    eligibleCatalogSkinCount,
    quickChipsForCurrentShape,
    validExactFitSliderSteps,
    currentLayoutRowsCount,
    currentShapeLabel,
    editBillingPreview,
    hubBillingPreview,
    formulaLabel,
    limitValidation,
    downloadPosterUrl,
    downloadPosterFilename,
    computeDiscountedTotal,
    loadSettings,
    saveSettings,
    setMinEvoLevel,
    getEffectiveMinEvoLevel,
    serverPosterDefaults,
    applyServerPosterDefaults,
    resetSpacingDefaults,
    pushUndoSnapshot,
    undoEditor,
    redoEditor,
    sortSkinsByLearnedRules,
    recalculateLayoutBaseN,
    fitLastRowKeepingCurrentForm,
    enforceExactFitLayout,
    applyAutoFiltersAndLimit,
    applyTltFilterAndHorizontalBalance,
    setTltHorizontal,
    getLayoutCandidatesForShape,
    buildBillingPreview,
    applyLayoutCandidate,
    swapVisualSkins,
    moveVisualSkinsGroup,
    nudgeVisualSkins,
    deleteSkinsKeepingExactFit,
    cloneOrderAsNew,
    resetHubSessionState,
    scanImageFiles,
    uploadCustomProfileBanner,
    uploadCustomAvatar,
    onCustomAvatarToggle,
    matchTextSkinList,
    importGarenaSkinsToSession,
    swapZoneItems,
    moveZoneItem,
    excludeOrRemoveZoneItem,
    hideMultipleUaThich,
    restoreHiddenSkin,
    restoreHiddenUaThich,
    toggleCatalogSkinInSession,
    setSkinEvoLevel,
    loadSavedAccountIntoEditor,
    renderFastPreview,
    renderAndSavePoster,
    enqueueRenderPoster,
    cancelActiveRenderJob,
    fetchUserRenderJobs,
    clearActiveRenderJob,
    stopActiveJobPolling,
  };
});
