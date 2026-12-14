<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { useAccountsStore } from '../stores/accounts.js';
import { useAuthStore } from '../stores/auth.js';
import { useStudioStore } from '../stores/studio.js';
import { useUiStore } from '../stores/ui.js';
import {
  encodeDataUrlPath,
  formatRelativeVi,
  formatVnd,
  normalizeVi,
  sanitizeDownloadName,
} from '../utils/formatters.js';

const PAGE_SIZE = 12;

const router = useRouter();
const accountsStore = useAccountsStore();
const authStore = useAuthStore();
const studioStore = useStudioStore();
const ui = useUiStore();

const EMAIL_LOOKUP_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USER_ID_LOOKUP_RE = /^usr_[a-f0-9]{6,}$/i;

const searchQuery = ref('');
const currentPage = ref(1);
const openingAccId = ref('');
const batchDownloading = ref(false);
const batchDownloadProgress = ref({ done: 0, total: 0 });
const ownerLookupBusy = ref(false);
let emailLookupTimer = null;

const parsedAutoOwnerQuery = computed(() => {
  if (!authStore.isAdmin) return '';
  const q = searchQuery.value.trim().toLowerCase();
  if (EMAIL_LOOKUP_RE.test(q) || USER_ID_LOOKUP_RE.test(q)) return q;
  return '';
});

async function triggerAdminEmailLookupNow() {
  if (!authStore.isAdmin) return;
  if (emailLookupTimer) {
    clearTimeout(emailLookupTimer);
    emailLookupTimer = null;
  }
  const q = searchQuery.value.trim();
  if (!q) {
    if (accountsStore.viewingOwnerEmail) {
      await accountsStore.fetchAccounts();
    }
    return;
  }
  const qLower = q.toLowerCase();
  if (accountsStore.viewingOwnerEmail === qLower) return;
  ownerLookupBusy.value = true;
  try {
    const res = await accountsStore.fetchAccounts({ ownerEmail: qLower });
    if (res?.ok && !res.filter_owner_matched && !EMAIL_LOOKUP_RE.test(qLower) && !USER_ID_LOOKUP_RE.test(qLower)) {
      // Không khớp user nào -> quay lại danh sách ảnh của Admin để lọc theo tên ảnh bình thường
      await accountsStore.fetchAccounts();
      ui.showToast(`Không tìm thấy user "${q}" (đang lọc theo tên ảnh của bạn).`);
    }
  } finally {
    ownerLookupBusy.value = false;
  }
}

function clearSearchAndOwner() {
  searchQuery.value = '';
  if (emailLookupTimer) {
    clearTimeout(emailLookupTimer);
    emailLookupTimer = null;
  }
  if (accountsStore.viewingOwnerEmail) {
    accountsStore.fetchAccounts();
  }
}

const filteredAccounts = computed(() => {
  const list = accountsStore.accounts || [];
  // When Admin is actively viewing a specific user's Gmail lookup, show all of that user's returned posters
  if (
    authStore.isAdmin &&
    accountsStore.viewingOwnerEmail &&
    searchQuery.value.trim().toLowerCase() === accountsStore.viewingOwnerEmail
  ) {
    return list;
  }
  const qNorm = normalizeVi(searchQuery.value);
  if (!qNorm) return list;
  return list.filter((acc) => {
    const hay = normalizeVi(
      `${acc.account_name || ''} ${acc.formula || ''} ${acc.id || ''}`
    );
    return hay.includes(qNorm);
  });
});

const totalPages = computed(() =>
  Math.max(1, Math.ceil(filteredAccounts.value.length / PAGE_SIZE))
);

watch(searchQuery, () => {
  currentPage.value = 1;
  if (!authStore.isAdmin) return;
  if (emailLookupTimer) {
    clearTimeout(emailLookupTimer);
    emailLookupTimer = null;
  }
  const targetOwner = parsedAutoOwnerQuery.value;
  if (targetOwner) {
    emailLookupTimer = setTimeout(() => {
      emailLookupTimer = null;
      if (accountsStore.viewingOwnerEmail !== targetOwner) {
        accountsStore.fetchAccounts({ ownerEmail: targetOwner });
      }
    }, 280);
  } else if (!searchQuery.value.trim() && accountsStore.viewingOwnerEmail) {
    accountsStore.fetchAccounts();
  } else if (
    searchQuery.value.trim().toLowerCase() !== accountsStore.viewingOwnerEmail &&
    accountsStore.viewingOwnerEmail
  ) {
    accountsStore.fetchAccounts();
  }
});

