<script setup>
import { reactive, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import BaseModal from '../common/BaseModal.vue';

const ui = useUiStore();
const studio = useStudioStore();
const catalogStore = useCatalogStore();

const drafts = reactive({});
const uploadingUid = ref('');

function buildSuggestedName(item) {
  const heroCap = item.hero
    ? String(item.hero).replace(/\b\w/g, (c) => c.toUpperCase())
    : '';
  if (heroCap) {
    return `${item.kind_label || 'Hiệu ứng hạ'} (${heroCap})`;
  }
  return item.detected_title || 'Nút hạ mới';
}

function ensureDrafts() {
  for (const item of studio.missingEffects || []) {
    if (!drafts[item.uid]) {
      drafts[item.uid] = {
        name: buildSuggestedName(item),
        keywords: item.subject_text || '',
      };
    }
  }
}

watch(
  () => [ui.missingEffectsOpen, studio.missingEffects.length],
  () => {
    ensureDrafts();
  },
  { immediate: true }
);

function dismissItem(uid) {
  studio.missingEffects = studio.missingEffects.filter((m) => m.uid !== uid);
  delete drafts[uid];
  if (studio.missingEffects.length === 0) {
    ui.missingEffectsOpen = false;
  }
}

async function handleUploadFile(item, ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (!file || uploadingUid.value) return;

  const draft = drafts[item.uid] || {};
  const cleanName = String(draft.name || '').trim() || item.detected_title || 'Nút hạ mới';
  const cleanKeywords = String(draft.keywords || '').trim() || item.subject_text || '';

  uploadingUid.value = item.uid;
  try {
    const arrayBuffer = await file.arrayBuffer();
    const res = await catalogStore.uploadAsset({
      queryParams: {
        kind: 'effect',
        name: cleanName,
        hero: item.hero || '',
        effect_kind: item.effect_kind || 'nut_ha',
        skin_keywords: cleanKeywords,
      },
      arrayBuffer,
    });

    if (res.ok && res.entry) {
      if (!studio.selectedEffectIds.includes(res.entry.id)) {
        studio.selectedEffectIds.push(res.entry.id);
      }
      dismissItem(item.uid);
      ui.showToast(`Đã thêm "${cleanName}" vào Kho Nút hạ và tự động tích chọn!`);
    } else {
      ui.showToast(res.error || 'Không thể tải ảnh nút hạ lên Kho.');
    }
  } catch (err) {
    ui.showToast(`Lỗi tải ảnh nút hạ: ${err?.message || 'Không xác định'}`);
  } finally {
    uploadingUid.value = '';
  }
}
</script>

<template>
  <BaseModal v-model:open="ui.missingEffectsOpen" wide>
    <template #header>
      <h3 class="text-base font-bold text-foreground flex items-center gap-2">
        <i class="fa-solid fa-triangle-exclamation text-amber-500"></i>
        <span>Nút Hạ / Hiệu Ứng Chưa Có Trong Kho ({{ studio.missingEffects.length }})</span>
      </h3>
    </template>

    <div class="space-y-3">
      <p class="hint-xs">
        Hệ thống đã nhận diện được các nút hạ / hiệu ứng sau từ ảnh tải lên nhưng
        <b>chưa có ảnh mẫu trong Kho Nút hạ</b>. Chọn file ảnh tương ứng để bổ sung ngay vào Kho và tự chọn cho phiên hiện tại.
      </p>

      <div
        v-if="studio.missingEffects.length === 0"
        class="py-8 text-center text-sm text-muted"
      >
        Tất cả hiệu ứng hạ trong phiên đã được xử lý.
      </div>

      <div v-else class="flex flex-col gap-2.5 max-h-[55vh] overflow-y-auto pr-1">
        <div
          v-for="item in studio.missingEffects"
          :key="item.uid"
          class="new-skin-item items-start gap-3"
        >
          <img
            v-if="item.preview_url"
            :src="item.preview_url"
            alt="Preview hiệu ứng"
            class="!w-36 !h-24 !aspect-auto object-cover rounded-lg shrink-0"
          />

          <div class="new-skin-fields min-w-0">
            <div class="text-xs font-bold text-[var(--warning)] flex items-center gap-1.5">
              <i class="fa-solid fa-thumbtack"></i>
              <span class="truncate">Nhận diện: {{ item.detected_title }}</span>
            </div>

            <div
              v-if="drafts[item.uid]"
              class="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1"
            >
              <input
                v-model="drafts[item.uid].name"
                type="text"
                class="hub-input-sm"
                placeholder="Tên nút hạ trong Kho..."
              />
              <input
                v-model="drafts[item.uid].keywords"
                type="text"
                class="hub-input-sm"
                placeholder="Từ khóa nhận diện (tên skin)..."
              />
            </div>

            <div class="flex flex-wrap items-center gap-2 mt-1.5">
              <label
                class="btn-merge-gold min-h-[32px] px-3 text-xs cursor-pointer"
                :class="{ 'opacity-50 pointer-events-none': uploadingUid === item.uid }"
              >
                <i
                  class="fa-solid"
                  :class="uploadingUid === item.uid ? 'fa-spinner fa-spin' : 'fa-paperclip'"
                ></i>
                <span>
                  {{
                    uploadingUid === item.uid
                      ? 'Đang tải lên Kho...'
                      : 'Chọn ảnh nút hạ để thêm vào Kho'
                  }}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  :disabled="Boolean(uploadingUid)"
                  @change="handleUploadFile(item, $event)"
                />
              </label>

              <button
                type="button"
                class="btn-outline-sm min-h-[32px] px-3 text-xs"
                :disabled="uploadingUid === item.uid"
                @click="dismissItem(item.uid)"
              >
                <span>Bỏ qua</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn-outline-sm"
        @click="ui.missingEffectsOpen = false"
      >
        <span>Để sau</span>
      </button>
    </template>
  </BaseModal>
</template>
