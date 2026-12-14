<script setup>
import { computed, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import {
  DEFAULT_SKIN_TAGS,
  getEffectiveSkinTagId,
} from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'update:open', 'saved']);

const catalogStore = useCatalogStore();
const ui = useUiStore();

const localTags = ref([]);
const newTagId = ref('');
const newTagName = ref('');
const newTagVip = ref(false);
const dragFromIdx = ref(-1);
const dragOverIdx = ref(-1);
const saving = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      localTags.value = (catalogStore.skinTags || []).map((t) => ({
        id: String(t.id || '').trim().toUpperCase(),
        name: String(t.name || t.id || '').trim(),
        vip: Boolean(t.vip),
      }));
      newTagId.value = '';
      newTagName.value = '';
      newTagVip.value = false;
      dragFromIdx.value = -1;
      dragOverIdx.value = -1;
    }
  }
);

const skinCountsByTag = computed(() => {
  const counts = new Map();
  for (const sk of catalogStore.skins) {
    const eff = getEffectiveSkinTagId(sk, localTags.value);
    if (eff) {
      counts.set(eff, (counts.get(eff) || 0) + 1);
    }
  }
  return counts;
});

function closeModal() {
  if (saving.value) return;
  emit('update:open', false);
  emit('close');
}

function moveTag(idx, delta) {
  const target = idx + delta;
  if (target < 0 || target >= localTags.value.length) return;
  const arr = [...localTags.value];
  const [moved] = arr.splice(idx, 1);
  arr.splice(target, 0, moved);
  localTags.value = arr;
}

function onDragStart(idx) {
  dragFromIdx.value = idx;
}

function onDragOver(e, idx) {
  e.preventDefault();
  dragOverIdx.value = idx;
}

function onDrop(idx) {
  const from = dragFromIdx.value;
  dragFromIdx.value = -1;
  dragOverIdx.value = -1;
  if (from === -1 || from === idx) return;
  const arr = [...localTags.value];
  const [moved] = arr.splice(from, 1);
  arr.splice(idx, 0, moved);
  localTags.value = arr;
}

function onDragEnd() {
  dragFromIdx.value = -1;
  dragOverIdx.value = -1;
}

function handleAddTag() {
  const cleanId = newTagId.value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_+.-]+/g, '_');
  const cleanName = newTagName.value.trim() || cleanId;

  if (!cleanId) {
    ui.showToast('⚠️ Vui lòng nhập Mã Tag (VD: COLLAB, MYTHIC).');
    return;
  }
  if (localTags.value.some((t) => t.id === cleanId)) {
    ui.showToast(`⚠️ Mã Tag "${cleanId}" đã tồn tại.`);
    return;
  }

  localTags.value.push({
    id: cleanId,
    name: cleanName,
    vip: Boolean(newTagVip.value),
  });
  newTagId.value = '';
  newTagName.value = '';
  newTagVip.value = false;
}

function removeTag(idx) {
  localTags.value.splice(idx, 1);
}

async function handleResetDefault() {
  const res = await ui.runConfirmedAction({
    title: 'Khôi phục bộ Tag mặc định',
    message: 'Đặt lại danh sách 10 Tag chuẩn mặc định (SSS, EVO, SS, Sự kiện, SSM, S+, S, A)?',
    confirmLabel: 'Khôi phục mặc định',
  });
  if (res && res.ok && !res.cancelled) {
    localTags.value = DEFAULT_SKIN_TAGS.map((t) => ({ ...t }));
  }
}

