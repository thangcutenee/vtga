<script setup>
import { computed, reactive } from 'vue';
import { useStudioStore } from '../../stores/studio.js';
import { getWaveAccForSkin, isEvoSkin } from '../../utils/skinRules.js';

const EVO_LEVEL_PILLS = [
  { key: 'off', label: 'Tắt', badgeId: '' },
  { key: '1', label: 'I', badgeId: 'evo_1' },
  { key: '2', label: 'II', badgeId: 'evo_2' },
  { key: '3', label: 'III', badgeId: 'evo_3' },
  { key: '4', label: 'IV', badgeId: 'evo_4' },
  { key: '5', label: 'V', badgeId: 'evo_5' },
  { key: 'max', label: 'Max', badgeId: 'evo_max' },
];

const props = defineProps({
  previewUrl: { type: String, default: '' },
  previewBusy: { type: Boolean, default: false },
  previewError: { type: String, default: '' },
  skinBoxes: { type: Array, default: () => [] },
  tltBoxes: { type: Array, default: () => [] },
  multiSelectMode: { type: Boolean, default: false },
  selectedOrder: { type: Array, default: () => [] },
  selectedTltUids: { type: Array, default: () => [] },
  zoom: { type: Number, default: 1 },
  fitToScreen: { type: Boolean, default: true },
});

const emit = defineEmits([
  'skin-click',
  'group-drop',
  'tlt-click',
  'tlt-drop',
  'nudge',
  'delete-selected',
  'undo',
  'clear-selection',
  'done-selection',
  'retry-preview',
]);

const studio = useStudioStore();

const dragState = reactive({
  kind: '', // 'skin' | 'tlt'
  sourceUid: '',
  overUid: '',
  dropMode: '', // 'before' | 'swap' | 'after'
});

function isDraggingMultiSkin() {
  return props.selectedOrder.length > 1 && selectedIndexMap.value.has(dragState.sourceUid);
}

const skinByUid = computed(() => {
  const m = new Map();
  for (const sk of studio.activeSkins) {
    if (sk?.uid) m.set(sk.uid, sk);
  }
  return m;
});

const tltByUid = computed(() => {
  const m = new Map();
  for (const ut of studio.activeUaThich) {
    if (ut?.uid) m.set(ut.uid, ut);
  }
  return m;
});

const selectedIndexMap = computed(() => {
  const m = new Map();
  props.selectedOrder.forEach((uid, i) => m.set(uid, i + 1));
  return m;
});

const selectedTltSet = computed(() => new Set(props.selectedTltUids));

const singleSelectedSkin = computed(() => {
  if (props.selectedOrder.length !== 1) return null;
  return skinByUid.value.get(props.selectedOrder[0]) || null;
});

const singleSelectedIsEvo = computed(() => isEvoSkin(singleSelectedSkin.value));

const singleSelectedWaveAcc = computed(() =>
  singleSelectedSkin.value ? getWaveAccForSkin(singleSelectedSkin.value) : null
);

const hasPreviewContent = computed(
  () =>
    studio.activeSkins.length > 0 ||
    Boolean(studio.profile.avatar_url) ||
    studio.activeTopTinh.length > 0
);

const posterInnerWidthStyle = computed(() => {
  const pct = Math.max(50, Math.min(220, Math.round(props.zoom * 100)));
  return {
    width: `${pct}%`,
    minWidth: props.zoom > 1 ? `${pct}%` : '100%',
  };
});

function boxStyle(b) {
  return {
    left: `${b.xPct}%`,
    top: `${b.yPct}%`,
    width: `${b.wPct}%`,
    height: `${b.hPct}%`,
  };
}

function onSkinClick(uid) {
  const sk = skinByUid.value.get(uid);
  if (sk) emit('skin-click', sk);
}

function onSkinDragStart(ev, uid) {
  dragState.kind = 'skin';
  dragState.sourceUid = uid;
  dragState.overUid = '';
  dragState.dropMode = '';
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    try {
      ev.dataTransfer.setData('text/plain', `skin:${uid}`);
    } catch {
      // ignore
    }
  }
}

