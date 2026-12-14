<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { useAdminStore } from '../../stores/admin.js';
import { useCatalogStore } from '../../stores/catalog.js';
import { useUiStore } from '../../stores/ui.js';
import { formatRelativeVi } from '../../utils/formatters.js';
import { DEFAULT_SKIN_TAGS } from '../../utils/skinRules.js';
import BaseModal from '../common/BaseModal.vue';

const ui = useUiStore();
const adminStore = useAdminStore();
const catalogStore = useCatalogStore();

const drafts = reactive({});
const busyId = ref('');

const tagOptions = computed(() =>
  Array.isArray(catalogStore.skinTags) && catalogStore.skinTags.length
    ? catalogStore.skinTags
    : DEFAULT_SKIN_TAGS
);

function syncNotifDrafts() {
  const tags = tagOptions.value;
  const fallbackTier = tags[0]?.id || 'KHAC';

  for (const n of adminStore.notifications || []) {
    if (drafts[n.id]) continue;
    const det = n.detail || {};
    if (n.kind === 'missing_skin') {
      const initTier = tags.some((t) => t.id === det.tier) ? det.tier : fallbackTier;
      const rawTitle = String(n.title || '').trim();
      drafts[n.id] = {
        skinName:
          rawTitle === 'Skin mới chưa có trong Kho' || rawTitle === 'Skin mới chưa định danh'
            ? ''
            : rawTitle,
        skinTier: initTier,
      };
    } else if (n.kind !== 'password_reset') {
      const heroCap = det.hero
        ? String(det.hero).replace(/\b\w/g, (c) => c.toUpperCase())
        : '';
      const suggested = heroCap
        ? `${det.kind_label || 'Nút, hiệu ứng hạ'} (${heroCap})`
        : n.title || 'Nút hạ mới';
      drafts[n.id] = {
        effName: suggested,
        effKeywords: det.subject_text || '',
      };
    }
  }
}

watch(
  () => [ui.adminNotifOpen, adminStore.notifications.length],
  ([isOpen]) => {
    if (isOpen) {
      adminStore.fetchNotifications();
    }
    syncNotifDrafts();
  },
  { immediate: true }
);

function resolveTierAndYellow(rawTier) {
  if (rawTier === 'SSS_PURE') return { tier: 'SSS', forceYellow: false };
  if (rawTier === 'SSS_YELLOW') return { tier: 'SSS', forceYellow: true };
  if (rawTier === 'SSS' && tagOptions.value.some((t) => t.id === 'SSS_YELLOW')) {
    return { tier: 'SSS', forceYellow: false };
  }
  return { tier: rawTier, forceYellow: null };
}

async function handleClearAll() {
  if (!adminStore.notifications.length) return;
  const res = await ui.runConfirmedAction({
    title: 'Xoá toàn bộ thông báo',
    message: `Bạn có chắc chắn muốn xoá tất cả ${adminStore.notifications.length} thông báo đang chờ xử lý không?`,
    confirmLabel: 'Xoá tất cả',
    danger: true,
    onExecute: () => adminStore.dismissNotification({ clear_all: true }),
  });
  if (res && res.ok) {
    ui.showToast('Đã xoá toàn bộ thông báo quản trị.');
  }
}

async function handleDismissOne(id) {
  busyId.value = id;
  try {
    await adminStore.dismissNotification({ id });
    delete drafts[id];
  } finally {
    busyId.value = '';
  }
}

async function copyResetCode(code) {
  if (!code) return;
  try {
    await navigator.clipboard.writeText(String(code));
    ui.showToast(`Đã sao chép mã khôi phục ${code}!`);
  } catch {
    ui.showToast('Không thể sao chép tự động trên trình duyệt này.');
  }
}

async function handleSaveSkin(notif) {
  if (busyId.value) return;
  const d = drafts[notif.id] || {};
  const cleanName = String(d.skinName || '').trim() || 'Skin Mới';
  const { tier, forceYellow } = resolveTierAndYellow(d.skinTier || 'KHAC');

  busyId.value = notif.id;
  try {
    const res = await catalogStore.saveSkinsBatch([
      {
        uid: notif.id,
        image: notif.image_url,
        name: cleanName,
        tier,
        force_yellow_ss: forceYellow,
      },
    ]);
    if (!res.ok) {
      ui.showToast(res.error || 'Không thể lưu skin vào Kho.');
      return;
    }
    await adminStore.dismissNotification({ id: notif.id });
    delete drafts[notif.id];
    ui.showToast(`Đã thêm "${cleanName}" vào Kho Skin!`);
  } finally {
    busyId.value = '';
  }
}