async function handleSave() {
  if (saving.value) return;
  if (localTags.value.length === 0) {
    ui.showToast('⚠️ Cần giữ lại ít nhất 1 Tag trong danh sách.');
    return;
  }

  saving.value = true;
  try {
    const cleaned = localTags.value.map((t) => ({
      id: String(t.id || '').trim().toUpperCase(),
      name: String(t.name || t.id || '').trim(),
      vip: Boolean(t.vip),
    }));
    const res = await catalogStore.saveTags(cleaned);
    if (res.ok) {
      ui.showToast('✅ Đã lưu danh sách Tag & cập nhật thứ tự ưu tiên!');
      emit('saved');
      emit('update:open', false);
      emit('close');
    } else {
      ui.showToast(res.error || 'Không thể lưu danh sách Tag.');
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    title="Quản lý Tag & Thứ tự ưu tiên"
    :wide="true"
    :close-on-backdrop="!saving"
    @close="closeModal"
  >
    <div class="space-y-4">
      <p class="hint-xs">
        Kéo thả hoặc dùng nút lên/xuống để sắp xếp độ ưu tiên hiển thị từ cao xuống thấp trên ảnh.
        Đánh dấu <strong>VIP</strong> để bảo vệ bậc skin không bị tự động ẩn khi giới hạn số lượng form.
        Nếu xoá một Tag, các skin thuộc Tag đó sẽ tự động chuyển về trạng thái <em>Chưa gắn Tag</em>.
      </p>

      <!-- Tag List -->
      <div class="space-y-2 max-h-[44vh] overflow-y-auto pr-1">
        <div
          v-for="(tag, idx) in localTags"
          :key="tag.id"
          class="tag-drag-row"
          :class="{
            dragging: dragFromIdx === idx,
            'drag-over': dragOverIdx === idx && dragFromIdx !== idx,
          }"
          draggable="true"
          @dragstart="onDragStart(idx)"
          @dragover="onDragOver($event, idx)"
          @drop="onDrop(idx)"
          @dragend="onDragEnd"
        >
          <span class="tag-drag-handle" title="Kéo để đổi thứ tự">
            <i class="fa-solid fa-grip-vertical"></i>
          </span>

          <span class="w-6 text-xs font-bold text-muted tabular-nums text-center">
            #{{ idx + 1 }}
          </span>

          <code class="px-2 py-1 rounded-md bg-surface border border-border text-xs font-bold text-primary min-w-[92px] text-center">
            {{ tag.id }}
          </code>

          <input
            v-model="tag.name"
            type="text"
            placeholder="Tên hiển thị..."
            class="hub-input-sm flex-1 min-w-[140px]"
          />

          <span class="det-chip !py-0.5 !px-2 !text-[11px] shrink-0">
            {{ skinCountsByTag.get(tag.id) || 0 }} skin
          </span>

          <label class="flex items-center gap-1.5 text-xs font-semibold text-foreground shrink-0 px-2 py-1 rounded-lg bg-surface border border-border cursor-pointer">
            <input v-model="tag.vip" type="checkbox" class="accent-primary" />
            <span>VIP</span>
          </label>

          <div class="flex items-center gap-1 shrink-0">
            <button
              type="button"
              class="w-7 h-7 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-xs text-muted hover:text-foreground disabled:opacity-35"
              :disabled="idx === 0"
              title="Đưa lên trên"
              @click="moveTag(idx, -1)"
            >
              <i class="fa-solid fa-arrow-up"></i>
            </button>
            <button
              type="button"
              class="w-7 h-7 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-xs text-muted hover:text-foreground disabled:opacity-35"
              :disabled="idx === localTags.length - 1"
              title="Đưa xuống dưới"
              @click="moveTag(idx, 1)"
            >
              <i class="fa-solid fa-arrow-down"></i>
            </button>
            <button
              type="button"
              class="btn-text-danger !min-h-[28px] !px-2"
              title="Xoá Tag này"
              @click="removeTag(idx)"
            >
              <i class="fa-solid fa-trash-can"></i>
            </button>
          </div>
        </div>
      </div>

      <!-- Add New Tag Form -->
      <div class="gg-sub-form space-y-2.5">
        <div class="text-xs font-bold text-foreground">
          <i class="fa-solid fa-plus text-primary mr-1"></i> Thêm Tag bậc skin mới
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <input
            v-model="newTagId"
            type="text"
            placeholder="Mã ID (VD: COLLAB)"
            class="hub-input-sm !w-36 uppercase font-mono"
            @keydown.enter.prevent="handleAddTag"
          />
          <input
            v-model="newTagName"
            type="text"
            placeholder="Tên hiển thị (VD: Skin Hợp Tác)"
            class="hub-input-sm flex-1 min-w-[160px]"
            @keydown.enter.prevent="handleAddTag"
          />
          <label class="flex items-center gap-1.5 text-xs font-semibold px-2.5 h-9 rounded-lg bg-surface border border-border-strong cursor-pointer">
            <input v-model="newTagVip" type="checkbox" class="accent-primary" />
            <span>Bảo vệ VIP</span>
          </label>
          <button type="button" class="btn-purple-outline !min-h-[36px] !text-xs" @click="handleAddTag">
            <i class="fa-solid fa-plus"></i>
            <span>Thêm Tag</span>
          </button>
        </div>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn-outline-sm mr-auto"
        :disabled="saving"
        @click="handleResetDefault"
      >
        <i class="fa-solid fa-rotate-left"></i>
        <span>Mặc định</span>
      </button>
      <button type="button" class="btn-outline-sm" :disabled="saving" @click="closeModal">
        Huỷ
      </button>
      <button
        type="button"
        class="btn-merge-gold !min-h-[36px] !text-xs"
        :disabled="saving"
        @click="handleSave"
      >
        <i class="fa-solid" :class="saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
        <span>{{ saving ? 'Đang lưu...' : 'Lưu Tag & Thứ tự' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
