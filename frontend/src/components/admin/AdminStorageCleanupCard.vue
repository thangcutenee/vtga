<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useAuthStore } from '../../stores/auth.js';
import { useUiStore } from '../../stores/ui.js';

const authStore = useAuthStore();
const ui = useUiStore();

const loading = ref(false);
const saving = ref(false);
const cleaning = ref(false);
const breakdown = ref(null);
const lastCleanupAt = ref('');
const lastSummary = ref(null);

const form = reactive({
  poster_retention_enabled: false,
  poster_retention_value: 7,
  poster_retention_unit: 'days',
  skip_admin_posters: true,
  auto_cleanup_enabled: true,
  auto_cleanup_interval_value: 6,
  auto_cleanup_interval_unit: 'hours',
  session_crop_max_age_min: 30,
  thumb_cache_max_age_days: 7,
  trash_skin_retention_days: 7,
  audit_log_retention_days: 90,
  auto_backup_keep_count: 5,
});

const RETENTION_PRESETS = [
  { label: '24 giờ', value: 24, unit: 'hours' },
  { label: '3 ngày', value: 3, unit: 'days' },
  { label: '7 ngày', value: 7, unit: 'days' },
  { label: '30 ngày', value: 30, unit: 'days' },
];

const storageItems = computed(() => {
  const b = breakdown.value;
  if (!b) return [];
  return [
    { key: 'saved_posters', label: 'Ảnh đã ghép', stat: b.saved_posters, tone: 'text-amber-400' },
    { key: 'saved_assets', label: 'Ảnh crop lưu đơn', stat: b.saved_assets, tone: 'text-primary' },
    { key: 'session_crops', label: 'Ảnh tạm quét', stat: b.session_crops, tone: 'text-muted' },
    { key: 'thumb_cache', label: 'Cache thumbnail', stat: b.thumb_cache, tone: 'text-muted' },
    { key: 'trash_skins', label: 'Thùng rác kho', stat: b.trash_skins, tone: 'text-rose-400' },
    { key: 'auto_backups', label: 'Auto-Backup ZIP', stat: b.auto_backups, tone: 'text-emerald-400' },
    { key: 'studio_db', label: 'Database SQLite', stat: b.studio_db, tone: 'text-foreground' },
    { key: 'catalog_skins', label: 'Kho skin (giữ)', stat: b.catalog_skins, tone: 'text-emerald-400' },
  ];
});

function formatMb(mb) {
  const n = Number(mb || 0);
  if (n >= 1024) return `${(n / 1024).toFixed(2)} GB`;
  return `${n.toFixed(2)} MB`;
}

function syncFromServer(s, b) {
  if (s && typeof s === 'object') {
    form.poster_retention_enabled = Boolean(s.poster_retention_enabled);
    form.poster_retention_value = Number(s.poster_retention_value ?? 7);
    form.poster_retention_unit = s.poster_retention_unit === 'hours' ? 'hours' : 'days';
    form.skip_admin_posters = s.skip_admin_posters !== false;
    form.auto_cleanup_enabled = s.auto_cleanup_enabled !== false;
    form.auto_cleanup_interval_value = Number(s.auto_cleanup_interval_value ?? 6);
    form.auto_cleanup_interval_unit = s.auto_cleanup_interval_unit === 'days' ? 'days' : 'hours';
    form.session_crop_max_age_min = Number(s.session_crop_max_age_min ?? 30);
    form.thumb_cache_max_age_days = Number(s.thumb_cache_max_age_days ?? 7);
    form.trash_skin_retention_days = Number(s.trash_skin_retention_days ?? 7);
    form.audit_log_retention_days = Number(s.audit_log_retention_days ?? 90);
    form.auto_backup_keep_count = Number(s.auto_backup_keep_count ?? 5);
    lastCleanupAt.value = s.last_cleanup_at ? new Date(s.last_cleanup_at).toLocaleString('vi-VN') : '';
    lastSummary.value = s.last_cleanup_summary || null;
  }
  if (b && typeof b === 'object') {
    breakdown.value = b;
  }
}

async function fetchStatus() {
  loading.value = true;
  try {
    const res = await apiFetch('/api/admin/storage/status', {
      method: 'GET',
      silentErrorToast: true,
    });
    if (res?.ok) {
      syncFromServer(res.settings, res.breakdown);
    }
  } finally {
    loading.value = false;
  }
}

function applyRetentionPreset(preset) {
  form.poster_retention_enabled = true;
  form.poster_retention_value = preset.value;
  form.poster_retention_unit = preset.unit;
}

async function handleSaveSettings() {
  if (saving.value) return;
  saving.value = true;
  try {
    const res = await apiFetch('/api/admin/storage/settings', {
      method: 'POST',
      json: { ...form },
      silentErrorToast: true,
    });
    if (res?.ok) {
      syncFromServer(res.settings, res.breakdown);
      authStore.setPosterRetention({
        enabled: res.settings.poster_retention_enabled,
        value: res.settings.poster_retention_value,
        unit: res.settings.poster_retention_unit,
        hours: res.settings.poster_retention_hours,
        skip_admin: res.settings.skip_admin_posters,
      });
      ui.showToast('Đã lưu cấu hình tự xóa ảnh & dọn rác server.');
    } else {
      ui.showToast(res?.error || 'Không thể lưu cấu hình lưu trữ.');
    }
  } finally {
    saving.value = false;
  }
}

