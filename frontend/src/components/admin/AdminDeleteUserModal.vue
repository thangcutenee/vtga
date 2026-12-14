<script setup>
import { computed, ref, watch } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useUiStore } from '../../stores/ui.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  targetUser: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'success']);

const ui = useUiStore();

const confirmEmail = ref('');
const reauthPassword = ref('');
const needReauth = ref(false);
const showReauthPw = ref(false);
const busy = ref(false);
const errorText = ref('');

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      confirmEmail.value = '';
      reauthPassword.value = '';
      needReauth.value = false;
      showReauthPw.value = false;
      busy.value = false;
      errorText.value = '';
    }
  }
);

const isEmailMatched = computed(() => {
  const target = String(props.targetUser?.email || '').trim().toLowerCase();
  return Boolean(target && confirmEmail.value.trim().toLowerCase() === target);
});

const canSubmit = computed(() => {
  if (busy.value || !isEmailMatched.value) return false;
  if (needReauth.value && !reauthPassword.value.trim()) return false;
  return true;
});

function closeModal() {
  if (busy.value) return;
  emit('update:open', false);
  emit('close');
}

async function handleSubmit() {
  if (!canSubmit.value || !props.targetUser?.id) return;
  errorText.value = '';

  busy.value = true;
  try {
    const res = await apiFetch('/api/admin/users/delete', {
      method: 'POST',
      json: {
        id: props.targetUser.id,
        confirm_email: confirmEmail.value.trim(),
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
      errorText.value = res.error || 'Không thể xoá tài khoản.';
      return;
    }

    ui.showToast(`🗑️ Đã xoá vĩnh viễn tài khoản ${props.targetUser.email}.`);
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
    title="Xoá vĩnh viễn tài khoản"
    :close-on-backdrop="!busy"
    @close="closeModal"
  >
    <form v-if="targetUser" id="admin-delete-user-form" class="space-y-4" @submit.prevent="handleSubmit">
      <div class="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-xs leading-relaxed flex items-start gap-2.5">
        <i class="fa-solid fa-triangle-exclamation text-sm mt-0.5 shrink-0"></i>
        <div>
          <strong class="font-bold block mb-1">Cảnh báo thao tác không thể hoàn tác!</strong>
          Tài khoản <strong class="underline">{{ targetUser.email }}</strong> sẽ bị xoá vĩnh viễn khỏi hệ thống và mọi phiên đăng nhập sẽ bị chấm dứt ngay lập tức.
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
        <label for="adm-del-confirm-email" class="lbl-sm">
          Nhập chính xác email <code class="px-1.5 py-0.5 rounded bg-secondary text-foreground">{{ targetUser.email }}</code> để xác nhận:
        </label>
        <input
          id="adm-del-confirm-email"
          v-model="confirmEmail"
          type="text"
          autocomplete="off"
          :placeholder="targetUser.email"
          class="hub-input"
          :disabled="busy"
        />
      </div>

      <!-- In-place Admin Re-Auth Section -->
      <div
        v-if="needReauth"
        class="p-3 rounded-xl border border-amber-400/40 bg-amber-500/10 space-y-2"
      >
        <label for="adm-del-reauth-pw" class="lbl-sm !text-amber-700 dark:!text-amber-300">
          <i class="fa-solid fa-shield-halved mr-1"></i>
          Xác nhận mật khẩu Admin của bạn
        </label>
        <div class="relative">
          <input
            id="adm-del-reauth-pw"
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
        form="admin-delete-user-form"
        class="btn-danger-solid"
        :disabled="!canSubmit"
      >
        <i class="fa-solid" :class="busy ? 'fa-spinner fa-spin' : 'fa-trash-can'"></i>
        <span>{{ busy ? 'Đang xoá...' : 'Xoá vĩnh viễn' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
