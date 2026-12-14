<script setup>
import { computed, ref, watch, nextTick, onBeforeUnmount, onMounted } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { normalizeVi } from '../../utils/formatters.js';
import { DEFAULT_SKIN_TAGS, getEffectiveSkinTagId, getTagLabel } from '../../utils/skinRules.js';
import { useMarqueeSelect } from '../../composables/useMarqueeSelect.js';

const catalogStore = useCatalogStore();
const ui = useUiStore();

const clusters = computed(() => catalogStore.skinClusters || []);
const skins = computed(() => catalogStore.skins || []);
const tagOptions = computed(() => (catalogStore.skinTags?.length ? catalogStore.skinTags : DEFAULT_SKIN_TAGS));
const skinMap = computed(() => new Map((catalogStore.skins || []).map((s) => [s.id, s])));

const enabledCount = computed(() => clusters.value.filter((c) => c.enabled).length);

// Form state
const editingId = ref('');
const clusterName = ref('');
const clusterSkinIds = ref([]);
const busy = ref(false);

// Filters
const search = ref('');
const clusterTagFilter = ref('all');
const visibleLimit = ref(120);

// Cluster list search
const clusterSearch = ref('');

// Marquee picker + shift-click + preview drag
const pickerGridRef = ref(null);
const lastClickedSkinId = ref('');
const previewDragIdx = ref(-1);
const previewDragOverIdx = ref(-1);

// Preview strip horizontal scroll
const previewStripRef = ref(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);

// Hold-to-scroll buttons
let scrollHoldRaf = 0;
let scrollHoldDir = 0;
let scrollHoldStart = 0;

// Hold-to-move skin buttons
let moveHoldDelay = 0;
let moveHoldInterval = 0;
const activeHoldMoveId = ref('');

// Multi-select on preview strip
const previewSelectedIds = ref([]);
const previewLastClickedId = ref('');
const previewJumpPos = ref('');

const isPreviewSelected = (id) => previewSelectedIds.value.includes(id);

const togglePreviewSelect = (event, skinId) => {
  if (event?.shiftKey && previewLastClickedId.value) {
    const iA = clusterSkinIds.value.indexOf(previewLastClickedId.value);
    const iB = clusterSkinIds.value.indexOf(skinId);
    if (iA >= 0 && iB >= 0) {
      const rangeIds = clusterSkinIds.value.slice(Math.min(iA, iB), Math.max(iA, iB) + 1);
      const allSelected = rangeIds.every((id) => previewSelectedIds.value.includes(id));
      if (allSelected) {
        const removeSet = new Set(rangeIds);
        previewSelectedIds.value = previewSelectedIds.value.filter((id) => !removeSet.has(id));
      } else {
        const curSet = new Set(previewSelectedIds.value);
        const toAdd = rangeIds.filter((id) => !curSet.has(id));
        if (toAdd.length) {
          previewSelectedIds.value = [...previewSelectedIds.value, ...toAdd];
        }
      }
      previewLastClickedId.value = skinId;
      return;
    }
  }
  if (previewSelectedIds.value.includes(skinId)) {
    previewSelectedIds.value = previewSelectedIds.value.filter((id) => id !== skinId);
  } else {
    previewSelectedIds.value = [...previewSelectedIds.value, skinId];
  }
  previewLastClickedId.value = skinId;
};

const clearPreviewSelection = () => {
  previewSelectedIds.value = [];
  previewLastClickedId.value = '';
};

const updatePreviewScrollState = () => {
  const el = previewStripRef.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 2;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
};

const stopHoldScroll = () => {
  if (scrollHoldRaf) cancelAnimationFrame(scrollHoldRaf);
  scrollHoldRaf = 0;
  scrollHoldDir = 0;
};

const startHoldScroll = (dir) => {
  stopHoldScroll();
  const el = previewStripRef.value;
  if (!el) return;
  el.scrollLeft += dir * 180;
  updatePreviewScrollState();
  scrollHoldDir = dir;
  scrollHoldStart = performance.now();
  const step = () => {
    if (!scrollHoldDir || !previewStripRef.value) return;
    if (performance.now() - scrollHoldStart >= 160) {
      const cur = previewStripRef.value;
      cur.scrollLeft += scrollHoldDir * 16;
      updatePreviewScrollState();
      if (
        (scrollHoldDir < 0 && cur.scrollLeft <= 0) ||
        (scrollHoldDir > 0 && cur.scrollLeft + cur.clientWidth >= cur.scrollWidth - 1)
      ) {
        stopHoldScroll();
        return;
      }
    }
    scrollHoldRaf = requestAnimationFrame(step);
  };
  scrollHoldRaf = requestAnimationFrame(step);
  window.addEventListener('pointerup', stopHoldScroll, { once: true });
  window.addEventListener('pointercancel', stopHoldScroll, { once: true });
};

