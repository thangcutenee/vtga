<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import RenderConfirmModal from '../components/common/RenderConfirmModal.vue';
import InteractivePosterEditor from '../components/editor/InteractivePosterEditor.vue';
import LayoutPickerModal from '../components/editor/LayoutPickerModal.vue';
import BagItemsEditModal from '../components/modals/BagItemsEditModal.vue';
import ProcessingOrderView from '../components/ProcessingOrderView.vue';
import { useAccountsStore } from '../stores/accounts.js';
import { useAuthStore } from '../stores/auth.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useStudioStore } from '../stores/studio.js';
import { useUiStore } from '../stores/ui.js';
import { formatVnd } from '../utils/formatters.js';
import { LIGHTROOM_PRESETS, getLightroomPresetMeta } from '@/utils/lightroomPresets';
import { getWaveAccForSkin, isEvoSkin, RANK_TAG_OPTIONS } from '../utils/skinRules.js';

const TOP_BADGE_PILLS = [
  { key: 'khu_vuc', label: 'Vùng' },
  { key: 'thanh_pho', label: 'Tỉnh' },
  { key: 'viet_nam', label: 'Việt' },
  { key: 'top100_may_chu', label: 'Top 100' },
  { key: 'may_chu', label: 'Số 1' },
  { key: 'off', label: 'Tắt' },
];

const EVO_LEVEL_PILLS = [
  { key: 'off', label: 'Tắt', badgeId: '' },
  { key: '1', label: 'I', badgeId: 'evo_1' },
  { key: '2', label: 'II', badgeId: 'evo_2' },
  { key: '3', label: 'III', badgeId: 'evo_3' },
  { key: '4', label: 'IV', badgeId: 'evo_4' },
  { key: '5', label: 'V', badgeId: 'evo_5' },
  { key: 'max', label: 'Max', badgeId: 'evo_max' },
];

const FORMAT_OPTIONS = [
  { value: 'jpg', label: 'JPG' },
  { value: 'webp', label: 'WEBP' },
  { value: 'png', label: 'PNG' },
];

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

const route = useRoute();
const router = useRouter();
const accountsStore = useAccountsStore();
const authStore = useAuthStore();
const catalogStore = useCatalogStore();
const studio = useStudioStore();
const ui = useUiStore();

const bannerUploadRef = ref(null);
const learnBusy = ref(false);
const renameBusy = ref(false);

// Interactive Poster Controls
const multiSelectMode = ref(false);
const selectedOrder = ref([]); // ordered array of skin uids
const selectedTltUids = ref([]); // selected TLT uids (press Del to remove)
const selectedEvoUid = ref(''); // selected EVO card uid in Quick EVO panel (press Del to hide)
const zoomIdx = ref(2); // index into ZOOM_STEPS -> 1x
const fitToScreen = ref(true); // Mặc định thu gọn vừa 1 trang để không phải cuộn lên xuống
const adminPreviewWm = ref(false);
const colorPanelOpen = ref(false);
const editorColorAllowed = computed(() => studio.serverPosterDefaults?.editor_color_enabled === true);

const toggleEditorLightroom = () => {
  studio.cfg.lightroom = !studio.cfg.lightroom;
  studio.saveSettings();
};

const selectEditorLightroomPreset = (presetId) => {
  const meta = getLightroomPresetMeta(presetId);
  studio.cfg.lightroomPreset = meta.id;
  studio.cfg.exposureEv = meta.defaultExposureEv;
  studio.cfg.saturationPct = meta.defaultSaturationPct;
  nextPreviewDebounceMs = 80;
  studio.saveSettings();
};

const onEditorLightroomInput = () => {
  nextPreviewDebounceMs = 180;
};

const onEditorLightroomCommit = () => {
  studio.saveSettings();
};

const resetEditorLightroom = () => {
  const srvPreset = studio.serverPosterDefaults?.lightroom_preset || 'classic';
  const meta = getLightroomPresetMeta(srvPreset);
  studio.cfg.lightroom = studio.serverPosterDefaults?.lightroom_enabled ?? true;
  studio.cfg.lightroomPreset = meta.id;
  studio.cfg.exposureEv = Number(studio.serverPosterDefaults?.exposure_ev ?? meta.defaultExposureEv);
  studio.cfg.saturationPct = Number(studio.serverPosterDefaults?.saturation_pct ?? meta.defaultSaturationPct);
  studio.saveSettings();
};

// Fast 37.5%-scale server-rendered poster preview state
const previewUrl = ref('');
const previewBusy = ref(false);
const previewError = ref('');
const previewSkinBoxes = ref([]);
const previewTltBoxes = ref([]);
let previewTimer = 0;
let previewSeq = 0;
let previewAbortCtrl = null;
let isUnmounted = false;

const ARROW_NUDGE_MAP = Object.freeze({
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
});

// Modals & Accordions
const layoutModalOpen = ref(false);
const bagItemsModalOpen = ref(false);
const openBagItemsModal = () => {
  bagItemsModalOpen.value = true;
};
const exportModalOpen = ref(false);
const exportResultUrl = ref('');
const exportResultMeta = ref(null);
const spacingOpen = ref(false);
const hiddenTltOpen = ref(false);

// Live countdown clock for 24h edit window
const nowTick = ref(Date.now());
let clockTimer = 0;

// Secondary zone (Top Tỉnh / Evo Wheels / Effects) drag & swap
const swapState = reactive({ zone: '', id: '', label: '' });
const dragState = reactive({ zone: '', sourceId: '', overId: '', overZone: '' });

const zoomLevel = computed(() => ZOOM_STEPS[zoomIdx.value] ?? 1);
const zoomLabel = computed(() => (fitToScreen.value ? 'Gọn' : `${Number(zoomLevel.value.toFixed(2))}x`));

const quota = computed(() => authStore.quota || {});

// Reactive fingerprint of every visual poster input so any edit triggers a fast 37.5% preview refresh
const previewSignature = computed(() =>
  JSON.stringify({
    skins: studio.activeSkins.map((s) => [
      s.uid,
      s.image || '',
      s.evo_badge || '',
      s.evo_badge_url || '',
      Boolean(s.wave_acc_enabled),
      s.tier || '',
    ]),
    baseN: studio.baseN,
    frameShape: studio.frameShape,
    showProfile: studio.hasActiveProfileData,
    topBanner: Boolean(studio.optTopBannerProfile),
    customAv: Boolean(studio.optCustomAvatar),
    autoGold: Boolean(studio.optAutoGold),
    autoQh: Boolean(studio.optAutoQH),
    goldManual: studio.goldManual,
    qhManual: studio.qhManual,
    printMemo: Boolean(studio.optPrintMemo),
    memoText: studio.optPrintMemo ? studio.accountName : '',
    profile: {
      av: studio.profile.avatar_url || '',
      cav: studio.profile.custom_avatar_url || '',
      fs: studio.profile.full_screen_url || '',
      rk: studio.profile.rank_url || '',
      rkf: studio.profile.rank_full_url || '',
      h: studio.profile.heroes_count || '',
      s: studio.profile.skins_count || '',
      st: studio.profile.rank_stars || '',
      g: studio.profile.gold_text || '',
      q: studio.profile.qh_text || '',
    },
    topTinh: studio.activeTopTinh.map((t) => [t.uid, t.image || '', t.badge_type || 'khu_vuc']),
    topZoneOrder: studio.topZoneOrder,
    vip: studio.activeVipPayload ? [studio.activeVipPayload.image, studio.activeVipPayload.text] : null,
    rankTag: studio.activeRankTagPayload ? studio.activeRankTagPayload.id : '',
    evoW: studio.activeEvoWheels.map((w) => [w.uid, w.image || '']),
    eff: studio.activeEffects.map((e) => [e.id, e.image || '']),
    tlt: studio.activeUaThich.map((u) => [u.uid, u.image || '']),
    tltHoriz: Boolean(studio.optTltHorizontal),
    items: studio.activeItemsPayload.map((it) => [it.id || it.image, it.qty]),
    cfg: [
      studio.cfg.cardWidth,
      studio.cfg.bigSSSLogo,
      studio.cfg.lightroom,
      studio.cfg.lightroomPreset,
      studio.cfg.exposureEv,
      studio.cfg.saturationPct,
      studio.cfg.rowGapPx,
      studio.cfg.blockGapPx,
      studio.cfg.tltGapPx,
      studio.cfg.outerMarginPx,
      studio.cfg.topBadgeScale,
    ],
    wm: authStore.isAdmin ? adminPreviewWm.value : quota.value.edit_watermark_enabled !== false,
  })
);

let optimisticCanvas = null;
let optimisticSnapCanvas = null;
let optimisticReady = false;
let optimisticLoadToken = 0;
let nextPreviewDebounceMs = 45;

function syncOptimisticCanvasFromUrl(dataUrl) {
  if (!dataUrl || typeof document === 'undefined') {
    optimisticReady = false;
    return;
  }
  const token = ++optimisticLoadToken;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    if (isUnmounted || token !== optimisticLoadToken) return;
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    if (w <= 0 || h <= 0) return;
    if (!optimisticCanvas) optimisticCanvas = document.createElement('canvas');
    if (!optimisticSnapCanvas) optimisticSnapCanvas = document.createElement('canvas');
    optimisticCanvas.width = w;
    optimisticCanvas.height = h;
    optimisticSnapCanvas.width = w;
    optimisticSnapCanvas.height = h;
    const ctx = optimisticCanvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, w, h);
    optimisticReady = true;
  };
  img.src = dataUrl;
}

function applyOptimisticReorder(kind, nextOrderedUids) {
  if (!optimisticReady || !optimisticCanvas || !optimisticSnapCanvas) return false;
  const boxes = kind === 'tlt' ? previewTltBoxes.value : previewSkinBoxes.value;
  if (!Array.isArray(boxes) || boxes.length === 0 || boxes.length !== nextOrderedUids.length) {
    return false;
  }
  const oldBoxByUid = new Map();
  for (const b of boxes) {
    if (b?.uid) oldBoxByUid.set(b.uid, b);
  }
  if (oldBoxByUid.size !== boxes.length) return false;
  for (const uid of nextOrderedUids) {
    if (!oldBoxByUid.has(uid)) return false;
  }

  const w = optimisticCanvas.width;
  const h = optimisticCanvas.height;
  const ctx = optimisticCanvas.getContext('2d');
  const snapCtx = optimisticSnapCanvas.getContext('2d');
  if (!ctx || !snapCtx) return false;

  // Snapshot current canvas before copying moved tiles
  snapCtx.clearRect(0, 0, w, h);
  snapCtx.drawImage(optimisticCanvas, 0, 0);

  let anyChanged = false;
  for (let i = 0; i < boxes.length; i++) {
    const dstBox = boxes[i];
    const newUid = nextOrderedUids[i];
    if (dstBox.uid === newUid) continue;
    const srcBox = oldBoxByUid.get(newUid);
    if (!srcBox) continue;
    const sx = (srcBox.xPct / 100) * w;
    const sy = (srcBox.yPct / 100) * h;
    const sw = (srcBox.wPct / 100) * w;
    const sh = (srcBox.hPct / 100) * h;
    const dx = (dstBox.xPct / 100) * w;
    const dy = (dstBox.yPct / 100) * h;
    const dw = (dstBox.wPct / 100) * w;
    const dh = (dstBox.hPct / 100) * h;
    ctx.drawImage(optimisticSnapCanvas, sx, sy, sw, sh, dx, dy, dw, dh);
    anyChanged = true;
  }
  if (!anyChanged) return false;

  const remappedBoxes = boxes.map((b, i) => ({ ...b, uid: nextOrderedUids[i] }));
  if (kind === 'tlt') {
    previewTltBoxes.value = remappedBoxes;
  } else {
    previewSkinBoxes.value = remappedBoxes;
  }
  try {
    previewUrl.value = optimisticCanvas.toDataURL('image/jpeg', 0.85);
    nextPreviewDebounceMs = 380;
    return true;
  } catch {
    return false;
  }
}

