<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { apiFetch } from '../api/client.js';
import { useAdminStore } from '../stores/admin.js';
import { useAuthStore } from '../stores/auth.js';
import { useUiStore } from '../stores/ui.js';
import {
  emailInitial,
  evaluatePasswordStrength,
  formatDiscountLabel,
  formatRelativeVi,
  formatVnd,
  parseUserAgentLabel,
} from '../utils/formatters.js';

const adminStore = useAdminStore();
const authStore = useAuthStore();
const ui = useUiStore();

const redeemInput = ref('');
const redeemBusy = ref(false);
const redeemError = ref('');
const redeemSuccess = ref('');

const loadingInfo = ref(false);
const account = reactive({
  id: authStore.user?.id || '',
  email: authStore.user?.email || '',
  role: authStore.user?.role || 'user',
  status: authStore.user?.status || 'active',
  created_at: authStore.user?.created_at || '',
  last_login_at: authStore.user?.last_login_at || '',
  password_changed_at: authStore.user?.password_changed_at || '',
  recovery_email: '',
  poster_count: 0,
  active_sessions: 0,
});

const recoveryEmailInput = ref('');
const recoveryEmailBusy = ref(false);
const recoveryEmailError = ref('');
const recoveryEmailSuccess = ref('');
const needsRecoveryEmail = computed(() => Boolean(account.email && !String(account.email).includes('@')));

const sessions = ref([]);
const walletTxs = ref([]);

// Change Password Form State
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const logoutOthers = ref(true);

const showCurPw = ref(false);
const showNewPw = ref(false);
const showConfirmPw = ref(false);

const fieldErrors = reactive({
  current: '',
  newPw: '',
  confirm: '',
});
const formError = ref('');
const formSuccess = ref('');
const changeBusy = ref(false);

// HTTP 429 Live 1-second Countdown
const lockoutRemainSec = ref(0);
let lockoutTimer = 0;

function startLockoutCountdown(seconds) {
  clearInterval(lockoutTimer);
  lockoutRemainSec.value = Math.max(0, Math.ceil(Number(seconds || 0)));
  if (lockoutRemainSec.value <= 0) return;

  lockoutTimer = window.setInterval(() => {
    if (lockoutRemainSec.value <= 1) {
      lockoutRemainSec.value = 0;
      clearInterval(lockoutTimer);
      lockoutTimer = 0;
    } else {
      lockoutRemainSec.value -= 1;
    }
  }, 1000);
}

const pwStrength = computed(() =>
  evaluatePasswordStrength(newPassword.value, currentPassword.value, account.email)
);

const otherSessionsCount = computed(
  () => sessions.value.filter((s) => !s.is_current).length
);

async function fetchProfileAndSessions() {
  loadingInfo.value = true;
  try {
    const [meRes, sessRes, walletRes] = await Promise.all([
      apiFetch('/api/account/me', { silentErrorToast: true }),
      apiFetch('/api/account/sessions', { silentErrorToast: true }),
      apiFetch('/api/account/wallet-history?limit=15', { silentErrorToast: true }),
    ]);
    if (meRes.ok) {
      const info = meRes.account || meRes;
      Object.assign(account, {
        id: info.id || account.id,
        email: info.email || account.email,
        role: info.role || account.role,
        status: info.status || 'active',
        created_at: info.created_at || '',
        last_login_at: info.last_login_at || '',
        password_changed_at: info.password_changed_at || '',
        recovery_email: info.recovery_email || '',
        poster_count: Number(info.poster_count || 0),
        active_sessions: Number(info.active_sessions || 0),
      });
      if (info.recovery_email) {
        recoveryEmailInput.value = info.recovery_email;
      }
      if (info.quota) {
        authStore.setQuota(info.quota);
      }
    }
    if (sessRes.ok && Array.isArray(sessRes.sessions)) {
      sessions.value = sessRes.sessions;
    }
    if (walletRes.ok && Array.isArray(walletRes.transactions)) {
      walletTxs.value = walletRes.transactions;
    }
  } finally {
    loadingInfo.value = false;
  }
}

async function copyUserId() {
  if (!account.id) return;
  try {
    await navigator.clipboard.writeText(account.id);
    ui.showToast('Đã sao chép ID tài khoản vào clipboard.');
  } catch {
    ui.showToast(`ID của bạn: ${account.id}`);
  }
}