function onSkinDragOver(ev, uid) {
  if (dragState.kind !== 'skin' || !dragState.sourceUid) return;
  if (dragState.sourceUid === uid) {
    ev.preventDefault();
    dragState.overUid = '';
    dragState.dropMode = '';
    return;
  }
  if (isDraggingMultiSkin() && selectedIndexMap.value.has(uid)) {
    ev.preventDefault();
    dragState.overUid = '';
    dragState.dropMode = '';
    return;
  }
  ev.preventDefault();
  const rect = ev.currentTarget.getBoundingClientRect();
  const relX = rect.width > 0 ? (ev.clientX - rect.left) / rect.width : 0.5;
  if (isDraggingMultiSkin()) {
    dragState.dropMode = relX < 0.5 ? 'before' : 'after';
  } else if (relX < 0.28) {
    dragState.dropMode = 'before';
  } else if (relX > 0.72) {
    dragState.dropMode = 'after';
  } else {
    dragState.dropMode = 'swap';
  }
  dragState.overUid = uid;
}

function onSkinDragLeave(uid) {
  if (dragState.kind === 'skin' && dragState.overUid === uid) {
    dragState.overUid = '';
    dragState.dropMode = '';
  }
}

function onOverlayDragOver(ev) {
  if (dragState.kind !== 'skin' || !dragState.sourceUid) return;
  if (ev.target !== ev.currentTarget) return;
  ev.preventDefault();
  const rect = ev.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const xPct = ((ev.clientX - rect.left) / rect.width) * 100;
  const yPct = ((ev.clientY - rect.top) / rect.height) * 100;
  let nearest = null;
  let nearestDist = Infinity;
  for (const b of props.skinBoxes) {
    if (yPct < b.yPct - 1.5 || yPct > b.yPct + b.hPct + 1.5) continue;
    if (isDraggingMultiSkin()) {
      if (selectedIndexMap.value.has(b.uid)) continue;
    } else if (b.uid === dragState.sourceUid) {
      continue;
    }
    const dist = Math.abs(xPct - (b.xPct + b.wPct / 2));
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = b;
    }
  }
  if (nearest) {
    dragState.overUid = nearest.uid;
    dragState.dropMode = xPct < nearest.xPct + nearest.wPct / 2 ? 'before' : 'after';
  }
}

function onOverlayDrop(ev) {
  if (dragState.kind !== 'skin' || ev.target !== ev.currentTarget) return;
  if (dragState.overUid && dragState.dropMode) {
    onSkinDrop(ev, dragState.overUid);
  }
}

function onSkinDrop(ev, targetUid) {
  ev.preventDefault();
  const srcUid = dragState.sourceUid;
  const kind = dragState.kind;
  const mode = dragState.dropMode || (isDraggingMultiSkin() ? 'before' : 'swap');
  dragState.kind = '';
  dragState.sourceUid = '';
  dragState.overUid = '';
  dragState.dropMode = '';
  if (kind !== 'skin' || !srcUid || srcUid === targetUid) return;

  if (props.selectedOrder.length > 1 && selectedIndexMap.value.has(srcUid)) {
    if (!selectedIndexMap.value.has(targetUid)) {
      emit('group-drop', {
        uids: [...props.selectedOrder],
        targetUid,
        mode: mode === 'after' ? 'after' : 'before',
      });
    }
    return;
  }

  emit('group-drop', { uids: [srcUid], targetUid, mode });
}

function onTltClick(uid) {
  const ut = tltByUid.value.get(uid);
  if (ut) emit('tlt-click', ut);
}

function onTltDragStart(ev, uid) {
  dragState.kind = 'tlt';
  dragState.sourceUid = uid;
  dragState.overUid = '';
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    try {
      ev.dataTransfer.setData('text/plain', `tlt:${uid}`);
    } catch {
      // ignore
    }
  }
}

