<script setup>
import { computed, onMounted, ref } from 'vue';
import { apiFetch } from '../api/client.js';
import { useAccountsStore } from '../stores/accounts.js';
import { useAdminStore } from '../stores/admin.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useUiStore } from '../stores/ui.js';

const adminStore = useAdminStore();
const catalogStore = useCatalogStore();
const accountsStore = useAccountsStore();
const ui = useUiStore();

// Restore ZIP State
const restoreFile = ref(null);
const restoreInputRef = ref(null);
const restoreResult = ref(null);

// Cleanup State
const cleanupBusy = ref(false);
const cleanupResult = ref(null);

// Garena Admin Config State
const garenaSaveBusy = ref(false);
const clearLockoutsBusy = ref(false);

const GARENA_NUMERIC_FIELDS = [
  {
    key: 'max_concurrent',
    label: 'Luồng đồng thời tối đa',
    hint: '1 – 50 phiên song song',
    min: 1,
    max: 50,
  },
  {
    key: 'max_queue',
    label: 'Hàng đợi tối đa',
    hint: '0 – 200 lượt chờ',
    min: 0,
    max: 200,
  },
  {
    key: 'user_cooldown_sec',
    label: 'Nghỉ giữa 2 lượt / User (s)',
    hint: 'Giây chờ cùng 1 user',
    min: 0,
    max: 3600,
  },
  {
    key: 'same_account_cooldown_sec',
    label: 'Nghỉ trùng acc Garena (s)',
    hint: 'Chống quét lặp 1 acc',
    min: 0,
    max: 3600,
  },
  {
    key: 'user_hourly_limit',
    label: 'Giới hạn / giờ mỗi User',
    hint: 'Lượt tối đa trong 60p',
    min: 1,
    max: 5000,
  },
  {
    key: 'user_daily_limit',
    label: 'Giới hạn / ngày mỗi User',
    hint: 'Lượt tối đa trong 24h',
    min: 1,
    max: 20000,
  },
  {
    key: 'ip_hourly_limit',
    label: 'Giới hạn / giờ mỗi IP',
    hint: 'Tổng lượt từ 1 IP / 60p',
    min: 1,
    max: 5000,
  },
  {
    key: 'ip_daily_limit',
    label: 'Giới hạn / ngày mỗi IP',
    hint: 'Tổng lượt từ 1 IP / 24h',
    min: 1,
    max: 20000,
  },
  {
    key: 'max_consecutive_auth_fails',
    label: 'Số lần sai MK bị khoá',
    hint: '2 – 50 lần sai liên tiếp',
    min: 2,
    max: 50,
  },
  {
    key: 'auth_fail_lockout_sec',
    label: 'Thời gian khoá tạm (s)',
    hint: '30 – 86400 giây chặn',
    min: 30,
    max: 86400,
  },
];

const proxyLinesCount = computed(() => {
  const raw = String(adminStore.garenaAdmin.settings.proxies || '');
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')).length;
});

function onRestoreFileChange(e) {
  const f = e.target.files?.[0] || null;
  restoreFile.value = f;
  restoreResult.value = null;
}

async function handleRestoreZip() {
  if (!restoreFile.value) {
    ui.showToast('Vui lòng chọn tệp sao lưu (.zip) cần khôi phục.');
    return;
  }

  const file = restoreFile.value;
  const sizeMb = (file.size / (1024 * 1024)).toFixed(2);

  const res = await ui.runConfirmedAction({
    title: 'Khôi phục hệ thống từ bản sao lưu ZIP',
    message: `Thao tác này sẽ ghi đè cơ sở dữ liệu và tài nguyên data/ hiện tại bằng nội dung từ "${file.name}" (${sizeMb} MB). Bạn có chắc chắn muốn tiếp tục?`,
    confirmLabel: 'Khôi phục ngay',
    danger: true,
    onExecute: async (reauthPw) => {
      const arrayBuffer = await file.arrayBuffer();
      return apiFetch('/api/backup/restore', {
        method: 'POST',
        rawBytes: arrayBuffer,
        headers: reauthPw ? { 'X-Reauth-Password': reauthPw } : {},
        silentErrorToast: true,
      });
    },
  });

  if (res && res.ok && !res.cancelled) {
    restoreResult.value = {
      restored_files: res.restored_files ?? 0,
      fileName: file.name,
    };
    restoreFile.value = null;
    if (restoreInputRef.value) restoreInputRef.value.value = '';
    ui.showToast(`Khôi phục thành công (${res.restored_files ?? 0} tệp). Đang nạp lại dữ liệu...`);
    await Promise.all([
      catalogStore.fetchCatalog(),
      accountsStore.fetchAccounts(),
      adminStore.fetchGarenaAdminSettings(),
    ]);
  }
}