watch(totalPages, (maxP) => {
  if (currentPage.value > maxP) {
    currentPage.value = maxP;
  }
});

const pagedAccounts = computed(() => {
  const start = (currentPage.value - 1) * PAGE_SIZE;
  return filteredAccounts.value.slice(start, start + PAGE_SIZE);
});

const rangeStart = computed(() =>
  filteredAccounts.value.length === 0 ? 0 : (currentPage.value - 1) * PAGE_SIZE + 1
);
const rangeEnd = computed(() =>
  Math.min(filteredAccounts.value.length, currentPage.value * PAGE_SIZE)
);

// Fixed 7-slot pagination window per small-controls.md
const pageSlots = computed(() => {
  const total = totalPages.value;
  const cur = currentPage.value;
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (cur <= 4) {
    return [1, 2, 3, 4, 5, '...', total];
  }
  if (cur >= total - 3) {
    return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  }
  return [1, '...', cur - 1, cur, cur + 1, '...', total];
});

const selectedCount = computed(() => accountsStore.selectedIds.size);

const allCurrentPageSelected = computed(() => {
  if (pagedAccounts.value.length === 0) return false;
  return pagedAccounts.value.every((acc) => accountsStore.selectedIds.has(acc.id));
});

function toggleSelectCurrentPage() {
  const next = new Set(accountsStore.selectedIds);
  if (allCurrentPageSelected.value) {
    for (const acc of pagedAccounts.value) next.delete(acc.id);
  } else {
    for (const acc of pagedAccounts.value) next.add(acc.id);
  }
  accountsStore.selectedIds = next;
}

function buildThumbUrl(acc) {
  if (!acc.export_url) return '';
  const safeUrl = encodeDataUrlPath(acc.export_url);
  const sep = safeUrl.includes('?') ? '&' : '?';
  return `${safeUrl}${sep}w=520&t=${encodeURIComponent(acc.updated_at || '')}`;
}

function buildDownloadMeta(acc, usedNames = null) {
  if (!acc.export_url) return { url: '#', filename: '' };
  const safeUrl = encodeDataUrlPath(acc.export_url);
  const fmt = String(studioStore.cfg.format || 'jpg').toLowerCase();
  const baseName = sanitizeDownloadName(
    String(acc.account_name || 'AoV_Anh').replace(/\.(png|jpe?g|webp)$/i, '')
  );
  let filename = `${baseName}.${fmt}`;
  if (usedNames && usedNames.has(filename)) {
    filename = `${baseName}_${String(acc.id || '').slice(-4) || usedNames.size}.${fmt}`;
  }
  if (usedNames) usedNames.add(filename);
  const sep = safeUrl.includes('?') ? '&' : '?';
  return {
    url: `${safeUrl}${sep}dl=${encodeURIComponent(filename)}&fmt=${encodeURIComponent(fmt)}&t=${encodeURIComponent(acc.updated_at || '')}`,
    filename,
  };
}

function buildDownloadUrl(acc) {
  return buildDownloadMeta(acc).url;
}

function triggerBlobDownload(blob, filename) {
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
}

