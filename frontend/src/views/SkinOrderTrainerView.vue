<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import BaseModal from '../components/common/BaseModal.vue';
import SkinClustersTab from '../components/trainer/SkinClustersTab.vue';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';
import { normalizeVi } from '../utils/formatters.js';
import { computeSkinSortScore, DEFAULT_SKIN_TAGS, getEffectiveSkinTagId, getTagLabel } from '../utils/skinRules.js';

const catalogStore = useCatalogStore();
const ui = useUiStore();

const activeTab = ref('order');
const searchQuery = ref('');
const tagFilter = ref('ALL');
const multiSelectMode = ref(false);
const orderedIds = ref([]);
const selectedIds = ref([]);
const undoStack = ref([]);
const redoStack = ref([]);
const isDirty = ref(false);
const visibleLimit = ref(240);

const draggingId = ref(null);
const dragOverId = ref(null);

const placeModalOpen = ref(false);
const placeTargetSearch = ref('');
const placeMode = ref('before');

const tagOptions = computed(() => (catalogStore.skinTags?.length ? catalogStore.skinTags : DEFAULT_SKIN_TAGS));

const skinMap = computed(() => {
  const map = new Map();
  (catalogStore.skins || []).forEach((sk) => map.set(sk.id, sk));
  return map;
});

const rankMap = computed(() => {
  const map = new Map();
  orderedIds.value.forEach((id, idx) => map.set(id, idx + 1));
  return map;
});

function computeInitialOrder() {
  const skins = [...(catalogStore.skins || [])];
  skins.sort((a, b) => {
    const sa = computeSkinSortScore(a, catalogStore.catalogContext);
    const sb = computeSkinSortScore(b, catalogStore.catalogContext);
    if (sa !== sb) return sa - sb;
    return (a.name || '').localeCompare(b.name || '');
  });
  return skins.map((sk) => sk.id);
}

function reloadOrder() {
  orderedIds.value = computeInitialOrder();
  selectedIds.value = [];
  undoStack.value = [];
  redoStack.value = [];
  isDirty.value = false;
}

onMounted(async () => {
  if (!catalogStore.skins?.length) await catalogStore.fetchCatalog();
  reloadOrder();
});

watch(
  () => catalogStore.skins,
  (skins) => {
    if (!skins?.length) return;
    if (!orderedIds.value.length) {
      reloadOrder();
    }
  },
  { deep: false }
);

function buildThumbUrl(sk) {
  if (!sk?.image) return '';
  const sep = sk.image.includes('?') ? '&' : '?';
  return `${sk.image}${sep}w=180`;
}

const filteredSkins = computed(() => {
  const q = normalizeVi(searchQuery.value || '').trim();
  const tf = tagFilter.value;
  const list = [];
  for (const id of orderedIds.value) {
    const sk = skinMap.value.get(id);
    if (!sk) continue;
    if (q) {
      const hay = normalizeVi(`${sk.name || ''} ${sk.id || ''}`);
      if (!hay.includes(q)) continue;
    }
    if (tf !== 'ALL') {
      const effective = getEffectiveSkinTagId(sk, tagOptions.value);
      if (tf === '__EMPTY__') {
        if (effective) continue;
      } else if (effective !== tf) {
        continue;
      }
    }
    list.push(sk);
  }
  return list;
});

const visibleSkins = computed(() => filteredSkins.value.slice(0, visibleLimit.value));
const hasMore = computed(() => filteredSkins.value.length > visibleLimit.value);

watch(searchQuery, () => {
  visibleLimit.value = 240;
});
watch(tagFilter, () => {
  visibleLimit.value = 240;
});

function isSelected(id) {
  return selectedIds.value.includes(id);
}

function toggleSelect(id, event) {
  const multi = multiSelectMode.value || event?.ctrlKey || event?.metaKey;
  if (multi) {
    if (isSelected(id)) {
      selectedIds.value = selectedIds.value.filter((x) => x !== id);
    } else {
      selectedIds.value = [...selectedIds.value, id];
    }
  } else {
    if (selectedIds.value.length === 1 && selectedIds.value[0] === id) {
      selectedIds.value = [];
    } else {
      selectedIds.value = [id];
    }
  }
}

function clearSelection() {
  selectedIds.value = [];
}

function pushUndo() {
  undoStack.value.push([...orderedIds.value]);
  if (undoStack.value.length > 100) undoStack.value.shift();
  redoStack.value = [];
}

function undo() {
  if (!undoStack.value.length) return;
  redoStack.value.push([...orderedIds.value]);
  orderedIds.value = undoStack.value.pop();
  isDirty.value = true;
}