const onPreviewWheel = (ev) => {
  const el = previewStripRef.value;
  if (!el) return;
  if (el.scrollWidth > el.clientWidth && Math.abs(ev.deltaY) >= Math.abs(ev.deltaX)) {
    ev.preventDefault();
    el.scrollLeft += ev.deltaY;
    updatePreviewScrollState();
  }
};

const onPreviewStripDragOver = (ev) => {
  if (previewDragIdx.value < 0 || !previewStripRef.value) return;
  const rect = previewStripRef.value.getBoundingClientRect();
  if (ev.clientX < rect.left + 72) {
    previewStripRef.value.scrollLeft -= 18;
    updatePreviewScrollState();
  } else if (ev.clientX > rect.right - 72) {
    previewStripRef.value.scrollLeft += 18;
    updatePreviewScrollState();
  }
};

const moveSkinById = (skinId, dir) => {
  const idx = clusterSkinIds.value.indexOf(skinId);
  const target = idx + dir;
  if (idx < 0 || target < 0 || target >= clusterSkinIds.value.length) return false;
  const arr = [...clusterSkinIds.value];
  [arr[idx], arr[target]] = [arr[target], arr[idx]];
  clusterSkinIds.value = arr;
  nextTick(() => {
    const el = previewStripRef.value?.querySelector(`[data-preview-id="${skinId}"]`);
    el?.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    updatePreviewScrollState();
  });
  return true;
};

const moveSkinsByIds = (ids, dir) => {
  const selSet = new Set(ids.filter((id) => clusterSkinIds.value.includes(id)));
  if (selSet.size === 0) return false;
  const arr = [...clusterSkinIds.value];
  let moved = false;
  if (dir < 0) {
    for (let i = 1; i < arr.length; i++) {
      if (selSet.has(arr[i]) && !selSet.has(arr[i - 1])) {
        const tmp = arr[i];
        arr[i] = arr[i - 1];
        arr[i - 1] = tmp;
        moved = true;
      }
    }
  } else if (dir > 0) {
    for (let i = arr.length - 2; i >= 0; i--) {
      if (selSet.has(arr[i]) && !selSet.has(arr[i + 1])) {
        const tmp = arr[i];
        arr[i] = arr[i + 1];
        arr[i + 1] = tmp;
        moved = true;
      }
    }
  }
  if (!moved) return false;
  clusterSkinIds.value = arr;
  const orderedSel = arr.filter((id) => selSet.has(id));
  const focusId = dir < 0 ? orderedSel[0] : orderedSel[orderedSel.length - 1];
  nextTick(() => {
    const el = previewStripRef.value?.querySelector(`[data-preview-id="${focusId}"]`);
    el?.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    updatePreviewScrollState();
  });
  return true;
};

const movePreviewSelectionTo = (targetIdxRaw) => {
  if (!previewSelectedIds.value.length) return;
  const selSet = new Set(previewSelectedIds.value);
  const moving = clusterSkinIds.value.filter((id) => selSet.has(id));
  const remaining = clusterSkinIds.value.filter((id) => !selSet.has(id));
  const idx = Math.max(0, Math.min(remaining.length, targetIdxRaw));
  clusterSkinIds.value = [...remaining.slice(0, idx), ...moving, ...remaining.slice(idx)];
  nextTick(() => {
    const el = previewStripRef.value?.querySelector(`[data-preview-id="${moving[0]}"]`);
    el?.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    updatePreviewScrollState();
  });
};

const jumpPreviewSelection = () => {
  const n = parseInt(String(previewJumpPos.value || '').trim(), 10);
  if (!Number.isFinite(n) || n < 1) return;
  movePreviewSelectionTo(n - 1);
  previewJumpPos.value = '';
};

const stopHoldMove = () => {
  if (moveHoldDelay) clearTimeout(moveHoldDelay);
  if (moveHoldInterval) clearInterval(moveHoldInterval);
  moveHoldDelay = 0;
  moveHoldInterval = 0;
  activeHoldMoveId.value = '';
};

const startHoldMoveIds = (ids, dir) => {
  stopHoldMove();
  if (!ids.length) return;
  activeHoldMoveId.value = ids[0];
  moveSkinsByIds(ids, dir);
  moveHoldDelay = window.setTimeout(() => {
    moveHoldInterval = window.setInterval(() => {
      if (!moveSkinsByIds(ids, dir)) stopHoldMove();
    }, 75);
  }, 200);
  window.addEventListener('pointerup', stopHoldMove, { once: true });
  window.addEventListener('pointercancel', stopHoldMove, { once: true });
};

const startHoldMove = (skinId, dir) => {
  if (isPreviewSelected(skinId) && previewSelectedIds.value.length > 1) {
    startHoldMoveIds([...previewSelectedIds.value], dir);
  } else {
    startHoldMoveIds([skinId], dir);
  }
};

