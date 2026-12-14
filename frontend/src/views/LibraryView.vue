<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import HorizontalScroller from '../components/common/HorizontalScroller.vue';
import DuplicatesPanel from '../components/library/DuplicatesPanel.vue';
import EditSkinModal from '../components/library/EditSkinModal.vue';
import TagManagerModal from '../components/library/TagManagerModal.vue';
import UploadSkinModal from '../components/library/UploadSkinModal.vue';
import { useMarqueeSelect } from '../composables/useMarqueeSelect.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';
import { normalizeVi } from '../utils/formatters.js';
import { getEffectiveSkinTagId, getTagLabel } from '../utils/skinRules.js';

const SLICE_STEP = 120;

const catalogStore = useCatalogStore();
const ui = useUiStore();

const searchQuery = ref('');
const activeTagFilter = ref('ALL'); // 'ALL' | '__EMPTY__' | tag.id
const visibleLimit = ref(SLICE_STEP);

// Modals & Accordion Panels
const duplicatesOpen = ref(false);
const tagManagerOpen = ref(false);
const uploadModalOpen = ref(false);
const editModalOpen = ref(false);
const ignoredTrayOpen = ref(false);
const editingSkin = ref(null);
const duplicatesPanelRef = ref(null);
const tagScrollerRef = ref(null);

// Multi-select & Hover state
const selectedSkinIds = ref(new Set());
const lastClickedSkinId = ref('');
const hoveredSkinId = ref('');
const batchTagTarget = ref('');

// Progressive IntersectionObserver + Marquee refs
const gridContainerRef = ref(null);
const sentinelRef = ref(null);
let intersectionObs = null;

// Map of valid tag IDs -> priority index (0..N-1)
const tagPriorityMap = computed(() => {
  const map = new Map();
  (catalogStore.skinTags || []).forEach((t, idx) => {
    map.set(String(t.id || '').trim(), idx);
  });
  return map;
});

function resolveValidTagId(sk) {
  const eff = getEffectiveSkinTagId(sk, catalogStore.skinTags);
  return eff && tagPriorityMap.value.has(eff) ? eff : '';
}

function resolveDisplayTagLabel(sk) {
  return getTagLabel(getEffectiveSkinTagId(sk, catalogStore.skinTags), catalogStore.skinTags);
}

const tagFilterStats = computed(() => {
  const counts = new Map();
  let untagged = 0;
  for (const sk of catalogStore.skins) {
    const vid = resolveValidTagId(sk);
    if (!vid) {
      untagged++;
    } else {
      counts.set(vid, (counts.get(vid) || 0) + 1);
    }
  }
  return { counts, untagged };
});

watch(
  () => catalogStore.skinTags.length,
  () => {
    nextTick(() => tagScrollerRef.value?.updateFlags?.());
  }
);

const filteredSkins = computed(() => {
  const qNorm = normalizeVi(searchQuery.value);
  const filter = activeTagFilter.value;
  const pMap = tagPriorityMap.value;
  const untaggedRank = pMap.size + 100;

  const matched = catalogStore.skins.filter((sk) => {
    if (qNorm) {
      const hay = sk._searchNorm || normalizeVi(`${sk.name || ''} ${sk.id || ''}`);
      if (!hay.includes(qNorm)) return false;
    }
    if (filter === 'ALL') return true;
    const vid = resolveValidTagId(sk);
    if (filter === '__EMPTY__') return !vid;
    return vid === filter;
  });

  return matched.sort((a, b) => {
    const va = resolveValidTagId(a);
    const vb = resolveValidTagId(b);
    const ra = va ? pMap.get(va) : untaggedRank;
    const rb = vb ? pMap.get(vb) : untaggedRank;
    if (ra !== rb) return ra - rb;

    const oa = Number.isFinite(Number(a.learned_order)) ? Number(a.learned_order) : 999999;
    const ob = Number.isFinite(Number(b.learned_order)) ? Number(b.learned_order) : 999999;
    if (oa !== ob) return oa - ob;

    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });
});

