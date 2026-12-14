<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { getEffectiveSkinTagId, getTagLabel } from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'update:open', 'uploaded']);

const catalogStore = useCatalogStore();
const ui = useUiStore();

const skinName = ref('');
const selectedTagId = ref('KHAC');
const selectedFile = ref(null);
const previewUrl = ref('');
const cachedBuffer = ref(null);

const uploading = ref(false);
const errorText = ref('');
const duplicateInfo = ref(null);
const fileInputRef = ref(null);

function revokePreview() {
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = '';
  }
}

function resetForm() {
  revokePreview();
  skinName.value = '';
  const defaultTag =
    catalogStore.skinTags.find((t) => t.id === 'KHAC')?.id ||
    catalogStore.skinTags[0]?.id ||
    '';
  selectedTagId.value = defaultTag;
  selectedFile.value = null;
  cachedBuffer.value = null;
  uploading.value = false;
  errorText.value = '';
  duplicateInfo.value = null;
  if (fileInputRef.value) fileInputRef.value.value = '';
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      resetForm();
    } else {
      revokePreview();
    }
  }
);

onBeforeUnmount(() => {
  revokePreview();
});

function onFileChange(e) {
  const file = e.target.files?.[0];
  revokePreview();
  duplicateInfo.value = null;
  errorText.value = '';
  cachedBuffer.value = null;

  if (!file) {
    selectedFile.value = null;
    return;
  }
  selectedFile.value = file;
  previewUrl.value = URL.createObjectURL(file);

  if (!skinName.value.trim()) {
    const stem = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    if (stem) skinName.value = stem;
  }
}

function closeModal() {
  if (uploading.value) return;
  emit('update:open', false);
  emit('close');
}

async function performUpload({ force = false, replaceId = '' } = {}) {
  if (!selectedFile.value || uploading.value) return;
  const cleanName = skinName.value.trim();
  if (!cleanName) {
    errorText.value = 'Vui lòng nhập tên cho trang phục mới.';
    return;
  }

  errorText.value = '';
  uploading.value = true;
  try {
    if (!cachedBuffer.value) {
      cachedBuffer.value = await selectedFile.value.arrayBuffer();
    }

    const queryParams = {
      kind: 'skin',
      name: cleanName,
      tier: selectedTagId.value,
      ...(force ? { force: '1' } : {}),
      ...(replaceId ? { replace_id: replaceId } : {}),
    };

    const res = await catalogStore.uploadAsset({
      queryParams,
      arrayBuffer: cachedBuffer.value,
    });

    if (!res.ok && res.duplicate) {
      duplicateInfo.value = res.duplicate;
      return;
    }

    if (!res.ok) {
      errorText.value = res.error || 'Không thể tải ảnh skin lên máy chủ.';
      return;
    }

    ui.showToast(
      res.replaced
        ? `Đã ghi đè cập nhật skin "${cleanName}".`
        : `Đã thêm skin mới "${cleanName}" vào Kho.`
    );
    emit('uploaded', res.entry);
    emit('update:open', false);
    emit('close');
  } catch (err) {
    errorText.value = err?.message || 'Lỗi đọc tệp hoặc kết nối máy chủ.';
  } finally {
    uploading.value = false;
  }
}

function existingDupTagLabel(sk) {
  if (!sk) return 'Chưa gắn Tag';
  return (
    getTagLabel(getEffectiveSkinTagId(sk, catalogStore.skinTags), catalogStore.skinTags) ||
    'Chưa gắn Tag'
  );
}
</script>