async function handleSaveRecoveryEmail() {
  if (recoveryEmailBusy.value) return;
  recoveryEmailError.value = '';
  recoveryEmailSuccess.value = '';
  const raw = String(recoveryEmailInput.value || '').trim().toLowerCase();
  if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw)) {
    recoveryEmailError.value = 'Vui lòng nhập đúng định dạng email (ví dụ: tenban@gmail.com).';
    return;
  }
  recoveryEmailBusy.value = true;
  try {
    const res = await apiFetch('/api/account/recovery-email', {
      method: 'POST',
      json: { recovery_email: raw },
      silentErrorToast: true,
    });
    if (res?.ok) {
      account.recovery_email = res.recovery_email || raw;
      recoveryEmailInput.value = account.recovery_email;
      recoveryEmailSuccess.value = 'Đã lưu email khôi phục thành công!';
      ui.showToast('Đã lưu email khôi phục.');
    } else {
      recoveryEmailError.value = res?.error || 'Không thể lưu email khôi phục.';
    }
  } finally {
    recoveryEmailBusy.value = false;
  }
}

async function handleProfileRedeemCode() {
  redeemError.value = '';
  redeemSuccess.value = '';
  const code = redeemInput.value.trim();
  if (!code || redeemBusy.value) {
    redeemError.value = 'Vui lòng nhập Giftcode hoặc Mã giảm giá.';
    return;
  }
  redeemBusy.value = true;
  try {
    const res = await authStore.redeemActivationCode(code);
    if (!res.ok) {
      redeemError.value = res.error || 'Mã không hợp lệ.';
      return;
    }
    redeemInput.value = '';
    redeemSuccess.value = res.message || `Đã áp dụng mã ${res.code} thành công!`;
    ui.showToast(redeemSuccess.value);
    await Promise.all([fetchProfileAndSessions(), adminStore.fetchGarenaStatus()]);
  } catch (err) {
    redeemError.value = err?.message || 'Lỗi kết nối máy chủ.';
  } finally {
    redeemBusy.value = false;
  }
}

async function handleLogoutOtherSessions() {
  if (otherSessionsCount.value <= 0) return;
  const res = await ui.runConfirmedAction({
    title: 'Đăng xuất các thiết bị khác',
    message: `Chấm dứt ${otherSessionsCount.value} phiên đăng nhập trên các trình duyệt/thiết bị khác? Phiên hiện tại của bạn vẫn được giữ nguyên.`,
    confirmLabel: 'Đăng xuất thiết bị khác',
    danger: true,
    onExecute: () =>
      apiFetch('/api/account/logout-others', {
        method: 'POST',
        json: {},
      }),
  });

  if (res && res.ok && !res.cancelled) {
    ui.showToast(`Đã đăng xuất ${res.revoked ?? otherSessionsCount.value} thiết bị khác.`);
    await fetchProfileAndSessions();
  }
}

function clearFieldErrors() {
  fieldErrors.current = '';
  fieldErrors.newPw = '';
  fieldErrors.confirm = '';
  formError.value = '';
  formSuccess.value = '';
}