function onTltDragOver(ev, uid) {
  if (dragState.kind !== 'tlt' || !dragState.sourceUid || dragState.sourceUid === uid) return;
  ev.preventDefault();
  dragState.overUid = uid;
}

function onTltDragLeave(uid) {
  if (dragState.kind === 'tlt' && dragState.overUid === uid) {
    dragState.overUid = '';
  }
}

function onTltDrop(ev, targetUid) {
  ev.preventDefault();
  const srcUid = dragState.sourceUid;
  const kind = dragState.kind;
  dragState.kind = '';
  dragState.sourceUid = '';
  dragState.overUid = '';
  if (kind !== 'tlt' || !srcUid || srcUid === targetUid) return;
  emit('tlt-drop', { sourceUid: srcUid, targetUid });
}

function onDragEnd() {
  dragState.kind = '';
  dragState.sourceUid = '';
  dragState.overUid = '';
  dragState.dropMode = '';
}

function isEvoPillActive(pill) {
  const cur = singleSelectedSkin.value?.evo_badge || '';
  if (pill.key === 'off') return !cur;
  return cur === pill.badgeId;
}

function handleSetEvo(levelKey) {
  if (!singleSelectedSkin.value) return;
  studio.setSkinEvoLevel(singleSelectedSkin.value.uid, levelKey);
}

function handleSetWave(enabled) {
  const sk = singleSelectedSkin.value;
  const wa = singleSelectedWaveAcc.value;
  if (!sk || !wa) return;
  if (Boolean(sk.wave_acc_enabled) === enabled) return;
  studio.pushUndoSnapshot();
  sk.wave_acc_enabled = enabled;
  studio.waveAccs[wa.id] = enabled;
}
</script>

