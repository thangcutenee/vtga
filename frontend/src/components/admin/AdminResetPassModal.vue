<script setup>
import { computed, ref, watch } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useUiStore } from '../../stores/ui.js';
import { evaluatePasswordStrength } from '../../utils/formatters.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  targetUser: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'success']);

const ui = useUiStore();

const newPassword = ref('');
const confirmPassword = ref('');
const reauthPassword = ref('');
const needReauth = ref(false);

const showNewPw = ref(false);
const showConfirmPw = ref(false);
const showReauthPw = ref(false);

const busy = ref(false);
const errorText = ref('');

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      newPassword.value = '';
      confirmPassword.value = '';
      reauthPassword.value = '';
      needReauth.value = false;
      showNewPw.value = false;
      showConfirmPw.value = false;
      showReauthPw.value = false;
      busy.value = false;
      errorText.value = '';
    }
  }
);

const pwStrength = computed(() =>
  evaluatePasswordStrength(newPassword.value, '', props.targetUser?.email || '')
);

function closeModal() {
  if (busy.value) return;
  emit('update:open', false);
  emit('close');
}

async function handleSubmit() {
  if (busy.value || !props.targetUser?.id) return;
  errorText.value = '';

  if (newPassword.value.length < 8) {
    errorText.value = 'Mật khẩu mới phải có ít nhất 8 ký tự.';
    return;
  }
  if (!pwStrength.value.checks.hasAlphaNum) {
    errorText.value = 'Mật khẩu mới cần bao gồm cả chữ cái và chữ số.';
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    errorText.value = 'Mật khẩu nhập lại không khớp.';
    return;
  }
  if (needReauth.value && !reauthPassword.value.trim()) {
    errorText.value = 'Vui lòng nhập mật khẩu Admin của bạn để xác nhận.';
    return;
  }

  busy.value = true;
  try {
    const res = await apiFetch('/api/admin/users/reset-password', {
      method: 'POST',
      json: {
        id: props.targetUser.id,
        new_password: newPassword.value,
        ...(needReauth.value && reauthPassword.value
          ? { re_auth_password: reauthPassword.value }
          : {}),
      },
      silentErrorToast: true,
    });

    if (res.need_reauth) {
      needReauth.value = true;
      errorText.value = res.error || 'Phiên quản trị cần xác nhận lại mật khẩu Admin.';
      return;
    }

    if (!res.ok) {
      errorText.value = res.error || 'Không thể đặt lại mật khẩu.';
      return;
    }

    ui.showToast(`✅ Đã đặt lại mật khẩu cho ${props.targetUser.email}.`);
    emit('success');
    emit('update:open', false);
    emit('close');
  } catch (err) {
    errorText.value = err?.message || 'Lỗi kết nối máy chủ.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    title="Đặt lại mật khẩu người dùng"
    :close-on-backdrop="!busy"
    @close="closeModal"
  >
    <form v-if="targetUser" id="admin-reset-pass-form" class="space-y-4" @submit.prevent="handleSubmit">
      <div class="p-3 rounded-xl bg-background border border-border text-xs">
        <div class="text-muted mb-0.5">Tài khoản mục tiêu:</div>
        <div class="font-bold text-foreground text-sm break-all">{{ targetUser.email }}</div>
        <div class="text-muted mt-1">
          Sau khi đặt lại mật khẩu, các phiên đăng nhập cũ của tài khoản này sẽ tự động bị thu hồi.
        </div>
      </div>

      <div
        v-if="errorText"
        class="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-300 text-xs font-medium flex items-start gap-2"
      >
        <i class="fa-solid fa-circle-exclamation mt-0.5 shrink-0"></i>
        <span>{{ errorText }}</span>
      </div>

      <div>
        <label for="adm-reset-new-pw" class="lbl-sm">Mật khẩu mới</label>
        <div class="relative">
          <input
            id="adm-reset-new-pw"
            v-model="newPassword"
            :type="showNewPw ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="Tối thiểu 8 ký tự (chữ + số)"
            class="hub-input !pr-10"
            :disabled="busy"
          />
          <button
            type="button"
            class="pw-eye-btn"
            tabindex="-1"
            @click="showNewPw = !showNewPw"
          >
            <i class="fa-solid" :class="showNewPw ? 'fa-eye-slash' : 'fa-eye'"></i>
          </button>
        </div>

        <!-- Strength Bar -->
        <div class="mt-2">
          <div class="grid grid-cols-4 gap-1.5">
            <div
              v-for="seg in 4"
              :key="seg"
              class="pw-strength-seg"
              :class="pwStrength.score >= seg ? `lvl-${pwStrength.score}` : ''"
            ></div>
          </div>
          <div class="row-between mt-1 text-[11px] text-muted">
            <span>Độ mạnh: <strong class="text-foreground">{{ pwStrength.label }}</strong></span>
            <span>>= 8 ký tự, chữ + số</span>
          </div>
        </div>
      </div>

      <div>
        <label for="adm-reset-confirm-pw" class="lbl-sm">Nhập lại mật khẩu mới</label>
        <div class="relative">
          <input
            id="adm-reset-confirm-pw"
            v-model="confirmPassword"
            :type="showConfirmPw ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="Nhập lại mật khẩu mới"
            class="hub-input !pr-10"
            :disabled="busy"
          />
          <button
            type="button"
            class="pw-eye-btn"
            tabindex="-1"
            @click="showConfirmPw = !showConfirmPw"
          >
            <i class="fa-solid" :class="showConfirmPw ? 'fa-eye-slash' : 'fa-eye'"></i>
          </button>
        </div>
      </div>

      <!-- In-place Admin Re-Auth Section -->
      <div
        v-if="needReauth"
        class="p-3 rounded-xl border border-amber-400/40 bg-amber-500/10 space-y-2"
      >
        <label for="adm-reset-reauth-pw" class="lbl-sm !text-amber-700 dark:!text-amber-300">
          <i class="fa-solid fa-shield-halved mr-1"></i>
          Xác nhận mật khẩu Admin của bạn
        </label>
        <div class="relative">
          <input
            id="adm-reset-reauth-pw"
            v-model="reauthPassword"
            :type="showReauthPw ? 'text' : 'password'"
            autocomplete="current-password"
            placeholder="Nhập mật khẩu Admin hiện tại"
            class="hub-input !pr-10"
            :disabled="busy"
          />
          <button
            type="button"
            class="pw-eye-btn"
            tabindex="-1"
            @click="showReauthPw = !showReauthPw"
          >
            <i class="fa-solid" :class="showReauthPw ? 'fa-eye-slash' : 'fa-eye'"></i>
          </button>
        </div>
      </div>
    </form>

    <template #footer>
      <button type="button" class="btn-outline-sm" :disabled="busy" @click="closeModal">
        Huỷ
      </button>
      <button
        type="submit"
        form="admin-reset-pass-form"
        class="btn-merge-gold !min-h-[36px] !text-xs"
        :disabled="busy"
      >
        <i class="fa-solid" :class="busy ? 'fa-spinner fa-spin' : 'fa-key'"></i>
        <span>{{ busy ? 'Đang lưu...' : 'Đặt lại mật khẩu' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
