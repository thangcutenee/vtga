<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useTheme } from '../composables/useTheme.js';
import { useAuthStore } from '../stores/auth.js';
import { useUiStore } from '../stores/ui.js';

const THEME_OPTIONS = [
  { key: 'system', label: 'Hệ thống', icon: 'fa-solid fa-circle-half-stroke' },
  { key: 'light', label: 'Sáng', icon: 'fa-solid fa-sun' },
  { key: 'dark', label: 'Tối', icon: 'fa-solid fa-moon' },
];

const GOOGLE_AUTH_ERRORS = {
  admin_google_blocked: 'Tài khoản Quản trị viên (Admin) không được phép đăng nhập bằng Google. Vui lòng đăng nhập bằng mật khẩu.',
  account_locked: 'Tài khoản của bạn đã bị khoá. Vui lòng liên hệ Admin.',
  register_disabled: 'Admin đã tạm khoá chức năng đăng ký tài khoản mới.',
  max_users_reached: 'Hệ thống đã đạt giới hạn số lượng tài khoản tối đa.',
  google_cancelled: 'Bạn đã huỷ đăng nhập bằng Google.',
  google_state_invalid: 'Phiên xác thực Google đã hết hạn hoặc không hợp lệ. Vui lòng bấm thử lại.',
  google_unverified_email: 'Tài khoản Google của bạn chưa xác minh địa chỉ email.',
  google_already_linked: 'Email này đã được liên kết với một tài khoản Google khác.',
  first_admin_required: 'Hệ thống chưa có tài khoản Admin đầu tiên. Vui lòng tạo tài khoản Admin bằng mật khẩu trước.',
  rate_limited: 'Quá nhiều lần đăng nhập từ địa chỉ này. Vui lòng thử lại sau ít phút.',
  google_not_configured: 'Đăng nhập bằng Google hiện chưa được kích hoạt trên máy chủ.',
};

const emit = defineEmits(['authenticated']);

const authStore = useAuthStore();
const ui = useUiStore();
const { mode: themeMode, setTheme } = useTheme();

const mode = ref(!authStore.hasUsers ? 'register' : 'login');
const email = ref('');
const password = ref('');
const confirmPassword = ref('');
const activationCode = ref('');
const resetCode = ref('');

const showPassword = ref(false);
const showConfirmPassword = ref(false);

const busy = ref(false);
const codeBusy = ref(false);
const errorMsg = ref('');
const infoMsg = ref('');

onMounted(() => {
  const url = new URL(window.location.href);
  const code = new URLSearchParams(url.search).get('auth_error');
  if (code) {
    errorMsg.value = GOOGLE_AUTH_ERRORS[code] || 'Đăng nhập bằng Google thất bại. Vui lòng thử lại.';
    url.searchParams.delete('auth_error');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  }
});

watch(
  () => [authStore.hasUsers, authStore.allowRegister],
  ([hasUsers, allowReg]) => {
    if (!hasUsers) {
      mode.value = 'register';
    } else if (!allowReg && mode.value === 'register') {
      mode.value = 'login';
    }
  },
  { immediate: true }
);

function switchMode(nextMode) {
  mode.value = nextMode;
  errorMsg.value = '';
  infoMsg.value = '';
  password.value = '';
  confirmPassword.value = '';
  if (nextMode !== 'reset') {
    resetCode.value = '';
  }
}

const showTopTabs = computed(
  () => Boolean(authStore.hasUsers && authStore.allowRegister && mode.value !== 'reset')
);

const showGoogleLoginBtn = computed(
  () =>
    authStore.googleLoginEnabled &&
    authStore.hasUsers &&
    (mode.value === 'login' || mode.value === 'register')
);

function handleGoogleLogin() {
  busy.value = true;
  window.location.assign('/api/auth/google/start');
}

const cardTitle = computed(() => {
  if (mode.value === 'register') {
    return !authStore.hasUsers ? 'Khởi tạo Quản trị viên' : 'Tạo tài khoản mới';
  }
  if (mode.value === 'reset') return 'Khôi phục mật khẩu';
  return 'Đăng nhập Studio';
});

const cardSubtitle = computed(() => {
  if (mode.value === 'register') {
    return !authStore.hasUsers
      ? 'Tạo tài khoản đầu tiên để quản trị AoV Ảnh Studio'
      : 'Đăng ký tài khoản cá nhân để ghép ảnh và lưu trữ kho ảnh';
  }
  if (mode.value === 'reset') {
    return 'Nhập email tài khoản để lấy mã khôi phục 6 chữ số';
  }
  return 'Đăng nhập để tiếp tục ghép ảnh và đồng bộ lịch sử tài khoản';
});