<template>
  <div class="relative">
    <!-- Scrollable & Zoomable Real 50%-Scale Poster Stage -->
    <div
      class="relative rounded-2xl border border-border-strong bg-[#121320] p-2 sm:p-3 select-none"
      :class="fitToScreen ? 'overflow-hidden' : 'overflow-auto max-h-[76vh]'"
      @contextmenu.prevent
    >
      <!-- Subtle Floating Refresh Indicator (zero flicker, keeps image visible!) -->
      <div
        v-if="previewBusy && previewUrl"
        class="sticky top-2 float-right z-30 pointer-events-none px-2.5 py-1 rounded-full bg-slate-950/85 border border-white/15 text-[11px] font-medium text-white shadow-lg inline-flex items-center gap-1.5 backdrop-blur-sm"
      >
        <i class="fa-solid fa-spinner fa-spin text-primary text-[10px]" aria-hidden="true"></i>
        <span>Đang cập nhật ảnh...</span>
      </div>

      <!-- Error State -->
      <div
        v-if="previewError && !previewUrl"
        class="py-16 px-4 text-center space-y-3"
      >
        <div class="text-sm font-medium text-rose-400">
          {{ previewError }}
        </div>
        <button
          type="button"
          class="btn-outline-sm !min-h-9 !px-4"
          @click="emit('retry-preview')"
        >
          <i class="fa-solid fa-rotate-right text-xs"></i>
          <span>Tải lại ảnh xem trước</span>
        </button>
      </div>

      <!-- Initial Loading Skeleton (only when there are images being rendered) -->
      <div
        v-else-if="!previewUrl && hasPreviewContent && previewBusy"
        class="py-24 px-4 flex flex-col items-center justify-center gap-3 text-slate-300"
      >
        <i class="fa-solid fa-spinner fa-spin text-2xl text-primary" aria-hidden="true"></i>
        <span class="text-xs font-medium">Đang tải bản xem trước...</span>
      </div>

      <!-- Empty Stage (when no images to compose yet) -->
      <div
        v-else-if="!previewUrl"
        class="py-24"
        aria-hidden="true"
      ></div>

      <!-- Real Rendered 50%-Scale Image + Exact Sub-Pixel Interactive Hit-Boxes -->
      <div
        v-else
        class="mx-auto transition-[width] duration-150 clear-both"
        :class="fitToScreen ? 'flex justify-center w-full' : ''"
        :style="fitToScreen ? undefined : posterInnerWidthStyle"
      >
        <div
          class="relative rounded-xl overflow-hidden shadow-xl bg-[#181928]"
          :class="fitToScreen ? 'inline-block max-w-full' : 'w-full'"
        >
          <img
            :src="previewUrl"
            alt="Bản xem trước ảnh"
            crossorigin="anonymous"
            draggable="false"
            class="block pointer-events-none select-none"
            :class="fitToScreen ? 'max-h-[calc(100vh-240px)] min-h-[220px] w-auto max-w-full h-auto' : 'w-full h-auto'"
          />

          <!-- Exact Skin Hit-Box Layer (pixel-locked to render.js coordinates) -->
          <div
            class="absolute inset-0 z-10"
            @dragover="onOverlayDragOver"
            @drop="onOverlayDrop"
          >
            <div
              v-for="box in skinBoxes"
              :key="`sk_box_${box.uid}`"
              class="hit-slot"
              :class="{
                'hit-selected': selectedIndexMap.has(box.uid),
                'hit-drag-swap': dragState.kind === 'skin' && dragState.overUid === box.uid && dragState.dropMode === 'swap',
                'hit-drag-before': dragState.kind === 'skin' && dragState.overUid === box.uid && dragState.dropMode === 'before',
                'hit-drag-after': dragState.kind === 'skin' && dragState.overUid === box.uid && dragState.dropMode === 'after',
                'hit-dragging': dragState.kind === 'skin' && dragState.sourceUid === box.uid,
              }"
              :style="boxStyle(box)"
              :title="skinByUid.get(box.uid)?.name ? `${skinByUid.get(box.uid).name} · Kéo vào giữa thẻ khác để đổi chỗ, kéo vào mép/khe để chen vào` : 'Kéo thả để đổi chỗ hoặc chen vào giữa'"
              draggable="true"
              @click.stop="onSkinClick(box.uid)"
              @dragstart="onSkinDragStart($event, box.uid)"
              @dragover="onSkinDragOver($event, box.uid)"
              @dragleave="onSkinDragLeave(box.uid)"
              @drop="onSkinDrop($event, box.uid)"
              @dragend="onDragEnd"
            >
              <span
                v-if="selectedIndexMap.has(box.uid)"
                class="hit-badge"
              >
                {{ multiSelectMode ? `#${selectedIndexMap.get(box.uid)}` : '✓' }}
              </span>
            </div>

            <!-- Exact TLT Hit-Box Layer (drag-drop & click-select right on the poster too!) -->
            <div
              v-for="box in tltBoxes"
              :key="`tlt_box_${box.uid}`"
              class="hit-slot hit-tlt"
              :class="{
                'hit-selected': selectedTltSet.has(box.uid),
                'hit-drag-over': dragState.kind === 'tlt' && dragState.overUid === box.uid,
                'hit-dragging': dragState.kind === 'tlt' && dragState.sourceUid === box.uid,
              }"
              :style="boxStyle(box)"
              title="Kéo thả để đổi vị trí TLT · Bấm chọn rồi nhấn Del để xoá"
              draggable="true"
              @click.stop="onTltClick(box.uid)"
              @dragstart="onTltDragStart($event, box.uid)"
              @dragover="onTltDragOver($event, box.uid)"
              @dragleave="onTltDragLeave(box.uid)"
              @drop="onTltDrop($event, box.uid)"
              @dragend="onDragEnd"
            >
              <span
                v-if="selectedTltSet.has(box.uid)"
                class="hit-badge !bg-amber-500 !text-slate-950"
              >
                ✓
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Bottom Helper Caption -->
    <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted mt-2 px-1">
      <span>
        Ảnh xem trước tối ưu tốc độ (giống 100% bố cục ảnh xuất HD)
      </span>
      <span class="tabular-nums font-medium text-foreground">
        {{ studio.activeSkins.length }} tấm · {{ studio.currentLayoutRowsCount }} hàng · Form {{ studio.formulaLabel }}
      </span>
    </div>

    <!-- FLOATING ACTION BAR (matches video: D-pad move + EVO/WaVe quick edit + Delete + Undo + Xong) -->
    <Transition name="toast-slide">
      <div
        v-if="selectedOrder.length > 0"
        class="sticky bottom-3 z-40 mt-3 mx-auto max-w-2xl rounded-2xl border border-border-strong bg-surface-overlay/95 backdrop-blur-md px-3 py-2.5 shadow-popover space-y-2"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <!-- Left: Selection Count + 4-way D-Pad Arrows -->
          <div class="flex items-center gap-1.5">
            <span class="px-2 py-1 rounded-lg bg-primary-light text-primary text-xs font-bold tabular-nums">
              {{ selectedOrder.length }} đã chọn
            </span>

            <div class="inline-flex items-center gap-1 ml-1">
              <button
                type="button"
                class="dpad-btn"
                title="Dịch sang trái (Phím ←)"
                aria-label="Dịch sang trái"
                @click="emit('nudge', 'left')"
              >
                <i class="fa-solid fa-arrow-left text-xs"></i>
              </button>
              <button
                type="button"
                class="dpad-btn"
                title="Dịch sang phải (Phím →)"
                aria-label="Dịch sang phải"
                @click="emit('nudge', 'right')"
              >
                <i class="fa-solid fa-arrow-right text-xs"></i>
              </button>
              <button
                type="button"
                class="dpad-btn"
                title="Dịch lên hàng trên (Phím ↑)"
                aria-label="Dịch lên hàng trên"
                @click="emit('nudge', 'up')"
              >
                <i class="fa-solid fa-arrow-up text-xs"></i>
              </button>
              <button
                type="button"
                class="dpad-btn"
                title="Dịch xuống hàng dưới (Phím ↓)"
                aria-label="Dịch xuống hàng dưới"
                @click="emit('nudge', 'down')"
              >
                <i class="fa-solid fa-arrow-down text-xs"></i>
              </button>
            </div>
          </div>

          <!-- Right: Delete + Undo + Clear + Done -->
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="btn-outline-sm !min-h-8 !px-2.5 !text-xs !border-rose-500/40 !text-rose-500 hover:!bg-rose-500/10"
              title="Xoá thẻ đang chọn (Phím Delete)"
              @click="emit('delete-selected')"
            >
              <i class="fa-solid fa-trash-can text-[11px]"></i>
              <span>Xoá</span>
            </button>

            <button
              type="button"
              class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
              :disabled="studio.editorUndoStack.length === 0"
              title="Hoàn tác (Ctrl+Z)"
              @click="emit('undo')"
            >
              <i class="fa-solid fa-rotate-left text-[11px]"></i>
            </button>

            <button
              type="button"
              class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
              @click="emit('clear-selection')"
            >
              Bỏ chọn
            </button>

            <button
              type="button"
              class="btn-merge-gold !min-h-8 !px-3.5 !text-xs font-semibold"
              @click="emit('done-selection')"
            >
              Xong
            </button>
          </div>
        </div>

        <!-- Inline Quick Edit Strip when single selected skin is EVO or WaVe -->
        <div
          v-if="singleSelectedSkin && (singleSelectedIsEvo || singleSelectedWaveAcc)"
          class="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <span class="font-medium text-foreground truncate max-w-[200px]">
            {{ singleSelectedSkin.name }}
          </span>

          <div v-if="singleSelectedIsEvo" class="flex items-center gap-1 flex-wrap">
            <span class="text-muted text-[11px] mr-1">Bậc EVO:</span>
            <button
              v-for="pill in EVO_LEVEL_PILLS"
              :key="pill.key"
              type="button"
              class="px-2 py-0.5 rounded-md border text-[11px] font-semibold transition-colors"
              :class="
                isEvoPillActive(pill)
                  ? pill.key === 'max'
                    ? 'border-amber-400 bg-amber-500/20 text-amber-400'
                    : 'border-primary bg-primary-light text-primary'
                  : 'border-border bg-background text-muted hover:text-foreground'
              "
              @click="handleSetEvo(pill.key)"
            >
              {{ pill.label }}
            </button>
          </div>

          <div v-if="singleSelectedWaveAcc" class="flex items-center gap-1.5">
            <span class="text-muted text-[11px]">Phụ kiện WaVe:</span>
            <button
              type="button"
              class="px-2.5 py-0.5 rounded-md border text-[11px] font-semibold transition-colors"
              :class="
                !singleSelectedSkin.wave_acc_enabled
                  ? 'border-primary bg-primary-light text-primary'
                  : 'border-border bg-background text-muted'
              "
              @click="handleSetWave(false)"
            >
              Tắt
            </button>
            <button
              type="button"
              class="px-2.5 py-0.5 rounded-md border text-[11px] font-semibold transition-colors"
              :class="
                singleSelectedSkin.wave_acc_enabled
                  ? 'border-primary bg-primary-light text-primary'
                  : 'border-border bg-background text-muted'
              "
              @click="handleSetWave(true)"
            >
              PK WaVe
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.hit-slot {
  position: absolute;
  box-sizing: border-box;
  cursor: grab;
  transition: box-shadow 0.1s ease, background-color 0.1s ease;
}