function getCurrentVisualSkinUids() {
  return (studio.visualSkinRows || []).flatMap((r) => r.items || []).map((s) => s.uid);
}

async function runPreviewFetch() {
  if (isUnmounted) return;
  if (
    studio.activeSkins.length === 0 &&
    !studio.profile.avatar_url &&
    studio.activeTopTinh.length === 0
  ) {
    previewUrl.value = '';
    previewSkinBoxes.value = [];
    previewTltBoxes.value = [];
    previewError.value = '';
    previewBusy.value = false;
    return;
  }

  if (previewAbortCtrl) {
    previewAbortCtrl.abort();
  }
  const ctrl = new AbortController();
  previewAbortCtrl = ctrl;
  const seq = ++previewSeq;
  previewBusy.value = true;
  previewError.value = '';

  const reqInlineTopKey = studio.inlineTopStateKey;
  const reqBaseN = studio.baseN;

  try {
    const res = await studio.renderFastPreview({
      forceWatermark: adminPreviewWm.value,
      signal: ctrl.signal,
    });
    if (isUnmounted || seq !== previewSeq) return;
    if (res && res.ok && res.preview_data_url) {
      previewUrl.value = res.preview_data_url;
      syncOptimisticCanvasFromUrl(res.preview_data_url);
      previewSkinBoxes.value = Array.isArray(res.skin_boxes) ? res.skin_boxes : [];
      previewTltBoxes.value = Array.isArray(res.tlt_boxes) ? res.tlt_boxes : [];
      previewError.value = '';
      if (
        Number.isFinite(Number(res.inline_top_cols)) &&
        reqInlineTopKey === studio.inlineTopStateKey &&
        reqBaseN === studio.baseN
      ) {
        const prevEst = studio.inlineTopCols;
        const actualCols = Math.max(0, Math.trunc(Number(res.inline_top_cols)));
        studio.setMeasuredInlineTopCols(reqInlineTopKey, actualCols);
        if (actualCols !== prevEst && studio.activeSkins.length > 0) {
          studio.fitLastRowKeepingCurrentForm({
            pushUndo: false,
            notify: true,
            overrideInlineTopCols: actualCols,
          });
        }
      }
    } else if (!res?.empty) {
      previewError.value = res?.error || 'Không thể tạo ảnh xem trước.';
    }
  } catch (err) {
    if (isUnmounted || err?.name === 'AbortError' || seq !== previewSeq) return;
    previewError.value = err?.message || 'Lỗi kết nối khi tải ảnh xem trước.';
  } finally {
    if (!isUnmounted && seq === previewSeq) {
      previewBusy.value = false;
    }
  }
}

function schedulePreviewRefresh(immediate = false) {
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = 0;
  }
  if (
    studio.activeSkins.length === 0 &&
    !studio.profile.avatar_url &&
    studio.activeTopTinh.length === 0
  ) {
    if (previewAbortCtrl) {
      previewAbortCtrl.abort();
      previewAbortCtrl = null;
    }
    previewSeq++;
    previewUrl.value = '';
    previewSkinBoxes.value = [];
    previewTltBoxes.value = [];
    previewError.value = '';
    previewBusy.value = false;
    return;
  }
  if (immediate) {
    runPreviewFetch();
    return;
  }
  const delay = nextPreviewDebounceMs;
  nextPreviewDebounceMs = 45;
  previewTimer = window.setTimeout(() => {
    previewTimer = 0;
    runPreviewFetch();
  }, delay);
}

watch(previewSignature, () => {
  schedulePreviewRefresh(!previewUrl.value);
});

const billing = computed(() => {
  // Touch nowTick so countdown updates every 30s
  void nowTick.value;
  return studio.editBillingPreview;
});