async function handleChangePassword() {
  if (changeBusy.value || lockoutRemainSec.value > 0) return;
  clearFieldErrors();

  let hasErr = false;
  if (!currentPassword.value) {
    fieldErrors.current = 'Vui lòng nhập mật khẩu hiện tại.';
    hasErr = true;
  }
  if (!newPassword.value) {
    fieldErrors.newPw = 'Vui lòng nhập mật khẩu mới.';
    hasErr = true;
  } else if (!pwStrength.value.checks.hasLen) {
    fieldErrors.newPw = 'Mật khẩu mới phải có ít nhất 8 ký tự.';
    hasErr = true;
  } else if (!pwStrength.value.checks.hasAlphaNum) {
    fieldErrors.newPw = 'Mật khẩu mới phải bao gồm cả chữ cái và chữ số.';
    hasErr = true;
  } else if (!pwStrength.value.checks.diffCur) {
    fieldErrors.newPw = 'Mật khẩu mới phải khác mật khẩu hiện tại.';
    hasErr = true;
  } else if (!pwStrength.value.checks.diffEmail) {
    fieldErrors.newPw = 'Mật khẩu mới không được trùng với email đăng nhập.';
    hasErr = true;
  }

  if (!confirmPassword.value) {
    fieldErrors.confirm = 'Vui lòng xác nhận lại mật khẩu mới.';
    hasErr = true;
  } else if (confirmPassword.value !== newPassword.value) {
    fieldErrors.confirm = 'Mật khẩu xác nhận không khớp.';
    hasErr = true;
  }

  if (hasErr) return;

  changeBusy.value = true;
  try {
    const res = await apiFetch('/api/account/change-password', {
      method: 'POST',
      json: {
        current_password: currentPassword.value,
        new_password: newPassword.value,
        logout_others: logoutOthers.value,
      },
      silentErrorToast: true,
    });

    if (res.status === 429 || Number(res.retry_after_sec) > 0) {
      const waitSec = Number(res.retry_after_sec || 60);
      startLockoutCountdown(waitSec);
      formError.value =
        res.error || `Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${waitSec} giây.`;
      return;
    }

    if (!res.ok) {
      const errTxt = res.error || 'Không thể đổi mật khẩu.';
      if (/hiện tại/i.test(errTxt)) {
        fieldErrors.current = errTxt;
      } else {
        formError.value = errTxt;
      }
      return;
    }

    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    if (res.password_changed_at) {
      account.password_changed_at = res.password_changed_at;
    }
    formSuccess.value = 'Đã cập nhật mật khẩu mới thành công.';
    ui.showToast('Đổi mật khẩu thành công.');
    await Promise.all([fetchProfileAndSessions(), authStore.checkSession()]);
  } catch (err) {
    formError.value = err?.message || 'Lỗi kết nối máy chủ.';
  } finally {
    changeBusy.value = false;
  }
}

onMounted(() => {
  fetchProfileAndSessions();
});

onBeforeUnmount(() => {
  clearInterval(lockoutTimer);
});
</script>