watch(
  () => catalogStore.skins,
  (list) => {
    if (selectedSkinIds.value.size === 0) return;
    const valid = new Set(list.map((s) => s.id));
    const next = new Set();
    for (const id of selectedSkinIds.value) {
      if (valid.has(id)) next.add(id);
    }
    selectedSkinIds.value = next;
  }
);

watch([searchQuery, activeTagFilter], () => {
  visibleLimit.value = SLICE_STEP;
});

const visibleSkins = computed(() =>
  filteredSkins.value.slice(0, visibleLimit.value)
);

const remainingCount = computed(() =>
  Math.max(0, filteredSkins.value.length - visibleSkins.value.length)
);

function loadMoreSlice() {
  if (visibleLimit.value < filteredSkins.value.length) {
    visibleLimit.value = Math.min(
      filteredSkins.value.length,
      visibleLimit.value + SLICE_STEP
    );
  }
}

function setupIntersectionObserver() {
  if (intersectionObs) {
    intersectionObs.disconnect();
    intersectionObs = null;
  }
  if (typeof IntersectionObserver === 'undefined' || !sentinelRef.value) return;

  intersectionObs = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        loadMoreSlice();
      }
    },
    { rootMargin: '480px 0px' }
  );
  intersectionObs.observe(sentinelRef.value);
}

watch(
  () => sentinelRef.value,
  () => {
    nextTick(setupIntersectionObserver);
  }
);

// Marquee drag selection
const { isDragging, justDragged, hitIds, box, onContainerMouseDown } = useMarqueeSelect({
  containerRef: gridContainerRef,
  cardSelector: '[data-selectable-id]',
  idAttr: 'data-selectable-id',
  onSelectionCommit(committedIds, additive) {
    const next = additive ? new Set(selectedSkinIds.value) : new Set();
    for (const id of committedIds) {
      next.add(id);
    }
    selectedSkinIds.value = next;
    if (committedIds.length > 0) {
      lastClickedSkinId.value = committedIds[committedIds.length - 1];
    }
  },
});

function buildSkinThumbUrl(sk) {
  if (!sk.image) return '';
  const sep = sk.image.includes('?') ? '&' : '?';
  return `${sk.image}${sep}w=180`;
}

function onCardClick(e, sk) {
  if (justDragged.value) return;
  if (e.target.closest('button')) return;

  const list = filteredSkins.value;
  if (e.shiftKey && lastClickedSkinId.value) {
    const iA = list.findIndex((x) => x.id === lastClickedSkinId.value);
    const iB = list.findIndex((x) => x.id === sk.id);
    if (iA !== -1 && iB !== -1) {
      const [lo, hi] = iA < iB ? [iA, iB] : [iB, iA];
      const next = e.ctrlKey || e.metaKey ? new Set(selectedSkinIds.value) : new Set();
      for (let i = lo; i <= hi; i++) {
        next.add(list[i].id);
      }
      selectedSkinIds.value = next;
      return;
    }
  }

  const next = new Set(selectedSkinIds.value);
  if (next.has(sk.id)) {
    next.delete(sk.id);
  } else {
    next.add(sk.id);
  }
  selectedSkinIds.value = next;
  lastClickedSkinId.value = sk.id;
}

function selectAllFiltered() {
  selectedSkinIds.value = new Set(filteredSkins.value.map((s) => s.id));
}

function clearSelection() {
  selectedSkinIds.value = new Set();
}

function openEditSkin(sk) {
  editingSkin.value = sk;
  editModalOpen.value = true;
}