const editCountdownText = computed(() => {
  const ms = billing.value.editRemainingMs;
  if (!ms || ms <= 0) return '';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h} giờ ${m} phút`;
});

const sliderSteps = computed(() => studio.validExactFitSliderSteps);

const currentSliderIndex = computed(() => {
  const steps = sliderSteps.value;
  if (steps.length === 0) return 0;
  const curLen = studio.activeSkins.length;
  let bestIdx = 0;
  let bestDiff = 1e9;
  steps.forEach((st, idx) => {
    const d = Math.abs(st.skinSlots - curLen);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = idx;
    }
  });
  return bestIdx;
});

const sliderDiffBadge = computed(() => {
  const b = billing.value;
  if (!studio.accountId) {
    if (b.limitEnabled && !b.isAdmin && b.unitPriceVnd > 0) {
      return {
        text: `${studio.activeSkins.length} tấm × ${formatVnd(b.unitPriceVnd)} = ${formatVnd(
          studio.activeSkins.length * b.unitPriceVnd
        )}`,
        tone: 'blue',
      };
    }
    return { text: `${studio.activeSkins.length} tấm`, tone: 'green' };
  }
  if (b.diffSkins === 0) return { text: 'Như đơn gốc', tone: 'green' };
  if (b.diffSkins < 0) return { text: `${b.diffSkins} tấm · không hoàn tiền`, tone: 'amber' };
  if (b.limitEnabled && !b.isAdmin) {
    if (b.unitPriceVnd > 0) {
      return {
        text: `+${b.deltaSkins} tấm · Trả thêm ${formatVnd(b.finalVnd)}${b.credits > 0 ? ' (hoặc 1 lượt ghép)' : ''}`,
        tone: 'rose',
      };
    }
    if (b.credits > 0) {
      return { text: `+${b.deltaSkins} tấm · 1 lượt ghép`, tone: 'rose' };
    }
  }
  return { text: `+${b.deltaSkins} tấm`, tone: 'blue' };
});

// All scanned EVO skins (including any auto-hidden low-level EVO so user never loses them!) + active WaVe skins
const activeEvoSkins = computed(() =>
  studio.skins.filter((s) => isEvoSkin(s))
);

const activeWaveSkins = computed(() =>
  studio.activeSkins
    .map((s) => ({ skin: s, wave: getWaveAccForSkin(s) }))
    .filter((x) => Boolean(x.wave))
);

const TOP_GROUP_ZONES = new Set(['vip_card', 'rank_tag', 'top_tinh', 'bag_items', 'effect', 'evo_wheel']);

const hasTopShowcaseGroup = computed(
  () =>
    studio.activeTopTinh.length > 0 ||
    Boolean(studio.activeVipPayload) ||
    Boolean(studio.activeRankTagPayload) ||
    studio.activeEvoWheels.length > 0 ||
    studio.activeEffects.length > 0 ||
    studio.activeItemsPayload.length > 0
);

const orderedActiveTopZones = computed(() => {
  const order = Array.isArray(studio.topZoneOrder) ? studio.topZoneOrder : [];
  const rank = new Map(order.map((z, i) => [z, i]));
  return Array.from(TOP_GROUP_ZONES)
    .filter((z) => {
      switch (z) {
        case 'vip_card':
          return Boolean(studio.activeVipPayload);
        case 'rank_tag':
          return Boolean(studio.activeRankTagPayload);
        case 'top_tinh':
          return studio.activeTopTinh.length > 0;
        case 'bag_items':
          return studio.activeItemsPayload.length > 0;
        case 'effect':
          return studio.activeEffects.length > 0;
        case 'evo_wheel':
          return studio.activeEvoWheels.length > 0;
        default:
          return false;
      }
    })
    .sort((a, b) => (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER));
});

function selectEditorRankTag(id) {
  studio.pushUndoSnapshot();
  studio.rankTag = id;
}

const topBadgeOverlayStyle = computed(() => {
  const scalePct = Math.max(30, Math.min(95, Number(studio.cfg.topBadgeScale ?? 60)));
  const cyPct = (67 - (scalePct - 46) * 0.28).toFixed(1);
  return { width: `${scalePct}%`, top: `${cyPct}%` };
});

const formatUpper = computed(() => String(studio.cfg.format || 'jpg').toUpperCase());

// Prune selectedOrder whenever activeSkins change
watch(
  () => studio.activeSkins.map((s) => s.uid),
  (uids) => {
    const activeSet = new Set(uids);
    const filtered = selectedOrder.value.filter((id) => activeSet.has(id));
    if (filtered.length !== selectedOrder.value.length) {
      selectedOrder.value = filtered;
    }
  }
);

// Prune selectedTltUids whenever activeUaThich change
watch(
  () => studio.activeUaThich.map((u) => u.uid),
  (uids) => {
    const activeSet = new Set(uids);
    const filtered = selectedTltUids.value.filter((id) => activeSet.has(id));
    if (filtered.length !== selectedTltUids.value.length) {
      selectedTltUids.value = filtered;
    }
  }
);

function toThumb(url, w = 180) {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:') || url.includes('w=')) return url;
  if (url.startsWith('/data/')) {
    const sep = url.includes('?') ? '&' : '?';
    return `${url}${sep}w=${w}`;
  }
  return url;
}

function getTopBadgeImage(badgeType) {
  if (!badgeType || badgeType === 'off') return '';
  return catalogStore.topBadgesById[badgeType] || catalogStore.topBadgesById.khu_vuc || '';
}

function stepZoom(delta) {
  if (fitToScreen.value) {
    fitToScreen.value = false;
    zoomIdx.value = delta > 0 ? Math.min(ZOOM_STEPS.length - 1, 2) : 1;
    return;
  }
  zoomIdx.value = Math.max(0, Math.min(ZOOM_STEPS.length - 1, zoomIdx.value + delta));
}

function toggleFitToScreen() {
  fitToScreen.value = !fitToScreen.value;
}

function toggleMultiSelect() {
  if (multiSelectMode.value) {
    multiSelectMode.value = false;
    selectedOrder.value = [];
  } else {
    multiSelectMode.value = true;
  }
}

function clearSelection() {
  selectedOrder.value = [];
}

function doneSelection() {
  multiSelectMode.value = false;
  selectedOrder.value = [];
}

function handlePosterSkinClick(skin) {
  if (!skin?.uid) return;
  selectedTltUids.value = [];
  if (multiSelectMode.value) {
    const idx = selectedOrder.value.indexOf(skin.uid);
    if (idx >= 0) {
      const next = [...selectedOrder.value];
      next.splice(idx, 1);
      selectedOrder.value = next;
    } else {
      selectedOrder.value = [...selectedOrder.value, skin.uid];
    }
    return;
  }

  // Single-select mode: click toggles selection & opens floating D-pad + EVO/WaVe quick bar
  if (selectedOrder.value.length === 1 && selectedOrder.value[0] === skin.uid) {
    selectedOrder.value = [];
  } else {
    selectedOrder.value = [skin.uid];
  }
}

function toggleSelectTlt(uid) {
  if (!uid) return;
  selectedOrder.value = [];
  const idx = selectedTltUids.value.indexOf(uid);
  if (idx >= 0) {
    const next = [...selectedTltUids.value];
    next.splice(idx, 1);
    selectedTltUids.value = next;
  } else {
    selectedTltUids.value = [...selectedTltUids.value, uid];
  }
}

function handlePosterTltClick(ut) {
  if (ut?.uid) toggleSelectTlt(ut.uid);
}

function handlePosterTltDrop({ sourceUid, targetUid }) {
  if (sourceUid && targetUid && sourceUid !== targetUid) {
    studio.swapZoneItems('ua_thich', sourceUid, targetUid);
    applyOptimisticReorder('tlt', studio.activeUaThich.map((u) => u.uid));
  }
}

function handleDeleteSelectedTlt() {
  if (selectedTltUids.value.length === 0) return;
  const count = studio.hideMultipleUaThich(selectedTltUids.value);
  selectedTltUids.value = [];
  if (count > 0) {
    ui.showToast(`Đã ẩn ${count} thẻ Tỉ lệ thắng.`, {
      undoHandler: () => studio.undoEditor(),
    });
  }
}

function handlePosterGroupDrop({ uids, targetUid, mode = 'swap' }) {
  if (!uids?.length || !targetUid) return;
  if (uids.length === 1 && mode === 'swap') {
    const swapped = studio.swapVisualSkins(uids[0], targetUid);
    if (swapped) {
      applyOptimisticReorder('skin', getCurrentVisualSkinUids());
    }
    if (swapped && !multiSelectMode.value) {
      selectedOrder.value = [];
    }
    return;
  }
  const insertPos = mode === 'before' || mode === 'after' ? mode : 'auto';
  const moved = studio.moveVisualSkinsGroup(uids, targetUid, insertPos);
  if (moved) {
    applyOptimisticReorder('skin', getCurrentVisualSkinUids());
  }
  if (moved && !multiSelectMode.value) {
    if (uids.length === 1) {
      selectedOrder.value = [];
    } else {
      selectedOrder.value = [...uids];
    }
  }
}

function handleNudge(direction) {
  if (selectedOrder.value.length === 0) return;
  studio.nudgeVisualSkins(selectedOrder.value, direction);
  applyOptimisticReorder('skin', getCurrentVisualSkinUids());
}

function handleDeleteSelected() {
  if (selectedOrder.value.length === 0) return;
  const res = studio.deleteSkinsKeepingExactFit(selectedOrder.value);
  selectedOrder.value = [];
  if (res.removed > 0) {
    let msg = `Đã xoá ${res.removed} trang phục`;
    if (res.refilled > 0) {
      msg += ` · tự bù ${res.refilled} skin dự bị.`;
    } else if (res.snapped) {
      msg += ` · đã tự căn lại bố cục ${studio.activeSkins.length} tấm.`;
    }
    ui.showToast(msg, { undoHandler: () => studio.undoEditor() });
  }
}

function handleSliderInput(ev) {
  const idx = parseInt(ev.target.value, 10);
  const target = sliderSteps.value[idx];
  if (target) {
    studio.applyLayoutCandidate(target);
  }
}

function stepSlider(delta) {
  const steps = sliderSteps.value;
  if (steps.length === 0) return;
  const nextIdx = Math.max(0, Math.min(steps.length - 1, currentSliderIndex.value + delta));
  if (nextIdx !== currentSliderIndex.value && steps[nextIdx]) {
    studio.applyLayoutCandidate(steps[nextIdx]);
  }
}

function handleSelectLayoutCandidate(candidate) {
  const ok = studio.applyLayoutCandidate(candidate);
  if (ok) {
    clearSelection();
    ui.showToast(
      `Đã đổi sang bố cục ${studio.currentShapeLabel} · ${candidate.skinSlots} tấm (${candidate.rows} hàng).`,
      { undoHandler: () => studio.undoEditor() }
    );
  }
}

function toggleTopProfileBanner() {
  if (!studio.optTopBannerProfile && !studio.profile.full_screen_url) {
    bannerUploadRef.value?.click();
    return;
  }
  studio.pushUndoSnapshot();
  studio.optTopBannerProfile = !studio.optTopBannerProfile;
  studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
}

async function onBannerFilePicked(ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (!file) return;
  const res = await studio.uploadCustomProfileBanner(file, { preserveForm: true });
  if (res?.ok) {
    ui.showToast('Đã bật ảnh Thông tin kiện tướng bên trên cùng.');
  } else {
    ui.showToast(res?.error || 'Không thể nạp ảnh Thông tin kiện tướng.');
  }
}

function openExportConfirmModal() {
  if (!authStore.isAdmin && !studio.hasProfileScreenshot) {
    ui.showToast('Vui lòng quay lại mục Ghép ảnh và tải lên ảnh chụp màn hình hồ sơ tài khoản trước khi xuất ảnh.');
    return;
  }
  studio.fitLastRowKeepingCurrentForm({ pushUndo: true, notify: true });
  exportResultUrl.value = '';
  exportResultMeta.value = null;
  exportModalOpen.value = true;
}

async function handleConfirmExport({ paymentMethod }) {
  const res = await studio.enqueueRenderPoster({
    fromHub: false,
    paymentMethod,
    onComplete: () => {
      const url = studio.lastExportUrl;
      const sep = url.includes('?') ? '&' : '?';
      exportResultUrl.value = url ? `${url}${sep}t=${studio.lastPosterMeta.stamp || Date.now()}` : '';
      exportResultMeta.value = {
        width: studio.lastPosterMeta.width,
        height: studio.lastPosterMeta.height,
        formula: studio.lastPosterMeta.formula,
      };
    },
  });
  if (res && res.ok) {
    exportModalOpen.value = false;
  }
}

function handleCloseEditorProcessing() {
  studio.clearActiveRenderJob();
}

function handleNewOrderFromEditorProcessing() {
  studio.clearActiveRenderJob();
  studio.resetHubSessionState({ clearPosterPreview: true });
  router.push('/');
}

function handleCloneAsNewOrder() {
  studio.cloneOrderAsNew();
  exportResultUrl.value = '';
  ui.showToast('Đã tách thành đơn ghép mới — bạn có thể bấm Xuất ảnh như bình thường.');
}

function onEditorPrintMemoToggle() {
  studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
}

function selectFormat(fmt) {
  studio.cfg.format = fmt;
  studio.saveSettings();
}

async function handleRenameAccount() {
  const newName = String(studio.accountName || '').trim();
  if (!newName) {
    ui.showToast('Vui lòng nhập tên tài khoản trước khi lưu.');
    return;
  }
  studio.accountName = newName;
  if (!studio.accountId) {
    ui.showToast(`Đã lưu tên tạm "${newName}" cho phiên hiện tại.`);
    return;
  }
  renameBusy.value = true;
  try {
    const res = await accountsStore.renameAccount(studio.accountId, newName);
    if (res.ok) {
      ui.showToast(`Đã đổi tên thành "${newName}".`);
    } else {
      ui.showToast(res.error || 'Không thể đổi tên tài khoản.');
    }
  } finally {
    renameBusy.value = false;
  }
}

async function handleDeletePoster() {
  if (!studio.accountId) return;
  const accLabel = studio.accountName || 'ảnh ghép hiện tại';
  const targetId = studio.accountId;

  const res = await ui.runConfirmedAction({
    title: 'Xoá ảnh đã ghép?',
    message: `Ảnh "${accLabel}" sẽ bị xoá vĩnh viễn khỏi lịch sử ảnh đã ghép.`,
    confirmLabel: 'Xoá ảnh',
    danger: true,
    onExecute: () => accountsStore.deleteAccount(targetId),
  });

  if (res && res.ok) {
    studio.resetHubSessionState({ clearPosterPreview: true });
    ui.showToast(`Đã xoá ảnh "${accLabel}".`);
    router.push('/anh-da-ghep');
  }
}

async function handleResetDefaultOrder() {
  const res = await ui.runConfirmedAction({
    title: 'Xếp lại thứ tự mặc định?',
    message:
      'Toàn bộ trang phục sẽ được xếp lại theo thứ tự ưu tiên mặc định của Kho (có thể bấm Hoàn tác để khôi phục).',
    confirmLabel: 'Xếp lại mặc định',
  });
  if (res && res.ok) {
    studio.pushUndoSnapshot();
    studio.sortSkinsByLearnedRules();
    clearSelection();
    ui.showToast('Đã xếp lại thứ tự mặc định.', {
      undoHandler: () => studio.undoEditor(),
    });
  }
}

async function handleLearnOrder() {
  if (!authStore.isAdmin || learnBusy.value) return;
  const ids = studio.activeSkins.filter((s) => s.library_id).map((s) => s.library_id);
  if (ids.length < 2) {
    ui.showToast('Cần ít nhất 2 skin thuộc Kho để ghi nhớ thứ tự.');
    return;
  }
  learnBusy.value = true;
  try {
    const res = await catalogStore.learnOrder(ids);
    if (res.ok) {
      ui.showToast(`Đã ghi nhớ thứ tự chuẩn cho ${res.learned || ids.length} skin vào quy tắc mặc định.`);
    } else {
      ui.showToast(res.error || 'Không thể ghi nhớ thứ tự.');
    }
  } finally {
    learnBusy.value = false;
  }
}

function onSpacingChange() {
  studio.cfg.rowGapPx = Math.max(0, Math.min(100, Number(studio.cfg.rowGapPx) || 0));
  studio.cfg.blockGapPx = Math.max(0, Math.min(60, Number(studio.cfg.blockGapPx) || 0));
  studio.cfg.tltGapPx = Math.max(0, Math.min(100, Number(studio.cfg.tltGapPx) || 0));
  studio.cfg.outerMarginPx = Math.max(0, Math.min(60, Number(studio.cfg.outerMarginPx) || 0));
  studio.cfg.topBadgeScale = Math.max(30, Math.min(95, Number(studio.cfg.topBadgeScale) || 60));
  studio.saveSettings();
}

// Top Tỉnh / VIP / Evo Wheel / Effect handlers
function setTopItemBadge(topItem, badgeKey) {
  if (topItem.badge_type === badgeKey) return;
  studio.pushUndoSnapshot();
  topItem.badge_type = badgeKey;
}

async function handleEditVipQh() {
  const nextVal = await ui.promptInput({
    title: 'Sửa số Quân Huy VIP',
    label: 'Số Quân Huy đã nạp (VD: 11024 hoặc 52k)',
    initialValue: studio.vipQh,
    placeholder: 'VD: 25000',
    confirmLabel: 'Cập nhật VIP',
  });
  if (nextVal === null) return;
  const cleaned = String(nextVal).trim();
  if (!cleaned) return;
  studio.pushUndoSnapshot();
  studio.vipQh = cleaned;
  studio.optVipCard = true;
  studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
}

function clearSwap() {
  swapState.zone = '';
  swapState.id = '';
  swapState.label = '';
}

function handleZoneCardClick(zone, id, label) {
  if (!swapState.id) {
    swapState.zone = zone;
    swapState.id = id;
    swapState.label = label;
    return;
  }
  if (swapState.zone === zone && swapState.id === id) {
    clearSwap();
    return;
  }
  if (
    TOP_GROUP_ZONES.has(zone) &&
    TOP_GROUP_ZONES.has(swapState.zone) &&
    swapState.zone !== zone
  ) {
    studio.moveTopZone(swapState.zone, zone);
    clearSwap();
    return;
  }
  if (swapState.zone === zone) {
    studio.swapZoneItems(zone, swapState.id, id);
    clearSwap();
    return;
  }
  swapState.zone = zone;
  swapState.id = id;
  swapState.label = label;
}

function handleRemoveSingleZoneItem(zone, id, label = 'mục') {
  const fit = studio.excludeOrRemoveZoneItem(zone, id);
  if (swapState.zone === zone && swapState.id === id) clearSwap();
  let msg = `Đã ẩn ${label} khỏi ảnh ghép`;
  if (fit?.action === 'fill' && fit.delta > 0) {
    msg += ` · tự bù ${fit.delta} skin dự bị cho khít hàng (${fit.after} tấm).`;
  } else if (fit?.action === 'trim' && fit.delta > 0) {
    msg += ` · tự cắt ${fit.delta} skin lẻ ở hàng cuối (${fit.after} tấm).`;
  } else {
    msg += '.';
  }
  ui.showToast(msg, {
    undoHandler: () => studio.undoEditor(),
  });
}

function onZoneDragStart(ev, zone, id) {
  dragState.zone = zone;
  dragState.sourceId = id;
  dragState.overId = '';
  dragState.overZone = '';
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    try {
      ev.dataTransfer.setData('text/plain', `${zone}:${id}`);
    } catch {
      // ignore
    }
  }
}

function onZoneDragOver(ev, zone, id) {
  if (!dragState.sourceId) return;
  if (dragState.zone === zone) {
    if (dragState.sourceId === id) return;
    ev.preventDefault();
    dragState.overId = id;
    dragState.overZone = '';
    return;
  }
  if (
    TOP_GROUP_ZONES.has(dragState.zone) &&
    TOP_GROUP_ZONES.has(zone)
  ) {
    ev.preventDefault();
    dragState.overId = '';
    dragState.overZone = zone;
  }
}

function onZoneDragLeave(zone, id) {
  if (dragState.overZone === zone && dragState.zone !== zone) {
    dragState.overZone = '';
  }
  if (dragState.zone === zone && dragState.overId === id) dragState.overId = '';
}

function onZoneDrop(ev, zone, targetId) {
  ev.preventDefault();
  const srcId = dragState.sourceId;
  const srcZone = dragState.zone;
  dragState.zone = '';
  dragState.sourceId = '';
  dragState.overId = '';
  dragState.overZone = '';
  if (!srcId) return;
  if (srcZone === zone) {
    if (targetId && srcId !== targetId) {
      studio.swapZoneItems(zone, srcId, targetId);
      clearSwap();
    }
    return;
  }
  if (
    TOP_GROUP_ZONES.has(srcZone) &&
    TOP_GROUP_ZONES.has(zone)
  ) {
    studio.moveTopZone(srcZone, zone);
    clearSwap();
  }
}

function onZoneDragEnd() {
  dragState.zone = '';
  dragState.sourceId = '';
  dragState.overId = '';
  dragState.overZone = '';
}

function toggleSelectEvoCard(sk) {
  if (!sk) return;
  if (selectedEvoUid.value === sk.uid) {
    selectedEvoUid.value = '';
    return;
  }
  selectedOrder.value = [];
  selectedTltUids.value = [];
  selectedEvoUid.value = sk.uid;
}

function handleHideEvoSkin(sk) {
  if (!sk || sk.selected === false) return;
  const res = studio.deleteSkinsKeepingExactFit([sk.uid]);
  if (selectedEvoUid.value === sk.uid) selectedEvoUid.value = '';
  selectedOrder.value = selectedOrder.value.filter((u) => u !== sk.uid);
  if (res.removed > 0) {
    let msg = `Đã ẩn "${sk.name}" khỏi ảnh ghép (chuyển vào Skin ẩn)`;
    if (res.refilled > 0) {
      msg += ` · tự bù ${res.refilled} skin dự bị.`;
    } else if (res.snapped) {
      msg += ` · đã tự căn lại bố cục ${studio.activeSkins.length} tấm.`;
    }
    ui.showToast(msg, { undoHandler: () => studio.undoEditor() });
  }
}

function isEvoPillActive(sk, pill) {
  const cur = sk?.evo_badge || '';
  if (pill.key === 'off') return !cur;
  return cur === pill.badgeId;
}

function toggleWaveForSkin(sk, wave, enabled) {
  if (!sk || !wave) return;
  if (Boolean(sk.wave_acc_enabled) === enabled) return;
  studio.pushUndoSnapshot();
  sk.wave_acc_enabled = enabled;
  studio.waveAccs[wave.id] = enabled;
}

// Keyboard shortcuts
function handleEditorKeyDown(ev) {
  if (
    ui.hasAnyModalOpen() ||
    layoutModalOpen.value ||
    exportModalOpen.value ||
    document.querySelector('.modal-overlay')
  ) {
    return;
  }

  const activeEl = document.activeElement;
  if (activeEl) {
    const tag = activeEl.tagName;
    if (activeEl.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (
      tag === 'INPUT' &&
      !['checkbox', 'radio', 'button', 'submit', 'range'].includes(
        String(activeEl.type || '').toLowerCase()
      )
    ) {
      return;
    }
  }

  const key = ev.key.toLowerCase();
  const mod = ev.ctrlKey || ev.metaKey;

  if (mod && !ev.shiftKey && key === 'z') {
    ev.preventDefault();
    studio.undoEditor();
    return;
  }
  if (mod && (key === 'y' || (ev.shiftKey && key === 'z'))) {
    ev.preventDefault();
    studio.redoEditor();
    return;
  }
  if (ev.key === 'Escape') {
    if (
      selectedOrder.value.length > 0 ||
      selectedTltUids.value.length > 0 ||
      selectedEvoUid.value ||
      multiSelectMode.value ||
      swapState.id
    ) {
      ev.preventDefault();
      doneSelection();
      selectedTltUids.value = [];
      selectedEvoUid.value = '';
      clearSwap();
    }
    return;
  }
  if (selectedEvoUid.value && (ev.key === 'Delete' || ev.key === 'Backspace')) {
    const evoTarget = activeEvoSkins.value.find((s) => s.uid === selectedEvoUid.value);
    if (evoTarget && evoTarget.selected !== false) {
      ev.preventDefault();
      handleHideEvoSkin(evoTarget);
      return;
    }
    selectedEvoUid.value = '';
  }
  if (selectedTltUids.value.length > 0 && (ev.key === 'Delete' || ev.key === 'Backspace')) {
    ev.preventDefault();
    handleDeleteSelectedTlt();
    return;
  }
  if (selectedOrder.value.length > 0) {
    const arrowDir = ARROW_NUDGE_MAP[ev.key];
    if (arrowDir) {
      ev.preventDefault();
      handleNudge(arrowDir);
      return;
    }
    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      ev.preventDefault();
      handleDeleteSelected();
    }
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleEditorKeyDown);
  window.addEventListener('dragend', onZoneDragEnd);
  clockTimer = window.setInterval(() => {
    nowTick.value = Date.now();
  }, 30000);

  const qId = String(route.query.id || '').trim();
  if (qId && qId !== studio.accountId) {
    await studio.loadSavedAccountIntoEditor(qId);
  }
  if (!isUnmounted && previewSeq === 0) {
    schedulePreviewRefresh(true);
  }
});

onBeforeUnmount(() => {
  isUnmounted = true;
  window.removeEventListener('keydown', handleEditorKeyDown);
  window.removeEventListener('dragend', onZoneDragEnd);
  if (clockTimer) clearInterval(clockTimer);
  if (previewTimer) clearTimeout(previewTimer);
  if (previewAbortCtrl) previewAbortCtrl.abort();
});
</script>

<template>
  <section class="page-enter space-y-4 max-w-6xl mx-auto pb-24">
    <input
      ref="bannerUploadRef"
      type="file"
      accept="image/*"
      hidden
      @change="onBannerFilePicked"
    />

    <ProcessingOrderView
      v-if="studio.activeRenderJob && !studio.activeRenderJob.fromHub"
      :job="studio.activeRenderJob"
      :cancel-busy="studio.cancelJobBusy"
      :from-hub="false"
      :export-format="studio.cfg.format"
      @new-order="handleNewOrderFromEditorProcessing"
      @clear-job="studio.clearActiveRenderJob()"
      @close="handleCloseEditorProcessing"
      @cancel-job="studio.cancelActiveRenderJob"
    />

    <!-- Header + Capability Badges -->
    <template v-else>
    <header class="space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 flex-wrap">
          <h1 class="text-xl font-semibold text-foreground">Chỉnh ảnh trước khi xuất</h1>
        </div>

        <div v-if="studio.lastExportUrl" class="flex items-center gap-2">
          <button
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs"
            @click="ui.lightboxUrl = `${studio.lastExportUrl}${studio.lastExportUrl.includes('?') ? '&' : '?'}t=${studio.lastPosterMeta.stamp || 1}`"
          >
            <i class="fa-solid fa-eye text-xs text-primary"></i>
            <span>Xem bản HD đã lưu</span>
          </button>
          <a
            v-if="studio.downloadPosterUrl"
            :href="studio.downloadPosterUrl"
            :download="studio.downloadPosterFilename"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs"
          >
            <i class="fa-solid fa-download text-xs text-primary"></i>
            <span>Tải (.{{ formatUpper }})</span>
          </a>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
        <span class="text-muted mr-1">Có thể chỉnh sửa:</span>
        <span class="px-2.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400">• Đổi vị trí trang phục</span>
        <span class="px-2.5 py-0.5 rounded-full bg-purple-500/15 text-purple-400">• Thay đổi bố cục Dài / Cao</span>
        <span class="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">• Sửa Top, EVO, PK WaVe &amp; TLT</span>
        <span class="px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-400">• Ảnh thông tin kiện tướng</span>
      </div>
      <p class="text-xs font-medium text-[var(--warning)] flex items-center gap-1.5">
        <i class="fa-solid fa-circle-info text-[11px]" aria-hidden="true"></i>
        <span>Ảnh này là ảnh dùng cho chỉnh sửa, chưa phải là ảnh cuối cùng</span>
      </p>
    </header>

    <!-- Main Interactive Poster Editor Card -->
    <div class="studio-card p-3.5 sm:p-5 space-y-3.5">
      <!-- Sticky Top Action Toolbar (Undo / Redo / Chọn nhiều / Zoom / Xuất ảnh) -->
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            class="btn-outline-sm !min-h-9 !px-2.5"
            title="Hoàn tác (Ctrl+Z)"
            :disabled="studio.editorUndoStack.length === 0"
            @click="studio.undoEditor()"
          >
            <i class="fa-solid fa-rotate-left text-xs"></i>
          </button>

          <button
            type="button"
            class="btn-outline-sm !min-h-9 !px-2.5"
            title="Làm lại (Ctrl+Y)"
            :disabled="studio.editorRedoStack.length === 0"
            @click="studio.redoEditor()"
          >
            <i class="fa-solid fa-rotate-right text-xs"></i>
          </button>

          <button
            type="button"
            class="min-h-9 px-3.5 rounded-xl text-xs font-semibold border transition-colors"
            :class="
              multiSelectMode
                ? 'bg-amber-400 text-slate-950 border-amber-400'
                : 'bg-background text-foreground border-border-strong hover:bg-secondary'
            "
            @click="toggleMultiSelect"
          >
            {{ multiSelectMode ? `Xong (${selectedOrder.length})` : 'Chọn nhiều' }}
          </button>

          <!-- Zoom - / Gọn (Fit) / + -->
          <div class="inline-flex items-center bg-background border border-border-strong rounded-xl h-9 px-1">
            <button
              type="button"
              class="w-7 h-7 rounded-lg hover:bg-secondary flex items-center justify-center text-foreground disabled:opacity-40"
              aria-label="Thu nhỏ"
              :disabled="!fitToScreen && zoomIdx <= 0"
              @click="stepZoom(-1)"
            >
              <i class="fa-solid fa-minus text-[10px]"></i>
            </button>
            <button
              type="button"
              class="px-2 h-7 rounded-lg text-xs font-semibold tabular-nums min-w-[3.2rem] text-center transition-colors"
              :class="fitToScreen ? 'bg-primary-light text-primary' : 'text-foreground hover:bg-secondary'"
              :title="fitToScreen ? 'Đang thu gọn vừa 1 trang (bấm để xem 100%)' : 'Bấm để thu gọn vừa 1 trang'"
              @click="toggleFitToScreen"
            >
              {{ zoomLabel }}
            </button>
            <button
              type="button"
              class="w-7 h-7 rounded-lg hover:bg-secondary flex items-center justify-center text-foreground disabled:opacity-40"
              aria-label="Phóng to"
              :disabled="!fitToScreen && zoomIdx >= ZOOM_STEPS.length - 1"
              @click="stepZoom(1)"
            >
              <i class="fa-solid fa-plus text-[10px]"></i>
            </button>
          </div>

          <button
            type="button"
            class="btn-outline-sm !min-h-9 !px-3 !text-xs shrink-0 whitespace-nowrap"
            @click="ui.quickAddOpen = true"
          >
            <i class="fa-solid fa-plus text-xs text-primary"></i>
            <span>Thêm skin / Đạo cụ từ Kho</span>
          </button>

          <button
            type="button"
            class="btn-outline-sm !min-h-9 !px-3 !text-xs shrink-0 whitespace-nowrap"
            @click="handleResetDefaultOrder"
          >
            <i class="fa-solid fa-arrow-down-short-wide text-xs text-muted"></i>
            <span>Xếp mặc định</span>
          </button>

          <button
            v-if="editorColorAllowed"
            type="button"
            class="btn-outline-sm !min-h-9 !px-3 !text-xs shrink-0 whitespace-nowrap"
            :class="{ '!border-primary !text-primary bg-primary-light/50': colorPanelOpen }"
            title="Bật/tắt thanh chỉnh sáng và độ tươi màu ảnh ghép"
            @click="colorPanelOpen = !colorPanelOpen"
          >
            <i class="fa-solid fa-sliders text-xs" :class="colorPanelOpen ? 'text-primary' : 'text-muted'"></i>
            <span>Chỉnh màu</span>
          </button>

          <button
            v-if="authStore.isAdmin"
            type="button"
            class="btn-outline-sm !min-h-9 !px-3 !text-xs shrink-0 whitespace-nowrap"
            :disabled="learnBusy"
            @click="handleLearnOrder"
          >
            <i class="fa-solid text-xs text-muted" :class="learnBusy ? 'fa-spinner fa-spin' : 'fa-bookmark'"></i>
            <span>Ghi nhớ thứ tự</span>
          </button>

          <!-- Admin-only Watermark Preview Toggle -->
          <button
            v-if="authStore.isAdmin && quota.edit_watermark_enabled !== false"
            type="button"
            class="btn-outline-sm !min-h-9 !px-2.5 !text-xs"
            :class="{ '!border-primary !text-primary': adminPreviewWm }"
            title="Admin xem thử lớp watermark khách hàng thấy lúc sửa"
            @click="adminPreviewWm = !adminPreviewWm"
          >
            <i class="fa-solid fa-shield-halved text-xs"></i>
            <span class="hidden sm:inline">{{ adminPreviewWm ? 'Ẩn thử WM' : 'Xem thử WM' }}</span>
          </button>
        </div>

        <button
          type="button"
          class="btn-merge-gold min-h-9 px-5 text-xs sm:text-sm font-semibold"
          :disabled="studio.renderBusy || studio.activeSkins.length === 0"
          @click="openExportConfirmModal"
        >
          <i
            class="fa-solid text-xs"
            :class="studio.renderBusy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"
            aria-hidden="true"
          ></i>
          <span>Xuất ảnh</span>
        </button>
      </div>

      <div
        v-if="editorColorAllowed && colorPanelOpen"
        class="rounded-xl border border-border bg-background/85 p-3 sm:p-3.5 space-y-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              role="switch"
              class="ui-switch"
              :aria-checked="Boolean(studio.cfg.lightroom)"
              @click="toggleEditorLightroom"
            >
              <span class="ui-switch-thumb"></span>
            </button>
            <div class="min-w-0 cursor-pointer select-none" @click="toggleEditorLightroom">
              <div class="text-xs sm:text-sm font-semibold text-foreground">
                Bộ lọc màu Lightroom
              </div>
              <div class="text-[11px] text-muted">
                Kéo thanh trượt để chỉnh sáng &amp; độ tươi màu trực tiếp trên ảnh ghép bên dưới
              </div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              class="btn-outline-sm !min-h-7 !px-2.5 !text-[11px]"
              @click="resetEditorLightroom"
            >
              Đặt lại chuẩn
            </button>
            <button
              type="button"
              class="btn-outline-sm !min-h-7 !px-2 !text-[11px]"
              title="Đóng thanh chỉnh màu"
              @click="colorPanelOpen = false"
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        <div
          class="flex flex-wrap items-center gap-2 transition-opacity"
          :class="{ 'opacity-45 pointer-events-none': !studio.cfg.lightroom }"
        >
          <span class="text-[11px] font-medium text-muted">Preset màu:</span>
          <button
            v-for="preset in LIGHTROOM_PRESETS"
            :key="preset.id"
            type="button"
            class="px-2.5 py-1 rounded-lg border text-[11px] transition-colors cursor-pointer"
            :class="
              (studio.cfg.lightroomPreset || 'classic') === preset.id
                ? 'border-primary bg-primary/15 text-foreground font-semibold'
                : 'border-border bg-background/60 text-muted hover:text-foreground'
            "
            @click="selectEditorLightroomPreset(preset.id)"
          >
            {{ preset.shortLabel }}
          </button>
        </div>

        <div
          class="grid grid-cols-1 sm:grid-cols-2 gap-3.5 transition-opacity"
          :class="{ 'opacity-45 pointer-events-none': !studio.cfg.lightroom }"
        >
          <div class="space-y-1.5">
            <div class="row-between text-xs">
              <label class="font-medium text-foreground">Độ phơi sáng (Exposure EV)</label>
              <span class="det-chip !py-0.5 !px-2 !text-[11px] tabular-nums">
                {{ Number(studio.cfg.exposureEv) >= 0 ? '+' : '' }}{{ Number(studio.cfg.exposureEv).toFixed(2) }} EV
              </span>
            </div>
            <input
              v-model.number="studio.cfg.exposureEv"
              type="range"
              min="-0.5"
              max="1.2"
              step="0.05"
              class="w-full"
              @input="onEditorLightroomInput"
              @change="onEditorLightroomCommit"
            />
          </div>

          <div class="space-y-1.5">
            <div class="row-between text-xs">
              <label class="font-medium text-foreground">Độ bão hoà màu (Saturation)</label>
              <span class="det-chip !py-0.5 !px-2 !text-[11px] tabular-nums">
                {{ Number(studio.cfg.saturationPct) >= 0 ? '+' : '' }}{{ studio.cfg.saturationPct }}%
              </span>
            </div>
            <input
              v-model.number="studio.cfg.saturationPct"
              type="range"
              min="-30"
              max="80"
              step="5"
              class="w-full"
              @input="onEditorLightroomInput"
              @change="onEditorLightroomCommit"
            />
          </div>
        </div>
      </div>

      <!-- 24h / 1-Edit Allowance Banner (for saved paid orders when Limit Mode ON & non-admin) -->
      <div
        v-if="studio.accountId && billing.limitEnabled && !billing.isAdmin"
        class="px-3.5 py-2.5 rounded-xl text-xs flex flex-wrap items-center justify-between gap-2 border"
        :class="
          billing.editLimitReached || billing.editExpired
            ? 'border-rose-500/30 text-[var(--danger)]'
            : 'border-amber-400/30 text-[var(--warning)]'
        "
        :style="{
          background:
            billing.editLimitReached || billing.editExpired
              ? 'var(--danger-bg)'
              : 'var(--warning-bg)',
        }"
      >
        <span v-if="billing.editLimitReached">
          Đơn này đã dùng hết <b>{{ billing.maxEdits }}/{{ billing.maxEdits }}</b> lượt chỉnh sửa miễn phí.
        </span>
        <span v-else-if="billing.editExpired">
          Đơn này đã quá thời hạn <b>{{ billing.editWindowHours }} giờ</b> chỉnh sửa.
        </span>
        <span v-else>
          <template v-if="editCountdownText">
            Còn <b>{{ editCountdownText }}</b> để chỉnh ·
          </template>
          mỗi đơn chỉ được xuất ảnh chỉnh miễn phí <b>{{ billing.maxEdits }} lần</b> (đã dùng {{ billing.editCount }}/{{ billing.maxEdits }}).
        </span>

        <button
          v-if="billing.editLimitReached || billing.editExpired"
          type="button"
          class="underline font-semibold shrink-0"
          @click="handleCloneAsNewOrder"
        >
          Tách thành đơn mới
        </button>
      </div>

      <!-- DIRECT INTERACTIVE 50%-SCALE REAL POSTER STAGE -->
      <InteractivePosterEditor
        :preview-url="previewUrl"
        :preview-busy="previewBusy"
        :preview-error="previewError"
        :skin-boxes="previewSkinBoxes"
        :tlt-boxes="previewTltBoxes"
        :multi-select-mode="multiSelectMode"
        :selected-order="selectedOrder"
        :selected-tlt-uids="selectedTltUids"
        :zoom="zoomLevel"
        :fit-to-screen="fitToScreen"
        @skin-click="handlePosterSkinClick"
        @group-drop="handlePosterGroupDrop"
        @tlt-click="handlePosterTltClick"
        @tlt-drop="handlePosterTltDrop"
        @nudge="handleNudge"
        @delete-selected="handleDeleteSelected"
        @undo="studio.undoEditor()"
        @clear-selection="clearSelection"
        @done-selection="doneSelection"
        @retry-preview="schedulePreviewRefresh(true)"
      />
    </div>

    <!-- Toggle: Ảnh thông tin kiện tướng (matching video) -->
    <div class="studio-card p-3.5 sm:p-4 flex items-center justify-between gap-3">
      <label class="flex items-center gap-3 cursor-pointer select-none flex-1 min-w-0">
        <input
          type="checkbox"
          :checked="studio.optTopBannerProfile"
          @change="toggleTopProfileBanner"
        />
        <div class="min-w-0">
          <div class="text-sm font-semibold text-foreground">Ảnh thông tin kiện tướng</div>
          <div class="text-xs text-muted">
            dán trên cùng ảnh · miễn phí
            <span v-if="!studio.profile.full_screen_url" class="text-primary"> (bấm để chọn ảnh)</span>
          </div>
        </div>
      </label>

      <button
        v-if="studio.profile.full_screen_url"
        type="button"
        class="btn-outline-sm !min-h-8 !px-3 !text-xs shrink-0"
        @click="bannerUploadRef?.click()"
      >
        Đổi ảnh
      </button>
    </div>

    <!-- Layout Switcher + Exact-Fit Skin Count Slider (replaces old Ảnh 1 Form/Thẻ steppers!) -->
    <div class="studio-card p-4 sm:p-5 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-border">
        <div class="min-w-0">
          <div class="text-sm font-semibold text-foreground tabular-nums">
            Bố cục:
            <span class="text-primary">{{ studio.currentShapeLabel }}</span>
            · {{ studio.activeSkins.length }} tấm
          </div>
          <div class="text-xs text-muted mt-0.5 tabular-nums">
            {{ studio.currentLayoutRowsCount }} hàng · Form {{ studio.formulaLabel }}
          </div>
        </div>

        <button
          type="button"
          class="btn-outline-sm !min-h-9 !px-4 !text-xs font-semibold !border-primary/40 !text-primary shrink-0"
          @click="layoutModalOpen = true"
        >
          <i class="fa-solid fa-table-cells-large text-xs"></i>
          <span>Đổi bố cục</span>
        </button>
      </div>

      <!-- Exact-Fit Slider -->
      <div class="space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs sm:text-sm font-semibold text-foreground tabular-nums">
            Số trang phục: <span class="text-primary">{{ studio.activeSkins.length }}</span>
            <span class="text-xs font-normal text-muted ml-1">
              (tối đa {{ studio.totalEligiblePoolCount }} skin hợp lệ)
            </span>
          </div>

          <span
            class="px-2.5 py-1 rounded-full text-[11px] font-semibold tabular-nums"
            :class="{
              'bg-emerald-500/15 text-emerald-500': sliderDiffBadge.tone === 'green',
              'bg-amber-500/15 text-amber-500': sliderDiffBadge.tone === 'amber',
              'bg-rose-500/15 text-rose-500': sliderDiffBadge.tone === 'rose',
              'bg-primary-light text-primary': sliderDiffBadge.tone === 'blue',
            }"
          >
            {{ sliderDiffBadge.text }}
          </span>
        </div>

        <div v-if="sliderSteps.length > 1" class="flex items-center gap-2.5">
          <button
            type="button"
            class="w-9 h-9 rounded-full bg-background border border-border-strong hover:bg-secondary flex items-center justify-center text-foreground shrink-0 disabled:opacity-40"
            aria-label="Giảm xuống nấc bố cục khít thấp hơn"
            :disabled="currentSliderIndex <= 0"
            @click="stepSlider(-1)"
          >
            <i class="fa-solid fa-minus text-xs"></i>
          </button>

          <input
            type="range"
            class="flex-1 accent-[var(--primary)] cursor-pointer"
            :min="0"
            :max="sliderSteps.length - 1"
            :step="1"
            :value="currentSliderIndex"
            aria-label="Thanh trượt số trang phục khít hàng"
            @input="handleSliderInput"
          />

          <button
            type="button"
            class="w-9 h-9 rounded-full bg-background border border-border-strong hover:bg-secondary flex items-center justify-center text-foreground shrink-0 disabled:opacity-40"
            aria-label="Tăng lên nấc bố cục khít cao hơn"
            :disabled="currentSliderIndex >= sliderSteps.length - 1"
            @click="stepSlider(1)"
          >
            <i class="fa-solid fa-plus text-xs"></i>
          </button>
        </div>

        <p class="text-xs text-muted">
          Kéo để tăng / giảm số trang phục — bố cục đổi theo ngay trên ảnh.
          <template v-if="studio.accountId">Bớt tấm không được hoàn tiền.</template>
        </p>
      </div>
    </div>

    <!-- SECTION (Ảnh 4 & Ảnh 5 - right below Ảnh 3): TỈ LỆ THẮNG (TLT) + Drag-Drop + Del Delete -->
    <div v-if="studio.activeUaThich.length > 0 || (studio.optTltHorizontal && studio.uaThich.length > 0)" class="studio-card p-4 sm:p-5 space-y-3">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <div class="text-sm font-semibold text-foreground tabular-nums">
              Tỉ lệ thắng ({{ studio.activeUaThich.length }})
            </div>
            <label
              class="inline-flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer select-none"
              title="Tách ảnh tướng & thông số ghép ngang nối tiếp nhau, tự cân đối và đẩy phần dư xuống Tỉ lệ thắng đã ẩn"
            >
              <input
                type="checkbox"
                :checked="studio.optTltHorizontal"
                class="w-4 h-4 rounded border border-border-strong accent-primary cursor-pointer"
                @change="studio.setTltHorizontal($event.target.checked)"
              />
              <span>Tỉ lệ thắng nằm ngang</span>
              <span
                v-if="studio.optTltHorizontal"
                class="text-[11px] font-normal text-primary tabular-nums"
              >
                (tối đa {{ studio.maxHorizontalTltCount }} thẻ/hàng)
              </span>
            </label>
          </div>
          <p class="text-xs text-muted mt-0.5">
            <template v-if="studio.optTltHorizontal">
              Đang bật chế độ nằm ngang: tự ưu tiên số trận nhiều nhất → ít nhất và ẩn bớt phần dư xuống mục Tỉ lệ thắng đã ẩn để nhìn rõ chữ.
            </template>
            <template v-else>
              Nếu tỉ lệ thắng bị quá dày, bấm X hoặc chọn rồi nhấn phím Del để xoá cho dễ nhìn hơn bạn nhé! (Kéo thả để đổi vị trí)
            </template>
          </p>
        </div>

        <div v-if="selectedTltUids.length > 0" class="flex items-center gap-1.5 shrink-0">
          <span class="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-500 text-[11px] font-semibold tabular-nums">
            Đã chọn {{ selectedTltUids.length }}
          </span>
          <button
            type="button"
            class="btn-outline-sm !min-h-7 !px-2.5 !text-[11px] !border-rose-500/40 !text-rose-500"
            @click="handleDeleteSelectedTlt"
          >
            <i class="fa-solid fa-trash-can text-[10px]"></i>
            <span>Xoá (Del)</span>
          </button>
          <button
            type="button"
            class="btn-outline-sm !min-h-7 !px-2 !text-[11px]"
            @click="selectedTltUids = []"
          >
            Bỏ chọn
          </button>
        </div>
      </div>

      <div class="slot-cards-flex">
        <div
          v-for="u in studio.activeUaThich"
          :key="u.uid"
          class="clean-card"
          :class="{
            'swap-active': selectedTltUids.includes(u.uid),
            'drag-over': dragState.zone === 'ua_thich' && dragState.overId === u.uid,
          }"
          draggable="true"
          title="Kéo thả để đổi vị trí · Bấm để chọn rồi nhấn Del để xoá"
          @click="toggleSelectTlt(u.uid)"
          @dragstart="onZoneDragStart($event, 'ua_thich', u.uid)"
          @dragover="onZoneDragOver($event, 'ua_thich', u.uid)"
          @dragleave="onZoneDragLeave('ua_thich', u.uid)"
          @drop="onZoneDrop($event, 'ua_thich', u.uid)"
        >
          <div class="clean-card-thumb">
            <img
              class="main-img"
              :src="toThumb(u.image, 220)"
              alt="Tỉ lệ thắng"
              loading="lazy"
              decoding="async"
              draggable="false"
            />
            <span v-if="u.win_rate != null" class="card-pos-num">{{ u.win_rate }}%</span>
            <button
              type="button"
              class="card-x-btn"
              aria-label="Ẩn thẻ Tỉ lệ thắng này"
              title="Ẩn thẻ Tỉ lệ thắng này"
              @click.stop="handleRemoveSingleZoneItem('ua_thich', u.uid, 'thẻ Tỉ lệ thắng')"
            >
              <i class="fa-solid fa-xmark text-[9px]" aria-hidden="true"></i>
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- HIDDEN TLT RESTORE TRAY -->
    <div
      v-if="studio.hiddenUaThich.length > 0"
      class="rounded-xl border border-border bg-surface overflow-hidden"
    >
      <button
        type="button"
        :aria-expanded="hiddenTltOpen"
        class="group flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm font-medium text-foreground outline-none"
        @click="hiddenTltOpen = !hiddenTltOpen"
      >
        <span class="inline-flex items-center gap-2">
          <i class="fa-solid fa-eye-slash text-muted text-xs" aria-hidden="true"></i>
          <span>Tỉ lệ thắng đã ẩn</span>
          <span class="text-xs text-muted tabular-nums">({{ studio.hiddenUaThich.length }})</span>
        </span>
        <i
          class="fa-solid fa-chevron-down text-xs text-muted transition-[rotate,color] duration-200 group-hover:text-foreground"
          :class="{ 'rotate-180': hiddenTltOpen }"
          aria-hidden="true"
        ></i>
      </button>

      <div
        :inert="!hiddenTltOpen"
        class="grid transition-[grid-template-rows] duration-200 ease-out"
        :class="hiddenTltOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
      >
        <div class="min-h-0 overflow-hidden">
          <div class="px-4 pb-4">
            <div class="clean-cards-grid pt-1">
              <div
                v-for="u in studio.hiddenUaThich"
                :key="`hid_ut_${u.uid}`"
                class="pick-skin-card"
                title="Bấm để khôi phục thẻ TLT lên ảnh ghép"
                @click="studio.restoreHiddenUaThich(u.uid)"
              >
                <img :src="toThumb(u.image, 220)" alt="TLT đã ẩn" loading="lazy" decoding="async" />
                <div class="pick-skin-name">
                  <i class="fa-solid fa-plus text-[var(--success)] mr-1 text-[10px]" aria-hidden="true"></i>
                  <span>
                    {{
                      u.matches != null && u.win_rate != null
                        ? `${u.matches} trận · ${u.win_rate}%`
                        : u.win_rate != null
                          ? `TLT ${u.win_rate}%`
                          : u.matches != null
                            ? `${u.matches} trận`
                            : 'TLT'
                    }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- PRESERVED SECTION: TOP TỈNH + VIP CARD + BAG ITEMS + EVO WHEELS + KILL EFFECTS -->
    <div v-if="hasTopShowcaseGroup || studio.hasActiveProfileData" class="studio-card p-4 sm:p-5 space-y-3">
      <div class="row-between flex-wrap gap-2">
        <div class="text-sm font-semibold text-foreground flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>Top Tỉnh ({{ studio.activeTopTinh.length }})</span>
          <span v-if="studio.activeVipPayload">· VIP {{ studio.activeVipPayload.level }}</span>
          <span v-if="studio.activeRankTagPayload">· Mác {{ studio.activeRankTagPayload.label }}</span>
          <span>· Túi đồ ({{ studio.activeItemsPayload.length }})</span>
          <span v-if="studio.activeEvoWheels.length">· Tiến Hóa ({{ studio.activeEvoWheels.length }})</span>
          <span v-if="studio.activeEffects.length">· Hiệu Ứng ({{ studio.activeEffects.length }})</span>
          <span v-if="studio.inlineTopCols > 0" class="text-xs text-primary font-medium">
            (Chiếm {{ studio.inlineTopCols }} cột hàng đầu)
          </span>
        </div>
        <div class="flex items-center gap-2">
          <span v-if="swapState.id" class="text-xs text-primary font-medium">
            Đang chọn {{ swapState.label }} — bấm thẻ cùng nhóm để đổi vị trí hoặc thẻ nhóm khác để dời cả nhóm
            <button type="button" class="underline ml-1" @click="clearSwap">Huỷ</button>
          </span>
          <select
            v-model="studio.rankTag"
            class="hub-input-sm !h-7 !py-0 !px-2 !text-[11px] !w-auto"
            aria-label="Chọn Mác Rank"
            @change="studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false })"
          >
            <option value="">+ Mác Rank</option>
            <option v-for="rt in RANK_TAG_OPTIONS" :key="rt.id" :value="rt.id">Mác: {{ rt.label }}</option>
          </select>
          <button
            type="button"
            class="btn-outline-sm !min-h-7 !px-2.5 !text-[11px]"
            @click="openBagItemsModal"
          >
            <i class="fa-solid fa-bag-shopping text-[10px]"></i>
            <span>{{ studio.activeItemsPayload.length > 0 ? 'Sửa Túi đồ' : '+ Thêm Túi đồ' }}</span>
          </button>
        </div>
      </div>

      <div class="slot-cards-flex">
        <template v-for="zoneKey in orderedActiveTopZones" :key="zoneKey">
          <!-- VIP Card -->
          <div
            v-if="zoneKey === 'vip_card' && studio.activeVipPayload"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'vip_card',
              'drag-over': dragState.overZone === 'vip_card',
            }"
            draggable="true"
            @click="handleZoneCardClick('vip_card', 'vip', 'Khối VIP')"
            @dragstart="onZoneDragStart($event, 'vip_card', 'vip')"
            @dragover="onZoneDragOver($event, 'vip_card', 'vip')"
            @dragleave="onZoneDragLeave('vip_card', 'vip')"
            @drop="onZoneDrop($event, 'vip_card', 'vip')"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb !aspect-[283/343]">
              <img class="main-img" :src="studio.activeVipPayload.image" :alt="`VIP ${studio.activeVipPayload.level}`" />
              <div class="vip-card-text-overlay">{{ studio.activeVipPayload.text }}</div>
              <span class="card-pos-num">VIP {{ studio.activeVipPayload.level }}</span>
              <button
                type="button"
                class="card-x-btn"
                title="Xoá thẻ VIP"
                @click.stop="handleRemoveSingleZoneItem('vip_card', 'vip', 'thẻ VIP')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer" @click.stop>
              <div class="clean-skin-title">VIP {{ studio.activeVipPayload.level }}</div>
              <div class="evo-pills-row">
                <button type="button" class="evo-mini-btn active !px-1.5" @click.stop="handleEditVipQh">
                  Sửa QH
                </button>
              </div>
            </div>
          </div>

          <!-- Rank Tag Card -->
          <div
            v-else-if="zoneKey === 'rank_tag' && studio.activeRankTagPayload"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'rank_tag',
              'drag-over': dragState.overZone === 'rank_tag',
            }"
            draggable="true"
            @click="handleZoneCardClick('rank_tag', 'rank', `Mác ${studio.activeRankTagPayload.label}`)"
            @dragstart="onZoneDragStart($event, 'rank_tag', 'rank')"
            @dragover="onZoneDragOver($event, 'rank_tag', 'rank')"
            @dragleave="onZoneDragLeave('rank_tag', 'rank')"
            @drop="onZoneDrop($event, 'rank_tag', 'rank')"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb !aspect-[244/357] !bg-[#535386]">
              <img
                class="main-img !object-contain p-0.5"
                :src="studio.activeRankTagPayload.image"
                :alt="studio.activeRankTagPayload.label"
              />
              <span class="card-pos-num">Mác Rank</span>
              <button
                type="button"
                class="card-x-btn"
                title="Ẩn Mác Rank"
                @click.stop="handleRemoveSingleZoneItem('rank_tag', 'rank', 'Mác Rank')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer" @click.stop>
              <div class="clean-skin-title">{{ studio.activeRankTagPayload.label }}</div>
              <div class="evo-pills-row">
                <button
                  v-for="rt in RANK_TAG_OPTIONS"
                  :key="rt.id"
                  type="button"
                  class="evo-mini-btn"
                  :class="{ active: studio.rankTag === rt.id }"
                  @click.stop="selectEditorRankTag(rt.id)"
                >
                  {{ rt.shortLabel }}
                </button>
              </div>
            </div>
          </div>

          <!-- Top Tỉnh Cards -->
          <div
            v-else-if="zoneKey === 'top_tinh'"
            v-for="(t, tIdx) in studio.activeTopTinh"
            :key="t.uid"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'top_tinh' && swapState.id === t.uid,
              'drag-over': (dragState.zone === 'top_tinh' && dragState.overId === t.uid) || (dragState.zone !== 'top_tinh' && dragState.overZone === 'top_tinh'),
            }"
            draggable="true"
            @click="handleZoneCardClick('top_tinh', t.uid, `Top #${tIdx + 1}`)"
            @dragstart="onZoneDragStart($event, 'top_tinh', t.uid)"
            @dragover="onZoneDragOver($event, 'top_tinh', t.uid)"
            @dragleave="onZoneDragLeave('top_tinh', t.uid)"
            @drop="onZoneDrop($event, 'top_tinh', t.uid)"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb">
              <img class="main-img" :src="toThumb(t.image, 220)" alt="Top Tỉnh" loading="lazy" />
              <img
                v-if="getTopBadgeImage(t.badge_type)"
                class="top-center"
                :src="getTopBadgeImage(t.badge_type)"
                :style="topBadgeOverlayStyle"
                alt="Huy hiệu Top"
              />
              <span class="card-pos-num">#{{ tIdx + 1 }}</span>
              <button
                type="button"
                class="card-x-btn"
                title="Xoá danh hiệu Top này"
                @click.stop="handleRemoveSingleZoneItem('top_tinh', t.uid, 'danh hiệu Top')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer" @click.stop>
              <div class="evo-pills-row">
                <button
                  v-for="bp in TOP_BADGE_PILLS"
                  :key="bp.key"
                  type="button"
                  class="evo-mini-btn"
                  :class="{ active: (t.badge_type || 'khu_vuc') === bp.key }"
                  @click.stop="setTopItemBadge(t, bp.key)"
                >
                  {{ bp.label }}
                </button>
              </div>
            </div>
          </div>

          <!-- Bag Items Card -->
          <div
            v-else-if="zoneKey === 'bag_items' && studio.activeItemsPayload.length > 0"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'bag_items',
              'drag-over': dragState.overZone === 'bag_items',
            }"
            draggable="true"
            @click="handleZoneCardClick('bag_items', 'bag', 'Thẻ Túi đồ')"
            @dragstart="onZoneDragStart($event, 'bag_items', 'bag')"
            @dragover="onZoneDragOver($event, 'bag_items', 'bag')"
            @dragleave="onZoneDragLeave('bag_items', 'bag')"
            @drop="onZoneDrop($event, 'bag_items', 'bag')"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb !aspect-square">
              <div
                class="w-full h-full"
                style="background: linear-gradient(90deg, #5cffff, #ff9cfa); padding: 2px;"
              >
                <div class="bg-[#535386] w-full h-full rounded-[6px] p-1.5 flex items-center justify-center">
                  <!-- 1 món -->
                  <div
                    v-if="studio.activeItemsPayload.length === 1"
                    class="w-full flex flex-col items-center justify-center gap-1"
                  >
                    <img
                      :src="toThumb(studio.activeItemsPayload[0]?.image, 120)"
                      :alt="studio.activeItemsPayload[0]?.name || 'Túi đồ'"
                      class="max-h-[60%] max-w-full object-contain"
                      loading="lazy"
                    />
                    <span class="text-white text-[10px] font-bold">{{ studio.activeItemsPayload[0]?.quantity }}</span>
                  </div>
                  <!-- 2 món -->
                  <div
                    v-else-if="studio.activeItemsPayload.length === 2"
                    class="w-full h-full flex flex-col items-center justify-center gap-1"
                  >
                    <div
                      v-for="(it, iIdx) in studio.activeItemsPayload"
                      :key="iIdx"
                      class="flex-1 w-full flex items-center justify-center gap-1"
                    >
                      <img
                        :src="toThumb(it.image, 100)"
                        :alt="it.name || 'Túi đồ'"
                        class="max-h-full max-w-[60%] object-contain"
                        loading="lazy"
                      />
                      <span class="text-white text-[10px] font-bold">{{ it.quantity }}</span>
                    </div>
                  </div>
                  <!-- 3 món -->
                  <div
                    v-else-if="studio.activeItemsPayload.length === 3"
                    class="w-full h-full flex items-center justify-center gap-1"
                  >
                    <div class="flex-1 h-full flex items-center justify-center">
                      <img
                        :src="toThumb(studio.activeItemsPayload[0]?.image, 100)"
                        :alt="studio.activeItemsPayload[0]?.name || 'Túi đồ'"
                        class="max-h-[80%] max-w-full object-contain"
                        loading="lazy"
                      />
                    </div>
                    <div class="flex-1 h-full flex flex-col items-center justify-center gap-1">
                      <div
                        v-for="(it, iIdx) in studio.activeItemsPayload.slice(1)"
                        :key="iIdx + 1"
                        class="flex-1 w-full flex items-center justify-center gap-1"
                      >
                        <img
                          :src="toThumb(it.image, 80)"
                          :alt="it.name || 'Túi đồ'"
                          class="max-h-full max-w-[60%] object-contain"
                          loading="lazy"
                        />
                        <span class="text-white text-[10px] font-bold">{{ it.quantity }}</span>
                      </div>
                    </div>
                  </div>
                  <!-- 4 món (hoặc nhiều hơn) -->
                  <div v-else class="w-full h-full grid grid-cols-2 grid-rows-2 gap-1">
                    <div
                      v-for="(it, iIdx) in studio.activeItemsPayload.slice(0, 4)"
                      :key="iIdx"
                      class="flex items-center justify-center gap-1 min-w-0"
                    >
                      <img
                        :src="toThumb(it.image, 80)"
                        :alt="it.name || 'Túi đồ'"
                        class="max-h-full max-w-[60%] object-contain"
                        loading="lazy"
                      />
                      <span class="text-white text-[10px] font-bold">{{ it.quantity }}</span>
                    </div>
                  </div>
                </div>
              </div>
              <span class="card-pos-num">Túi ({{ studio.activeItemsPayload.length }})</span>
              <button
                type="button"
                class="card-x-btn"
                title="Xoá thẻ Túi đồ"
                @click.stop="handleRemoveSingleZoneItem('bag_items', 'bag', 'thẻ Túi đồ')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer" @click.stop>
              <div class="clean-skin-title">Túi đồ</div>
              <div class="evo-pills-row">
                <button type="button" class="evo-mini-btn active !px-1.5" @click.stop="openBagItemsModal">
                  Sửa / Sắp xếp
                </button>
              </div>
            </div>
          </div>

          <!-- Evo Wheels -->
          <div
            v-else-if="zoneKey === 'evo_wheel'"
            v-for="(w, wIdx) in studio.activeEvoWheels"
            :key="w.uid"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'evo_wheel' && swapState.id === w.uid,
              'drag-over': (dragState.zone === 'evo_wheel' && dragState.overId === w.uid) || (dragState.zone !== 'evo_wheel' && dragState.overZone === 'evo_wheel'),
            }"
            draggable="true"
            @click="handleZoneCardClick('evo_wheel', w.uid, `Vòng Tiến Hóa #${wIdx + 1}`)"
            @dragstart="onZoneDragStart($event, 'evo_wheel', w.uid)"
            @dragover="onZoneDragOver($event, 'evo_wheel', w.uid)"
            @dragleave="onZoneDragLeave('evo_wheel', w.uid)"
            @drop="onZoneDrop($event, 'evo_wheel', w.uid)"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb !aspect-square">
              <img class="main-img" :src="toThumb(w.image, 220)" alt="Vòng Tiến Hóa" loading="lazy" />
              <span class="card-pos-num">EVO #{{ wIdx + 1 }}</span>
              <button
                type="button"
                class="card-x-btn"
                title="Xoá vòng tiến hóa"
                @click.stop="handleRemoveSingleZoneItem('evo_wheel', w.uid, 'vòng tiến hóa')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer">
              <div class="clean-skin-title" :title="w.label || 'Vòng Tiến Hóa'">
                {{ w.label || 'Vòng Tiến Hóa' }}
              </div>
            </div>
          </div>

          <!-- Kill Effects -->
          <div
            v-else-if="zoneKey === 'effect'"
            v-for="(ef, eIdx) in studio.activeEffects"
            :key="ef.id"
            class="clean-card"
            :class="{
              'swap-active': swapState.zone === 'effect' && swapState.id === ef.id,
              'drag-over': (dragState.zone === 'effect' && dragState.overId === ef.id) || (dragState.zone !== 'effect' && dragState.overZone === 'effect'),
            }"
            draggable="true"
            @click="handleZoneCardClick('effect', ef.id, ef.name || `Hiệu ứng #${eIdx + 1}`)"
            @dragstart="onZoneDragStart($event, 'effect', ef.id)"
            @dragover="onZoneDragOver($event, 'effect', ef.id)"
            @dragleave="onZoneDragLeave('effect', ef.id)"
            @drop="onZoneDrop($event, 'effect', ef.id)"
            @dragend="onZoneDragEnd"
          >
            <div class="clean-card-thumb !aspect-[16/10]">
              <img class="main-img" :src="toThumb(ef.image, 220)" :alt="ef.name" loading="lazy" />
              <span class="card-pos-num">#{{ eIdx + 1 }}</span>
              <button
                type="button"
                class="card-x-btn"
                title="Bỏ hiệu ứng hạ"
                @click.stop="handleRemoveSingleZoneItem('effect', ef.id, ef.name || 'hiệu ứng hạ')"
              >
                <i class="fa-solid fa-xmark text-[9px]"></i>
              </button>
            </div>
            <div class="clean-card-footer">
              <div class="clean-skin-title" :title="ef.name">{{ ef.name }}</div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- PRESERVED SECTION 2: QUICK EVO LEVEL & PK WAVE CUSTOMIZER -->
    <div
      v-if="activeEvoSkins.length > 0 || activeWaveSkins.length > 0"
      class="studio-card p-4 sm:p-5 space-y-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-sm font-semibold text-foreground">
          Tuỳ chỉnh nhanh Bậc EVO ({{ activeEvoSkins.length }}) &amp; Phụ kiện WaVe ({{ activeWaveSkins.length }})
        </div>
        <span v-if="activeEvoSkins.length > 0" class="text-[11px] text-muted">
          Bấm X hoặc chọn thẻ rồi nhấn Del để ẩn khỏi ảnh ghép
        </span>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <!-- EVO skins -->
        <div
          v-for="sk in activeEvoSkins"
          :key="`evo_q_${sk.uid}`"
          class="relative flex items-center gap-3 p-2.5 pr-9 rounded-xl bg-background border transition-colors cursor-pointer"
          :class="
            selectedEvoUid === sk.uid
              ? 'border-primary ring-1 ring-primary/40 bg-primary/5'
              : 'border-border hover:border-border-strong'
          "
          @click="toggleSelectEvoCard(sk)"
        >
          <button
            v-if="sk.selected !== false"
            type="button"
            class="absolute top-2 right-2 w-6 h-6 rounded-lg border border-border bg-surface/90 text-muted hover:text-red-400 hover:border-red-400/50 hover:bg-red-500/10 flex items-center justify-center transition-colors"
            title="Ẩn skin EVO khỏi ảnh ghép (hoặc chọn thẻ rồi nhấn Del)"
            :aria-label="`Ẩn ${sk.name}`"
            @click.stop="handleHideEvoSkin(sk)"
          >
            <i class="fa-solid fa-xmark text-[11px]" aria-hidden="true"></i>
          </button>
          <img
            :src="toThumb(sk.image, 120)"
            :alt="sk.name"
            class="w-10 h-14 rounded-lg object-cover border border-border-strong shrink-0"
          />
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="text-xs font-semibold text-foreground truncate" :title="sk.name">
                {{ sk.name }}
              </span>
              <span
                v-if="sk.selected === false"
                class="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 text-[10px] font-semibold shrink-0"
              >
                Đang ẩn · bấm bậc để hiện
              </span>
            </div>
            <div class="flex items-center gap-1 flex-wrap">
              <button
                v-for="pill in EVO_LEVEL_PILLS"
                :key="pill.key"
                type="button"
                class="evo-mini-btn !px-2 !py-0.5"
                :class="{
                  active: isEvoPillActive(sk, pill) && pill.key !== 'max',
                  'evo-max-active': isEvoPillActive(sk, pill) && pill.key === 'max',
                }"
                @click.stop="studio.setSkinEvoLevel(sk.uid, pill.key)"
              >
                {{ pill.label }}
              </button>
            </div>
          </div>
        </div>

        <!-- WaVe skins -->
        <div
          v-for="item in activeWaveSkins"
          :key="`wave_q_${item.skin.uid}`"
          class="flex items-center gap-3 p-2.5 rounded-xl bg-background border border-border"
        >
          <img
            :src="toThumb(item.skin.image, 120)"
            :alt="item.skin.name"
            class="w-10 h-14 rounded-lg object-cover border border-border-strong shrink-0"
          />
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="text-xs font-semibold text-foreground truncate" :title="item.skin.name">
              {{ item.skin.name }}
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="evo-mini-btn !px-2.5 !py-0.5"
                :class="{ active: !item.skin.wave_acc_enabled }"
                @click="toggleWaveForSkin(item.skin, item.wave, false)"
              >
                Tắt
              </button>
              <button
                type="button"
                class="evo-mini-btn !px-2.5 !py-0.5"
                :class="{ active: Boolean(item.skin.wave_acc_enabled) }"
                @click="toggleWaveForSkin(item.skin, item.wave, true)"
              >
                PK WaVe
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Account Name, Format, Quick Actions & Spacing Accordion -->
    <div class="studio-card p-4 sm:p-5 space-y-4">
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-model="studio.accountName"
          type="text"
          aria-label="Tên tài khoản hoặc tiêu đề ảnh"
          class="hub-input flex-1 min-w-[200px] font-medium"
          placeholder="Tên tài khoản / tiêu đề ảnh"
          @keydown.enter.prevent="handleRenameAccount"
        />
        <button
          type="button"
          class="btn-outline-sm min-h-10 !rounded-xl px-3.5 shrink-0"
          :disabled="renameBusy"
          @click="handleRenameAccount"
        >
          <i class="fa-solid text-xs" :class="renameBusy ? 'fa-spinner fa-spin' : 'fa-check'"></i>
          <span>Lưu tên</span>
        </button>

        <div class="seg-group" role="radiogroup" aria-label="Định dạng tải ảnh">
          <button
            v-for="fmt in FORMAT_OPTIONS"
            :key="fmt.value"
            type="button"
            role="radio"
            :aria-checked="studio.cfg.format === fmt.value"
            class="seg-btn !h-9 !px-2.5"
            :class="{ active: studio.cfg.format === fmt.value }"
            @click="selectFormat(fmt.value)"
          >
            {{ fmt.label }}
          </button>
        </div>

        <button
          v-if="studio.accountId"
          type="button"
          class="btn-text-danger min-h-9 px-3 text-xs shrink-0"
          @click="handleDeletePoster"
        >
          <i class="fa-solid fa-trash-can text-xs"></i>
          <span>Xoá đơn</span>
        </button>
      </div>

      <label class="inline-flex items-center gap-2.5 text-xs sm:text-sm text-foreground cursor-pointer select-none">
        <input
          v-model="studio.optPrintMemo"
          type="checkbox"
          @change="onEditorPrintMemoToggle"
        />
        <span>In tên / mã số trực tiếp lên khung Hồ sơ</span>
      </label>

      <!-- Spacing & Top Badge % Accordion -->
      <div class="rounded-xl border border-border bg-background overflow-hidden">
        <button
          type="button"
          :aria-expanded="spacingOpen"
          class="group flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-foreground outline-none"
          @click="spacingOpen = !spacingOpen"
        >
          <span class="inline-flex items-center gap-2">
            <i class="fa-solid fa-ruler-combined text-muted"></i>
            <span>Tinh chỉnh khoảng cách (px) &amp; Cỡ huy hiệu Top (%)</span>
          </span>
          <i
            class="fa-solid fa-chevron-down text-xs text-muted transition-[rotate,color] duration-200 group-hover:text-foreground"
            :class="{ 'rotate-180': spacingOpen }"
          ></i>
        </button>

        <div
          :inert="!spacingOpen"
          class="grid transition-[grid-template-rows] duration-200 ease-out"
          :class="spacingOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
        >
          <div class="min-h-0 overflow-hidden">
            <div class="px-3.5 pb-3.5 pt-1 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              <label class="flex flex-col gap-1.5 bg-surface border border-border rounded-xl px-3 py-2.5">
                <span class="row-between">
                  <span class="text-muted">Khoảng cách Hàng</span>
                  <b class="tabular-nums text-foreground">{{ studio.cfg.rowGapPx }}px</b>
                </span>
                <input v-model.number="studio.cfg.rowGapPx" type="range" min="0" max="100" step="2" class="w-full" @input="onSpacingChange" />
              </label>

              <label class="flex flex-col gap-1.5 bg-surface border border-border rounded-xl px-3 py-2.5">
                <span class="row-between">
                  <span class="text-muted">Khoảng cách Khối ngang</span>
                  <b class="tabular-nums text-foreground">{{ studio.cfg.blockGapPx }}px</b>
                </span>
                <input v-model.number="studio.cfg.blockGapPx" type="range" min="0" max="60" step="1" class="w-full" @input="onSpacingChange" />
              </label>

              <label class="flex flex-col gap-1.5 bg-surface border border-border rounded-xl px-3 py-2.5">
                <span class="row-between">
                  <span class="text-muted">Khoảng cách Skin và TLT</span>
                  <b class="tabular-nums text-foreground">{{ studio.cfg.tltGapPx }}px</b>
                </span>
                <input v-model.number="studio.cfg.tltGapPx" type="range" min="0" max="100" step="2" class="w-full" @input="onSpacingChange" />
              </label>

              <label class="flex flex-col gap-1.5 bg-surface border border-border rounded-xl px-3 py-2.5">
                <span class="row-between">
                  <span class="text-muted">Lề viền ngoài</span>
                  <b class="tabular-nums text-foreground">{{ studio.cfg.outerMarginPx }}px</b>
                </span>
                <input v-model.number="studio.cfg.outerMarginPx" type="range" min="0" max="60" step="1" class="w-full" @input="onSpacingChange" />
              </label>

              <label class="flex flex-col gap-1.5 bg-surface border border-border rounded-xl px-3 py-2.5">
                <span class="row-between">
                  <span class="text-muted">Cỡ huy hiệu Top</span>
                  <b class="tabular-nums text-foreground">{{ studio.cfg.topBadgeScale }}%</b>
                </span>
                <input v-model.number="studio.cfg.topBadgeScale" type="range" min="30" max="95" step="2" class="w-full" @input="onSpacingChange" />
              </label>

              <div class="flex items-center">
                <button type="button" class="btn-outline-sm w-full" @click="studio.resetSpacingDefaults()">
                  <i class="fa-solid fa-rotate-left text-xs text-muted"></i>
                  <span>Đặt lại mặc định</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Modal 1: Đổi bố cục (Vuông / Chữ nhật / Tự động — 100% khít hàng) -->
    <LayoutPickerModal
      :open="layoutModalOpen"
      @close="layoutModalOpen = false"
      @select="handleSelectLayoutCandidate"
    />

    <!-- Modal 2: Xác nhận xuất ảnh + Chọn Lượt ghép / Ví VNĐ + Kết quả HD sạch -->
    <RenderConfirmModal
      :open="exportModalOpen"
      mode="editor"
      :busy="studio.renderBusy"
      :result-url="exportResultUrl"
      :result-meta="exportResultMeta"
      @close="exportModalOpen = false"
      @confirm="handleConfirmExport"
      @clone-new="handleCloneAsNewOrder"
    />

    <BagItemsEditModal
      :open="bagItemsModalOpen"
      @close="bagItemsModalOpen = false"
    />
    </template>
  </section>
</template>