<template>
  <BaseModal
    :open="open"
    title="Thêm Skin mới vào Kho"
    :close-on-backdrop="!uploading"
    @close="closeModal"
  >
    <div class="space-y-4">
      <div
        v-if="errorText"
        role="alert"
        class="p-3 rounded-xl text-xs font-medium flex items-start gap-2"
        style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
      >
        <i class="fa-solid fa-circle-exclamation mt-0.5 shrink-0"></i>
        <span>{{ errorText }}</span>
      </div>

      <!-- Duplicate Visual / Name Resolution Prompt -->
      <div
        v-if="duplicateInfo && duplicateInfo.skin"
        class="p-4 rounded-xl space-y-3"
        style="background: var(--warning-bg)"
      >
        <div class="flex items-start gap-2 text-xs" style="color: var(--warning)">
          <i class="fa-solid fa-clone text-sm mt-0.5 shrink-0"></i>
          <div>
            <strong class="font-semibold block">
              {{
                duplicateInfo.reason === 'visual'
                  ? `Phát hiện thẻ skin trùng hình ảnh (độ lệch L1: ${duplicateInfo.dist})`
                  : 'Phát hiện thẻ skin trùng tên trong Kho'
              }}
            </strong>
            <span>
              Bạn muốn <strong class="font-semibold">ghi đè thay thế</strong> vào skin cũ hay
              <strong class="font-semibold">vẫn tạo thành skin mới</strong> riêng biệt?
            </span>
          </div>
        </div>

        <div class="grid grid-cols-2 gap-3">
          <div class="p-2.5 rounded-xl bg-surface border border-border text-center space-y-1.5">
            <div class="text-[11px] font-semibold text-primary">Ảnh tải lên</div>
            <div class="w-20 mx-auto clean-card-thumb rounded-lg border border-border">
              <img :src="previewUrl" alt="New upload" class="main-img" />
            </div>
            <div class="text-xs font-medium text-foreground truncate">{{ skinName }}</div>
          </div>

          <div class="p-2.5 rounded-xl bg-surface border border-border text-center space-y-1.5">
            <div class="text-[11px] font-semibold" style="color: var(--warning)">
              Đang có ({{ duplicateInfo.skin.id }})
            </div>
            <div class="w-20 mx-auto clean-card-thumb rounded-lg border border-border">
              <img
                :src="`${duplicateInfo.skin.image}?w=180`"
                :alt="duplicateInfo.skin.name"
                class="main-img"
              />
            </div>
            <div class="text-xs font-medium text-foreground truncate">
              {{ duplicateInfo.skin.name }}
            </div>
            <div class="text-[11px] text-muted">{{ existingDupTagLabel(duplicateInfo.skin) }}</div>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !text-xs"
            :disabled="uploading"
            @click="duplicateInfo = null"
          >
            Quay lại sửa
          </button>
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !text-xs"
            :disabled="uploading"
            @click="performUpload({ replaceId: duplicateInfo.skin.id })"
          >
            <span>Thay thế {{ duplicateInfo.skin.id }}</span>
          </button>
          <button
            type="button"
            class="btn-merge-gold !min-h-[34px] !text-xs"
            :disabled="uploading"
            @click="performUpload({ force: true })"
          >
            <span>Vẫn tạo mới</span>
          </button>
        </div>
      </div>

      <!-- Standard Upload Form -->
      <form v-else id="upload-skin-form" class="space-y-4" @submit.prevent="performUpload()">
        <div class="flex flex-col sm:flex-row gap-4 items-start">
          <!-- Preview Box (solid border per I28, zero border-dashed) -->
          <div class="w-28 sm:w-32 shrink-0 mx-auto sm:mx-0">
            <div
              class="clean-card-thumb rounded-xl border border-border-strong flex items-center justify-center bg-background"
            >
              <img v-if="previewUrl" :src="previewUrl" alt="Preview" class="main-img" />
              <div v-else class="text-center p-2 text-muted text-[11px]">
                <i class="fa-regular fa-image text-lg mb-1 block"></i>
                382 × 539
              </div>
            </div>
          </div>

          <div class="flex-1 w-full space-y-3.5">
            <div>
              <label class="lbl-sm">Ảnh thẻ trang phục (tự chuẩn hoá 382×539)</label>
              <input
                ref="fileInputRef"
                type="file"
                accept="image/*"
                class="block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border-strong file:bg-surface file:text-foreground file:font-medium hover:file:bg-button-hover cursor-pointer"
                :disabled="uploading"
                @change="onFileChange"
              />
            </div>

            <div>
              <label for="upload-skin-name" class="lbl-sm">Tên trang phục</label>
              <input
                id="upload-skin-name"
                v-model="skinName"
                type="text"
                placeholder="VD: Nakroth Thứ Nguyên Vệ Thần"
                class="hub-input"
                :disabled="uploading"
              />
            </div>

            <div>
              <label for="upload-skin-tag" class="lbl-sm">Tag / bậc ưu tiên</label>
              <select
                id="upload-skin-tag"
                v-model="selectedTagId"
                class="hub-select"
                :disabled="uploading"
              >
                <option value="">— Chưa gắn Tag —</option>
                <option v-for="t in catalogStore.skinTags" :key="t.id" :value="t.id">
                  {{ t.name }} ({{ t.id }})
                </option>
              </select>
            </div>
          </div>
        </div>
      </form>
    </div>

    <template v-if="!duplicateInfo" #footer>
      <button type="button" class="btn-outline-sm !min-h-[40px]" :disabled="uploading" @click="closeModal">
        Huỷ
      </button>
      <button
        type="submit"
        form="upload-skin-form"
        class="btn-merge-gold"
        :disabled="uploading || !selectedFile"
      >
        <i v-if="uploading" class="fa-solid fa-spinner fa-spin"></i>
        <span>{{ uploading ? 'Đang tải lên...' : 'Thêm vào Kho' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
