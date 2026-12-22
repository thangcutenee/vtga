<template>
  <div
    v-if="open"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
    @click.self="emit('close')"
  >
    <div class="bg-surface border border-border rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden">
      <!-- Header -->
      <div class="flex items-center justify-between px-5 py-3 border-b border-border">
        <h3 class="text-base font-semibold text-text">Chỉnh sửa Thẻ Túi đồ</h3>
        <button
          type="button"
          class="w-8 h-8 flex items-center justify-center rounded-lg text-textMuted hover:text-text hover:bg-surfaceAlt transition-colors"
          @click="emit('close')"
        >
          ✕
        </button>
      </div>

      <!-- Body -->
      <div class="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
        <!-- Live mini preview -->
        <div class="flex flex-col items-center gap-2">
          <div class="text-xs text-textMuted">Xem trước thẻ Túi đồ</div>
          <div class="flex items-center justify-center">
            <!-- 0 items -->
            <div
              v-if="studio.activeItemsPayload.length === 0"
              class="w-[116px] h-[110px] rounded-[10px] flex items-center justify-center text-center text-[10px] text-white/70 px-2 border border-dashed border-white/40 bg-[#535386]/60"
            >
              Chưa có món nào đang bật
            </div>

            <!-- 1 item -->
            <div
              v-else-if="studio.activeItemsPayload.length === 1"
              class="w-[78px] h-[110px]"
              :style="previewOuterStyle"
            >
              <div class="w-full h-full rounded-[8px] flex flex-col items-center justify-center gap-1" :style="previewInnerStyle">
                <img :src="studio.activeItemsPayload[0].image" class="w-9 h-9 object-contain" alt="" />
                <span class="text-white font-bold text-sm leading-none">{{ studio.activeItemsPayload[0].qty }}</span>
              </div>
            </div>

            <!-- 2 items -->
            <div
              v-else-if="studio.activeItemsPayload.length === 2"
              class="w-[78px] h-[110px]"
              :style="previewOuterStyle"
            >
              <div class="w-full h-full rounded-[8px] flex flex-col items-center justify-center gap-1 px-1" :style="previewInnerStyle">
                <div v-for="(it, i) in studio.activeItemsPayload" :key="i" class="flex flex-col items-center">
                  <img :src="it.image" class="w-6 h-6 object-contain" alt="" />
                  <span class="text-white font-bold text-[10px] leading-none">{{ it.qty }}</span>
                </div>
              </div>
            </div>

            <!-- 3 items -->
            <div
              v-else-if="studio.activeItemsPayload.length === 3"
              class="w-[116px] h-[110px]"
              :style="previewOuterStyle"
            >
              <div class="w-full h-full rounded-[8px] flex items-center justify-center gap-1 px-1" :style="previewInnerStyle">
                <div class="flex flex-col items-center justify-center h-full">
                  <img :src="studio.activeItemsPayload[0].image" class="w-8 h-8 object-contain" alt="" />
                  <span class="text-white font-bold text-xs leading-none">{{ studio.activeItemsPayload[0].qty }}</span>
                </div>
                <div class="flex flex-col items-center justify-center gap-1 h-full">
                  <div class="flex flex-col items-center">
                    <img :src="studio.activeItemsPayload[1].image" class="w-6 h-6 object-contain" alt="" />
                    <span class="text-white font-bold text-[10px] leading-none">{{ studio.activeItemsPayload[1].qty }}</span>
                  </div>
                  <div class="flex flex-col items-center">
                    <img :src="studio.activeItemsPayload[2].image" class="w-6 h-6 object-contain" alt="" />
                    <span class="text-white font-bold text-[10px] leading-none">{{ studio.activeItemsPayload[2].qty }}</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- 4 items -->
            <div
              v-else
              class="w-[116px] h-[110px]"
              :style="previewOuterStyle"
            >
              <div class="w-full h-full rounded-[8px] grid grid-cols-2 grid-rows-2 gap-1 items-center justify-items-center px-1" :style="previewInnerStyle">
                <div v-for="(it, i) in studio.activeItemsPayload.slice(0, 4)" :key="i" class="flex flex-col items-center">
                  <img :src="it.image" class="w-5 h-5 object-contain" alt="" />
                  <span class="text-white font-bold text-[9px] leading-none">{{ it.qty }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- List of 4 items -->
        <div class="space-y-2">
          <div
            v-for="(def, idx) in orderedItems"
            :key="def.key"
            class="flex items-center gap-3 p-3 rounded-xl border border-border bg-surfaceAlt/50"
            draggable="true"
            @dragstart="onDragStart($event, def.key)"
            @dragover.prevent
            @drop.prevent="onDrop(def.key)"
          >
            <!-- Order controls -->
            <div class="flex flex-col gap-1">
              <button
                type="button"
                class="w-6 h-6 flex items-center justify-center rounded-md border border-border text-textMuted hover:text-text hover:bg-surface disabled:opacity-30"
                :disabled="idx === 0"
                @click="moveItemByStep(idx, -1)"
              >
                ▲
              </button>
              <button
                type="button"
                class="w-6 h-6 flex items-center justify-center rounded-md border border-border text-textMuted hover:text-text hover:bg-surface disabled:opacity-30"
                :disabled="idx === orderedItems.length - 1"
                @click="moveItemByStep(idx, +1)"
              >
                ▼
              </button>
            </div>

            <!-- Icon -->
            <img :src="def.image" class="w-10 h-10 object-contain shrink-0" :alt="def.label" />

            <!-- Label -->
            <div class="flex-1 min-w-0">
              <div class="text-sm font-medium text-text truncate">{{ def.label }}</div>
              <div class="text-[11px] text-textMuted">Số lượng</div>
            </div>

            <!-- Qty input -->
            <input
              type="number"
              min="0"
              max="999999"
              class="w-24 px-2 py-1.5 rounded-lg border border-border bg-surface text-right text-sm text-text focus:outline-none focus:ring-2 focus:ring-primary/40"
              :value="getQty(def)"
              @input="setQty(def, $event.target.value)"
            />

            <!-- Visibility toggle -->
            <button
              type="button"
              class="px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors shrink-0"
              :class="studio.itemVis[def.key] === false
                ? 'border-border bg-surface text-textMuted'
                : 'border-primary/50 bg-primary/15 text-text'"
              @click="toggleVis(def.key)"
            >
              {{ studio.itemVis[def.key] === false ? 'Tắt' : 'Bật' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Footer -->
      <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-border bg-surface">
        <button
          type="button"
          class="px-4 py-2 rounded-lg text-sm border border-border text-textMuted hover:text-text hover:bg-surfaceAlt transition-colors"
          @click="emit('close')"
        >
          Đóng
        </button>
        <button
          type="button"
          class="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-primary hover:opacity-90 transition-opacity"
          @click="applyAndClose"
        >
          Áp dụng &amp; Đóng
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import { useStudioStore } from '../../stores/studio.js';
import { BAG_ITEM_DEFS } from '../../utils/skinRules.js';

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'saved']);

const studio = useStudioStore();

const BAG_DEF_MAP = {};
for (const def of BAG_ITEM_DEFS) {
  BAG_DEF_MAP[def.key] = def;
}

const FALLBACK_ORDER = ['the_doi_ten', 'da_quy', 'gts_xanh', 'gts_hong'];

const orderedItems = computed(() => {
  const order = (studio.bagItemOrder && studio.bagItemOrder.length)
    ? studio.bagItemOrder
    : FALLBACK_ORDER;
  const result = [];
  for (const key of order) {
    const def = BAG_DEF_MAP[key];
    if (!def) continue;
    result.push({
      key: def.key,
      label: def.label,
      shortLabel: def.shortLabel || def.label,
      image: def.image,
      qtyProp: def.qtyProp,
    });
  }
  return result;
});

function getQty(def) {
  return Number(studio[def.qtyProp] || 0);
}

function setQty(def, rawVal) {
  const n = Math.max(0, Math.min(999999, Math.trunc(Number(rawVal) || 0)));
  studio[def.qtyProp] = n;
  if (n > 0) {
    if (!studio.itemVis) studio.itemVis = {};
    studio.itemVis[def.key] = true;
    studio.optShowItems = true;
  }
}

function toggleVis(key) {
  if (!studio.itemVis) studio.itemVis = {};
  const currently = studio.itemVis[key] === false ? false : true;
  studio.itemVis[key] = currently ? false : true;
  if (studio.itemVis[key] === true && studio.optShowItems === false) {
    studio.optShowItems = true;
  }
}

function moveItemByStep(idx, step) {
  const items = orderedItems.value;
  const targetIdx = idx + step;
  if (targetIdx < 0 || targetIdx >= items.length) return;
  const srcKey = items[idx].key;
  const tgtKey = items[targetIdx].key;
  studio.moveBagItem(srcKey, tgtKey);
}

const dragSrcKey = ref(null);

function onDragStart(evt, key) {
  dragSrcKey.value = key;
  try {
    evt.dataTransfer.effectAllowed = 'move';
    evt.dataTransfer.setData('text/plain', key);
  } catch (e) {
    // ignore
  }
}

function onDrop(targetKey) {
  const srcKey = dragSrcKey.value;
  dragSrcKey.value = null;
  if (!srcKey || srcKey === targetKey) return;
  studio.moveBagItem(srcKey, targetKey);
}

function applyAndClose() {
  if (typeof studio.fitLastRowKeepingCurrentForm === 'function') {
    studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: false });
  }
  emit('saved');
  emit('close');
}

const previewOuterStyle = {
  background: 'linear-gradient(90deg, #5cffff, #ff9cfa)',
  padding: '2px',
  borderRadius: '10px',
};

const previewInnerStyle = {
  background: '#535386',
};
</script>