function redo() {
  if (!redoStack.value.length) return;
  undoStack.value.push([...orderedIds.value]);
  orderedIds.value = redoStack.value.pop();
  isDirty.value = true;
}

function moveSelectedGroupBefore(targetId, groupIds) {
  const groupSet = new Set(groupIds);
  const group = orderedIds.value.filter((id) => groupSet.has(id));
  if (!group.length) return;
  const remaining = orderedIds.value.filter((id) => !groupSet.has(id));
  const idx = remaining.indexOf(targetId);
  if (idx === -1) return;
  const next = [...remaining.slice(0, idx), ...group, ...remaining.slice(idx)];
  orderedIds.value = next;
}

function moveSelectedGroupAfter(targetId, groupIds) {
  const groupSet = new Set(groupIds);
  const group = orderedIds.value.filter((id) => groupSet.has(id));
  if (!group.length) return;
  const remaining = orderedIds.value.filter((id) => !groupSet.has(id));
  const idx = remaining.indexOf(targetId);
  if (idx === -1) return;
  const next = [...remaining.slice(0, idx + 1), ...group, ...remaining.slice(idx + 1)];
  orderedIds.value = next;
}

function moveSelectedToIndex(index) {
  const groupSet = new Set(selectedIds.value);
  const group = orderedIds.value.filter((id) => groupSet.has(id));
  if (!group.length) return;
  const remaining = orderedIds.value.filter((id) => !groupSet.has(id));
  const clamped = Math.max(0, Math.min(index, remaining.length));
  const next = [...remaining.slice(0, clamped), ...group, ...remaining.slice(clamped)];
  pushUndo();
  orderedIds.value = next;
  isDirty.value = true;
}

const jumpIndex = ref('');

function jumpTo() {
  const n = parseInt(jumpIndex.value, 10);
  if (!Number.isFinite(n) || n < 1) {
    ui.showToast('Số thứ tự không hợp lệ.');
    return;
  }
  moveSelectedToIndex(n - 1);
  jumpIndex.value = '';
}

function moveToTop() {
  moveSelectedToIndex(0);
}

function moveToBottom() {
  moveSelectedToIndex(Number.MAX_SAFE_INTEGER);
}

function onDragStart(id, event) {
  let group;
  if (selectedIds.value.includes(id)) {
    group = orderedIds.value.filter((x) => selectedIds.value.includes(x));
  } else {
    group = [id];
  }
  draggingId.value = id;
  try {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', JSON.stringify(group));
  } catch (e) {
    // ignore
  }
}

function onDragOver(id) {
  dragOverId.value = id;
}

function onDrop(targetId) {
  const sourceId = draggingId.value;
  dragOverId.value = null;
  draggingId.value = null;
  if (!sourceId) return;
  const groupIds = selectedIds.value.includes(sourceId)
    ? orderedIds.value.filter((x) => selectedIds.value.includes(x))
    : [sourceId];
  if (groupIds.includes(targetId)) return;
  pushUndo();
  moveSelectedGroupBefore(targetId, groupIds);
  isDirty.value = true;
}

function onDragEnd() {
  draggingId.value = null;
  dragOverId.value = null;
}

const placeCandidates = computed(() => {
  const q = normalizeVi(placeTargetSearch.value || '').trim();
  const list = [];
  for (const id of orderedIds.value) {
    if (selectedIds.value.includes(id)) continue;
    const sk = skinMap.value.get(id);
    if (!sk) continue;
    if (q) {
      const hay = normalizeVi(`${sk.name || ''} ${sk.id || ''}`);
      if (!hay.includes(q)) continue;
    }
    list.push(sk);
    if (list.length >= 100) break;
  }
  return list;
});

function openPlaceModal() {
  if (!selectedIds.value.length) return;
  placeTargetSearch.value = '';
  placeMode.value = 'before';
  placeModalOpen.value = true;
}

function confirmPlace(targetId) {
  const groupIds = orderedIds.value.filter((x) => selectedIds.value.includes(x));
  if (!groupIds.length) return;
  pushUndo();
  if (placeMode.value === 'before') {
    moveSelectedGroupBefore(targetId, groupIds);
  } else {
    moveSelectedGroupAfter(targetId, groupIds);
  }
  isDirty.value = true;
  placeModalOpen.value = false;
}