async function handleBatchDownloadImages() {
  if (batchDownloading.value) return;
  const allAccs = accountsStore.accounts || [];
  const targets =
    selectedCount.value > 0
      ? allAccs.filter((acc) => accountsStore.selectedIds.has(acc.id) && acc.export_url)
      : allAccs.filter((acc) => acc.export_url);

  if (targets.length === 0) {
    ui.showToast('Không có ảnh nào để tải.');
    return;
  }

  batchDownloading.value = true;
  batchDownloadProgress.value = { done: 0, total: targets.length };

  const usedNames = new Set();
  let successCount = 0;
  let failedCount = 0;

  try {
    for (let i = 0; i < targets.length; i++) {
      const acc = targets[i];
      const { url, filename } = buildDownloadMeta(acc, usedNames);
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        triggerBlobDownload(blob, filename);
        successCount += 1;
      } catch {
        failedCount += 1;
      }
      batchDownloadProgress.value = { done: successCount + failedCount, total: targets.length };
      if (i < targets.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  } finally {
    batchDownloading.value = false;
    if (failedCount === 0) {
      ui.showToast(
        targets.length === 1 ? 'Đã tải 1 ảnh về máy.' : `Đã tải ${successCount} ảnh về máy.`
      );
    } else if (successCount > 0) {
      ui.showToast(`Đã tải ${successCount}/${targets.length} ảnh (${failedCount} ảnh lỗi).`);
    } else {
      ui.showToast('Không thể tải ảnh. Vui lòng thử lại.');
    }
  }
}

async function handleOpenInEditor(acc) {
  if (openingAccId.value) return;
  openingAccId.value = acc.id;
  try {
    const res = await studioStore.loadSavedAccountIntoEditor(acc.id);
    if (res.ok) {
      ui.showToast(`Đã mở "${acc.account_name}" vào trình sửa vị trí.`);
      router.push('/sua-vi-tri');
    } else {
      ui.showToast(res.error || 'Không thể nạp dữ liệu ảnh.');
    }
  } finally {
    openingAccId.value = '';
  }
}

async function handleRename(acc) {
  const nextName = await ui.promptInput({
    title: 'Đổi tên ảnh đã ghép',
    label: 'Tên tài khoản / tiêu đề ảnh',
    initialValue: acc.account_name || '',
    placeholder: 'Nhập tên mới',
    confirmLabel: 'Lưu tên',
  });
  if (nextName === null) return;
  const trimmed = String(nextName).trim();
  if (!trimmed || trimmed === acc.account_name) return;

  const res = await accountsStore.renameAccount(acc.id, trimmed);
  if (res.ok) {
    if (studioStore.accountId === acc.id) {
      studioStore.accountName = trimmed;
      if (res.account?.export_url) {
        studioStore.lastExportUrl = encodeDataUrlPath(res.account.export_url);
      }
    }
    ui.showToast('Đã cập nhật tên ảnh.');
  } else {
    ui.showToast(res.error || 'Không thể đổi tên ảnh.');
  }
}

async function handleDelete(acc) {
  const res = await ui.runConfirmedAction({
    title: 'Xoá ảnh đã ghép?',
    message: `Ảnh "${acc.account_name}" sẽ bị xoá vĩnh viễn khỏi lịch sử.`,
    confirmLabel: 'Xoá ảnh',
    danger: true,
    onExecute: () => accountsStore.deleteAccount(acc.id),
  });

  if (res && res.ok && !res.cancelled) {
    ui.showToast('Đã xoá ảnh khỏi lịch sử.');
  }
}

function getEditStatusPill(acc) {
  const q = authStore.quota || {};
  if (!q.limit_enabled || authStore.isAdmin) return null;
  const maxEdits = Math.max(0, Number(q.free_edit_max_count ?? 1));
  const usedEdits = Math.max(0, Number(acc.edit_count || 0));
  if (usedEdits >= maxEdits) {
    return { text: 'Đã chỉnh', cls: 'bg-background border border-border text-muted' };
  }
  const expStr = String(acc.edit_expires_at || '').trim();
  if (expStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(expStr);
    if (m) {
      const expMs = new Date(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6])
      ).getTime();
      const remMs = expMs - Date.now();
      if (remMs <= 0) {
        return { text: 'Hết hạn chỉnh', cls: 'bg-amber-500/15 text-amber-500' };
      }
      const hrs = Math.max(1, Math.ceil(remMs / 3600000));
      return { text: `Còn ${hrs}h sửa`, cls: 'bg-emerald-500/15 text-emerald-500' };
    }
  }
  return null;
}

const activeQueueJobs = computed(() =>
  (studioStore.userRenderJobs || []).filter((j) => j.status === 'queued' || j.status === 'processing')
);

let jobsPollTimer = null;
let lastActiveJobCount = 0;

