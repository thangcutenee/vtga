<script setup>
import { computed, ref, watch } from 'vue';
import { useCatalogStore } from '../../stores/catalog.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import { normalizeVi } from '../../utils/formatters.js';
import {
  BAG_ITEM_DEFS,
  DEFAULT_SKIN_TAGS,
  getEffectiveSkinTagId,
  parseVipQh,
  MIN_VIP_CARD_QH,
  resolveVipInfo,
} from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const ui = useUiStore();
const studio = useStudioStore();
const catalogStore = useCatalogStore();

const skinSearch = ref('');
const skinTierFilter = ref('ALL');
const effSearch = ref('');

const tagList = computed(() =>
  Array.isArray(catalogStore.skinTags) && catalogStore.skinTags.length
    ? catalogStore.skinTags
    : DEFAULT_SKIN_TAGS
);

const activeLibraryIdSet = computed(() => {
  const set = new Set();
  for (const s of studio.activeSkins) {
    if (s.library_id) set.add(s.library_id);
  }
  return set;
});

const filteredCatalogSkins = computed(() => {
  const q = normalizeVi(skinSearch.value);
  const tf = skinTierFilter.value;
  const tags = tagList.value;
  const tagIdxMap = new Map(tags.map((t, i) => [t.id, i]));

  const list = (catalogStore.skins || []).filter((sk) => {
    const eff = getEffectiveSkinTagId(sk, tags);
    if (tf && tf !== 'ALL') {
      if (tf === '__EMPTY__') {
        if (eff !== '' && tagIdxMap.has(eff)) return false;
      } else if (tf === 'SSS_PURE' || tf === 'SSS') {
        if (!(sk.tier === 'SSS' && !sk.yellow_ss_tag)) return false;
      } else if (tf === 'SSS_YELLOW') {
        if (!(sk.tier === 'SSS' && sk.yellow_ss_tag)) return false;
      } else if (eff !== tf && sk.tier !== tf) {
        return false;
      }
    }
    if (q) {
      const hay = sk._searchNorm || normalizeVi(`${sk.name || ''} ${sk.search_text || ''}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    const ea = getEffectiveSkinTagId(a, tags);
    const eb = getEffectiveSkinTagId(b, tags);
    const ra = ea && tagIdxMap.has(ea) ? tagIdxMap.get(ea) : ea ? tags.length + 50 : tags.length + 100;
    const rb = eb && tagIdxMap.has(eb) ? tagIdxMap.get(eb) : eb ? tags.length + 50 : tags.length + 100;
    if (ra !== rb) return ra - rb;
    const oa = Number(a.learned_order || 99999);
    const ob = Number(b.learned_order || 99999);
    if (oa !== ob) return oa - ob;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });

  return list.slice(0, 72);
});

const sortedFilteredEffects = computed(() => {
  const q = normalizeVi(effSearch.value);
  const pickedOrder = new Map(studio.selectedEffectIds.map((id, i) => [id, i]));
  const list = (catalogStore.effects || []).filter((eff) => {
    if (!q) return true;
    const hay =
      eff._searchNorm ||
      normalizeVi(`${eff.name || ''} ${eff.hero || ''} ${(eff.skin_keywords || []).join(' ')}`);
    return hay.includes(q);
  });

  list.sort((a, b) => {
    const pa = pickedOrder.has(a.id) ? pickedOrder.get(a.id) : 1e9;
    const pb = pickedOrder.has(b.id) ? pickedOrder.get(b.id) : 1e9;
    if (pa !== pb) return pa - pb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });
  return list;
});

const vipPreviewLabel = computed(() => {
  if (!studio.optVipCard) return '';
  const info = resolveVipInfo(studio.vipQh);
  if (!info) return '';
  return `→ VIP ${info.level} (${info.text})`;
});

const vipBelowMinNotice = computed(() => {
  if (!studio.optVipCard) return false;
  const qh = parseVipQh(studio.vipQh);
  return qh !== null && qh < MIN_VIP_CARD_QH;
});

function toThumb(url) {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:') || url.includes('w=')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}w=180`;
}

function isBagItemVisible(key) {
  return Boolean(studio.optShowItems && studio.itemVis[key] !== false);
}

function toggleBagItemVis(key) {
  if (!studio.optShowItems) {
    studio.optShowItems = true;
    studio.itemVis[key] = true;
    return;
  }
  studio.itemVis[key] = studio.itemVis[key] === false;
}

function onBagItemQtyInput(def, ev) {
  const n = Math.max(0, parseInt(ev.target.value, 10) || 0);
  studio[def.qtyProp] = n;
  if (n > 0 && def.key !== 'gts_xanh' && def.key !== 'gts_hong') {
    studio.optShowItems = true;
    studio.itemVis[def.key] = true;
  }
}

function onToggleGold() {
  // Keep Memo + Gold + QH compatible (top-left memo when QH is present, bottom memo otherwise)
}

function onToggleQH() {
  // Keep Memo + QH compatible (memo moves to top of Avatar box)
}

function onToggleVipCard(checked) {
  studio.pushUndoSnapshot();
  studio.optVipCard = Boolean(checked);
  studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
}

function toggleEffect(effId) {
  studio.pushUndoSnapshot();
  const idx = studio.selectedEffectIds.indexOf(effId);
  if (idx >= 0) {
    studio.selectedEffectIds.splice(idx, 1);
  } else {
    studio.selectedEffectIds.push(effId);
  }
  studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
}

watch(
  () => Boolean(studio.activeVipPayload),
  (nextActive, prevActive) => {
    if (!ui.quickAddOpen || nextActive === prevActive) return;
    studio.fitLastRowKeepingCurrentForm({ pushUndo: true, notify: true });
  }
);

watch(
  () => ui.quickAddOpen,
  (isOpen, wasOpen) => {
    if (wasOpen && !isOpen) {
      studio.fitLastRowKeepingCurrentForm({ pushUndo: false, notify: true });
    }
  }
);

function applyChangesToPreview() {
  studio.fitLastRowKeepingCurrentForm({ pushUndo: true, notify: true });
  ui.quickAddOpen = false;
}
</script>

<template>
  <BaseModal v-model:open="ui.quickAddOpen" wide>
    <template #header>
      <h3 class="text-base font-bold text-foreground flex items-center gap-2">
        <i class="fa-solid fa-circle-plus text-emerald-500"></i>
        <span>Bổ Sung Trang Phục &amp; Chi Tiết</span>
      </h3>
    </template>

    <div class="space-y-4">
      <!-- 1. Bag Items -->
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <span class="text-xs font-bold text-foreground flex items-center gap-1.5">
            <i class="fa-solid fa-gem text-sky-500"></i>
            <span>Đạo cụ hiển thị trên ảnh</span>
          </span>
          <button
            type="button"
            class="item-vis-master-btn"
            :class="{ active: studio.optShowItems }"
            @click="studio.optShowItems = !studio.optShowItems"
          >
            <i class="fa-solid" :class="studio.optShowItems ? 'fa-eye' : 'fa-eye-slash'"></i>
            <span>
              {{ studio.optShowItems ? 'Đang hiện đạo cụ trên ảnh' : 'Đang ẩn toàn bộ đạo cụ' }}
            </span>
          </button>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div
            v-for="def in BAG_ITEM_DEFS"
            :key="def.key"
            class="pk-box"
            :class="{ 'item-muted': !isBagItemVisible(def.key) }"
          >
            <img :src="def.image" :alt="def.shortLabel" />
            <div class="pk-info">
              <div class="truncate">{{ def.label }}</div>
              <button
                type="button"
                class="pk-eye-btn"
                :class="{ active: isBagItemVisible(def.key) }"
                @click="toggleBagItemVis(def.key)"
              >
                <i class="fa-solid" :class="isBagItemVisible(def.key) ? 'fa-eye' : 'fa-eye-slash'"></i>
                <span>{{ isBagItemVisible(def.key) ? 'Hiện' : 'Ẩn' }}</span>
              </button>
            </div>
            <input
              :value="studio[def.qtyProp] > 0 ? studio[def.qtyProp] : ''"
              type="number"
              min="0"
              class="hub-input-qty"
              placeholder="0"
              @input="onBagItemQtyInput(def, $event)"
            />
          </div>
        </div>
      </div>

      <!-- 2. Searchable / Tag-filtered 72-card Catalog Skin Grid -->
      <div class="space-y-2">
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <div class="sm:col-span-8 relative">
            <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted text-xs">
              <i class="fa-solid fa-magnifying-glass"></i>
            </span>
            <input
              v-model="skinSearch"
              type="text"
              class="hub-input-sm !pl-8"
              placeholder="Gõ tên trang phục muốn thêm hoặc gỡ..."
            />
          </div>
          <select v-model="skinTierFilter" class="hub-select-sm sm:col-span-4">
            <option value="ALL">Mọi loại</option>
            <option value="__EMPTY__">Chưa gắn tag</option>
            <option v-for="t in tagList" :key="t.id" :value="t.id">
              {{ t.name }}
            </option>
          </select>
        </div>

        <div class="clean-cards-grid modal-scroll-grid">
          <div
            v-for="sk in filteredCatalogSkins"
            :key="sk.id"
            class="pick-skin-card"
            :class="{ picked: activeLibraryIdSet.has(sk.id) }"
            @click="studio.toggleCatalogSkinInSession(sk)"
          >
            <div class="relative">
              <img
                :src="toThumb(sk.image)"
                :alt="sk.name"
                loading="lazy"
                decoding="async"
              />
              <span
                v-if="activeLibraryIdSet.has(sk.id)"
                class="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-[10px] shadow"
              >
                <i class="fa-solid fa-check"></i>
              </span>
            </div>
            <div class="pick-skin-name" :title="sk.name">
              {{ sk.name }}
            </div>
          </div>
        </div>
      </div>

      <!-- 3. VIP / Rank / SSS / Gold / QH Quick Toggles -->
      <div class="gg-sub-form space-y-2.5 text-xs">
        <div class="flex flex-wrap items-center gap-2">
          <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer select-none">
            <input
              :checked="studio.optVipCard"
              type="checkbox"
              class="accent-primary"
              @change="onToggleVipCard($event.target.checked)"
            />
            <span>Lấy VIP</span>
          </label>
          <input
            v-model="studio.vipQh"
            type="text"
            class="hub-input-sm !w-44"
            placeholder="Số QH nạp (VD: 11024)"
            @input="studio.vipQh && (studio.optVipCard = true)"
          />
          <span v-if="vipPreviewLabel" class="font-bold text-amber-600 dark:text-amber-400">
            {{ vipPreviewLabel }}
          </span>
          <span v-else-if="vipBelowMinNotice" class="font-medium text-muted">
            Dưới 10.000 QH (không ghép vào ảnh)
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <label class="font-semibold flex items-center gap-1">
            <i class="fa-solid fa-star text-amber-500"></i>
            <span>Số Sao Rank:</span>
          </label>
          <input
            v-model="studio.profile.rank_stars"
            type="number"
            min="0"
            class="hub-input-sm !w-28 tabular-nums"
            placeholder="VD: 33"
          />
          <span class="hint-xs">(Chèn sao dưới biểu tượng Rank)</span>
        </div>

        <div>
          <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer select-none">
            <input
              v-model="studio.cfg.bigSSSLogo"
              type="checkbox"
              class="accent-primary"
              @change="studio.saveSettings()"
            />
            <span>Tăng kích cỡ logo SSS (từ SSS trở lên)</span>
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer select-none">
            <input
              v-model="studio.optAutoGold"
              type="checkbox"
              class="accent-primary"
              @change="onToggleGold"
            />
            <span>Hiện Vàng</span>
          </label>
          <input
            v-model="studio.goldManual"
            type="text"
            class="hub-input-sm !w-28"
            placeholder="VD: 113K"
          />

          <label class="inline-flex items-center gap-1.5 font-semibold cursor-pointer select-none sm:ml-2">
            <input
              v-model="studio.optAutoQH"
              type="checkbox"
              class="accent-primary"
              @change="onToggleQH"
            />
            <span>Hiện Quân Huy</span>
          </label>
          <input
            v-model="studio.qhManual"
            type="text"
            class="hub-input-sm !w-28"
            placeholder="VD: 259"
          />
        </div>
      </div>

      <!-- 4. Kill Effects Toggle Grid -->
      <div class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <label class="lbl-xs !mb-0 font-semibold text-foreground">
            Hiệu Ứng Hạ ({{ studio.selectedEffectIds.length }} đang chọn):
          </label>
        </div>
        <input
          v-model="effSearch"
          type="text"
          class="hub-input-sm"
          placeholder="Tìm tên hiệu ứng hoặc tên tướng..."
        />
        <div class="mini-effects-grid">
          <div
            v-for="eff in sortedFilteredEffects"
            :key="eff.id"
            class="mini-eff-card"
            :class="{ picked: studio.selectedEffectIds.includes(eff.id) }"
            @click="toggleEffect(eff.id)"
          >
            <img :src="toThumb(eff.image)" :alt="eff.name" loading="lazy" decoding="async" />
            <div :title="eff.name">
              <i
                v-if="studio.selectedEffectIds.includes(eff.id)"
                class="fa-solid fa-circle-check text-primary mr-1"
              ></i>
              <span>{{ eff.name }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn-outline-sm"
        @click="ui.quickAddOpen = false"
      >
        <span>Đóng</span>
      </button>
      <button
        type="button"
        class="btn-merge-gold min-h-[36px] px-4 text-xs"
        @click="applyChangesToPreview"
      >
        <i class="fa-solid fa-check" aria-hidden="true"></i>
        <span>Áp dụng xem trước</span>
      </button>
    </template>
  </BaseModal>
</template>