<template>
  <div class="space-y-5 page-enter">
    <!-- Page Header (Single H1, text-xl font-semibold) -->
    <div class="row-between flex-wrap gap-3">
      <div>
        <h1 class="text-xl font-semibold text-foreground">Tài khoản của tôi</h1>
        <p class="hint-xs mt-1">
          Thông tin hồ sơ cá nhân, quản lý phiên đăng nhập trên các thiết bị và bảo mật mật khẩu
        </p>
      </div>

      <button
        type="button"
        class="btn-outline-sm"
        :disabled="loadingInfo"
        @click="fetchProfileAndSessions"
      >
        <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': loadingInfo }"></i>
        <span>Làm mới</span>
      </button>
    </div>

    <!-- Main 12-Col Grid -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <!-- Left Column (lg:col-span-5): Profile Card + Active Sessions Card -->
      <div class="lg:col-span-5 space-y-5">
        <!-- Profile Summary Card -->
        <section class="studio-card p-5 space-y-4">
          <div class="flex items-center gap-3.5">
            <div class="w-13 h-13 rounded-2xl bg-primary-light text-primary font-semibold text-xl flex items-center justify-center shrink-0">
              {{ emailInitial(account.email) }}
            </div>
            <div class="min-w-0 flex-1">
              <h2 class="text-base font-semibold text-foreground break-all">
                {{ account.email || 'Người dùng' }}
              </h2>
              <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                <span class="admin-role-badge" :class="{ 'role-admin': account.role === 'admin' }">
                  {{ account.role === 'admin' ? 'Quản trị viên' : 'Thành viên' }}
                </span>
                <span
                  class="status-pill"
                  :class="account.status === 'locked' ? 'status-locked' : 'status-active'"
                >
                  {{ account.status === 'locked' ? 'Đã khoá' : 'Đang hoạt động' }}
                </span>
              </div>
            </div>
          </div>

          <!-- Account Metadata List -->
          <div class="divide-y divide-border text-xs border-t border-border pt-1">
            <!-- User ID + Copy (40px touch expansion via before:-inset-2 per N9) -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Mã định danh (ID)</span>
              <div class="flex items-center gap-2">
                <code class="px-2 py-0.5 rounded-md bg-background border border-border font-mono text-foreground">
                  {{ account.id || '—' }}
                </code>
                <button
                  type="button"
                  class="relative before:absolute before:-inset-2 w-7 h-7 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground transition"
                  aria-label="Sao chép ID tài khoản"
                  title="Sao chép ID"
                  @click="copyUserId"
                >
                  <i class="fa-regular fa-copy text-[11px]"></i>
                </button>
              </div>
            </div>

            <!-- Created Date -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Ngày tạo tài khoản</span>
              <span class="font-medium text-foreground tabular-nums">
                {{ account.created_at || '—' }}
              </span>
            </div>

            <!-- Last Login -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Đăng nhập gần nhất</span>
              <span class="font-medium text-foreground" :title="account.last_login_at">
                {{ formatRelativeVi(account.last_login_at) }}
              </span>
            </div>

            <!-- Last Password Change -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Đổi mật khẩu gần nhất</span>
              <span class="font-medium text-foreground" :title="account.password_changed_at">
                {{
                  account.password_changed_at
                    ? formatRelativeVi(account.password_changed_at)
                    : 'Chưa thay đổi'
                }}
              </span>
            </div>

            <!-- Saved Posters Link -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Lịch sử ảnh đã ghép</span>
              <RouterLink
                to="/anh-da-ghep"
                class="relative before:absolute before:-inset-y-2 before:-inset-x-2 font-medium text-primary hover:underline inline-flex items-center gap-1 tabular-nums"
              >
                <span>{{ account.poster_count }} ảnh</span>
                <i class="fa-solid fa-arrow-right text-[10px]"></i>
              </RouterLink>
            </div>

            <!-- Active Sessions Count -->
            <div class="py-2.5 row-between">
              <span class="text-muted">Phiên đang đăng nhập</span>
              <span class="det-chip !py-0.5 !px-2.5 !text-xs">
                {{ account.active_sessions }} thiết bị
              </span>
            </div>
          </div>

          <!-- Email khôi phục (cho user đăng ký bằng tên đăng nhập) -->
          <div
            v-if="needsRecoveryEmail || account.recovery_email"
            class="pt-3 border-t border-border space-y-2"
          >
            <div class="row-between gap-2">
              <span class="text-xs font-semibold text-foreground">
                Email khôi phục mật khẩu
              </span>
              <span
                v-if="account.recovery_email"
                class="text-[11px] font-medium text-emerald-500"
              >
                Đã liên kết
              </span>
              <span
                v-else
                class="text-[11px] font-medium text-amber-500"
              >
                Chưa thêm
              </span>
            </div>
            <p class="hint-xs">
              Thêm email để tự nhận mã đặt lại mật khẩu khi quên (không cần xác minh, tên đăng nhập vẫn giữ nguyên).
            </p>
            <form class="flex items-center gap-2" @submit.prevent="handleSaveRecoveryEmail">
              <input
                v-model.trim="recoveryEmailInput"
                type="email"
                placeholder="Nhập Gmail của bạn (vd: tenban@gmail.com)"
                class="input-base !min-h-9 !text-xs flex-1"
                :disabled="recoveryEmailBusy"
              />
              <button
                type="submit"
                class="btn-primary !min-h-9 !px-3.5 !text-xs shrink-0"
                :disabled="recoveryEmailBusy"
              >
                <i
                  class="fa-solid text-xs"
                  :class="recoveryEmailBusy ? 'fa-spinner fa-spin' : 'fa-envelope-circle-check'"
                ></i>
                <span>{{ account.recovery_email ? 'Cập nhật' : 'Lưu email' }}</span>
              </button>
            </form>
            <p v-if="recoveryEmailError" class="text-[11px] text-[var(--danger)]">
              {{ recoveryEmailError }}
            </p>
            <p v-else-if="recoveryEmailSuccess" class="text-[11px] text-emerald-500">
              {{ recoveryEmailSuccess }}
            </p>
          </div>
        </section>

        <!-- VND Wallet, Daily Limits & Giftcode / Voucher Card -->
        <section class="studio-card p-5 space-y-4">
          <div class="row-between flex-wrap gap-2">
            <div>
              <h2 class="text-base font-semibold text-foreground">Ví VNĐ, Hạn mức &amp; Mã ưu đãi</h2>
              <p class="hint-xs">
                {{
                  authStore.quota?.limit_enabled
                    ? 'Chế độ giới hạn hạn mức đang bật trên hệ thống'
                    : 'Hệ thống đang mở ghép tự do (vẫn có thể tích luỹ số dư & lượt ghép trước)'
                }}
              </p>
            </div>

            <span v-if="account.role === 'admin'" class="status-pill status-active">
              Quản trị · ∞
            </span>
            <span v-else class="det-chip font-bold text-primary tabular-nums">
              <i class="fa-solid fa-wallet text-xs mr-1"></i>
              {{ formatVnd(authStore.quota?.balance_vnd || 0) }}
            </span>
          </div>

          <div v-if="authStore.quota" class="divide-y divide-border text-xs border-t border-border pt-1">
            <div v-if="account.role !== 'admin'" class="py-2 row-between">
              <span class="text-muted">Số dư ví VNĐ</span>
              <span class="font-bold text-primary tabular-nums">
                {{ formatVnd(authStore.quota.balance_vnd || 0) }}
              </span>
            </div>

            <div class="py-2 row-between">
              <span class="text-muted">Lượt ghép (0đ)</span>
              <span class="font-semibold text-foreground tabular-nums">
                {{ authStore.quota.poster_credits || 0 }} lượt
              </span>
            </div>

            <div v-if="adminStore.garenaStatus.enabled" class="py-2 row-between">
              <span class="text-muted">Lượt login tk/mk Garena / ngày</span>
              <span class="font-semibold text-foreground tabular-nums">
                {{
                  account.role === 'admin' || authStore.quota.garena_quota_daily === -1
                    ? 'Không giới hạn'
                    : authStore.quota.garena_quota_daily > 0
                      ? `${authStore.quota.garena_used_today} / ${authStore.quota.garena_quota_daily} lượt`
                      : '0 lượt'
                }}
              </span>
            </div>

            <div class="py-2 row-between gap-2">
              <span class="text-muted">Giá ghép hiện tại</span>
              <span class="font-semibold text-foreground tabular-nums text-right">
                <template v-if="account.role === 'admin'">
                  <span>Miễn phí (Admin)</span>
                  <span v-if="(authStore.quota.render_price_vnd || 0) > 0" class="text-muted font-normal ml-1">
                    · Giá khách: {{ formatVnd(authStore.quota.render_price_vnd) }}/tấm
                  </span>
                </template>
                <template v-else-if="(authStore.quota.render_price_vnd || 0) > 0">
                  <span
                    v-if="authStore.quota.effective_render_price_vnd < authStore.quota.render_price_vnd"
                    class="line-through text-muted mr-1.5"
                  >
                    {{ formatVnd(authStore.quota.render_price_vnd) }}
                  </span>
                  <span class="text-primary">
                    {{ formatVnd(authStore.quota.effective_render_price_vnd) }}/tấm
                  </span>
                  <span
                    v-if="!authStore.quota.limit_enabled"
                    class="ml-1.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium"
                    style="background: var(--success-bg); color: var(--success)"
                  >
                    Đang miễn phí
                  </span>
                </template>
                <template v-else>
                  <span>0đ / tấm</span>
                  <span class="text-muted font-normal ml-1">(Miễn phí)</span>
                </template>
              </span>
            </div>

            <div
              v-if="account.role !== 'admin' && authStore.quota.active_discount"
              class="py-2 row-between gap-2"
            >
              <span class="text-muted">Voucher giảm giá đang áp</span>
              <span class="font-semibold text-emerald-500 text-right tabular-nums">
                {{ formatDiscountLabel(authStore.quota.active_discount) }}
              </span>
            </div>

            <div
              v-if="account.role !== 'admin' && authStore.quota.plan_expires_at"
              class="py-2 row-between"
            >
              <span class="text-muted">Hạn mức Giftcode đến</span>
              <span class="font-medium text-foreground tabular-nums">
                {{ authStore.quota.plan_expires_at.slice(0, 16) }}
              </span>
            </div>
          </div>

          <div
            v-if="account.role !== 'admin'"
            class="p-2.5 rounded-xl bg-background border border-border text-xs text-muted flex items-start gap-2"
          >
            <i class="fa-solid fa-circle-info text-primary mt-0.5 shrink-0" aria-hidden="true"></i>
            <span>
              Tính năng nạp tiền tự động vào ví VNĐ sẽ sớm được mở. Hiện tại bạn có thể nhập Giftcode bên dưới hoặc liên hệ Admin để nạp số dư.
            </span>
          </div>

          <form
            v-if="account.role !== 'admin'"
            class="space-y-2.5 pt-2 border-t border-border"
            @submit.prevent="handleProfileRedeemCode"
          >
            <label for="profile-redeem-code" class="lbl-xs">Nhập Giftcode / Mã giảm giá</label>
            <div class="flex flex-col sm:flex-row gap-2">
              <input
                id="profile-redeem-code"
                v-model="redeemInput"
                type="text"
                maxlength="32"
                placeholder="VD: AOV-XXXX hoặc SALE-XXXX"
                class="hub-input-sm font-mono uppercase w-full sm:flex-1"
                :disabled="redeemBusy"
              />
              <button
                type="submit"
                class="btn-merge-gold !min-h-9 !px-4 !text-xs shrink-0 justify-center"
                :disabled="redeemBusy || !redeemInput.trim()"
              >
                <i class="fa-solid" :class="redeemBusy ? 'fa-spinner fa-spin' : 'fa-ticket'"></i>
                <span>{{ redeemBusy ? 'Đang áp dụng...' : 'Áp dụng mã' }}</span>
              </button>
            </div>

            <div
              v-if="redeemError"
              role="alert"
              class="p-2.5 rounded-xl text-xs font-medium"
              style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
            >
              {{ redeemError }}
            </div>
            <div
              v-if="redeemSuccess"
              role="status"
              class="p-2.5 rounded-xl text-xs font-medium"
              style="background: var(--success-bg); color: var(--success)"
            >
              {{ redeemSuccess }}
            </div>
          </form>

          <!-- Recent Wallet Transactions -->
          <div
            v-if="account.role !== 'admin' && walletTxs.length > 0"
            class="pt-2 border-t border-border space-y-2"
          >
            <div class="text-xs font-semibold text-foreground">Lịch sử biến động ví VNĐ</div>
            <div class="max-h-48 overflow-y-auto divide-y divide-border rounded-xl border border-border bg-background text-xs">
              <div
                v-for="tx in walletTxs"
                :key="tx.id"
                class="px-3 py-2 flex items-center justify-between gap-2"
              >
                <div class="min-w-0">
                  <div class="text-foreground truncate">{{ tx.note || tx.type }}</div>
                  <div class="text-[11px] text-muted tabular-nums">{{ tx.created_at }}</div>
                </div>
                <div class="text-right shrink-0 tabular-nums">
                  <div
                    class="font-semibold"
                    :style="tx.amount_vnd >= 0 ? 'color: var(--success)' : 'color: var(--danger)'"
                  >
                    {{ tx.amount_vnd >= 0 ? '+' : '' }}{{ formatVnd(tx.amount_vnd) }}
                  </div>
                  <div class="text-[11px] text-muted">Còn {{ formatVnd(tx.balance_after) }}</div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Active Sessions Card -->
        <section class="studio-card p-5 space-y-3.5">
          <div class="row-between flex-wrap gap-2">
            <div>
              <h2 class="text-base font-semibold text-foreground">Thiết bị đang đăng nhập</h2>
              <p class="hint-xs">Các phiên hoạt động trong 7 ngày gần đây</p>
            </div>

            <button
              v-if="otherSessionsCount > 0"
              type="button"
              class="btn-text-danger"
              @click="handleLogoutOtherSessions"
            >
              <span>Đăng xuất thiết bị khác ({{ otherSessionsCount }})</span>
            </button>
          </div>

          <div v-if="sessions.length === 0" class="text-center py-6 text-xs text-muted">
            {{ loadingInfo ? 'Đang tải danh sách phiên...' : 'Không có dữ liệu phiên hoạt động.' }}
          </div>

          <div v-else class="space-y-2.5">
            <div
              v-for="s in sessions"
              :key="s.sid"
              class="session-row"
              :class="{ 'is-current': s.is_current }"
            >
              <div class="flex items-start gap-3 min-w-0">
                <div
                  class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-sm"
                  :class="
                    s.is_current
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-surface border border-border-strong text-muted'
                  "
                >
                  <i
                    class="fa-solid"
                    :class="
                      parseUserAgentLabel(s.user_agent).isMobile
                        ? 'fa-mobile-screen-button'
                        : 'fa-laptop'
                    "
                  ></i>
                </div>

                <div class="min-w-0 space-y-0.5">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-xs font-semibold text-foreground">
                      {{ parseUserAgentLabel(s.user_agent).label }}
                    </span>
                    <span
                      v-if="s.is_current"
                      class="px-2 py-0.5 rounded-full bg-primary text-primary-foreground text-[10px] font-semibold"
                    >
                      Thiết bị này
                    </span>
                  </div>
                  <div class="text-xs text-muted">
                    IP: <span class="font-mono">{{ s.ip || '—' }}</span> · Hoạt động:
                    {{ formatRelativeVi(s.last_seen_at) }}
                  </div>
                  <div class="text-xs text-muted tabular-nums">
                    Đăng nhập lúc: {{ (s.created_at || '').slice(0, 16) }}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- Right Column (lg:col-span-7): Change Password Card -->
      <div class="lg:col-span-7">
        <section class="studio-card p-5 sm:p-6 space-y-4">
          <div>
            <h2 class="text-base font-semibold text-foreground">Đổi mật khẩu bảo mật</h2>
            <p class="hint-xs mt-0.5">
              Sử dụng mật khẩu kết hợp chữ cái, chữ số và ký tự đặc biệt để bảo vệ tài khoản
            </p>
          </div>

          <!-- HTTP 429 Countdown Banner -->
          <div
            v-if="lockoutRemainSec > 0"
            role="alert"
            class="p-3.5 rounded-xl text-xs font-medium flex items-center justify-between gap-3"
            style="background: var(--warning-bg); color: var(--warning)"
          >
            <div class="flex items-center gap-2">
              <i class="fa-solid fa-hourglass-half"></i>
              <span>Tạm khoá đổi mật khẩu do nhập sai nhiều lần.</span>
            </div>
            <span class="px-2.5 py-1 rounded-lg bg-surface font-mono font-semibold tabular-nums shrink-0">
              {{ lockoutRemainSec }}s
            </span>
          </div>

          <!-- General Error / Success Banner -->
          <div
            v-if="formError"
            role="alert"
            class="p-3 rounded-xl text-xs font-medium flex items-start gap-2"
            style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
          >
            <i class="fa-solid fa-circle-exclamation mt-0.5 shrink-0"></i>
            <span>{{ formError }}</span>
          </div>

          <div
            v-if="formSuccess"
            role="status"
            class="p-3 rounded-xl text-xs font-medium flex items-start gap-2"
            style="background: var(--success-bg); color: var(--success)"
          >
            <i class="fa-solid fa-circle-check mt-0.5 shrink-0"></i>
            <span>{{ formSuccess }}</span>
          </div>

          <form class="space-y-4" @submit.prevent="handleChangePassword">
            <!-- 1. Current Password -->
            <div>
              <label for="prof-cur-pw" class="lbl-sm">Mật khẩu hiện tại</label>
              <div class="relative">
                <input
                  id="prof-cur-pw"
                  v-model="currentPassword"
                  :type="showCurPw ? 'text' : 'password'"
                  autocomplete="current-password"
                  placeholder="Nhập mật khẩu đang sử dụng"
                  class="hub-input !pr-10"
                  :disabled="changeBusy || lockoutRemainSec > 0"
                  @input="fieldErrors.current = ''"
                />
                <button
                  type="button"
                  class="pw-eye-btn"
                  tabindex="-1"
                  :aria-label="showCurPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
                  @click="showCurPw = !showCurPw"
                >
                  <i class="fa-solid" :class="showCurPw ? 'fa-eye-slash' : 'fa-eye'"></i>
                </button>
              </div>
              <p v-if="fieldErrors.current" class="field-err">{{ fieldErrors.current }}</p>
            </div>

            <!-- 2. New Password + 4-Segment Strength Bar + 4-Criteria Checklist -->
            <div>
              <label for="prof-new-pw" class="lbl-sm">Mật khẩu mới</label>
              <div class="relative">
                <input
                  id="prof-new-pw"
                  v-model="newPassword"
                  :type="showNewPw ? 'text' : 'password'"
                  autocomplete="new-password"
                  placeholder="Nhập mật khẩu mới (tối thiểu 8 ký tự)"
                  class="hub-input !pr-10"
                  :disabled="changeBusy || lockoutRemainSec > 0"
                  @input="fieldErrors.newPw = ''"
                />
                <button
                  type="button"
                  class="pw-eye-btn"
                  tabindex="-1"
                  :aria-label="showNewPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
                  @click="showNewPw = !showNewPw"
                >
                  <i class="fa-solid" :class="showNewPw ? 'fa-eye-slash' : 'fa-eye'"></i>
                </button>
              </div>
              <p v-if="fieldErrors.newPw" class="field-err">{{ fieldErrors.newPw }}</p>

              <!-- 4-Segment Strength Bar -->
              <div class="mt-3 p-3.5 rounded-xl bg-background border border-border space-y-2.5">
                <div class="row-between text-xs">
                  <span class="text-muted">Độ mạnh mật khẩu</span>
                  <span class="font-semibold text-foreground">{{ pwStrength.label }}</span>
                </div>

                <div class="grid grid-cols-4 gap-1.5">
                  <div
                    v-for="seg in 4"
                    :key="seg"
                    class="pw-strength-seg"
                    :class="pwStrength.score >= seg ? `lvl-${pwStrength.score}` : ''"
                  ></div>
                </div>

                <!-- 4-Criteria Live Checklist -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 text-xs">
                  <div class="pw-check-item" :class="{ ok: pwStrength.checks.hasLen }">
                    <i
                      class="fa-solid text-[11px]"
                      :class="pwStrength.checks.hasLen ? 'fa-circle-check' : 'fa-circle'"
                    ></i>
                    <span>Tối thiểu 8 ký tự</span>
                  </div>

                  <div class="pw-check-item" :class="{ ok: pwStrength.checks.hasAlphaNum }">
                    <i
                      class="fa-solid text-[11px]"
                      :class="pwStrength.checks.hasAlphaNum ? 'fa-circle-check' : 'fa-circle'"
                    ></i>
                    <span>Có cả chữ cái và chữ số</span>
                  </div>

                  <div class="pw-check-item" :class="{ ok: pwStrength.checks.diffCur }">
                    <i
                      class="fa-solid text-[11px]"
                      :class="pwStrength.checks.diffCur ? 'fa-circle-check' : 'fa-circle'"
                    ></i>
                    <span>Khác mật khẩu hiện tại</span>
                  </div>

                  <div class="pw-check-item" :class="{ ok: pwStrength.checks.diffEmail }">
                    <i
                      class="fa-solid text-[11px]"
                      :class="pwStrength.checks.diffEmail ? 'fa-circle-check' : 'fa-circle'"
                    ></i>
                    <span>Không trùng email tài khoản</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- 3. Confirm New Password -->
            <div>
              <label for="prof-confirm-pw" class="lbl-sm">Xác nhận mật khẩu mới</label>
              <div class="relative">
                <input
                  id="prof-confirm-pw"
                  v-model="confirmPassword"
                  :type="showConfirmPw ? 'text' : 'password'"
                  autocomplete="new-password"
                  placeholder="Nhập lại chính xác mật khẩu mới"
                  class="hub-input !pr-10"
                  :disabled="changeBusy || lockoutRemainSec > 0"
                  @input="fieldErrors.confirm = ''"
                />
                <button
                  type="button"
                  class="pw-eye-btn"
                  tabindex="-1"
                  :aria-label="showConfirmPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
                  @click="showConfirmPw = !showConfirmPw"
                >
                  <i class="fa-solid" :class="showConfirmPw ? 'fa-eye-slash' : 'fa-eye'"></i>
                </button>
              </div>
              <p v-if="fieldErrors.confirm" class="field-err">{{ fieldErrors.confirm }}</p>
            </div>

            <!-- Logout Other Devices Switch Row -->
            <div class="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-background border border-border">
              <div
                class="min-w-0 cursor-pointer select-none"
                @click="!(changeBusy || lockoutRemainSec > 0) && (logoutOthers = !logoutOthers)"
              >
                <div class="text-xs font-medium text-foreground">
                  Đăng xuất khỏi tất cả các thiết bị khác sau khi đổi mật khẩu
                </div>
                <div class="hint-xs">Giữ an toàn khi nghi ngờ lộ mật khẩu cũ</div>
              </div>

              <button
                type="button"
                role="switch"
                class="ui-switch"
                :aria-checked="logoutOthers"
                :disabled="changeBusy || lockoutRemainSec > 0"
                @click="logoutOthers = !logoutOthers"
              >
                <span class="ui-switch-thumb"></span>
              </button>
            </div>

            <!-- Submit Button -->
            <div class="pt-1 flex justify-end">
              <button
                type="submit"
                class="btn-merge-gold w-full sm:w-auto"
                :disabled="changeBusy || lockoutRemainSec > 0"
              >
                <i v-if="changeBusy" class="fa-solid fa-spinner fa-spin"></i>
                <span>
                  {{
                    changeBusy
                      ? 'Đang lưu mật khẩu...'
                      : lockoutRemainSec > 0
                        ? `Thử lại sau ${lockoutRemainSec}s`
                        : 'Cập nhật mật khẩu mới'
                  }}
                </span>
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  </div>
</template>