async function handleRequestResetCode() {
  errorMsg.value = '';
  infoMsg.value = '';
  const cleanEmail = email.value.trim();
  if (cleanEmail.length < 3) {
    errorMsg.value = 'Vui lòng nhập email hoặc tên tài khoản cần khôi phục.';
    return;
  }

  codeBusy.value = true;
  try {
    const res = await authStore.requestPasswordReset(cleanEmail);
    if (res.ok) {
      infoMsg.value =
        res.message || 'Nếu email tồn tại, mã khôi phục đã được tạo (hiệu lực 15 phút).';
      ui.showToast('Đã gửi yêu cầu tạo mã khôi phục.');
    } else {
      errorMsg.value = res.error || 'Không thể tạo mã khôi phục lúc này.';
    }
  } catch (err) {
    errorMsg.value = err?.message || 'Lỗi kết nối máy chủ.';
  } finally {
    codeBusy.value = false;
  }
}

async function handleSubmit() {
  errorMsg.value = '';
  infoMsg.value = '';
  const cleanEmail = email.value.trim();

  if (!cleanEmail) {
    errorMsg.value = 'Vui lòng nhập email hoặc tên đăng nhập.';
    return;
  }

  if (mode.value === 'login') {
    if (!password.value) {
      errorMsg.value = 'Vui lòng nhập mật khẩu.';
      return;
    }
    busy.value = true;
    try {
      const res = await authStore.login(cleanEmail, password.value);
      if (res.ok) {
        ui.showToast(`Xin chào, ${res.user?.email || cleanEmail}!`);
        emit('authenticated', res.user);
      } else {
        errorMsg.value = res.error || 'Đăng nhập thất bại.';
      }
    } catch (err) {
      errorMsg.value = err?.message || 'Lỗi kết nối máy chủ.';
    } finally {
      busy.value = false;
    }
    return;
  }

  if (mode.value === 'register') {
    if (password.value.length < 8) {
      errorMsg.value = 'Mật khẩu phải có ít nhất 8 ký tự.';
      return;
    }
    if (password.value !== confirmPassword.value) {
      errorMsg.value = 'Mật khẩu nhập lại không khớp.';
      return;
    }
    busy.value = true;
    try {
      const res = await authStore.register(cleanEmail, password.value, activationCode.value);
      if (res.ok) {
        if (res.code_error) {
          ui.showToast(`Đã tạo tài khoản (Lưu ý mã ưu đãi: ${res.code_error})`);
        } else {
          ui.showToast('Tạo tài khoản và đăng nhập thành công.');
        }
        emit('authenticated', res.user);
      } else {
        errorMsg.value = res.error || 'Không thể đăng ký tài khoản.';
      }
    } catch (err) {
      errorMsg.value = err?.message || 'Lỗi kết nối máy chủ.';
    } finally {
      busy.value = false;
    }
    return;
  }

  if (mode.value === 'reset') {
    const cleanCode = resetCode.value.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      errorMsg.value = 'Vui lòng nhập đúng mã khôi phục gồm 6 chữ số.';
      return;
    }
    if (password.value.length < 8) {
      errorMsg.value = 'Mật khẩu mới phải có ít nhất 8 ký tự.';
      return;
    }
    if (password.value !== confirmPassword.value) {
      errorMsg.value = 'Mật khẩu mới nhập lại không khớp.';
      return;
    }
    busy.value = true;
    try {
      const res = await authStore.resetPassword(cleanEmail, cleanCode, password.value);
      if (res.ok) {
        ui.showToast('Đặt lại mật khẩu thành công.');
        emit('authenticated', res.user);
      } else {
        errorMsg.value = res.error || 'Không thể đặt lại mật khẩu.';
      }
    } catch (err) {
      errorMsg.value = err?.message || 'Lỗi kết nối máy chủ.';
    } finally {
      busy.value = false;
    }
  }
}
</script>