function formatElapsedCompact(sec) {
  const s = Math.max(0, Number(sec || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

async function pollActiveJobsOnce() {
  await studioStore.fetchUserRenderJobs();
  const curCount = activeQueueJobs.value.length;
  if (lastActiveJobCount > 0 && curCount < lastActiveJobCount) {
    accountsStore.fetchAccounts({ ownerEmail: accountsStore.viewingOwnerEmail });
  }
  lastActiveJobCount = curCount;
  if (curCount > 0) {
    jobsPollTimer = setTimeout(pollActiveJobsOnce, 2500);
  } else {
    jobsPollTimer = null;
  }
}

onMounted(() => {
  accountsStore.fetchAccounts();
  pollActiveJobsOnce();
});

onBeforeUnmount(() => {
  if (emailLookupTimer) {
    clearTimeout(emailLookupTimer);
    emailLookupTimer = null;
  }
  if (jobsPollTimer) {
    clearTimeout(jobsPollTimer);
    jobsPollTimer = null;
  }
});
</script>

<template>
  <section class="space-y-5 page-enter">
    <!-- Page Header (shell.md: text-xl font-semibold, single primary CTA) -->
    <header class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 flex-1">
        <h1 class="text-xl font-semibold text-foreground text-balance">
          Ảnh đã ghép
        </h1>
        <p class="mt-1 max-w-[55ch] text-sm text-muted text-pretty">
          Mở lại ảnh cũ để chỉnh vị trí, đổi tên hoặc tải ảnh hàng loạt theo định dạng {{ studioStore.cfg.format.toUpperCase() }}.
        </p>
        <p class="mt-1 text-xs text-amber-400/90">
          <i class="fa-solid fa-circle-info mr-1 text-[11px]" aria-hidden="true"></i>Ảnh sẽ tự động xoá sau 36 ngày, vui lòng chú ý.
        </p>
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <button
          v-if="accountsStore.accounts.length > 0"
          type="button"
          class="btn-outline-sm min-h-10 !rounded-xl px-3.5"
          :disabled="batchDownloading"
          :aria-busy="batchDownloading || undefined"
          @click="handleBatchDownloadImages"
        >
          <i
            class="fa-solid text-xs text-muted"
            :class="batchDownloading ? 'fa-spinner fa-spin' : 'fa-download'"
            aria-hidden="true"
          ></i>
          <span class="tabular-nums">
            {{
              batchDownloading
                ? `Đang tải ${batchDownloadProgress.done}/${batchDownloadProgress.total}...`
                : selectedCount > 0
                  ? `Tải ảnh (${selectedCount})`
                  : accountsStore.accounts.length === 1
                    ? 'Tải ảnh (1)'
                    : `Tải tất cả ảnh (${accountsStore.accounts.length})`
            }}
          </span>
        </button>

        <RouterLink to="/ghep-anh" class="btn-merge-gold min-h-10 px-4">
          <i class="fa-solid fa-plus text-xs" aria-hidden="true"></i>
          <span>Ghép ảnh mới</span>
        </RouterLink>
      </div>
    </header>

    <!-- Poster Retention Notice (when server auto-deletes old posters) -->
    <div
      v-if="
        authStore.posterRetention?.enabled &&
        !(authStore.isAdmin && authStore.posterRetention?.skip_admin)
      "
      class="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300 flex items-center gap-2"
    >
      <i class="fa-solid fa-clock-rotate-left shrink-0"></i>
      <span>
        Ảnh đã ghép được lưu trên server trong
        <strong>
          {{ authStore.posterRetention.value }}
          {{ authStore.posterRetention.unit === 'hours' ? 'giờ' : 'ngày' }}
        </strong>
        rồi tự động xóa để tối ưu bộ nhớ (lịch sử giao dịch vẫn giữ nguyên). Vui lòng tải về máy để lưu trữ lâu dài.
      </span>
    </div>

    <!-- Active Background Processing Orders (Adaptive FIFO Queue) -->
    <div
      v-if="activeQueueJobs.length > 0"
      class="studio-card border-amber-500/35 bg-amber-500/5 p-4 space-y-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-sm font-semibold text-foreground">
          <i class="fa-solid fa-spinner fa-spin text-amber-400 text-xs"></i>
          <span>Đang xử lý ngầm ({{ activeQueueJobs.length }} đơn)</span>
        </div>
        <span class="text-xs text-muted">
          Tự cập nhật khi ghép xong — bạn có thể tải ngay tại đây.
        </span>
      </div>

      <div class="space-y-2">
        <div
          v-for="job in activeQueueJobs"
          :key="job.id"
          class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-xs"
        >
          <div class="min-w-0 space-y-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-mono font-semibold text-amber-400">{{ job.order_code }}</span>
              <span class="text-foreground font-medium truncate">
                {{ job.account_name || 'Đơn ghép ảnh' }}
              </span>
              <span
                class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                :class="
                  job.status === 'processing'
                    ? 'bg-primary/15 text-primary'
                    : 'bg-amber-500/15 text-amber-300'
                "
              >
                {{
                  job.status === 'processing'
                    ? 'Bước 3/4 · Đang ghép ảnh'
                    : `Bước 2/4 · Xếp hàng #${job.queue_position || 1}`
                }}
              </span>
            </div>
            <div class="text-[11px] text-muted tabular-nums">
              Đã chờ {{ formatElapsedCompact(job.elapsed_sec) }}
              <template v-if="job.status === 'queued' && job.estimated_wait_sec > 0">
                · Dự kiến ~{{ job.estimated_wait_sec }}s
              </template>
            </div>
          </div>

          <button
            v-if="job.status === 'queued'"
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs text-red-400 hover:text-red-300"
            :disabled="studioStore.cancelJobBusy"
            @click="studioStore.cancelActiveRenderJob(job.id)"
          >
            Hủy đơn (hoàn 100%)
          </button>
        </div>
      </div>
    </div>

    <!-- Search + Selection Toolbar -->
    <div
      v-if="authStore.isAdmin || accountsStore.accounts.length > 0 || searchQuery.trim()"
      class="studio-card p-3.5 sm:p-4 space-y-3"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="relative flex-1 min-w-[210px] max-w-md">
          <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs text-muted" aria-hidden="true">
            <i class="fa-solid fa-magnifying-glass"></i>
          </span>
          <input
            v-model="searchQuery"
            type="text"
            aria-label="Tìm kiếm ảnh đã ghép"
            :placeholder="
              authStore.isAdmin
                ? 'Tìm tên ảnh, hoặc nhập Email / Tên đăng nhập / User ID (usr_...) + Enter...'
                : 'Tìm theo tên tài khoản, form cột...'
            "
            class="hub-input-sm !pl-8 !pr-8"
            @keydown.enter.prevent="triggerAdminEmailLookupNow"
          />
          <span v-if="searchQuery" class="absolute inset-y-0 right-2.5 flex items-center">
            <button
              type="button"
              aria-label="Xoá từ khoá tìm kiếm"
              class="relative before:absolute before:-inset-2 text-muted hover:text-foreground text-xs"
              @click="clearSearchAndOwner"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </span>
        </div>
        <button
          v-if="authStore.isAdmin && searchQuery.trim()"
          type="button"
          class="btn-outline-sm !min-h-9 !px-3 !text-xs shrink-0"
          :disabled="accountsStore.loading || ownerLookupBusy"
          title="Tra cứu ảnh ghép theo Email, Tên đăng nhập hoặc User ID"
          @click="triggerAdminEmailLookupNow"
        >
          <i
            class="fa-solid text-xs"
            :class="ownerLookupBusy ? 'fa-spinner fa-spin' : 'fa-user-check'"
            aria-hidden="true"
          ></i>
          <span>Tìm user</span>
        </button>

        <div class="flex items-center gap-2 flex-wrap">
          <button
            v-if="pagedAccounts.length > 0"
            type="button"
            class="btn-outline-sm"
            @click="toggleSelectCurrentPage"
          >
            <i
              class="fa-solid text-xs"
              :class="allCurrentPageSelected ? 'fa-square-check text-primary' : 'fa-regular fa-square text-muted'"
              aria-hidden="true"
            ></i>
            <span>{{ allCurrentPageSelected ? 'Bỏ chọn trang' : 'Chọn trang này' }}</span>
          </button>

          <button
            type="button"
            class="btn-outline-sm"
            :disabled="accountsStore.loading"
            @click="accountsStore.fetchAccounts({ ownerEmail: accountsStore.viewingOwnerEmail })"
          >
            <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': accountsStore.loading }" aria-hidden="true"></i>
            <span>Làm mới</span>
          </button>
        </div>
      </div>

      <!-- Admin User-Gmail Lookup Status Strip -->
      <div
        v-if="authStore.isAdmin && accountsStore.viewingOwnerEmail"
        class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-2 text-xs"
      >
        <div class="flex items-center gap-2 text-foreground">
          <i class="fa-solid fa-user-check text-primary shrink-0" aria-hidden="true"></i>
          <span>
            Đang xem ảnh ghép của
            <strong class="font-semibold">{{ accountsStore.viewingOwnerLabel || accountsStore.viewingOwnerEmail }}</strong>
            — Tổng:
            <strong class="font-semibold text-primary tabular-nums">{{ accountsStore.accounts.length }} ảnh</strong>
          </span>
        </div>
        <button
          type="button"
          class="text-xs font-medium text-primary hover:underline"
          @click="clearSearchAndOwner"
        >
          Quay lại ảnh của tôi
        </button>
      </div>
    </div>

    <!-- Loading State -->
    <div
      v-if="accountsStore.loading && accountsStore.accounts.length === 0"
      class="studio-card p-12 text-center text-sm text-muted"
    >
      <i class="fa-solid fa-spinner fa-spin text-primary text-lg mb-2 block" aria-hidden="true"></i>
      Đang tải danh sách ảnh đã lưu...
    </div>

    <!-- Empty State (distinguishes first-run vs empty search filter per O1 & empty-state.md) -->
    <div
      v-else-if="filteredAccounts.length === 0"
      class="studio-card p-10 sm:p-12 text-center space-y-3"
    >
      <div class="w-11 h-11 rounded-full bg-background border border-border text-muted flex items-center justify-center mx-auto text-base">
        <i class="fa-solid fa-images" aria-hidden="true"></i>
      </div>
      <h2 class="text-base font-semibold text-foreground">
        {{
          accountsStore.viewingOwnerEmail
            ? `User "${accountsStore.viewingOwnerEmail}" chưa có ảnh ghép nào (0 ảnh)`
            : searchQuery.trim()
              ? `Không tìm thấy ảnh khớp "${searchQuery.trim()}"`
              : 'Chưa có ảnh đã ghép nào được lưu'
        }}
      </h2>
      <p class="text-sm text-muted max-w-sm mx-auto text-pretty">
        {{
          accountsStore.viewingOwnerEmail
            ? 'Kiểm tra lại địa chỉ Gmail hoặc quay lại danh sách ảnh ghép của bạn.'
            : searchQuery.trim()
              ? 'Thử từ khoá khác hoặc xoá tìm kiếm để xem lại toàn bộ danh sách.'
              : 'Mỗi khi bạn xuất ảnh tại màn Ghép ảnh, bản lưu sẽ nằm tại đây để mở sửa lại bất cứ lúc nào.'
        }}
      </p>
      <div class="pt-1">
        <button
          v-if="searchQuery.trim() || accountsStore.viewingOwnerEmail"
          type="button"
          class="btn-outline-sm"
          @click="clearSearchAndOwner"
        >
          {{ accountsStore.viewingOwnerEmail ? 'Quay lại ảnh của tôi' : 'Xoá tìm kiếm' }}
        </button>
        <RouterLink v-else to="/ghep-anh" class="btn-merge-gold min-h-10 px-4">
          Bắt đầu ghép ảnh
        </RouterLink>
      </div>
    </div>

    <!-- Posters Grid + Canonical Pagination -->
    <div v-else class="space-y-4">
      <div class="accounts-db-grid">
        <article
          v-for="acc in pagedAccounts"
          :key="acc.id"
          class="acc-db-card"
          :class="{
            '!border-primary ring-2 ring-[var(--ring-focus)]': accountsStore.selectedIds.has(acc.id),
          }"
        >
          <!-- Batch Checkbox -->
          <input
            type="checkbox"
            class="acc-select-chk"
            :checked="accountsStore.selectedIds.has(acc.id)"
            :aria-label="`Chọn ảnh ${acc.account_name}`"
            title="Chọn để tải ảnh hàng loạt"
            @change="accountsStore.toggleSelect(acc.id)"
          />

          <!-- Lazy Poster Thumbnail -->
          <div class="relative overflow-hidden bg-background" @click="handleOpenInEditor(acc)">
            <img
              :src="buildThumbUrl(acc)"
              :alt="acc.account_name"
              loading="lazy"
              decoding="async"
            />
            <div
              v-if="openingAccId === acc.id"
              class="absolute inset-0 bg-black/55 flex items-center justify-center text-white text-xs font-medium gap-2"
            >
              <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              <span>Đang nạp bố cục...</span>
            </div>
          </div>

          <!-- Card Body (N12: 2-line title, grouped stats, clean bottom actions) -->
          <div class="acc-db-body">
            <div class="space-y-1.5">
              <h2 class="acc-db-title" :title="acc.account_name">
                {{ acc.account_name }}
              </h2>

              <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <span class="rounded-full bg-primary-light text-primary px-2.5 py-0.5 font-medium tabular-nums">
                  {{ acc.skin_count || 0 }} skin
                </span>
                <span
                  v-if="acc.formula"
                  class="rounded-full bg-background border border-border px-2.5 py-0.5 text-foreground/80 font-medium tabular-nums"
                >
                  {{ acc.formula }}
                </span>
                <span v-if="acc.width && acc.height" class="text-muted tabular-nums">
                  {{ acc.width }}×{{ acc.height }}
                </span>
              </div>

              <div
                v-if="acc.paid_total_vnd > 0 || getEditStatusPill(acc)"
                class="flex flex-wrap items-center gap-1.5 text-[11px] pt-0.5"
              >
                <span
                  v-if="acc.paid_total_vnd > 0"
                  class="rounded-full bg-rose-500/12 text-rose-500 px-2 py-0.5 font-semibold tabular-nums"
                >
                  {{ acc.paid_image_count || acc.skin_count }} tấm × {{ formatVnd(acc.unit_price_vnd || 0) }} · -{{ formatVnd(acc.paid_total_vnd) }}
                </span>
                <span
                  v-if="getEditStatusPill(acc)"
                  class="rounded-full px-2 py-0.5 font-semibold tabular-nums"
                  :class="getEditStatusPill(acc).cls"
                >
                  {{ getEditStatusPill(acc).text }}
                </span>
              </div>
            </div>

            <div class="row-between text-xs text-muted mt-auto pt-1">
              <span :title="acc.updated_at">{{ formatRelativeVi(acc.updated_at) }}</span>
              <span
                v-if="authStore.isAdmin && acc.owner_email"
                class="truncate max-w-[140px]"
                :title="`Chủ sở hữu: ${acc.owner_email}`"
              >
                {{ acc.owner_email }}
              </span>
            </div>

            <!-- Action Row (zero W11 not-sr-only trap, clean 1-line ergonomics at 375px) -->
            <div class="flex items-center gap-1.5 pt-2.5 border-t border-border">
              <button
                type="button"
                class="btn-outline-sm flex-1 !min-h-9"
                :disabled="Boolean(openingAccId)"
                @click="handleOpenInEditor(acc)"
              >
                <i
                  class="fa-solid text-xs text-primary"
                  :class="openingAccId === acc.id ? 'fa-spinner fa-spin' : 'fa-sliders'"
                  aria-hidden="true"
                ></i>
                <span>Sửa vị trí</span>
              </button>

              <button
                type="button"
                class="inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-surface text-muted hover:text-foreground hover:bg-button-hover transition-colors"
                aria-label="Đổi tên ảnh"
                title="Đổi tên ảnh"
                @click="handleRename(acc)"
              >
                <i class="fa-solid fa-pen text-xs" aria-hidden="true"></i>
              </button>

              <a
                :href="buildDownloadUrl(acc)"
                class="inline-flex w-9 h-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-surface text-muted hover:text-foreground hover:bg-button-hover transition-colors"
                :aria-label="`Tải ảnh ${acc.account_name}`"
                :title="`Tải ảnh (${studioStore.cfg.format.toUpperCase()})`"
              >
                <i class="fa-solid fa-download text-xs" aria-hidden="true"></i>
              </a>

              <button
                type="button"
                class="btn-text-danger !w-9 !h-9 !min-h-9 !p-0 shrink-0"
                aria-label="Xoá ảnh"
                title="Xoá ảnh"
                @click="handleDelete(acc)"
              >
                <i class="fa-solid fa-trash-can text-xs" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </article>
      </div>

      <!-- Canonical Pagination Footer (small-controls.md: hidden nav when 1 page, compact on < sm) -->
      <div class="studio-card px-4 py-3 flex items-center justify-between gap-4">
        <p class="text-sm tabular-nums text-muted">
          <span class="hidden sm:inline">{{ rangeStart }} tới {{ rangeEnd }} trong </span>{{ filteredAccounts.length }} ảnh
        </p>

        <nav
          v-if="totalPages > 1"
          aria-label="Phân trang ảnh đã ghép"
          class="flex shrink-0 items-center gap-1"
        >
          <button
            type="button"
            aria-label="Trang trước"
            title="Trang trước"
            class="inline-flex w-9 h-9 items-center justify-center rounded-lg text-muted hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            :disabled="currentPage <= 1"
            @click="currentPage--"
          >
            <i class="fa-solid fa-chevron-left text-xs" aria-hidden="true"></i>
          </button>

          <!-- Mobile compact page counter -->
          <span class="sm:hidden px-2 text-sm font-medium tabular-nums text-foreground">
            {{ currentPage }} / {{ totalPages }}
          </span>

          <!-- Desktop 7-slot page buttons -->
          <template v-for="(slot, idx) in pageSlots" :key="`${slot}_${idx}`">
            <span
              v-if="slot === '...'"
              class="hidden sm:inline-flex w-9 h-9 items-center justify-center text-sm text-muted select-none"
            >
              …
            </span>
            <button
              v-else
              type="button"
              :aria-current="currentPage === slot ? 'page' : undefined"
              class="hidden sm:inline-flex h-9 min-w-9 items-center justify-center rounded-lg border px-2 text-sm font-medium tabular-nums transition-colors"
              :class="
                currentPage === slot
                  ? 'border-transparent bg-secondary text-foreground'
                  : 'border-transparent text-foreground/70 hover:bg-foreground/5 hover:text-foreground'
              "
              @click="currentPage = slot"
            >
              {{ slot }}
            </button>
          </template>

          <button
            type="button"
            aria-label="Trang sau"
            title="Trang sau"
            class="inline-flex w-9 h-9 items-center justify-center rounded-lg text-muted hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            :disabled="currentPage >= totalPages"
            @click="currentPage++"
          >
            <i class="fa-solid fa-chevron-right text-xs" aria-hidden="true"></i>
          </button>
        </nav>
      </div>
    </div>

    <!-- Floating Bottom Batch Bar when items selected -->
    <Teleport to="body">
      <Transition name="toast-slide">
        <div v-if="selectedCount > 0" class="lib-floating-batch">
          <span class="font-medium tabular-nums">
            Đã chọn <b>{{ selectedCount }}</b> ảnh
          </span>
          <button
            type="button"
            class="btn-merge-gold !min-h-8 !rounded-lg !px-3 !text-xs"
            :disabled="batchDownloading"
            @click="handleBatchDownloadImages"
          >
            <i
              class="fa-solid text-xs"
              :class="batchDownloading ? 'fa-spinner fa-spin' : 'fa-download'"
              aria-hidden="true"
            ></i>
            <span class="tabular-nums">
              {{
                batchDownloading
                  ? `Đang tải ${batchDownloadProgress.done}/${batchDownloadProgress.total}...`
                  : 'Tải ảnh đã chọn'
              }}
            </span>
          </button>
          <button
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs"
            @click="accountsStore.clearSelection()"
          >
            Bỏ chọn
          </button>
        </div>
      </Transition>
    </Teleport>
  </section>
</template>