async function handleIgnoreSkin(notif) {
  if (busyId.value) return;
  const d = drafts[notif.id] || {};
  const cleanName = String(d.skinName || notif.title || 'Skin đã ẩn').trim();

  busyId.value = notif.id;
  try {
    const res = await catalogStore.ignoreSkinsBatch([
      { image: notif.image_url, name: cleanName },
    ]);
    if (!res.ok) {
      ui.showToast(res.error || 'Không thể chặn skin này.');
      return;
    }
    await adminStore.dismissNotification({ id: notif.id });
    delete drafts[notif.id];
    ui.showToast('Đã chặn skin này ở các lần quét sau!');
  } finally {
    busyId.value = '';
  }
}

async function handleUploadEffect(notif, ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (!file || busyId.value) return;

  const det = notif.detail || {};
  const d = drafts[notif.id] || {};
  const cleanName = String(d.effName || '').trim() || notif.title || 'Nút hạ mới';
  const cleanKw = String(d.effKeywords || '').trim() || det.subject_text || '';

  busyId.value = notif.id;
  try {
    const arrayBuffer = await file.arrayBuffer();
    const res = await catalogStore.uploadAsset({
      queryParams: {
        kind: 'effect',
        name: cleanName,
        hero: det.hero || '',
        effect_kind: det.effect_kind || 'nut_ha',
        skin_keywords: cleanKw,
      },
      arrayBuffer,
    });
    if (!res.ok) {
      ui.showToast(res.error || 'Không thể tải nút hạ lên Kho.');
      return;
    }
    await adminStore.dismissNotification({ id: notif.id });
    delete drafts[notif.id];
    ui.showToast(`Đã bổ sung "${cleanName}" vào Kho Nút hạ!`);
  } finally {
    busyId.value = '';
  }
}
</script>

