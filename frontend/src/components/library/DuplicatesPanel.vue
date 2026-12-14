<script setup>
import { ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { getEffectiveSkinTagId, getTagLabel } from '../../utils/skinRules.js';

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'edit-skin']);

const catalogStore = useCatalogStore();
const ui = useUiStore();

const scanning = ref(false);
const duplicateGroups = ref([]);
const scannedOnce = ref(false);

async function runDuplicateScan() {
  scanning.value = true;
  try {
    const res = await catalogStore.findDuplicates();
    if (res.ok) {
      duplicateGroups.value = Array.isArray(res.duplicates) ? res.duplicates : [];
      scannedOnce.value = true;
    } else {
      ui.showToast(res.error || 'Không thể quét trùng lặp.');
    }
  } finally {
    scanning.value = false;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      runDuplicateScan();
    }
  },
  { immediate: true }
);

function resolveSkinTagText(sk) {
  return (
    getTagLabel(getEffectiveSkinTagId(sk, catalogStore.skinTags), catalogStore.skinTags) ||
    'Chưa gắn Tag'
  );
}

async function handleDeleteDupSkin(sk) {
  const res = await ui.runConfirmedAction({
    title: 'Xoá bản trùng lặp',
    message: `Xoá skin "${sk.name}" (${sk.id}) khỏi Kho? Bạn vẫn có thể bấm Ctrl+Z để hoàn tác.`,
    confirmLabel: 'Xoá skin',
    danger: true,
    onExecute: () => catalogStore.deleteSkin(sk.id),
  });
  if (res && res.ok && !res.cancelled) {
    await runDuplicateScan();
  }
}

defineExpose({ runDuplicateScan });
</script>

<template>
  <section
    v-if="open"
    class="studio-card p-4 sm:p-5 space-y-4 page-enter"
  >
    <div class="row-between flex-wrap gap-2">
      <div class="flex items-center gap-2">
        <h2 class="text-sm font-semibold text-foreground">Kết quả quét trùng lặp hình ảnh & tên</h2>
        <span v-if="scannedOnce && !scanning" class="det-chip">
          {{ duplicateGroups.length }} nhóm
        </span>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="btn-outline-sm !min-h-[32px] !text-xs"
          :disabled="scanning"
          @click="runDuplicateScan"
        >
          <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': scanning }"></i>
          <span>Quét lại</span>
        </button>
        <button
          type="button"
          class="btn-outline-sm !min-h-[32px] !text-xs"
          @click="emit('close')"
        >
          <span>Đóng</span>
        </button>
      </div>
    </div>

    <div v-if="scanning" class="py-8 text-center text-xs text-muted">
      <i class="fa-solid fa-spinner fa-spin text-primary text-base mb-1.5 block"></i>
      Đang đối chiếu chữ ký hình ảnh và tên toàn bộ Kho Skin...
    </div>

    <div
      v-else-if="scannedOnce && duplicateGroups.length === 0"
      class="p-4 rounded-xl text-xs font-medium flex items-center gap-2"
      style="background: var(--success-bg); color: var(--success)"
    >
      <i class="fa-solid fa-circle-check text-sm"></i>
      <span>Kho Skin sạch sẽ, không phát hiện cặp thẻ nào bị trùng hình ảnh hoặc trùng tên.</span>
    </div>

    <div v-else class="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-[52vh] overflow-y-auto pr-1">
      <div
        v-for="(grp, idx) in duplicateGroups"
        :key="`${grp.type}_${idx}`"
        class="p-3.5 rounded-xl bg-background border border-border space-y-2.5"
      >
        <div class="row-between text-xs">
          <span
            class="px-2.5 py-0.5 rounded-full font-medium text-[11px]"
            :style="
              grp.type === 'visual'
                ? 'background: var(--warning-bg); color: var(--warning)'
                : 'background: var(--primary-light); color: var(--primary)'
            "
          >
            {{
              grp.type === 'visual'
                ? `Trùng ảnh (L1: ${grp.dist})`
                : `Trùng tên (${grp.skins?.length || grp.count} thẻ)`
            }}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div
            v-for="sk in grp.skins"
            :key="sk.id"
            class="clean-card !cursor-default"
          >
            <div class="clean-card-thumb">
              <span class="card-pos-num">{{ sk.id }}</span>
              <img
                :src="`${sk.image}?w=180`"
                :alt="sk.name"
                loading="lazy"
                decoding="async"
                class="main-img"
              />
            </div>
            <div class="clean-card-footer">
              <div class="clean-skin-title" :title="sk.name">{{ sk.name }}</div>
              <div class="text-[10px] text-center text-muted truncate">
                {{ resolveSkinTagText(sk) }}
              </div>
              <div class="lib-card-actions">
                <button
                  type="button"
                  class="lib-act-btn"
                  @click="emit('edit-skin', sk)"
                >
                  Sửa
                </button>
                <button
                  type="button"
                  class="lib-act-btn danger"
                  @click="handleDeleteDupSkin(sk)"
                >
                  Xoá
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
