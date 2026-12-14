<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { getEffectiveSkinTagId } from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  skin: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'saved', 'deleted']);

const catalogStore = useCatalogStore();
const ui = useUiStore();

const editName = ref('');
const editTagId = ref('');
const replaceFile = ref(null);
const previewBlobUrl = ref('');
const saving = ref(false);
const fileInputRef = ref(null);

function revokePreview() {
  if (previewBlobUrl.value) {
    URL.revokeObjectURL(previewBlobUrl.value);
    previewBlobUrl.value = '';
  }
}

watch(
  () => [props.open, props.skin],
  ([isOpen, sk]) => {
    revokePreview();
    replaceFile.value = null;
    if (fileInputRef.value) fileInputRef.value.value = '';
    if (isOpen && sk) {
      editName.value = sk.name || '';
      const effId = getEffectiveSkinTagId(sk, catalogStore.skinTags);
      const exists = catalogStore.skinTags.some((t) => t.id === effId);
      editTagId.value = exists ? effId : '';
    }
  }
);

onBeforeUnmount(() => {
  revokePreview();
});

const displayImageUrl = computed(() => {
  if (previewBlobUrl.value) return previewBlobUrl.value;
  if (!props.skin?.image) return '';
  return props.skin.image;
});

function onFileSelected(e) {
  const file = e.target.files?.[0];
  revokePreview();
  if (!file) {
    replaceFile.value = null;
    return;
  }
  replaceFile.value = file;
  previewBlobUrl.value = URL.createObjectURL(file);
}

function clearSelectedFile() {
  revokePreview();
  replaceFile.value = null;
  if (fileInputRef.value) fileInputRef.value.value = '';
}

function closeModal() {
  if (saving.value) return;
  emit('update:open', false);
  emit('close');
}

async function handleDelete() {
  if (!props.skin?.id || saving.value) return;
  const target = props.skin;
  const res = await ui.runConfirmedAction({
    title: 'Xoá skin khỏi Kho',
    message: `Xoá trang phục "${target.name}" (${target.id}) khỏi Kho Skin? (Có thể Ctrl+Z để hoàn tác)`,
    confirmLabel: 'Xoá skin',
    danger: true,
    onExecute: () => catalogStore.deleteSkin(target.id),
  });
  if (res && res.ok && !res.cancelled) {
    emit('deleted', target.id);
    emit('update:open', false);
    emit('close');
  }
}

async function handleSave() {
  if (!props.skin?.id || saving.value) return;
  const cleanName = editName.value.trim();
  if (!cleanName) {
    ui.showToast('⚠️ Tên trang phục không được để trống.');
    return;
  }

  saving.value = true;
  try {
    let res;
    if (replaceFile.value) {
      const buf = await replaceFile.value.arrayBuffer();
      res = await catalogStore.replaceSkinImage({
        id: props.skin.id,
        name: cleanName,
        tier: editTagId.value,
        arrayBuffer: buf,
      });
    } else {
      res = await catalogStore.updateSkin({
        id: props.skin.id,
        name: cleanName,
        tier: editTagId.value,
      });
    }

    if (res.ok) {
      ui.showToast(`✅ Đã cập nhật skin "${cleanName}".`);
      emit('saved', res.skin);
      emit('update:open', false);
      emit('close');
    } else {
      ui.showToast(res.error || 'Không thể lưu thay đổi skin.');
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    :title="skin ? `Chỉnh sửa Skin (${skin.id})` : 'Chỉnh sửa Skin'"
    :close-on-backdrop="!saving"
    @close="closeModal"
  >
    <form v-if="skin" id="edit-skin-form" class="space-y-4" @submit.prevent="handleSave">
      <div class="flex flex-col sm:flex-row gap-4 items-start">
        <!-- Card Preview -->
        <div class="w-28 sm:w-32 shrink-0 mx-auto sm:mx-0">
          <div class="clean-card-thumb rounded-xl border border-border-strong shadow-card">
            <img :src="displayImageUrl" :alt="editName" class="main-img" />
          </div>
          <div class="text-[11px] text-center text-muted mt-1.5 font-mono">
            Thứ tự: #{{ skin.learned_order ?? '—' }}
          </div>
        </div>

        <!-- Fields -->
        <div class="flex-1 w-full space-y-3.5">
          <div>
            <label for="edit-skin-name" class="lbl-sm">Tên trang phục</label>
            <input
              id="edit-skin-name"
              v-model="editName"
              type="text"
              placeholder="Nhập tên trang phục..."
              class="hub-input"
              :disabled="saving"
            />
          </div>

          <div>
            <label for="edit-skin-tag" class="lbl-sm">Phân loại Tag / Bậc</label>
            <select
              id="edit-skin-tag"
              v-model="editTagId"
              class="hub-select-sm !h-10"
              :disabled="saving"
            >
              <option value="">— Chưa gắn Tag —</option>
              <option v-for="t in catalogStore.skinTags" :key="t.id" :value="t.id">
                {{ t.name }} ({{ t.id }})
              </option>
            </select>
          </div>

          <div>
            <label class="lbl-sm">Thay ảnh thẻ skin (tuỳ chọn)</label>
            <input
              ref="fileInputRef"
              type="file"
              accept="image/*"
              class="block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border-strong file:bg-background file:text-foreground file:font-semibold hover:file:bg-secondary cursor-pointer"
              :disabled="saving"
              @change="onFileSelected"
            />
            <div v-if="replaceFile" class="row-between mt-1.5 text-xs text-primary font-medium">
              <span class="truncate">{{ replaceFile.name }}</span>
              <button
                type="button"
                class="text-rose-500 hover:underline shrink-0 ml-2"
                @click="clearSelectedFile"
              >
                Huỷ ảnh mới
              </button>
            </div>
          </div>
        </div>
      </div>
    </form>

    <template #footer>
      <button
        type="button"
        class="btn-text-danger mr-auto"
        :disabled="saving"
        @click="handleDelete"
      >
        <i class="fa-solid fa-trash-can"></i>
        <span>Xoá skin</span>
      </button>
      <button type="button" class="btn-outline-sm" :disabled="saving" @click="closeModal">
        Huỷ
      </button>
      <button
        type="submit"
        form="edit-skin-form"
        class="btn-merge-gold !min-h-[36px] !text-xs"
        :disabled="saving"
      >
        <i class="fa-solid" :class="saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
        <span>{{ saving ? 'Đang lưu...' : 'Lưu thay đổi' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