async function handleDeleteSingleSkin(sk) {
  const res = await ui.runConfirmedAction({
    title: 'Xoá trang phục',
    message: `Xoá "${sk.name}" (${sk.id}) khỏi Kho Skin? Bạn có thể bấm Ctrl+Z để hoàn tác.`,
    confirmLabel: 'Xoá skin',
    danger: true,
    onExecute: () => catalogStore.deleteSkin(sk.id),
  });
  if (res && res.ok && !res.cancelled && duplicatesOpen.value) {
    duplicatesPanelRef.value?.runDuplicateScan();
  }
}

async function handleBatchApplyTag() {
  const ids = Array.from(selectedSkinIds.value);
  if (ids.length === 0) return;
  const tier = batchTagTarget.value === '__CLEAR__' ? '' : batchTagTarget.value;
  if (!tier && batchTagTarget.value !== '__CLEAR__') {
    ui.showToast('Vui lòng chọn Tag muốn gán cho các skin đã chọn.');
    return;
  }
  const res = await catalogStore.batchUpdateTag(ids, tier);
  if (res.ok) {
    batchTagTarget.value = '';
  }
}

async function handleBatchDelete() {
  const ids = Array.from(selectedSkinIds.value);
  if (ids.length === 0) return;

  const res = await ui.runConfirmedAction({
    title: 'Xoá hàng loạt skin',
    message: `Xoá ${ids.length} trang phục đang chọn khỏi Kho Skin? Hỗ trợ bấm Ctrl+Z để hoàn tác.`,
    confirmLabel: `Xoá ${ids.length} skin`,
    danger: true,
    onExecute: () => catalogStore.batchDelete(ids),
  });

  if (res && res.ok && !res.cancelled) {
    clearSelection();
    if (duplicatesOpen.value) {
      duplicatesPanelRef.value?.runDuplicateScan();
    }
  }
}

// Ignored Skins Tray Actions
async function handleRestoreIgnored(ign) {
  const res = await catalogStore.unignoreSkin({ id: ign.id });
  if (res.ok) {
    ui.showToast(`Đã gỡ "${ign.name || ign.id}" khỏi danh sách ẩn.`);
  }
}

async function handleRestoreAllIgnored() {
  if (catalogStore.ignoredSkins.length === 0) return;
  const res = await ui.runConfirmedAction({
    title: 'Khôi phục toàn bộ skin đã ẩn',
    message: `Gỡ toàn bộ ${catalogStore.ignoredSkins.length} mẫu khỏi danh sách tự động bỏ qua khi quét?`,
    confirmLabel: 'Khôi phục tất cả',
    onExecute: () => catalogStore.unignoreSkin({ clear_all: true }),
  });
  if (res && res.ok && !res.cancelled) {
    ui.showToast('Đã xoá sạch danh sách skin bị ẩn.');
  }
}

// Keyboard Shortcuts: Ctrl+A, Ctrl+Z, Delete/Backspace (selected or hovered), Escape
function hasLocalModalOpen() {
  return Boolean(
    tagManagerOpen.value ||
      uploadModalOpen.value ||
      editModalOpen.value ||
      ui.hasAnyModalOpen()
  );
}