async function handleCleanupNow() {
  if (cleaning.value) return;
  cleaning.value = true;
  try {
    const res = await apiFetch('/api/admin/storage/cleanup-now', {
      method: 'POST',
      json: {},
      silentErrorToast: true,
    });
    if (res?.ok) {
      syncFromServer(res.settings, res.breakdown);
      const s = res.summary || {};
      ui.showToast(
        `Đã dọn xong: xóa ${s.purged_posters || 0} ảnh quá hạn · ${s.removed_files || 0} file rác · giải phóng ${formatMb(s.freed_mb || 0)}.`
      );
    } else {
      ui.showToast(res?.error || 'Không thể chạy dọn dẹp lúc này.');
    }
  } finally {
    cleaning.value = false;
  }
}

onMounted(() => {
  fetchStatus();
});
</script>

<template>
  <div class="studio-card p-4 sm:p-5 space-y-5">
    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-sm sm:text-base font-semibold text-foreground">
            <i class="fa-solid fa-hard-drive text-primary mr-1.5 text-xs"></i>
            Lưu trữ, Tự xóa ảnh &amp; Dọn rác Server
          </h2>
          <span
            v-if="breakdown"
            class="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-semibold text-foreground tabular-nums"
          >
            Tổng: {{ formatMb(breakdown.total_mb) }} · {{ breakdown.account_count }} ảnh đang lưu
          </span>
        </div>
        <p class="hint-xs mt-0.5">
          Tự động xóa ảnh quá hạn (giữ nguyên toàn bộ lịch sử giao dịch ví &amp; bill) và dọn sạch data thừa để tối ưu ổ cứng server.
        </p>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn-outline-sm !min-h-8 !px-3 !text-xs"
          :disabled="cleaning"
          @click="handleCleanupNow"
        >
          <i class="fa-solid text-xs" :class="cleaning ? 'fa-spinner fa-spin' : 'fa-broom'"></i>
          <span>{{ cleaning ? 'Đang dọn...' : 'Dọn ngay bây giờ' }}</span>
        </button>
        <button
          type="button"
          class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
          :disabled="loading"
          title="Đo lại dung lượng ổ cứng"
          @click="fetchStatus"
        >
          <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': loading }"></i>
        </button>
      </div>
    </div>

    <!-- Real-time Disk Breakdown -->
    <div v-if="storageItems.length" class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
      <div
        v-for="item in storageItems"
        :key="item.key"
        class="rounded-xl border border-border bg-background/60 px-3 py-2.5 space-y-0.5"
      >
        <div class="text-[11px] text-muted truncate">{{ item.label }}</div>
        <div class="text-sm font-semibold tabular-nums" :class="item.tone">
          {{ formatMb(item.stat?.mb || 0) }}
        </div>
        <div class="text-[11px] text-muted tabular-nums">
          {{ item.stat?.files || 0 }} tệp
        </div>
      </div>
    </div>

    <!-- 2 Configuration Sections -->
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <!-- Section A: Auto-delete old posters -->
      <div class="rounded-xl border border-border bg-background/50 p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <div class="text-sm font-semibold text-foreground">Tự động xóa ảnh đã ghép quá hạn</div>
            <p class="text-[11px] text-muted mt-0.5">
              Xóa hẳn đơn &amp; file ảnh cũ trong mục Ảnh đã ghép. Giữ nguyên lịch sử giao dịch, bill &amp; trừ tiền.
            </p>
          </div>
          <label class="inline-flex items-center gap-2 cursor-pointer shrink-0 text-xs font-medium">
            <input v-model="form.poster_retention_enabled" type="checkbox" class="accent-primary" />
            <span>{{ form.poster_retention_enabled ? 'Đang bật' : 'Đang tắt' }}</span>
          </label>
        </div>

        <div class="space-y-2.5" :class="{ 'opacity-50': !form.poster_retention_enabled }">
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="text-muted">Tự xóa sau:</span>
            <input
              v-model.number="form.poster_retention_value"
              type="number"
              min="1"
              :max="form.poster_retention_unit === 'days' ? 365 : 8760"
              class="field-input !w-24 tabular-nums"
              :disabled="!form.poster_retention_enabled"
            />
            <select
              v-model="form.poster_retention_unit"
              class="field-input !w-28"
              :disabled="!form.poster_retention_enabled"
            >
              <option value="hours">Giờ</option>
              <option value="days">Ngày</option>
            </select>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <button
              v-for="p in RETENTION_PRESETS"
              :key="p.label"
              type="button"
              class="q-chip !text-[11px] !py-1 !px-2.5"
              :class="{
                active:
                  form.poster_retention_enabled &&
                  form.poster_retention_value === p.value &&
                  form.poster_retention_unit === p.unit,
              }"
              @click="applyRetentionPreset(p)"
            >
              {{ p.label }}
            </button>
          </div>

          <label class="flex items-center gap-2.5 pt-1 text-xs font-medium text-foreground cursor-pointer select-none">
            <input v-model="form.skip_admin_posters" type="checkbox" class="accent-primary" />
            <span>
              Không tự xóa ảnh của tài khoản Admin
              <span v-if="breakdown" class="text-muted font-normal">
                (hiện có {{ breakdown.admin_account_count }} ảnh Admin)
              </span>
            </span>
          </label>
        </div>
      </div>

      <!-- Section B: Scheduled Junk / Unused Data Cleanup -->
      <div class="rounded-xl border border-border bg-background/50 p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          <div>
            <div class="text-sm font-semibold text-foreground">Tự động dọn data thừa &amp; rác hệ thống</div>
            <p class="text-[11px] text-muted mt-0.5">
              Dọn exports, ảnh tạm quét (tránh đơn đang chờ), file mồ côi, cache thumbnail, thùng rác, log cũ &amp; nén SQLite.
            </p>
          </div>
          <label class="inline-flex items-center gap-2 cursor-pointer shrink-0 text-xs font-medium">
            <input v-model="form.auto_cleanup_enabled" type="checkbox" class="accent-primary" />
            <span>{{ form.auto_cleanup_enabled ? 'Đang bật' : 'Đang tắt' }}</span>
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="text-muted">Chu kỳ tự dọn mỗi:</span>
          <input
            v-model.number="form.auto_cleanup_interval_value"
            type="number"
            min="1"
            :max="form.auto_cleanup_interval_unit === 'days' ? 30 : 720"
            class="field-input !w-24 tabular-nums"
            :disabled="!form.auto_cleanup_enabled"
          />
          <select
            v-model="form.auto_cleanup_interval_unit"
            class="field-input !w-28"
            :disabled="!form.auto_cleanup_enabled"
          >
            <option value="hours">Giờ</option>
            <option value="days">Ngày</option>
          </select>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
          <label class="space-y-1">
            <span class="text-[11px] text-muted">Ảnh tạm quét (phút)</span>
            <input
              v-model.number="form.session_crop_max_age_min"
              type="number"
              min="15"
              max="1440"
              class="field-input w-full tabular-nums"
            />
          </label>
          <label class="space-y-1">
            <span class="text-[11px] text-muted">Cache thumb (ngày)</span>
            <input
              v-model.number="form.thumb_cache_max_age_days"
              type="number"
              min="1"
              max="90"
              class="field-input w-full tabular-nums"
            />
          </label>
          <label class="space-y-1">
            <span class="text-[11px] text-muted">Thùng rác kho (ngày)</span>
            <input
              v-model.number="form.trash_skin_retention_days"
              type="number"
              min="1"
              max="90"
              class="field-input w-full tabular-nums"
            />
          </label>
          <label class="space-y-1">
            <span class="text-[11px] text-muted">Giữ Audit log (ngày, 0=mãi)</span>
            <input
              v-model.number="form.audit_log_retention_days"
              type="number"
              min="0"
              max="3650"
              class="field-input w-full tabular-nums"
            />
          </label>
          <label class="space-y-1">
            <span class="text-[11px] text-muted">Giữ Auto-Backup (bản)</span>
            <input
              v-model.number="form.auto_backup_keep_count"
              type="number"
              min="1"
              max="30"
              class="field-input w-full tabular-nums"
            />
          </label>
        </div>
      </div>
    </div>

    <!-- Footer: Last Cleanup Summary + Save CTA -->
    <div class="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
      <div class="text-xs text-muted">
        <template v-if="lastCleanupAt && lastSummary">
          Lần dọn gần nhất: <strong class="text-foreground">{{ lastCleanupAt }}</strong>
          · Đã xóa <strong class="text-foreground">{{ lastSummary.purged_posters || 0 }}</strong> ảnh quá hạn,
          <strong class="text-foreground">{{ lastSummary.removed_files || 0 }}</strong> tệp rác,
          <strong class="text-foreground">{{ lastSummary.purged_db_rows || 0 }}</strong> dòng DB cũ
          (giải phóng <strong class="text-emerald-400">{{ formatMb(lastSummary.freed_mb || 0) }}</strong>).
        </template>
        <template v-else>
          Chưa chạy dọn dẹp tự động lần nào. Bạn có thể bấm "Dọn ngay bây giờ" để kiểm tra.
        </template>
      </div>

      <button
        type="button"
        class="btn-primary !min-h-9 !px-4 !text-xs"
        :disabled="saving"
        @click="handleSaveSettings"
      >
        <i class="fa-solid text-xs" :class="saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
        <span>{{ saving ? 'Đang lưu...' : 'Lưu cấu hình lưu trữ' }}</span>
      </button>
    </div>
  </div>
</template>