.hit-slot:active {
  cursor: grabbing;
}

.hit-slot:hover {
  background: rgba(255, 255, 255, 0.1);
  box-shadow: inset 0 0 0 2px rgba(255, 255, 255, 0.85);
  z-index: 15;
}

.hit-slot.hit-selected {
  background: rgba(59, 130, 246, 0.22);
  box-shadow: inset 0 0 0 2.5px #38bdf8, 0 0 0 1px rgba(56, 189, 248, 0.9);
  z-index: 18;
}

.hit-slot.hit-tlt.hit-selected {
  background: rgba(245, 158, 11, 0.22);
  box-shadow: inset 0 0 0 2.5px #f59e0b, 0 0 0 1px rgba(245, 158, 11, 0.9);
}

.hit-slot.hit-drag-over {
  background: rgba(251, 191, 36, 0.28);
  box-shadow: inset 0 0 0 3px #fbbf24;
  z-index: 22;
}

.hit-slot.hit-drag-swap {
  background: rgba(251, 191, 36, 0.28);
  box-shadow: inset 0 0 0 3px #fbbf24;
  z-index: 22;
}

.hit-slot.hit-drag-before {
  z-index: 25;
}

.hit-slot.hit-drag-before::before {
  content: '';
  position: absolute;
  top: -2px;
  bottom: -2px;
  left: -3px;
  width: 4px;
  border-radius: 999px;
  background: #38bdf8;
  box-shadow: 0 0 10px 2px rgba(56, 189, 248, 0.95);
  pointer-events: none;
}

.hit-slot.hit-drag-after {
  z-index: 25;
}

.hit-slot.hit-drag-after::after {
  content: '';
  position: absolute;
  top: -2px;
  bottom: -2px;
  right: -3px;
  width: 4px;
  border-radius: 999px;
  background: #38bdf8;
  box-shadow: 0 0 10px 2px rgba(56, 189, 248, 0.95);
  pointer-events: none;
}

.hit-slot.hit-dragging {
  opacity: 0.45;
}

.hit-badge {
  position: absolute;
  top: 3px;
  left: 3px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--primary, #3b82f6);
  color: #ffffff;
  font-size: 10px;
  font-weight: 800;
  line-height: 18px;
  text-align: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
  pointer-events: none;
}

.dpad-btn {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  border: 1px solid var(--border-strong);
  background: var(--bg);
  color: var(--text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.dpad-btn:hover {
  background: var(--btn-hover);
  border-color: var(--primary);
  color: var(--primary);
}
</style>