const startHoldMoveSelected = (dir) => {
  startHoldMoveIds([...previewSelectedIds.value], dir);
};

const onPreviewKeyDown = (ev) => {
  if (!previewSelectedIds.value.length) return;
  const tag = (ev.target?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (ev.key === 'ArrowLeft') {
    ev.preventDefault();
    moveSkinsByIds(previewSelectedIds.value, -1);
  } else if (ev.key === 'ArrowRight') {
    ev.preventDefault();
    moveSkinsByIds(previewSelectedIds.value, 1);
  } else if (ev.key === 'Escape') {
    clearPreviewSelection();
  }
};

onMounted(() => {
  nextTick(updatePreviewScrollState);
  window.addEventListener('keydown', onPreviewKeyDown);
});

onBeforeUnmount(() => {
  stopHoldScroll();
  stopHoldMove();
  window.removeEventListener('keydown', onPreviewKeyDown);
});

watch(
  () => clusterSkinIds.value,
  (ids) => {
    const validSet = new Set(ids);
    const filtered = previewSelectedIds.value.filter((id) => validSet.has(id));
    if (filtered.length !== previewSelectedIds.value.length) {
      previewSelectedIds.value = filtered;
    }
    nextTick(updatePreviewScrollState);
  }
);

const { isDragging, justDragged, hitIds, box, onContainerMouseDown } = useMarqueeSelect({
  containerRef: pickerGridRef,
  cardSelector: '[data-selectable-id]',
  idAttr: 'data-selectable-id',
  allowStartOnCard: true,
  onSelectionCommit(committedIds) {
    if (!committedIds.length) return;
    const allAlreadySelected = committedIds.every((id) => clusterSkinIds.value.includes(id));
    if (allAlreadySelected) {
      const removeSet = new Set(committedIds);
      clusterSkinIds.value = clusterSkinIds.value.filter((id) => !removeSet.has(id));
    } else {
      const curSet = new Set(clusterSkinIds.value);
      const toAdd = committedIds.filter((id) => !curSet.has(id));
      if (toAdd.length) {
        clusterSkinIds.value = [...clusterSkinIds.value, ...toAdd];
      }
    }
    lastClickedSkinId.value = committedIds[committedIds.length - 1];
  },
});

const isEditing = computed(() => !!editingId.value);

const buildThumbUrl = (sk) => {
  if (!sk?.image) return '';
  return `${sk.image}${sk.image.includes('?') ? '&' : '?'}w=180`;
};

const currentTagIdOf = (sk) => getEffectiveSkinTagId(sk, tagOptions.value);

const matchesTag = (sk) => {
  if (clusterTagFilter.value === 'all') return true;
  if (clusterTagFilter.value === 'none') {
    const tid = currentTagIdOf(sk);
    return !tid || tid === 'none';
  }
  return currentTagIdOf(sk) === clusterTagFilter.value;
};

const filteredSkins = computed(() => {
  const q = normalizeVi(search.value);
  return skins.value.filter((sk) => {
    if (!matchesTag(sk)) return false;
    if (!q) return true;
    const haystack = normalizeVi(`${sk.name || ''} ${sk.champion || ''} ${sk.id || ''}`);
    return haystack.includes(q);
  });
});

const filteredTotal = computed(() => filteredSkins.value.length);
const visibleSkins = computed(() => filteredSkins.value.slice(0, visibleLimit.value));
const hasMore = computed(() => filteredSkins.value.length > visibleLimit.value);

const positionInCluster = (skinId) => clusterSkinIds.value.indexOf(skinId);

const toggleSkin = (sk) => {
  if (!sk?.id) return;
  const idx = positionInCluster(sk.id);
  if (idx >= 0) {
    clusterSkinIds.value.splice(idx, 1);
  } else {
    clusterSkinIds.value.push(sk.id);
  }
};

const removeFromCluster = (skinId) => {
  const idx = positionInCluster(skinId);
  if (idx >= 0) clusterSkinIds.value.splice(idx, 1);
};

const onSkinCardClick = (event, sk) => {
  if (justDragged.value || !sk?.id) return;
  if (event?.shiftKey && lastClickedSkinId.value) {
    const iA = filteredSkins.value.findIndex((s) => s.id === lastClickedSkinId.value);
    const iB = filteredSkins.value.findIndex((s) => s.id === sk.id);
    if (iA >= 0 && iB >= 0) {
      const lo = Math.min(iA, iB);
      const hi = Math.max(iA, iB);
      const rangeIds = filteredSkins.value.slice(lo, hi + 1).map((s) => s.id);
      const allAlreadySelected = rangeIds.every((id) => clusterSkinIds.value.includes(id));
      if (allAlreadySelected) {
        const removeSet = new Set(rangeIds);
        clusterSkinIds.value = clusterSkinIds.value.filter((id) => !removeSet.has(id));
      } else {
        const curSet = new Set(clusterSkinIds.value);
        const toAdd = rangeIds.filter((id) => !curSet.has(id));
        if (toAdd.length) {
          clusterSkinIds.value = [...clusterSkinIds.value, ...toAdd];
        }
      }
      lastClickedSkinId.value = sk.id;
      return;
    }
  }
  toggleSkin(sk);
  lastClickedSkinId.value = sk.id;
};

const onPreviewDragStart = (idx, ev) => {
  previewDragIdx.value = idx;
  try {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', String(idx));
  } catch (e) {
    /* noop */
  }
};

const onPreviewDragOver = (idx) => {
  previewDragOverIdx.value = idx;
};

const onPreviewDrop = (targetIdx) => {
  if (previewDragIdx.value >= 0 && previewDragIdx.value !== targetIdx) {
    const arr = [...clusterSkinIds.value];
    const [moved] = arr.splice(previewDragIdx.value, 1);
    arr.splice(targetIdx, 0, moved);
    clusterSkinIds.value = arr;
  }
  previewDragIdx.value = -1;
  previewDragOverIdx.value = -1;
};

const onPreviewDragEnd = () => {
  previewDragIdx.value = -1;
  previewDragOverIdx.value = -1;
};

const moveInCluster = (index, dir) => {
  const arr = clusterSkinIds.value;
  const target = index + dir;
  if (target < 0 || target >= arr.length) return;
  const tmp = arr[index];
  arr[index] = arr[target];
  arr[target] = tmp;
};

const resetForm = () => {
  editingId.value = '';
  clusterName.value = '';
  clusterSkinIds.value = [];
};

const startEdit = (cl) => {
  editingId.value = cl.id;
  clusterName.value = cl.name || '';
  clusterSkinIds.value = [...(cl.skin_ids || [])];
  clusterSearch.value = '';
};

const autoName = () => {
  const names = clusterSkinIds.value.slice(0, 2).map((id) => skinMap.value.get(id)?.name || id);
  return clusterSkinIds.value.length === 2 ? `Cặp ${names.join(' + ')}` : `Cụm ${names.join(' + ')}`;
};

const saveCluster = async () => {
  if (clusterSkinIds.value.length < 2 || busy.value) return;
  busy.value = true;
  try {
    const existing = clusters.value.find((c) => c.id === editingId.value);
    const nextList = clusters.value.map((c) => ({ ...c, skin_ids: [...(c.skin_ids || [])] }));
    const finalName = clusterName.value.trim() || autoName();
    if (existing) {
      const target = nextList.find((c) => c.id === editingId.value);
      target.name = finalName;
      target.skin_ids = [...clusterSkinIds.value];
    } else {
      nextList.push({
        id: `cluster_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name: finalName,
        enabled: true,
        skin_ids: [...clusterSkinIds.value],
      });
    }
    const res = await catalogStore.saveSkinClusters(nextList);
    if (!res?.ok) {
      ui.showToast(res?.error || 'Lưu cụm thất bại.');
      return;
    }
    ui.showToast(existing ? 'Đã cập nhật cụm.' : 'Đã tạo cụm mới.');
    resetForm();
  } finally {
    busy.value = false;
  }
};

const persistList = async (nextList, okMsg) => {
  const res = await catalogStore.saveSkinClusters(nextList);
  if (!res?.ok) {
    ui.showToast(res?.error || 'Lưu cụm thất bại.');
    return false;
  }
  if (okMsg) ui.showToast(okMsg);
  return true;
};

const toggleClusterEnabled = async (cl) => {
  const nextList = clusters.value.map((c) =>
    c.id === cl.id ? { ...c, enabled: !c.enabled, skin_ids: [...(c.skin_ids || [])] } : { ...c, skin_ids: [...(c.skin_ids || [])] }
  );
  await persistList(nextList);
};

const moveCluster = async (index, dir) => {
  const target = index + dir;
  if (target < 0 || target >= clusters.value.length) return;
  const nextList = clusters.value.map((c) => ({ ...c, skin_ids: [...(c.skin_ids || [])] }));
  const tmp = nextList[index];
  nextList[index] = nextList[target];
  nextList[target] = tmp;
  await persistList(nextList);
};

const deleteCluster = async (cl) => {
  if (!window.confirm(`Xoá cụm "${cl.name || 'không tên'}"?`)) return;
  const nextList = clusters.value.filter((c) => c.id !== cl.id);
  const ok = await persistList(nextList, 'Đã xoá cụm.');
  if (ok && editingId.value === cl.id) resetForm();
};

const displayName = (cl, idx) => cl.name?.trim() || `Cụm #${idx + 1}`;

const searchedClusters = computed(() => {
  const q = normalizeVi(clusterSearch.value);
  if (!q) return clusters.value;
  return clusters.value.filter((c) => normalizeVi(c.name || '').includes(q));
});

const clusterSkinObjects = computed(() =>
  clusterSkinIds.value.map((id) => skinMap.value.get(id)).filter(Boolean)
);

watch([search, clusterTagFilter], () => {
  visibleLimit.value = 120;
});

const tagLabel = (sk) => {
  const tid = currentTagIdOf(sk);
  if (!tid || tid === 'none') return '';
  return getTagLabel(tid, tagOptions.value);
};
</script>

<template>
  <div class="space-y-4">
    <!-- Banner hướng dẫn -->
    <div class="studio-card p-3.5 text-xs text-muted flex items-start gap-2.5">
      <i class="fa-solid fa-circle-info text-primary mt-0.5"></i>
      <p class="leading-relaxed">
        Các cụm đang <strong class="text-foreground">Bật</strong> sẽ tự động gom đứng cạnh nhau theo đúng thứ tự trái
        &rarr; phải khi ghép ảnh (cả quét ảnh, nhập text, lấy từ Garena). Việc gom cụm
        <strong class="text-foreground">không</strong> làm đổi vị trí <strong>#1..#N</strong> gốc trong Kho Skin.
      </p>
    </div>

    <!-- Khối 1: Tạo / Sửa cụm -->
    <div class="studio-card p-4 sm:p-5 space-y-4">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <h3 class="text-sm font-semibold flex items-center gap-2">
          <i :class="isEditing ? 'fa-solid fa-pen-to-square' : 'fa-solid fa-layer-group'" class="text-primary"></i>
          {{ isEditing ? 'Đang sửa cụm' : 'Tạo cụm mới' }}
        </h3>
        <span class="text-[11px] px-2 py-0.5 rounded-full bg-primary/10 text-primary font-semibold">
          {{ clusterSkinIds.length }} skin đã chọn
        </span>
      </div>

      <!-- Preview thứ tự đứng cạnh nhau -->
      <div class="rounded-xl border border-dashed border-border bg-background/70 p-3">
        <div v-if="clusterSkinIds.length === 0" class="space-y-2.5">
          <div class="flex items-center gap-3">
            <div class="w-[76px] aspect-[382/539] rounded-lg border border-dashed border-border flex items-center justify-center text-[10px] text-muted">
              Skin 1
            </div>
            <i class="fa-solid fa-arrow-right text-primary text-xs"></i>
            <div class="w-[76px] aspect-[382/539] rounded-lg border border-dashed border-border flex items-center justify-center text-[10px] text-muted">
              Skin 2
            </div>
          </div>
          <p class="text-[11px] text-muted">Nhấn vào các skin bên dưới để thêm vào cụm (tối thiểu 2 skin).</p>
        </div>
        <div v-else class="space-y-2.5">
          <div
            v-if="previewSelectedIds.length > 0"
            class="flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-lg bg-primary/10 border border-primary/30"
          >
            <span class="text-xs font-semibold text-primary mr-1">Đang chọn {{ previewSelectedIds.length }} skin</span>
            <button
              type="button"
              class="btn-outline-sm !px-2 !py-1 text-xs"
              @click="movePreviewSelectionTo(0)"
            >
              <i class="fa-solid fa-angles-left mr-1"></i>Về đầu
            </button>
            <button
              type="button"
              class="btn-merge-gold !px-2.5 !py-1 !text-xs select-none"
              @pointerdown.prevent="startHoldMoveSelected(-1)"
              @pointerleave="stopHoldMove"
              title="Nhấn hoặc đè giữ để đẩy nhanh sang trái"
            >
              <i class="fa-solid fa-arrow-left mr-1"></i>Sang trái
            </button>
            <button
              type="button"
              class="btn-merge-gold !px-2.5 !py-1 !text-xs select-none"
              @pointerdown.prevent="startHoldMoveSelected(1)"
              @pointerleave="stopHoldMove"
              title="Nhấn hoặc đè giữ để đẩy nhanh sang phải"
            >
              Sang phải<i class="fa-solid fa-arrow-right ml-1"></i>
            </button>
            <button
              type="button"
              class="btn-outline-sm !px-2 !py-1 text-xs"
              @click="movePreviewSelectionTo(clusterSkinIds.length)"
            >
              Về cuối<i class="fa-solid fa-angles-right ml-1"></i>
            </button>
            <span class="text-xs text-muted ml-1">#</span>
            <input
              v-model="previewJumpPos"
              type="number"
              min="1"
              class="hub-input-sm !h-7 !w-16 !px-2 text-xs"
              placeholder="Vị trí"
              @keyup.enter="jumpPreviewSelection"
            />
            <button type="button" class="btn-outline-sm !px-2 !py-1 text-xs" @click="jumpPreviewSelection">
              Đặt tới #N
            </button>
            <button
              type="button"
              class="btn-secondary-ui !px-2 !py-1 text-xs ml-auto"
              @click="clearPreviewSelection"
            >
              Bỏ chọn
            </button>
          </div>
          <div v-else class="text-[11px] text-muted">
            <i class="fa-solid fa-hand-pointer text-primary mr-1"></i>Nhấn vào 1 hoặc nhiều thẻ bên dưới (Shift+Click chọn đoạn) để di chuyển cả nhóm sang trái/phải, hoặc đè giữ nút mũi tên để đi nhanh.
          </div>
          <div class="relative flex items-center gap-1.5">
          <button
            type="button"
            class="shrink-0 w-8 h-28 rounded-lg border border-border bg-surface hover:border-primary hover:text-primary flex items-center justify-center transition disabled:opacity-30 disabled:pointer-events-none select-none"
            :disabled="!canScrollLeft"
            title="Nhấn hoặc giữ để cuộn sang trái"
            @pointerdown.prevent="startHoldScroll(-1)"
            @pointerleave="stopHoldScroll"
          >
            <i class="fa-solid fa-chevron-left text-sm"></i>
          </button>
          <div
            ref="previewStripRef"
            class="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto pb-1"
            @scroll="updatePreviewScrollState"
            @wheel="onPreviewWheel"
            @dragover.prevent="onPreviewStripDragOver"
          >
            <template v-for="(sk, i) in clusterSkinObjects" :key="sk.id">
              <i v-if="i > 0" class="fa-solid fa-arrow-right text-primary text-[10px] shrink-0"></i>
              <div
                class="w-[86px] shrink-0 cursor-grab active:cursor-grabbing rounded-lg transition"
                draggable="true"
                :data-preview-id="sk.id"
                :class="[
                  {
                    'opacity-50': previewDragIdx === i,
                    'ring-2 ring-primary': activeHoldMoveId === sk.id || (previewDragOverIdx === i && previewDragIdx !== i),
                  },
                  { 'ring-2 ring-amber-400 bg-amber-400/10 p-0.5': isPreviewSelected(sk.id) },
                ]"
                @click="togglePreviewSelect($event, sk.id)"
                @dragstart="onPreviewDragStart(i, $event)"
                @dragover.prevent="onPreviewDragOver(i)"
                @drop.prevent="onPreviewDrop(i)"
                @dragend="onPreviewDragEnd"
              >
                <div class="clean-card-thumb relative">
                  <span class="card-pos-num">{{ String(i + 1) }}</span>
                  <button type="button" class="card-x-btn" @click.stop="removeFromCluster(sk.id)">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                  <span
                    v-if="isPreviewSelected(sk.id)"
                    class="absolute bottom-1 right-1 z-10 w-4 h-4 rounded-full bg-amber-400 text-black text-[9px] font-bold flex items-center justify-center shadow"
                  >
                    <i class="fa-solid fa-check"></i>
                  </span>
                  <img :src="buildThumbUrl(sk)" :alt="sk.name" class="main-img" loading="lazy" decoding="async" />
                </div>
                <div class="clean-skin-title mt-1">{{ sk.name }}</div>
                <div class="flex items-center justify-center gap-1 mt-1">
                  <button
                    type="button"
                    class="btn-outline-sm !px-1.5 !py-0.5"
                    :disabled="i === 0"
                    title="Nhấn hoặc đè giữ để đẩy nhanh sang trái"
                    @click.stop
                    @pointerdown.stop.prevent="startHoldMove(sk.id, -1)"
                    @pointerup="stopHoldMove"
                  >
                    <i class="fa-solid fa-arrow-left text-[10px]"></i>
                  </button>
                  <button
                    type="button"
                    class="btn-outline-sm !px-1.5 !py-0.5"
                    :disabled="i === clusterSkinIds.length - 1"
                    title="Nhấn hoặc đè giữ để đẩy nhanh sang phải"
                    @click.stop
                    @pointerdown.stop.prevent="startHoldMove(sk.id, 1)"
                    @pointerup="stopHoldMove"
                  >
                    <i class="fa-solid fa-arrow-right text-[10px]"></i>
                  </button>
                </div>
              </div>
            </template>
          </div>
          <button
            type="button"
            class="shrink-0 w-8 h-28 rounded-lg border border-border bg-surface hover:border-primary hover:text-primary flex items-center justify-center transition disabled:opacity-30 disabled:pointer-events-none select-none"
            :disabled="!canScrollRight"
            title="Nhấn hoặc giữ để cuộn sang phải"
            @pointerdown.prevent="startHoldScroll(1)"
            @pointerleave="stopHoldScroll"
          >
            <i class="fa-solid fa-chevron-right text-sm"></i>
          </button>
          </div>
        </div>
      </div>

      <!-- Tên cụm + nút lưu -->
      <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
        <input
          v-model="clusterName"
          class="hub-input-sm flex-1"
          placeholder="Tên cụm (tuỳ chọn, VD: Cặp Nakroth + Violet — để trống tự đặt)"
        />
        <button
          type="button"
          class="btn-merge-gold shrink-0"
          :disabled="clusterSkinIds.length < 2 || busy"
          @click="saveCluster"
        >
          <i class="fa-solid fa-floppy-disk mr-1"></i>
          {{ busy ? 'Đang lưu...' : 'Lưu cụm' }}
        </button>
        <button v-if="isEditing" type="button" class="btn-outline-sm shrink-0" @click="resetForm">
          Huỷ sửa
        </button>
        <button v-else type="button" class="btn-outline-sm shrink-0" @click="resetForm">
          Làm mới
        </button>
      </div>

      <!-- Tìm kiếm & lọc tag -->
      <div class="space-y-2.5 pt-1">
        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <div class="relative flex-1 min-w-[220px]">
            <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-muted text-xs"></i>
            <input
              v-model="search"
              class="hub-input-sm !pl-8 !pr-8"
              placeholder="Tìm skin theo tên hoặc tướng..."
            />
            <button
              v-if="search"
              type="button"
              class="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-foreground text-xs"
              @click="search = ''"
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
          <select v-model="clusterTagFilter" class="hub-select-sm !w-full sm:!w-52 shrink-0">
            <option value="all">Tất cả tag</option>
            <option value="none">Chưa gắn tag</option>
            <option v-for="t in tagOptions" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <span class="text-[11px] text-muted shrink-0 whitespace-nowrap">{{ filteredTotal }} skin</span>
        </div>
        <div class="flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            class="q-chip"
            :class="{ active: clusterTagFilter === 'all' }"
            @click="clusterTagFilter = 'all'"
          >
            Tất cả
          </button>
          <button
            type="button"
            class="q-chip"
            :class="{ active: clusterTagFilter === 'none' }"
            @click="clusterTagFilter = 'none'"
          >
            Chưa gắn tag
          </button>
          <button
            v-for="t in tagOptions"
            :key="t.id"
            type="button"
            class="q-chip"
            :class="{ active: clusterTagFilter === t.id }"
            @click="clusterTagFilter = t.id"
          >
            {{ t.name }}
          </button>
        </div>
      </div>

      <!-- Lưới chọn skin -->
      <div class="text-[11px] text-muted">
        <i class="fa-solid fa-wand-magic-sparkles text-primary mr-1"></i>Kéo chuột quét trực tiếp trên các thẻ để chọn nhanh nhiều skin (tự cộng dồn) • Giữ Shift + Click để chọn cả đoạn • Kéo thẻ trên khung xem trước để đổi thứ tự.
      </div>
      <div
        ref="pickerGridRef"
        class="max-h-[520px] overflow-y-auto pr-1 lib-marquee-wrap select-none"
        @mousedown="onContainerMouseDown"
      >
        <div v-if="isDragging" class="lib-marquee-box" :style="{ left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` }"></div>
        <div v-if="visibleSkins.length === 0" class="py-10 text-center text-sm text-muted">
          <i class="fa-solid fa-box-open text-2xl mb-2 block opacity-50"></i>
          Không tìm thấy skin phù hợp.
        </div>
        <div v-else class="grid grid-cols-[repeat(auto-fill,minmax(78px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(90px,1fr))] gap-1.5">
          <div
            v-for="sk in visibleSkins"
            :key="sk.id"
            class="clean-card !cursor-pointer"
            :data-selectable-id="sk.id"
            :class="{
              'lib-selected-card': positionInCluster(sk.id) >= 0,
              'lib-marquee-hit': hitIds.has(sk.id),
            }"
            @click="onSkinCardClick($event, sk)"
          >
            <div class="clean-card-thumb relative">
              <span class="card-pos-num">#{{ sk.learned_order ?? '—' }}</span>
              <span
                v-if="positionInCluster(sk.id) >= 0"
                class="absolute top-1.5 right-1.5 z-10 w-5 h-5 rounded-full bg-primary text-primary-foreground text-[10px] font-bold flex items-center justify-center shadow"
              >
                {{ positionInCluster(sk.id) + 1 }}
              </span>
              <img :src="buildThumbUrl(sk)" :alt="sk.name" class="main-img" loading="lazy" decoding="async" />
            </div>
            <div class="clean-card-footer !p-1">
              <div class="clean-skin-title !text-[10px]" :title="sk.name">{{ sk.name }}</div>
              <div v-if="tagLabel(sk)" class="text-[9px] text-primary mt-0.5 truncate">{{ tagLabel(sk) }}</div>
            </div>
          </div>
        </div>
        <div v-if="hasMore" class="pt-3 text-center">
          <button type="button" class="btn-outline-sm" @click="visibleLimit += 120">
            <i class="fa-solid fa-chevron-down mr-1"></i> Xem thêm 120 skin
          </button>
        </div>
      </div>
    </div>

    <!-- Khối 2: Cụm đã train -->
    <div class="studio-card p-4 sm:p-5 space-y-3">
      <div class="flex items-center justify-between gap-2 flex-wrap">
        <h3 class="text-sm font-semibold flex items-center gap-2">
          <i class="fa-solid fa-list-check text-primary"></i>
          Cụm đã train
        </h3>
        <div class="flex items-center gap-2">
          <span class="text-[11px] px-2 py-0.5 rounded-full bg-muted/20 text-muted font-semibold">
            {{ enabledCount }}/{{ clusters.length }} đang bật
          </span>
          <div v-if="clusters.length >= 4" class="relative">
            <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-[10px]"></i>
            <input
              v-model="clusterSearch"
              class="hub-input-sm !py-1 pl-7 text-xs w-44"
              placeholder="Tìm cụm..."
            />
          </div>
        </div>
      </div>

      <div v-if="clusters.length === 0" class="py-8 text-center text-sm text-muted">
        <i class="fa-solid fa-layer-group text-2xl mb-2 block opacity-50"></i>
        Chưa có cụm nào. Tạo cụm đầu tiên ở phía trên.
      </div>

      <div v-else class="space-y-3">
        <div
          v-for="(cl, idx) in searchedClusters"
          :key="cl.id"
          class="rounded-xl border border-border bg-background/60 p-3.5 space-y-3"
          :class="{ 'opacity-60': !cl.enabled }"
        >
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2 flex-wrap min-w-0">
              <span class="text-[11px] font-bold text-primary shrink-0">#{{ idx + 1 }}</span>
              <span class="text-sm font-semibold truncate">{{ displayName(cl, idx) }}</span>
              <span class="text-[10px] px-1.5 py-0.5 rounded bg-muted/20 text-muted shrink-0">
                {{ cl.skin_ids?.length || 0 }} skin
              </span>
              <button
                type="button"
                class="text-[10px] px-2 py-0.5 rounded-full font-semibold transition-colors shrink-0"
                :class="cl.enabled ? 'bg-primary text-primary-foreground' : 'bg-muted/30 text-muted'"
                @click="toggleClusterEnabled(cl)"
              >
                {{ cl.enabled ? 'Đang bật' : 'Đang tắt' }}
              </button>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" class="btn-outline-sm !px-2" :disabled="idx === 0" title="Lên" @click="moveCluster(idx, -1)">
                <i class="fa-solid fa-arrow-up text-[10px]"></i>
              </button>
              <button
                type="button"
                class="btn-outline-sm !px-2"
                :disabled="idx === clusters.length - 1"
                title="Xuống"
                @click="moveCluster(idx, 1)"
              >
                <i class="fa-solid fa-arrow-down text-[10px]"></i>
              </button>
              <button type="button" class="btn-outline-sm !px-2" title="Sửa" @click="startEdit(cl)">
                <i class="fa-solid fa-pen text-[10px]"></i>
              </button>
              <button type="button" class="btn-outline-sm !px-2 !text-danger" title="Xoá" @click="deleteCluster(cl)">
                <i class="fa-solid fa-trash text-[10px]"></i>
              </button>
            </div>
          </div>

          <div class="flex items-center gap-2 overflow-x-auto pb-1">
            <template v-for="(sid, sIdx) in cl.skin_ids || []" :key="sid">
              <i v-if="sIdx > 0" class="fa-solid fa-arrow-right text-muted text-xs shrink-0"></i>
              <div v-if="skinMap.get(sid)" class="w-[74px] sm:w-[82px] shrink-0">
                <div class="clean-card-thumb relative">
                  <span class="card-pos-num">#{{ skinMap.get(sid).learned_order ?? '—' }}</span>
                  <img
                    :src="buildThumbUrl(skinMap.get(sid))"
                    :alt="skinMap.get(sid).name"
                    class="main-img"
                    loading="lazy"
                    decoding="async"
                  />
                </div>
                <div class="clean-skin-title mt-1">{{ skinMap.get(sid).name }}</div>
              </div>
              <div
                v-else
                class="w-[74px] sm:w-[82px] shrink-0 aspect-[382/539] rounded-lg border border-dashed border-border flex items-center justify-center text-[10px] text-muted"
              >
                ?
              </div>
            </template>
          </div>
        </div>

        <div v-if="searchedClusters.length === 0 && clusterSearch" class="py-6 text-center text-sm text-muted">
          Không tìm thấy cụm phù hợp.
        </div>
      </div>
    </div>
  </div>
</template>