async function handleKeyDown(e) {
  if (hasLocalModalOpen()) return;
  const tag = e.target?.tagName?.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) {
    return;
  }

  const isMod = e.ctrlKey || e.metaKey;

  if (isMod && !e.shiftKey && e.key.toLowerCase() === 'z') {
    if (catalogStore.libUndoStack.length > 0) {
      e.preventDefault();
      await catalogStore.undoLibAction();
    }
    return;
  }

  if (isMod && e.key.toLowerCase() === 'a') {
    if (filteredSkins.value.length > 0) {
      e.preventDefault();
      selectAllFiltered();
      ui.showToast(`Đã chọn ${filteredSkins.value.length} skin đang lọc.`);
    }
    return;
  }

  if (e.key === 'Escape' && selectedSkinIds.value.size > 0) {
    e.preventDefault();
    clearSelection();
    return;
  }

  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (selectedSkinIds.value.size > 1) {
      e.preventDefault();
      await handleBatchDelete();
      return;
    }
    const singleId =
      selectedSkinIds.value.size === 1
        ? Array.from(selectedSkinIds.value)[0]
        : hoveredSkinId.value;
    if (singleId) {
      e.preventDefault();
      const res = await catalogStore.deleteSkin(singleId);
      if (res.ok) {
        const next = new Set(selectedSkinIds.value);
        next.delete(singleId);
        selectedSkinIds.value = next;
        if (hoveredSkinId.value === singleId) hoveredSkinId.value = '';
      }
    }
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeyDown);
  if (catalogStore.skins.length === 0 && !catalogStore.loading) {
    await catalogStore.fetchCatalog();
  }
  nextTick(() => {
    setupIntersectionObserver();
    tagScrollerRef.value?.updateFlags?.();
  });
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeyDown);
  if (intersectionObs) {
    intersectionObs.disconnect();
    intersectionObs = null;
  }
});
</script>