async function handleServerCleanup() {
  if (cleanupBusy.value) return;
  cleanupBusy.value = true;
  cleanupResult.value = null;
  try {
    const res = await apiFetch('/api/system/cleanup', {
      method: 'POST',
      json: {},
    });
    if (res.ok) {
      cleanupResult.value = {
        freed_mb: res.freed_mb ?? 0,
        removed_files: res.removed_files ?? 0,
        resized: res.resized ?? 0,
        signatures_rebuilt: res.signatures_rebuilt ?? 0,
      };
      ui.showToast(
        `Đã dọn dẹp ${res.removed_files ?? 0} tệp rác (giải phóng ${res.freed_mb ?? 0} MB) và đồng bộ ${res.signatures_rebuilt ?? 0} chữ ký.`
      );
      await catalogStore.fetchCatalog();
    } else {
      ui.showToast(res.error || 'Không thể chạy dọn dẹp máy chủ.');
    }
  } finally {
    cleanupBusy.value = false;
  }
}

async function handleClearGarenaLockouts() {
  if (clearLockoutsBusy.value) return;
  clearLockoutsBusy.value = true;
  try {
    const res = await adminStore.clearGarenaLockouts();
    if (res.ok) {
      ui.showToast('Đã xoá sạch toàn bộ trạng thái khoá tạm và cooldown Garena.');
    }
  } finally {
    clearLockoutsBusy.value = false;
  }
}

async function handleSaveGarenaSettings() {
  if (garenaSaveBusy.value) return;
  garenaSaveBusy.value = true;
  try {
    const s = adminStore.garenaAdmin.settings;
    const payload = {
      enabled: Boolean(s.enabled),
      admin_bypass_limits: Boolean(s.admin_bypass_limits),
      max_concurrent: Number(s.max_concurrent),
      max_queue: Number(s.max_queue),
      user_cooldown_sec: Number(s.user_cooldown_sec),
      same_account_cooldown_sec: Number(s.same_account_cooldown_sec),
      user_hourly_limit: Number(s.user_hourly_limit),
      user_daily_limit: Number(s.user_daily_limit),
      ip_hourly_limit: Number(s.ip_hourly_limit),
      ip_daily_limit: Number(s.ip_daily_limit),
      max_consecutive_auth_fails: Number(s.max_consecutive_auth_fails),
      auth_fail_lockout_sec: Number(s.auth_fail_lockout_sec),
      proxy_mode: s.proxy_mode,
      proxy_max_retries: Number(s.proxy_max_retries ?? 2),
      proxy_datadome_cooldown_sec: Number(s.proxy_datadome_cooldown_sec ?? 300),
      proxies: String(s.proxies || ''),
    };

    const res = await adminStore.saveGarenaAdminSettings(payload);
    if (res.ok) {
      if (res.settings) {
        const proxiesTxt = Array.isArray(res.settings.proxies)
          ? res.settings.proxies.join('\n')
          : String(res.settings.proxies || '');
        Object.assign(adminStore.garenaAdmin.settings, res.settings, { proxies: proxiesTxt });
      }
      ui.showToast('Đã lưu cấu hình Garena, giới hạn chống spam và Proxy.');
    } else {
      ui.showToast(res.error || 'Không thể lưu cấu hình Garena.');
    }
  } finally {
    garenaSaveBusy.value = false;
  }
}