<template>
  <div class="min-h-dvh bg-background text-foreground flex flex-col justify-center items-center px-4 py-10 relative">
    <!-- Top-Right Direct 3-Option Segmented Theme Switcher (M31) -->
    <div class="fixed top-4 right-4 z-20">
      <div class="seg-group" role="radiogroup" aria-label="Chế độ giao diện">
        <button
          v-for="opt in THEME_OPTIONS"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="themeMode === opt.key"
          class="seg-btn !h-8 !min-w-[36px] !px-2.5 inline-flex items-center justify-center gap-1.5"
          :class="{ active: themeMode === opt.key }"
          :title="`Giao diện: ${opt.label}`"
          @click="setTheme(opt.key)"
        >
          <i :class="opt.icon" class="text-[11px]"></i>
          <span class="hidden sm:inline text-xs">{{ opt.label }}</span>
        </button>
      </div>
    </div>

    <!-- Centered Asian Studio Auth Card -->
    <div class="w-full max-w-md studio-card p-6 sm:p-7 page-enter">
      <!-- Brand Identity & Single H1 -->
      <div class="flex items-center gap-3.5 mb-3">
        <div class="w-11 h-11 rounded-2xl bg-primary-light text-primary flex items-center justify-center text-base shrink-0">
          <i class="fa-solid fa-layer-group"></i>
        </div>
        <div class="min-w-0">
          <div class="text-xs font-medium text-primary">AoV Ảnh Studio</div>
          <h1 class="text-xl font-semibold text-foreground truncate">{{ cardTitle }}</h1>
        </div>
      </div>

      <p class="hint-xs mb-5">{{ cardSubtitle }}</p>

      <!-- 1-Tap Login / Register Segmented Tabs -->
      <div v-if="showTopTabs" class="seg-track mb-5" role="tablist" aria-label="Chế độ xác thực">
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'login'"
          class="mode-tab-btn"
          :class="{ active: mode === 'login' }"
          @click="switchMode('login')"
        >
          Đăng nhập
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="mode === 'register'"
          class="mode-tab-btn"
          :class="{ active: mode === 'register' }"
          @click="switchMode('register')"
        >
          Đăng ký mới
        </button>
      </div>

      <!-- First-Run Admin Setup Notice -->
      <div
        v-if="!authStore.hasUsers"
        class="mb-4 p-3.5 rounded-xl text-xs leading-relaxed flex items-start gap-2.5"
        style="background: var(--warning-bg); color: var(--warning)"
      >
        <i class="fa-solid fa-shield-halved text-sm mt-0.5 shrink-0"></i>
        <div>
          <strong class="font-semibold block mb-0.5">Thiết lập máy chủ lần đầu</strong>
          Hệ thống chưa có người dùng nào. Tài khoản đầu tiên bạn tạo sẽ tự động nhận quyền
          <strong class="font-semibold">Quản trị viên (Admin)</strong>.
        </div>
      </div>

      <!-- Error / Info Alerts -->
      <div
        v-if="errorMsg"
        role="alert"
        class="mb-4 p-3 rounded-xl text-xs font-medium flex items-start gap-2"
        style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
      >
        <i class="fa-solid fa-circle-exclamation mt-0.5 shrink-0"></i>
        <span>{{ errorMsg }}</span>
      </div>

      <div
        v-if="infoMsg"
        role="status"
        class="mb-4 p-3 rounded-xl text-xs font-medium flex items-start gap-2"
        style="background: var(--success-bg); color: var(--success)"
      >
        <i class="fa-solid fa-circle-check mt-0.5 shrink-0"></i>
        <span>{{ infoMsg }}</span>
      </div>

      <!-- Standalone Auth Form (h-12 inputs & CTA per budgets.md) -->
      <form class="space-y-4" @submit.prevent="handleSubmit">
        <div>
          <label for="auth-email-input" class="lbl-sm">Email hoặc tên đăng nhập</label>
          <div class="flex items-center gap-2">
            <input
              id="auth-email-input"
              v-model="email"
              type="text"
              autocomplete="username"
              placeholder="vd: admin@studio.local"
              class="hub-input !h-12 flex-1"
              :disabled="busy"
            />
            <button
              v-if="mode === 'reset'"
              type="button"
              class="btn-outline-sm shrink-0 !min-h-[48px] !px-3.5"
              :disabled="codeBusy || busy"
              @click="handleRequestResetCode"
            >
              <i v-if="codeBusy" class="fa-solid fa-spinner fa-spin"></i>
              <span>{{ codeBusy ? 'Đang gửi...' : 'Lấy mã' }}</span>
            </button>
          </div>
        </div>

        <!-- 6-Digit Reset Code -->
        <div v-if="mode === 'reset'">
          <label for="auth-reset-code" class="lbl-sm">Mã khôi phục (6 chữ số)</label>
          <input
            id="auth-reset-code"
            v-model="resetCode"
            type="text"
            inputmode="numeric"
            maxlength="6"
            placeholder="Nhập 6 chữ số khôi phục"
            class="hub-input !h-12 font-mono tracking-widest text-center font-semibold tabular-nums"
            :disabled="busy"
          />
        </div>

        <!-- Password -->
        <div>
          <div class="row-between mb-1.5">
            <label for="auth-password-input" class="lbl-sm !mb-0">
              {{ mode === 'reset' ? 'Mật khẩu mới' : 'Mật khẩu' }}
            </label>
            <button
              v-if="mode === 'login'"
              type="button"
              class="relative before:absolute before:-inset-y-2 before:-inset-x-2 text-xs font-medium text-primary hover:underline"
              @click="switchMode('reset')"
            >
              Quên mật khẩu?
            </button>
          </div>
          <div class="relative">
            <input
              id="auth-password-input"
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
              :placeholder="mode === 'login' ? 'Nhập mật khẩu' : 'Tối thiểu 8 ký tự'"
              class="hub-input !h-12 !pr-11"
              :disabled="busy"
            />
            <button
              type="button"
              class="pw-eye-btn"
              tabindex="-1"
              :aria-label="showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
              :title="showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
              @click="showPassword = !showPassword"
            >
              <i class="fa-solid" :class="showPassword ? 'fa-eye-slash' : 'fa-eye'"></i>
            </button>
          </div>
        </div>

        <!-- Confirm Password -->
        <div v-if="mode === 'register' || mode === 'reset'">
          <label for="auth-confirm-password" class="lbl-sm">
            {{ mode === 'reset' ? 'Nhập lại mật khẩu mới' : 'Xác nhận mật khẩu' }}
          </label>
          <div class="relative">
            <input
              id="auth-confirm-password"
              v-model="confirmPassword"
              :type="showConfirmPassword ? 'text' : 'password'"
              autocomplete="new-password"
              placeholder="Nhập lại mật khẩu"
              class="hub-input !h-12 !pr-11"
              :disabled="busy"
            />
            <button
              type="button"
              class="pw-eye-btn"
              tabindex="-1"
              :aria-label="showConfirmPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
              :title="showConfirmPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'"
              @click="showConfirmPassword = !showConfirmPassword"
            >
              <i class="fa-solid" :class="showConfirmPassword ? 'fa-eye-slash' : 'fa-eye'"></i>
            </button>
          </div>
        </div>

        <!-- Optional Activation Code when Limit Mode is ON -->
        <div v-if="mode === 'register' && authStore.hasUsers && authStore.limitEnabled">
          <label for="auth-activation-code" class="lbl-sm">Giftcode / Mã giảm giá (nếu có)</label>
          <input
            id="auth-activation-code"
            v-model="activationCode"
            type="text"
            maxlength="32"
            placeholder="Có thể bỏ trống để nhập sau"
            class="hub-input !h-12 font-mono uppercase"
            :disabled="busy"
          />
        </div>

        <!-- Submit CTA -->
        <button type="submit" class="btn-merge-gold full-w !min-h-[48px]" :disabled="busy">
          <i v-if="busy" class="fa-solid fa-spinner fa-spin"></i>
          <span>
            {{
              busy
                ? 'Đang xử lý...'
                : mode === 'login'
                  ? 'Đăng nhập'
                  : mode === 'register'
                    ? !authStore.hasUsers
                      ? 'Tạo tài khoản Admin'
                      : 'Đăng ký tài khoản'
                    : 'Đặt lại mật khẩu'
            }}
          </span>
        </button>
      </form>

      <!-- Google OAuth 2.0 Sign-In -->
      <div v-if="showGoogleLoginBtn" class="mt-4 space-y-3">
        <div class="relative flex items-center justify-center">
          <div class="w-full border-t border-border"></div>
          <span class="bg-surface px-3 text-[11px] font-medium text-muted shrink-0">
            Hoặc
          </span>
          <div class="w-full border-t border-border"></div>
        </div>

        <button
          type="button"
          class="w-full min-h-[46px] px-4 rounded-xl border border-border-strong bg-background hover:bg-secondary text-foreground text-sm font-semibold transition-all inline-flex items-center justify-center gap-2.5 disabled:opacity-50"
          :disabled="busy"
          @click="handleGoogleLogin"
        >
          <svg class="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#EA4335" d="M12 5.04c1.94 0 3.51.68 4.75 1.81l3.51-3.51C18.14 1.38 15.34 0 12 0 7.31 0 3.25 2.69 1.27 6.61l4.08 3.17C6.34 6.91 8.95 5.04 12 5.04z"/>
            <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.72 2.89c2.17-2.01 3.7-4.96 3.7-8.71z"/>
            <path fill="#FBBC05" d="M5.35 14.22c-.24-.71-.38-1.46-.38-2.22s.14-1.51.38-2.22L1.27 6.61C.46 8.23 0 10.06 0 12s.46 3.77 1.27 5.39l4.08-3.17z"/>
            <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.72-2.89c-1.08.73-2.46 1.16-4.21 1.16-3.05 0-5.66-1.87-6.65-4.74l-4.08 3.17C3.25 21.31 7.31 24 12 24z"/>
          </svg>
          <span>Tiếp tục với Google</span>
        </button>
      </div>

      <!-- Bottom Return Link for Reset Mode -->
      <div v-if="mode === 'reset'" class="mt-5 pt-4 border-t border-border text-center text-xs text-muted">
        <button
          type="button"
          class="font-medium text-primary hover:underline inline-flex items-center gap-1.5"
          @click="switchMode('login')"
        >
          <i class="fa-solid fa-arrow-left text-[11px]"></i>
          <span>Quay lại đăng nhập</span>
        </button>
      </div>
    </div>
  </div>
</template>