<template>
  <div class="space-y-4 page-enter pb-16">
    <!-- Header & Primary Actions (Single H1, text-xl font-semibold) -->
    <div class="row-between flex-wrap gap-3">
      <div>
        <div class="flex items-center gap-2">
          <h1 class="text-xl font-semibold text-foreground">Kho Skin hệ thống</h1>
          <span class="det-chip">{{ catalogStore.skins.length }}</span>
        </div>
        <p class="hint-xs mt-1">
          Kéo chuột khoanh vùng chọn nhanh · <kbd class="px-1.5 py-0.5 rounded bg-secondary text-foreground text-xs">Ctrl+A</kbd> chọn hết ·
          <kbd class="px-1.5 py-0.5 rounded bg-secondary text-foreground text-xs">Delete</kbd> xoá thẻ đang chọn ·
          <kbd class="px-1.5 py-0.5 rounded bg-secondary text-foreground text-xs">Ctrl+Z</kbd> hoàn tác
        </p>
      </div>

      <div class="row-flex-gap">
        <button
          v-if="catalogStore.libUndoStack.length > 0"
          type="button"
          class="btn-outline-sm"
          :disabled="catalogStore.libUndoBusy"
          title="Hoàn tác thao tác gần nhất (Ctrl+Z)"
          @click="catalogStore.undoLibAction()"
        >
          <i class="fa-solid fa-rotate-left text-primary text-xs"></i>
          <span>Hoàn tác ({{ catalogStore.libUndoStack.length }})</span>
        </button>

        <button
          type="button"
          class="btn-outline-sm"
          :class="{ '!border-primary !text-primary': duplicatesOpen }"
          @click="duplicatesOpen = !duplicatesOpen"
        >
          <span>Quét trùng lặp</span>
        </button>

        <button
          type="button"
          class="btn-outline-sm"
          @click="tagManagerOpen = true"
        >
          <span>Quản lý Tag & thứ tự</span>
        </button>

        <a href="/api/rules/export" class="btn-outline-sm">
          <span>Xuất quy tắc (.json)</span>
        </a>

        <button
          type="button"
          class="btn-merge-gold !min-h-[36px] !px-3.5 !text-xs"
          @click="uploadModalOpen = true"
        >
          <i class="fa-solid fa-plus text-[11px]"></i>
          <span>Thêm Skin mới</span>
        </button>
      </div>
    </div>

    <!-- Collapsible Duplicates Scanner Panel -->
    <DuplicatesPanel
      ref="duplicatesPanelRef"
      :open="duplicatesOpen"
      @close="duplicatesOpen = false"
      @edit-skin="openEditSkin"
    />

    <!-- Search + Horizontal Tag Filter Scroller (R10) -->
    <section class="studio-card p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <!-- Search Box (inset-y-0 flex items-center, zero negative translate) -->
        <div class="relative flex-1 min-w-[220px] max-w-md">
          <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs text-muted">
            <i class="fa-solid fa-magnifying-glass"></i>
          </span>
          <input
            v-model="searchQuery"
            type="text"
            placeholder="Tìm tên tướng, tên skin hoặc mã skin_xxxx..."
            class="hub-input-sm !pl-8 !pr-8"
          />
          <span
            v-if="searchQuery"
            class="absolute inset-y-0 right-2.5 flex items-center"
          >
            <button
              type="button"
              class="relative before:absolute before:-inset-2 text-muted hover:text-foreground text-xs"
              aria-label="Xoá tìm kiếm"
              title="Xoá tìm kiếm"
              @click="searchQuery = ''"
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </span>
        </div>

        <!-- Quick Selection Controls -->
        <div class="row-flex-gap">
          <span class="text-xs text-muted tabular-nums">
            Hiển thị <strong class="text-foreground font-medium">{{ visibleSkins.length }}</strong> /
            <strong class="text-foreground font-medium">{{ filteredSkins.length }}</strong> skin
          </span>

          <button
            v-if="filteredSkins.length > 0"
            type="button"
            class="btn-outline-sm !min-h-[32px] !px-2.5 !text-xs"
            @click="selectAllFiltered"
          >
            <span>Chọn tất cả ({{ filteredSkins.length }})</span>
          </button>

          <button
            v-if="selectedSkinIds.size > 0"
            type="button"
            class="btn-outline-sm !min-h-[32px] !px-2.5 !text-xs"
            @click="clearSelection"
          >
            <span>Bỏ chọn ({{ selectedSkinIds.size }})</span>
          </button>
        </div>
      </div>

      <!-- Horizontal Tag Filter Chips (R10: edge fade + mouse chevrons, zero flex-wrap) -->
      <HorizontalScroller ref="tagScrollerRef">
        <button
          type="button"
          class="q-chip"
          :class="{ active: activeTagFilter === 'ALL' }"
          @click="activeTagFilter = 'ALL'"
        >
          Tất cả ({{ catalogStore.skins.length }})
        </button>

        <button
          v-for="tag in catalogStore.skinTags"
          :key="tag.id"
          type="button"
          class="q-chip"
          :class="{ active: activeTagFilter === tag.id }"
          @click="activeTagFilter = tag.id"
        >
          <span>{{ tag.name }}</span>
          <span class="ml-1">({{ tagFilterStats.counts.get(tag.id) || 0 }})</span>
        </button>

        <button
          type="button"
          class="q-chip"
          :class="{ active: activeTagFilter === '__EMPTY__' }"
          @click="activeTagFilter = '__EMPTY__'"
        >
          <span>Chưa gắn Tag ({{ tagFilterStats.untagged }})</span>
        </button>
      </HorizontalScroller>
    </section>

    <!-- Progressive IntersectionObserver Skin Grid -->
    <section
      ref="gridContainerRef"
      class="lib-marquee-wrap studio-card p-3 sm:p-4 min-h-[260px]"
      @mousedown="onContainerMouseDown"
    >
      <!-- Marquee Selection Box -->
      <div
        v-if="isDragging"
        class="lib-marquee-box"
        :style="{
          left: `${box.left}px`,
          top: `${box.top}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
        }"
      ></div>

      <div
        v-if="catalogStore.loading && catalogStore.skins.length === 0"
        class="py-16 text-center text-sm text-muted"
      >
        <i class="fa-solid fa-spinner fa-spin text-primary text-lg mb-2 block"></i>
        Đang tải Kho Skin...
      </div>

      <div
        v-else-if="filteredSkins.length === 0"
        class="py-16 text-center text-sm text-muted space-y-2"
      >
        <div class="font-medium text-foreground">Không tìm thấy trang phục phù hợp</div>
        <div class="hint-xs">Thử đổi từ khoá tìm kiếm hoặc chọn bộ lọc Tag khác.</div>
        <button
          v-if="searchQuery || activeTagFilter !== 'ALL'"
          type="button"
          class="btn-outline-sm mt-2"
          @click="
            searchQuery = '';
            activeTagFilter = 'ALL';
          "
        >
          Xoá bộ lọc
        </button>
      </div>

      <template v-else>
        <div class="lib-catalog-grid">
          <div
            v-for="sk in visibleSkins"
            :key="sk.id"
            :data-selectable-id="sk.id"
            class="clean-card !cursor-pointer lib-skin-card"
            :class="{
              'lib-selected-card': selectedSkinIds.has(sk.id),
              'lib-marquee-hit': hitIds.has(sk.id),
            }"
            @mouseenter="hoveredSkinId = sk.id"
            @mouseleave="hoveredSkinId === sk.id && (hoveredSkinId = '')"
            @click="onCardClick($event, sk)"
            @dblclick.stop="openEditSkin(sk)"
          >
            <div class="clean-card-thumb">
              <span class="card-pos-num">#{{ sk.learned_order ?? '—' }}</span>
              <span
                v-if="selectedSkinIds.has(sk.id)"
                class="absolute top-1 right-1 z-10 w-5 h-5 rounded-full bg-primary text-primary-foreground text-[10px] flex items-center justify-center shadow-xs"
              >
                <i class="fa-solid fa-check"></i>
              </span>
              <img
                :src="buildSkinThumbUrl(sk)"
                :alt="sk.name"
                loading="lazy"
                decoding="async"
                class="main-img"
              />
            </div>

            <div class="clean-card-footer">
              <div class="clean-skin-title" :title="`${sk.name} (${sk.id})`">
                {{ sk.name }}
              </div>

              <div class="text-[10px] text-center truncate mt-0.5">
                <span
                  v-if="resolveDisplayTagLabel(sk)"
                  class="font-medium text-primary"
                >
                  {{ resolveDisplayTagLabel(sk) }}
                </span>
                <span v-else class="text-muted">Chưa gắn Tag</span>
              </div>

              <div class="lib-card-actions">
                <button
                  type="button"
                  class="lib-act-btn"
                  title="Chỉnh sửa tên, Tag hoặc ảnh"
                  @click.stop="openEditSkin(sk)"
                >
                  Sửa
                </button>
                <button
                  type="button"
                  class="lib-act-btn danger"
                  title="Xoá skin (Ctrl+Z hoàn tác)"
                  @click.stop="handleDeleteSingleSkin(sk)"
                >
                  Xoá
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- IntersectionObserver Sentinel & Manual Load More -->
        <div ref="sentinelRef" class="pt-4 flex flex-col items-center justify-center gap-2">
          <div v-if="remainingCount > 0" class="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              class="btn-outline-sm"
              @click="loadMoreSlice"
            >
              <span>Xem thêm ({{ remainingCount }} skin còn lại)</span>
            </button>
            <button
              v-if="remainingCount > SLICE_STEP"
              type="button"
              class="btn-outline-sm"
              @click="visibleLimit = filteredSkins.length"
            >
              <span>Hiện tất cả {{ filteredSkins.length }} skin</span>
            </button>
          </div>
        </div>
      </template>
    </section>

    <!-- Smooth Accordion: Ignored Skins Tray (I30 grid-rows transition) -->
    <section class="studio-card overflow-hidden">
      <button
        type="button"
        class="w-full p-4 row-between text-left hover:bg-surface-hover transition-colors"
        :aria-expanded="ignoredTrayOpen"
        @click="ignoredTrayOpen = !ignoredTrayOpen"
      >
        <div class="flex items-center gap-2 text-sm font-semibold text-foreground">
          <span>Khay Skin đã bỏ qua tự động</span>
          <span class="det-chip">{{ catalogStore.ignoredSkins.length }}</span>
        </div>
        <i
          class="fa-solid fa-chevron-down text-xs text-muted transition-transform duration-200"
          :class="{ 'rotate-180': ignoredTrayOpen }"
        ></i>
      </button>

      <div
        class="grid transition-[grid-template-rows] duration-200 ease-out"
        :class="ignoredTrayOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
      >
        <div
          class="overflow-hidden"
          :inert="!ignoredTrayOpen ? '' : undefined"
        >
          <div class="px-4 pb-4 pt-3 border-t border-border space-y-3">
            <div class="row-between flex-wrap gap-2">
              <p class="hint-xs">
                Các mẫu thẻ trong khay này tự động bị bỏ qua khi quét ảnh màn hình để tránh lặp lại thẻ rác hoặc skin mặc định.
              </p>
              <button
                v-if="catalogStore.ignoredSkins.length > 0"
                type="button"
                class="btn-text-danger"
                @click="handleRestoreAllIgnored"
              >
                <span>Khôi phục tất cả ({{ catalogStore.ignoredSkins.length }})</span>
              </button>
            </div>

            <div v-if="catalogStore.ignoredSkins.length === 0" class="py-4 text-center text-xs text-muted">
              Chưa có mẫu thẻ nào bị đưa vào danh sách bỏ qua.
            </div>

            <div v-else class="lib-catalog-grid">
              <div
                v-for="ign in catalogStore.ignoredSkins"
                :key="ign.id"
                class="clean-card !cursor-default"
              >
                <div class="clean-card-thumb">
                  <img
                    :src="ign.image"
                    :alt="ign.name"
                    loading="lazy"
                    decoding="async"
                    class="main-img"
                  />
                </div>
                <div class="clean-card-footer">
                  <div class="clean-skin-title" :title="ign.name">{{ ign.name || ign.id }}</div>
                  <div class="lib-card-actions">
                    <button
                      type="button"
                      class="lib-act-btn"
                      @click="handleRestoreIgnored(ign)"
                    >
                      Khôi phục
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Floating Bottom Batch Bar (Token-synced Light/Dark) -->
    <Teleport to="body">
      <Transition name="toast-slide">
        <div v-if="selectedSkinIds.size > 0" class="lib-floating-batch">
          <span class="font-semibold whitespace-nowrap tabular-nums">
            Đã chọn {{ selectedSkinIds.size }} skin
          </span>

          <select
            v-model="batchTagTarget"
            class="hub-select-sm !w-44 !h-8 !text-xs"
            aria-label="Chọn Tag áp dụng hàng loạt"
          >
            <option value="" disabled>Chọn Tag...</option>
            <option v-for="t in catalogStore.skinTags" :key="t.id" :value="t.id">
              {{ t.name }}
            </option>
            <option value="__CLEAR__">— Gỡ Tag —</option>
          </select>

          <button
            type="button"
            class="btn-merge-gold !min-h-[32px] !px-3 !text-xs"
            :disabled="!batchTagTarget"
            @click="handleBatchApplyTag"
          >
            Đổi Tag
          </button>

          <button
            type="button"
            class="btn-text-danger !min-h-[32px] !px-3 !text-xs"
            @click="handleBatchDelete"
          >
            <span>Xoá ({{ selectedSkinIds.size }})</span>
          </button>

          <button
            type="button"
            class="btn-outline-sm !min-h-[32px] !px-2.5 !text-xs"
            @click="clearSelection"
          >
            Bỏ chọn
          </button>
        </div>
      </Transition>
    </Teleport>

    <!-- Library Modals -->
    <TagManagerModal v-model:open="tagManagerOpen" />
    <UploadSkinModal v-model:open="uploadModalOpen" />
    <EditSkinModal v-model:open="editModalOpen" :skin="editingSkin" />
  </div>
</template>

<style scoped>
.lib-skin-card {
  content-visibility: auto;
  contain-intrinsic-size: 94px 175px;
}
</style>
