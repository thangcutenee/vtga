<script setup>
import { computed, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import { DEFAULT_SKIN_TAGS, getEffectiveSkinTagId } from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const ui = useUiStore();
const studio = useStudioStore();
const catalogStore = useCatalogStore();

const draftRows = ref([]);
const busy = ref(false);

const tagOptions = computed(() =>
  Array.isArray(catalogStore.skinTags) && catalogStore.skinTags.length
    ? catalogStore.skinTags
    : DEFAULT_SKIN_TAGS
);

function syncDraftsFromStore() {
  const tags = tagOptions.value;
  const fallbackTier = tags[0]?.id || 'KHAC';
  draftRows.value = (studio.newlyUnmatched || []).map((sk, idx) => {
    const inferred = getEffectiveSkinTagId(sk, tags);
    const validTier = tags.some((t) => t.id === inferred) ? inferred : fallbackTier;
    const rawName = String(sk.name || '').trim();
    const cleanName =
      !rawName ||
      rawName === 'Skin mới chưa có trong kho' ||
      rawName === 'Skin mới chưa định danh'
        ? `Skin Mới ${idx + 1}`
        : rawName;
    return {
      uid: sk.uid,
      image: sk.image,
      saveChecked: true,
      ignoreChecked: false,
      name: cleanName,
      tier: validTier,
    };
  });
}

watch(
  () => [ui.newSkinsPromptOpen, studio.newlyUnmatched.length],
  ([isOpen]) => {
    if (isOpen) {
      syncDraftsFromStore();
    }
  },
  { immediate: true }
);

function onToggleSave(row) {
  if (row.saveChecked) {
    row.ignoreChecked = false;
  }
}

function onToggleIgnore(row) {
  if (row.ignoreChecked) {
    row.saveChecked = false;
  }
}

function checkAllSave() {
  for (const r of draftRows.value) {
    r.saveChecked = true;
    r.ignoreChecked = false;
  }
}

function uncheckAll() {
  for (const r of draftRows.value) {
    r.saveChecked = false;
    r.ignoreChecked = false;
  }
}

function resolveTierAndYellowFlag(rawTier) {
  if (rawTier === 'SSS_PURE') {
    return { tier: 'SSS', forceYellow: false };
  }
  if (rawTier === 'SSS_YELLOW') {
    return { tier: 'SSS', forceYellow: true };
  }
  if (rawTier === 'SSS' && tagOptions.value.some((t) => t.id === 'SSS_YELLOW')) {
    return { tier: 'SSS', forceYellow: false };
  }
  return { tier: rawTier, forceYellow: null };
}

async function commitPrompt({ ignoreUnchecked = false, skipSavingChecked = false } = {}) {
  if (busy.value) return;
  busy.value = true;

  try {
    const itemsToSave = [];
    const seenSaveImages = new Set();
    const itemsToIgnore = [];
    const ignoredUids = new Set();

    for (const row of draftRows.value) {
      const cleanName = String(row.name || '').trim() || 'Skin Sự Kiện';
      const { tier, forceYellow } = resolveTierAndYellowFlag(row.tier);

      const mem = studio.skins.find((s) => s.uid === row.uid);
      if (!mem) continue;

      mem.name = cleanName;
      mem.tier = tier;
      if (forceYellow !== null) {
        mem.yellow_ss_tag = forceYellow;
      }

      const shouldIgnore = row.ignoreChecked || (ignoreUnchecked && !row.saveChecked);
      if (shouldIgnore) {
        itemsToIgnore.push({ image: mem.image, name: cleanName });
        ignoredUids.add(row.uid);
      } else if (row.saveChecked && !skipSavingChecked && mem.image && !seenSaveImages.has(mem.image)) {
        seenSaveImages.add(mem.image);
        itemsToSave.push({
          uid: row.uid,
          image: mem.image,
          name: cleanName,
          tier,
          force_yellow_ss: forceYellow,
        });
      }
    }

    if (ignoredUids.size > 0) {
      studio.skins = studio.skins.filter((s) => !ignoredUids.has(s.uid));
      await catalogStore.ignoreSkinsBatch(itemsToIgnore);
    }

    if (itemsToSave.length > 0) {
      const res = await catalogStore.saveSkinsBatch(itemsToSave);
      if (res.ok && Array.isArray(res.saved)) {
        for (const sv of res.saved) {
          const targetUid = sv.temp_uid || sv.uid;
          const mem = studio.skins.find((s) => s.uid === targetUid);
          if (mem && sv.skin) {
            mem.library_id = sv.skin.id;
            mem.matched = true;
            if (sv.skin.image) mem.image = sv.skin.image;
            if (sv.skin.learned_order != null) mem.learned_order = sv.skin.learned_order;
          }
        }
        ui.showToast(`Đã lưu ${res.saved.length} skin mới vào Kho Skin!`);
      }
    } else if (ignoredUids.size > 0) {
      ui.showToast(`Đã chặn ${ignoredUids.size} skin ở các lần quét sau.`);
    }

    studio.newlyUnmatched = [];
    studio.applyAutoFiltersAndLimit();
    ui.newSkinsPromptOpen = false;

    if (studio.missingEffects.length > 0) {
      ui.missingEffectsOpen = true;
    }
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseModal
    v-model:open="ui.newSkinsPromptOpen"
    wide
    :close-on-backdrop="false"
  >
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2 flex-1 pr-2">
        <h3 class="text-base font-bold text-foreground flex items-center gap-2">
          <i class="fa-solid fa-wand-magic-sparkles text-primary"></i>
          <span>Phát hiện {{ draftRows.length }} Skin mới chưa có trong Kho</span>
        </h3>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="btn-outline-sm min-h-[30px] px-2.5 text-xs"
            :disabled="busy"
            @click="checkAllSave"
          >
            <i class="fa-solid fa-check text-primary"></i>
            <span>Chọn tất cả</span>
          </button>
          <button
            type="button"
            class="btn-outline-sm min-h-[30px] px-2.5 text-xs"
            :disabled="busy"
            @click="uncheckAll"
          >
            <span>Bỏ tích tất cả</span>
          </button>
        </div>
      </div>
    </template>

    <div v-if="draftRows.length === 0" class="py-8 text-center text-sm text-muted">
      Không có skin mới nào đang chờ xử lý.
    </div>

    <div v-else class="new-skins-prompt-list">
      <div
        v-for="row in draftRows"
        :key="row.uid"
        class="new-skin-item"
      >
        <img :src="row.image" alt="Skin mới" loading="lazy" />
        <div class="new-skin-fields">
          <div class="flex items-center justify-between gap-1.5 flex-wrap">
            <label class="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground cursor-pointer">
              <input
                v-model="row.saveChecked"
                type="checkbox"
                class="accent-primary"
                @change="onToggleSave(row)"
              />
              <span>Lưu vào Kho</span>
            </label>
            <label
              class="inline-flex items-center gap-1 text-xs font-semibold text-[var(--danger)] cursor-pointer"
              title="Chặn vĩnh viễn: không ghép và không hỏi lại ở mọi lần sau"
            >
              <input
                v-model="row.ignoreChecked"
                type="checkbox"
                class="accent-rose-600"
                @change="onToggleIgnore(row)"
              />
              <span><i class="fa-solid fa-ban mr-0.5"></i>Không lưu lần sau</span>
            </label>
          </div>

          <input
            v-model="row.name"
            type="text"
            class="hub-input-sm"
            placeholder="Tên trang phục..."
          />

          <select v-model="row.tier" class="hub-select-sm">
            <option
              v-for="tag in tagOptions"
              :key="tag.id"
              :value="tag.id"
            >
              {{ tag.name }}
            </option>
          </select>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="w-full flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          class="btn-text-danger mr-auto"
          :disabled="busy"
          @click="commitPrompt({ ignoreUnchecked: true })"
        >
          <i class="fa-solid fa-ban"></i>
          <span>Lưu mục tích &amp; Bỏ qua lần sau phần chưa tích</span>
        </button>

        <button
          type="button"
          class="btn-outline-sm"
          :disabled="busy"
          @click="commitPrompt({ skipSavingChecked: true })"
        >
          <span>Dùng tạm lần này</span>
        </button>

        <button
          type="button"
          class="btn-merge-gold min-h-[36px] px-4 text-xs"
          :disabled="busy"
          @click="commitPrompt()"
        >
          <i class="fa-solid" :class="busy ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
          <span>Lưu vào Kho &amp; Tiếp tục</span>
        </button>
      </div>
    </template>
  </BaseModal>
</template>