async function learnOrder() {
  const res = await catalogStore.learnOrder(orderedIds.value);
  if (!res?.ok) {
    ui.showToast(res?.error || 'Lưu thứ tự thất bại.');
    return;
  }
  isDirty.value = false;
  undoStack.value = [];
  redoStack.value = [];
  ui.showToast('Đã lưu thứ tự chuẩn cho toàn bộ Kho Skin.');
}
</script>

<template>
  <div class="p-4 md:p-6 text-foreground">
    <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between mb-4">
      <div>
        <h1 class="text-xl md:text-2xl font-bold">Train Xếp Skin</h1>
        <p class="text-sm text-muted mt-1">
          Sắp xếp thứ tự chuẩn hoặc khai báo các cụm skin thường đứng cạnh nhau.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          class="btn-outline-sm"
          :class="activeTab === 'order' ? 'bg-primary-light text-primary' : ''"
          @click="activeTab = 'order'"
        >
          <i class="fa-solid fa-list-ol mr-1.5"></i>
          Xếp thứ tự toàn Kho ({{ orderedIds.length }})
        </button>
        <button
          type="button"
          class="btn-outline-sm"
          :class="activeTab === 'clusters' ? 'bg-primary-light text-primary' : ''"
          @click="activeTab = 'clusters'"
        >
          <i class="fa-solid fa-layer-group mr-1.5"></i>
          Cụm / Cặp đứng cạnh nhau ({{ catalogStore.skinClusters.length }})
        </button>
      </div>
    </div>

    <SkinClustersTab v-if="activeTab === 'clusters'" />

    <div v-else class="space-y-4">
      <div class="studio-card p-3 md:p-4 flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative flex-1 min-w-[180px]">
            <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-xs"></i>
            <input
              v-model="searchQuery"
              type="text"
              class="hub-input-sm pl-7 w-full"
              placeholder="Tìm theo tên hoặc id skin..."
            />
          </div>
          <select v-model="tagFilter" class="hub-select-sm !w-full sm:!w-48 shrink-0">
            <option value="ALL">Tất cả Tag</option>
            <option value="__EMPTY__">Chưa tag</option>
            <option v-for="t in tagOptions" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <button
            type="button"
            class="btn-outline-sm"
            :class="multiSelectMode ? 'bg-primary-light text-primary' : ''"
            @click="multiSelectMode = !multiSelectMode"
          >
            <i class="fa-solid fa-check-double mr-1.5"></i>
            Chọn nhiều
          </button>
          <button type="button" class="btn-secondary-ui" :disabled="!undoStack.length" @click="undo">
            <i class="fa-solid fa-rotate-left mr-1.5"></i>
            Hoàn tác
          </button>
          <button type="button" class="btn-secondary-ui" :disabled="!redoStack.length" @click="redo">
            <i class="fa-solid fa-rotate-right mr-1.5"></i>
            Làm lại
          </button>
          <button type="button" class="btn-secondary-ui" @click="reloadOrder">
            <i class="fa-solid fa-arrow-rotate-left mr-1.5"></i>
            Tải lại
          </button>
          <button type="button" class="btn-merge-gold relative" @click="learnOrder">
            <i class="fa-solid fa-floppy-disk mr-1.5"></i>
            Lưu thứ tự chuẩn
            <span
              v-if="isDirty"
              class="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-500"
            ></span>
          </button>
        </div>

        <div
          v-if="selectedIds.length > 0"
          class="flex flex-wrap items-center gap-2 pt-2 border-t border-border"
        >
          <span class="det-chip">
            <i class="fa-solid fa-hand-pointer mr-1"></i>
            Đang chọn {{ selectedIds.length }} skin
          </span>
          <button type="button" class="btn-outline-sm" @click="openPlaceModal">
            <i class="fa-solid fa-arrow-right-arrow-left mr-1.5"></i>
            Đặt ngay cạnh skin...
          </button>
          <div class="flex items-center gap-1.5">
            <span class="text-sm text-muted">#</span>
            <input
              v-model="jumpIndex"
              type="number"
              min="1"
              class="hub-input-sm w-20"
              placeholder="N"
              @keyup.enter="jumpTo"
            />
            <button type="button" class="btn-outline-sm" @click="jumpTo">
              Chuyển tới #N
            </button>
          </div>
          <button type="button" class="btn-outline-sm" @click="moveToTop">
            <i class="fa-solid fa-angles-up mr-1.5"></i>
            Lên đầu (#1)
          </button>
          <button type="button" class="btn-outline-sm" @click="moveToBottom">
            <i class="fa-solid fa-angles-down mr-1.5"></i>
            Xuống cuối
          </button>
          <button type="button" class="btn-secondary-ui" @click="clearSelection">
            <i class="fa-solid fa-xmark mr-1.5"></i>
            Bỏ chọn
          </button>
        </div>
      </div>

      <div class="grid grid-cols-[repeat(auto-fill,minmax(78px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-1.5">
        <div
          v-for="sk in visibleSkins"
          :key="sk.id"
          draggable="true"
          class="relative studio-card p-1 cursor-pointer select-none transition"
          :class="[
            isSelected(sk.id) ? 'ring-2 ring-primary' : '',
            dragOverId === sk.id ? 'outline outline-2 outline-dashed outline-primary' : '',
            draggingId === sk.id ? 'opacity-50' : '',
          ]"
          @click="toggleSelect(sk.id, $event)"
          @dragstart="onDragStart(sk.id, $event)"
          @dragover.prevent="onDragOver(sk.id)"
          @drop.prevent="onDrop(sk.id)"
          @dragend="onDragEnd"
        >
          <div
            class="absolute top-1 left-1 z-10 text-[9px] font-bold px-1 py-0 rounded bg-background/90 border border-border text-foreground"
          >
            #{{ rankMap.get(sk.id) }}
          </div>
          <div
            v-if="isSelected(sk.id)"
            class="absolute top-1 right-1 z-10 w-4 h-4 rounded-full bg-primary text-white flex items-center justify-center text-[9px]"
          >
            <i class="fa-solid fa-check"></i>
          </div>
          <img
            :src="buildThumbUrl(sk)"
            :alt="sk.name"
            class="aspect-[382/539] object-cover w-full rounded"
            loading="lazy"
            decoding="async"
          />
          <div class="mt-1">
            <div :title="sk.name" class="truncate text-[10px] font-medium leading-tight">{{ sk.name }}</div>
            <div class="text-[9px] text-primary truncate mt-0.5">
              {{ getTagLabel(getEffectiveSkinTagId(sk, tagOptions), tagOptions) || 'Chưa tag' }}
            </div>
          </div>
        </div>
      </div>

      <div v-if="!visibleSkins.length" class="text-center text-muted text-sm py-10">
        Không có skin nào phù hợp bộ lọc.
      </div>

      <div v-if="hasMore" class="flex items-center justify-center gap-2 pt-2">
        <button type="button" class="btn-outline-sm" @click="visibleLimit += 240">
          <i class="fa-solid fa-chevron-down mr-1.5"></i>
          Xem thêm 240
        </button>
        <button type="button" class="btn-outline-sm" @click="visibleLimit = 999999">
          <i class="fa-solid fa-list mr-1.5"></i>
          Hiện tất cả
        </button>
      </div>
    </div>

    <BaseModal v-model:open="placeModalOpen" title="Đặt ngay cạnh skin...">
      <div class="space-y-3">
        <div class="flex flex-wrap items-center gap-2">
          <div class="relative flex-1 min-w-[180px]">
            <i class="fa-solid fa-magnifying-glass absolute left-2.5 top-1/2 -translate-y-1/2 text-muted text-xs"></i>
            <input
              v-model="placeTargetSearch"
              type="text"
              class="hub-input-sm pl-7 w-full"
              placeholder="Tìm skin đích (Y)..."
            />
          </div>
          <button
            type="button"
            class="btn-outline-sm"
            :class="placeMode === 'before' ? 'bg-primary-light text-primary' : ''"
            @click="placeMode = 'before'"
          >
            Đặt NGAY TRƯỚC
          </button>
          <button
            type="button"
            class="btn-outline-sm"
            :class="placeMode === 'after' ? 'bg-primary-light text-primary' : ''"
            @click="placeMode = 'after'"
          >
            Đặt NGAY SAU
          </button>
        </div>
        <p class="text-xs text-muted">
          Click vào một skin bên dưới để chèn nhóm đang chọn ngay cạnh.
        </p>
        <div class="max-h-[60vh] overflow-auto grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-1.5">
          <button
            v-for="sk in placeCandidates"
            :key="sk.id"
            type="button"
            class="studio-card p-1.5 text-left hover:ring-2 hover:ring-primary transition"
            @click="confirmPlace(sk.id)"
          >
            <img :src="buildThumbUrl(sk)" :alt="sk.name" class="aspect-[382/539] object-cover w-full rounded" />
            <div class="mt-1 line-clamp-2 text-[11px]">{{ sk.name }}</div>
          </button>
        </div>
        <div v-if="!placeCandidates.length" class="text-center text-muted text-sm py-6">
          Không tìm thấy skin đích phù hợp.
        </div>
      </div>
    </BaseModal>
  </div>
</template>