<template>
  <BaseModal v-model:open="ui.adminNotifOpen" wide>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2 flex-1 pr-2">
        <h3 class="text-base font-bold text-foreground flex items-center gap-2">
          <i class="fa-solid fa-bell text-amber-500"></i>
          <span>Thông Báo Cần Xử Lý ({{ adminStore.notifications.length }})</span>
        </h3>
        <button
          v-if="adminStore.notifications.length > 0"
          type="button"
          class="btn-text-danger"
          @click="handleClearAll"
        >
          <i class="fa-solid fa-broom"></i>
          <span>Xoá tất cả</span>
        </button>
      </div>
    </template>

    <div class="space-y-3">
      <p class="hint-xs">
        Danh sách mã khôi phục mật khẩu, skin mới hoặc nút hạ mới phát sinh từ tài khoản người dùng.
      </p>

      <div
        v-if="adminStore.notifications.length === 0"
        class="py-10 text-center text-sm text-muted"
      >
        <i class="fa-solid fa-circle-check text-xl text-[var(--success)] mb-2 block"></i>
        <span>Không có thông báo mới nào cần xử lý.</span>
      </div>

      <div v-else class="flex flex-col gap-2.5 max-h-[60vh] overflow-y-auto pr-1">
        <div
          v-for="notif in adminStore.notifications"
          :key="notif.id"
          class="new-skin-item gap-3"
          :class="notif.kind === 'password_reset' ? 'items-center' : 'items-start'"
        >
          <!-- TYPE 1: PASSWORD RESET 6-DIGIT CODE -->
          <template v-if="notif.kind === 'password_reset'">
            <div class="new-skin-fields min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="notif-kind-pill !bg-[var(--danger-bg)] !text-[var(--danger)]">
                  <i class="fa-solid fa-key mr-1"></i>Quên mật khẩu
                </span>
                <span class="hint-xs">{{ formatRelativeVi(notif.created_at) }}</span>
              </div>
              <div class="text-sm font-bold text-foreground mt-1 flex flex-wrap items-center gap-2">
                <span>{{ notif.detail?.email || notif.reported_by || 'Người dùng' }} — Mã khôi phục:</span>
                <button
                  type="button"
                  class="px-2.5 py-0.5 rounded-md bg-[var(--warning-bg)] text-[var(--warning)] font-mono text-base font-extrabold tracking-wider border border-amber-400/30 inline-flex items-center gap-1.5"
                  title="Nhấp để sao chép mã 6 số"
                  @click="copyResetCode(notif.detail?.code)"
                >
                  <span>{{ notif.detail?.code || '------' }}</span>
                  <i class="fa-solid fa-copy text-xs opacity-75"></i>
                </button>
              </div>
            </div>

            <button
              type="button"
              class="btn-outline-sm min-h-[32px] px-3 text-xs shrink-0"
              :disabled="busyId === notif.id"
              @click="handleDismissOne(notif.id)"
            >
              <span>Xoá</span>
            </button>
          </template>

          <!-- TYPE 2: MISSING SKIN -->
          <template v-else-if="notif.kind === 'missing_skin'">
            <img
              v-if="notif.image_url"
              :src="notif.image_url"
              alt="Skin mới"
              class="!w-20 !h-28 !aspect-auto object-cover rounded-lg shrink-0"
              loading="lazy"
            />
            <div class="new-skin-fields min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="notif-kind-pill kind-skin">
                  <i class="fa-solid fa-shirt mr-1"></i>Skin mới
                </span>
                <span class="hint-xs">
                  Từ <b>{{ notif.reported_by || 'user' }}</b> • {{ formatRelativeVi(notif.created_at) }}
                </span>
              </div>

              <div
                v-if="drafts[notif.id]"
                class="grid grid-cols-1 sm:grid-cols-12 gap-2 mt-1"
              >
                <input
                  v-model="drafts[notif.id].skinName"
                  type="text"
                  class="hub-input-sm sm:col-span-7"
                  placeholder="Nhập tên trang phục..."
                />
                <select
                  v-model="drafts[notif.id].skinTier"
                  class="hub-select-sm sm:col-span-5"
                >
                  <option
                    v-for="tag in tagOptions"
                    :key="tag.id"
                    :value="tag.id"
                  >
                    {{ tag.name }}
                  </option>
                </select>
              </div>

              <div class="flex flex-wrap items-center gap-2 mt-1.5">
                <button
                  type="button"
                  class="btn-merge-gold min-h-[32px] px-3 text-xs"
                  :disabled="busyId === notif.id"
                  @click="handleSaveSkin(notif)"
                >
                  <i class="fa-solid fa-floppy-disk"></i>
                  <span>Lưu vào Kho Skin</span>
                </button>
                <button
                  type="button"
                  class="btn-text-danger min-h-[32px] px-3 text-xs"
                  :disabled="busyId === notif.id"
                  @click="handleIgnoreSkin(notif)"
                >
                  <i class="fa-solid fa-ban"></i>
                  <span>Chặn lần sau</span>
                </button>
                <button
                  type="button"
                  class="btn-outline-sm min-h-[32px] px-3 text-xs"
                  :disabled="busyId === notif.id"
                  @click="handleDismissOne(notif.id)"
                >
                  <span>Xoá</span>
                </button>
              </div>
            </div>
          </template>

          <!-- TYPE 3: MISSING EFFECT -->
          <template v-else>
            <img
              v-if="notif.image_url"
              :src="notif.image_url"
              alt="Nút hạ mới"
              class="!w-36 !h-24 !aspect-auto object-cover rounded-lg shrink-0"
              loading="lazy"
            />
            <div class="new-skin-fields min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="notif-kind-pill">
                  <i class="fa-solid fa-wand-sparkles mr-1"></i>Nút hạ mới
                </span>
                <span class="hint-xs">
                  Từ <b>{{ notif.reported_by || 'user' }}</b> • {{ formatRelativeVi(notif.created_at) }}
                </span>
              </div>

              <div class="text-xs font-bold text-[var(--warning)] mt-0.5 truncate">
                <i class="fa-solid fa-thumbtack mr-1"></i>{{ notif.title }}
              </div>

              <div
                v-if="drafts[notif.id]"
                class="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1"
              >
                <input
                  v-model="drafts[notif.id].effName"
                  type="text"
                  class="hub-input-sm"
                  placeholder="Tên nút hạ trong Kho..."
                />
                <input
                  v-model="drafts[notif.id].effKeywords"
                  type="text"
                  class="hub-input-sm"
                  placeholder="Từ khóa nhận diện..."
                />
              </div>

              <div class="flex flex-wrap items-center gap-2 mt-1.5">
                <label
                  class="btn-merge-gold min-h-[32px] px-3 text-xs cursor-pointer"
                  :class="{ 'opacity-50 pointer-events-none': busyId === notif.id }"
                >
                  <i
                    class="fa-solid"
                    :class="busyId === notif.id ? 'fa-spinner fa-spin' : 'fa-paperclip'"
                  ></i>
                  <span>Chọn ảnh nút hạ để thêm</span>
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    :disabled="Boolean(busyId)"
                    @change="handleUploadEffect(notif, $event)"
                  />
                </label>

                <button
                  type="button"
                  class="btn-outline-sm min-h-[32px] px-3 text-xs"
                  :disabled="busyId === notif.id"
                  @click="handleDismissOne(notif.id)"
                >
                  <span>Xoá</span>
                </button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </BaseModal>
</template>