onMounted(() => {
  adminStore.fetchGarenaAdminSettings();
});
</script>

<template>
  <div class="space-y-5 page-enter">
    <!-- Page Header (Single H1, text-xl font-semibold) -->
    <div>
      <h1 class="text-xl font-semibold text-foreground">Sao lưu, bảo trì Server & cấu hình Garena</h1>
      <p class="hint-xs mt-1">
        Đóng gói sao lưu toàn hệ thống, dọn dẹp ổ cứng, đồng bộ chữ ký nhận diện và quản trị cổng đăng nhập Garena
      </p>
    </div>

    <!-- Safe Operations Grid: Fast Backup + Full Portable + Server Cleanup -->
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <!-- Fast Backup -->
      <section class="studio-card p-5 flex flex-col justify-between gap-4">
        <div class="space-y-2">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-primary-light text-primary flex items-center justify-center text-sm shrink-0">
              <i class="fa-solid fa-database"></i>
            </div>
            <div>
              <h2 class="text-base font-semibold text-foreground">Sao lưu nhanh</h2>
              <span class="text-xs font-medium text-primary">Khuyên dùng hàng ngày · Nhẹ</span>
            </div>
          </div>
          <p class="hint-xs">
            Đóng gói cơ sở dữ liệu <code class="px-1 rounded bg-background">studio.db</code>, quy tắc sắp xếp, danh mục catalog, chữ ký nhận diện và toàn bộ ảnh đã ghép.
          </p>
        </div>

        <a href="/api/backup/download?full=0" class="btn-outline-sm w-full !min-h-[40px]">
          <i class="fa-solid fa-download text-xs"></i>
          <span>Tải bản Sao lưu nhanh (.zip)</span>
        </a>
      </section>

      <!-- Full Portable Backup -->
      <section class="studio-card p-5 flex flex-col justify-between gap-4">
        <div class="space-y-2">
          <div class="flex items-center gap-3">
            <div
              class="w-10 h-10 rounded-xl flex items-center justify-center text-sm shrink-0"
              style="background: var(--success-bg); color: var(--success)"
            >
              <i class="fa-solid fa-box-archive"></i>
            </div>
            <div>
              <h2 class="text-base font-semibold text-foreground">Sao lưu toàn bộ (Full)</h2>
              <span class="text-xs font-medium" style="color: var(--success)">
                Chuyển máy chủ mới · Đủ ảnh gốc
              </span>
            </div>
          </div>
          <p class="hint-xs">
            Bao gồm toàn bộ Database, quy tắc, lịch sử ảnh cùng toàn bộ thư mục ảnh Kho Skin, hiệu ứng hạ, huy hiệu EVO/Top, phụ kiện VIP và mã nguồn server.
          </p>
        </div>

        <a href="/api/backup/download?full=1" class="btn-merge-gold full-w">
          <i class="fa-solid fa-file-zipper text-xs"></i>
          <span>Tải bản Full Portable (.zip)</span>
        </a>
      </section>

      <!-- Server Cleanup & Signature Rebuild -->
      <section class="studio-card p-5 flex flex-col justify-between gap-4">
        <div class="space-y-2">
          <div class="flex items-center gap-3">
            <div
              class="w-10 h-10 rounded-xl flex items-center justify-center text-sm shrink-0"
              style="background: var(--warning-bg); color: var(--warning)"
            >
              <i class="fa-solid fa-broom"></i>
            </div>
            <div>
              <h2 class="text-base font-semibold text-foreground">Dọn rác & đồng bộ chữ ký</h2>
              <span class="text-xs font-medium text-muted">Bảo trì định kỳ ổ cứng</span>
            </div>
          </div>
          <p class="hint-xs">
            Xoá ảnh crop phiên cũ, tệp mồ côi không còn tham chiếu, nén gọn SQLite (<code class="px-1 rounded bg-background">VACUUM</code>) và chuẩn hoá lại chữ ký nhận diện Kho Skin.
          </p>

          <div
            v-if="cleanupResult"
            role="status"
            class="p-3 rounded-xl text-xs space-y-1 tabular-nums"
            style="background: var(--success-bg); color: var(--success)"
          >
            <div class="font-semibold">Hoàn tất bảo trì máy chủ</div>
            <div class="flex flex-wrap gap-x-3 gap-y-0.5">
              <span>Giải phóng: <strong>{{ cleanupResult.freed_mb }} MB</strong></span>
              <span>Đã xoá: <strong>{{ cleanupResult.removed_files }} tệp</strong></span>
              <span>Chữ ký: <strong>{{ cleanupResult.signatures_rebuilt }} skin</strong></span>
            </div>
          </div>
        </div>

        <button
          type="button"
          class="btn-outline-sm w-full !min-h-[40px]"
          :disabled="cleanupBusy"
          @click="handleServerCleanup"
        >
          <i v-if="cleanupBusy" class="fa-solid fa-spinner fa-spin text-xs"></i>
          <span>{{ cleanupBusy ? 'Đang dọn dẹp & đồng bộ...' : 'Chạy dọn dẹp ngay' }}</span>
        </button>
      </section>
    </div>

    <!-- Destructive Restore Zone (Separated clearly from routine backup actions) -->
    <section class="studio-card p-5 space-y-4">
      <div class="flex items-start gap-3">
        <div
          class="w-10 h-10 rounded-xl flex items-center justify-center text-sm shrink-0"
          style="background: var(--danger-bg); color: var(--danger)"
        >
          <i class="fa-solid fa-clock-rotate-left"></i>
        </div>
        <div>
          <h2 class="text-base font-semibold text-foreground">Khôi phục hệ thống từ tệp ZIP</h2>
          <p class="hint-xs mt-0.5">
            Ghi đè dữ liệu hiện tại bằng gói Sao lưu nhanh, gói Full Portable hoặc <code class="px-1 rounded bg-background">auto_backup_*.zip</code>. Yêu cầu xác thực lại mật khẩu Quản trị viên.
          </p>
        </div>
      </div>

      <div class="gg-sub-form flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="flex-1 min-w-0 space-y-1">
          <input
            ref="restoreInputRef"
            type="file"
            accept=".zip,application/zip"
            class="block w-full text-xs text-muted file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-border-strong file:bg-surface file:text-foreground file:font-medium hover:file:bg-button-hover cursor-pointer"
            @change="onRestoreFileChange"
          />
          <div v-if="restoreFile" class="text-xs text-muted truncate tabular-nums">
            Đã chọn: <strong class="text-foreground font-medium">{{ restoreFile.name }}</strong>
            ({{ (restoreFile.size / (1024 * 1024)).toFixed(2) }} MB)
          </div>
        </div>

        <button
          type="button"
          class="btn-text-danger shrink-0 !min-h-[38px] !px-4"
          :disabled="!restoreFile"
          @click="handleRestoreZip"
        >
          <span>Khôi phục từ tệp ZIP</span>
        </button>
      </div>

      <div
        v-if="restoreResult"
        role="status"
        class="p-3 rounded-xl text-xs font-medium flex items-center gap-2 tabular-nums"
        style="background: var(--success-bg); color: var(--success)"
      >
        <i class="fa-solid fa-circle-check"></i>
        <span>
          Đã giải nén và khôi phục {{ restoreResult.restored_files }} tệp dữ liệu từ
          <strong class="font-semibold">{{ restoreResult.fileName }}</strong>.
        </span>
      </div>
    </section>

    <!-- Admin Garena Login, Proxy & Anti-Spam Configuration Card -->
    <section class="studio-card p-5 sm:p-6 space-y-5">
      <div class="row-between flex-wrap gap-3 pb-3.5 border-b border-border">
        <div>
          <h2 class="text-base font-semibold text-foreground">
            Cấu hình cổng Garena, Proxy & chống Spam
          </h2>
          <p class="hint-xs mt-0.5">
            Quản lý hạn mức kiểm tra skin Garena, cơ chế khoá brute-force và danh sách Proxy xoay vòng chống DataDome
          </p>
        </div>

        <!-- Live Stats Pills & Actions -->
        <div class="row-flex-gap">
          <template v-if="adminStore.garenaAdmin.stats">
            <span class="garena-quota-badge tabular-nums">
              Luồng: {{ adminStore.garenaAdmin.stats.active_jobs }}/{{ adminStore.garenaAdmin.stats.max_concurrent }}
              · Đợi: {{ adminStore.garenaAdmin.stats.queued_jobs }}/{{ adminStore.garenaAdmin.stats.max_queue }}
            </span>

            <span
              class="det-chip"
              :style="
                adminStore.garenaAdmin.stats.locked_entities > 0
                  ? 'background: var(--danger-bg); color: var(--danger); border-color: transparent'
                  : ''
              "
            >
              <span>Khoá tạm: {{ adminStore.garenaAdmin.stats.locked_entities }}</span>
            </span>
          </template>

          <span v-if="adminStore.garenaAdmin.proxy_summary" class="det-chip">
            <span>
              Proxy: {{ adminStore.garenaAdmin.proxy_summary.healthy }}/{{ adminStore.garenaAdmin.proxy_summary.total }} khỏe
              <template v-if="adminStore.garenaAdmin.proxy_summary.cooling > 0">
                ({{ adminStore.garenaAdmin.proxy_summary.cooling }} nghỉ)
              </template>
            </span>
          </span>

          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !text-xs"
            :disabled="clearLockoutsBusy"
            @click="handleClearGarenaLockouts"
          >
            <i v-if="clearLockoutsBusy" class="fa-solid fa-spinner fa-spin text-xs"></i>
            <span>Xoá khoá tạm</span>
          </button>

          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !px-2.5 !text-xs"
            aria-label="Làm mới thống kê Garena"
            :disabled="adminStore.garenaAdmin.loading"
            @click="adminStore.fetchGarenaAdminSettings()"
          >
            <i
              class="fa-solid fa-arrows-rotate text-xs"
              :class="{ 'fa-spin': adminStore.garenaAdmin.loading }"
            ></i>
          </button>
        </div>
      </div>

      <!-- Feature Switches (choice-controls.md switch row contract) -->
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div class="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-background border border-border">
          <div
            class="min-w-0 cursor-pointer select-none"
            @click="adminStore.garenaAdmin.settings.enabled = !adminStore.garenaAdmin.settings.enabled"
          >
            <div class="text-sm font-medium text-foreground">
              Mở cổng Đăng nhập Garena lấy Skin cho thành viên
            </div>
            <div class="hint-xs mt-0.5">
              Khi tắt, thành viên thường sẽ thấy thông báo bảo trì (Admin vẫn dùng được).
            </div>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch"
            :aria-checked="Boolean(adminStore.garenaAdmin.settings.enabled)"
            @click="adminStore.garenaAdmin.settings.enabled = !adminStore.garenaAdmin.settings.enabled"
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>

        <div class="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-background border border-border">
          <div
            class="min-w-0 cursor-pointer select-none"
            @click="
              adminStore.garenaAdmin.settings.admin_bypass_limits =
                !adminStore.garenaAdmin.settings.admin_bypass_limits
            "
          >
            <div class="text-sm font-medium text-foreground">
              Admin bỏ qua giới hạn Quota & Cooldown
            </div>
            <div class="hint-xs mt-0.5">
              Cho phép Quản trị viên kiểm tra liên tục không bị áp hạn mức giờ/ngày.
            </div>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch"
            :aria-checked="Boolean(adminStore.garenaAdmin.settings.admin_bypass_limits)"
            @click="
              adminStore.garenaAdmin.settings.admin_bypass_limits =
                !adminStore.garenaAdmin.settings.admin_bypass_limits
            "
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>
      </div>

      <!-- 10 Numeric Anti-Spam & Concurrency Limits (2-col mobile / 5-col desktop) -->
      <div>
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted mb-3">
          Giới hạn luồng & chống Spam / Brute-Force
        </h3>
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div
            v-for="field in GARENA_NUMERIC_FIELDS"
            :key="field.key"
            class="p-3 rounded-xl bg-background border border-border flex flex-col justify-between gap-2"
          >
            <div>
              <label :for="`gar-${field.key}`" class="text-xs font-medium text-foreground block leading-snug">
                {{ field.label }}
              </label>
              <span class="text-[11px] text-muted block mt-0.5">{{ field.hint }}</span>
            </div>
            <input
              :id="`gar-${field.key}`"
              v-model.number="adminStore.garenaAdmin.settings[field.key]"
              type="number"
              :min="field.min"
              :max="field.max"
              class="hub-input-sm font-semibold tabular-nums"
            />
          </div>
        </div>
      </div>

      <!-- Proxy Mode & Rotating Proxies Pool -->
      <div class="gg-sub-form space-y-4">
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label for="gar-proxy-mode" class="lbl-sm">Chế độ kết nối Proxy</label>
            <select
              id="gar-proxy-mode"
              v-model="adminStore.garenaAdmin.settings.proxy_mode"
              class="hub-select"
            >
              <option value="direct_fallback">Direct trước, lỗi/DataDome mới xoay Proxy (Khuyên dùng)</option>
              <option value="proxy_first">Ưu tiên Proxy trước, hết Proxy mới dùng IP gốc</option>
              <option value="proxy_only">Chỉ dùng Proxy (Không lộ IP Server)</option>
              <option value="direct_only">Chỉ kết nối trực tiếp (Tắt Proxy)</option>
            </select>
          </div>

          <div>
            <label for="gar-proxy-retries" class="lbl-sm">Số lần đổi Proxy thử lại tối đa</label>
            <input
              id="gar-proxy-retries"
              v-model.number="adminStore.garenaAdmin.settings.proxy_max_retries"
              type="number"
              min="0"
              max="10"
              class="hub-input tabular-nums"
            />
          </div>

          <div>
            <label for="gar-proxy-dd-cooldown" class="lbl-sm">Thời gian nghỉ Proxy dính 403 (giây)</label>
            <input
              id="gar-proxy-dd-cooldown"
              v-model.number="adminStore.garenaAdmin.settings.proxy_datadome_cooldown_sec"
              type="number"
              min="10"
              max="86400"
              class="hub-input tabular-nums"
            />
          </div>
        </div>

        <div>
          <div class="row-between mb-1.5 flex-wrap gap-2">
            <label for="gar-proxies-textarea" class="lbl-sm !mb-0">
              Danh sách Proxy (mỗi dòng 1 proxy — hỗ trợ <code class="text-xs">http://</code>, <code class="text-xs">https://</code>, <code class="text-xs">socks5://</code>)
            </label>
            <span class="det-chip !py-0.5 !px-2.5 !text-xs">{{ proxyLinesCount }} dòng hợp lệ</span>
          </div>
          <textarea
            id="gar-proxies-textarea"
            v-model="adminStore.garenaAdmin.settings.proxies"
            rows="5"
            placeholder="http://user:pass@103.1.2.3:8080&#10;socks5://user:pass@103.1.2.4:1080&#10;# Dòng bắt đầu bằng dấu # sẽ được bỏ qua"
            class="gg-textarea font-mono text-xs"
          ></textarea>
        </div>
      </div>

      <!-- Save Button -->
      <div class="flex justify-end pt-1">
        <button
          type="button"
          class="btn-merge-gold w-full sm:w-auto"
          :disabled="garenaSaveBusy"
          @click="handleSaveGarenaSettings"
        >
          <i v-if="garenaSaveBusy" class="fa-solid fa-spinner fa-spin"></i>
          <span>{{ garenaSaveBusy ? 'Đang lưu cấu hình...' : 'Lưu cấu hình Garena & Proxy' }}</span>
        </button>
      </div>
    </section>
  </div>
</template>
