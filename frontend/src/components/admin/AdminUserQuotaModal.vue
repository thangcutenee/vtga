<script setup>
import { ref, watch } from 'vue';
import { useAdminStore } from '../../stores/admin.js';
import { useUiStore } from '../../stores/ui.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  targetUser: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'success']);

const adminStore = useAdminStore();
const ui = useUiStore();

const garenaDaily = ref(0);
const busy = ref(false);
const errorText = ref('');

watch(
  () => [props.open, props.targetUser],
  ([isOpen, u]) => {
    if (isOpen && u) {
      const q = u.quota || {};
      garenaDaily.value = Number.isFinite(Number(q.garena_quota_daily)) ? Number(q.garena_quota_daily) : 0;
      busy.value = false;
      errorText.value = '';
    }
  },
  { immediate: true }
);

function closeModal() {
  if (busy.value) return;
  emit('update:open', false);
  emit('close');
}

async function handleSubmit() {
  if (busy.value || !props.targetUser?.id) return;
  errorText.value = '';

  busy.value = true;
  try {
    const res = await adminStore.setUserQuota({
      id: props.targetUser.id,
      poster_quota_daily: 0,
      garena_quota_daily: Number(garenaDaily.value ?? 0),
    });
    if (!res.ok) {
      errorText.value = res.error || 'Không thể lưu hạn mức.';
      return;
    }
    ui.showToast(`Đã cập nhật hạn mức Garena cho ${props.targetUser.email}.`);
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
    title="Chỉnh hạn mức Login Garena / ngày"
    max-width="max-w-md"
    :close-on-backdrop="!busy"
    @close="closeModal"
  >
    <form
      v-if="targetUser"
      id="admin-user-quota-form"
      class="space-y-4"
      @submit.prevent="handleSubmit"
    >
      <div class="p-3 rounded-xl bg-background border border-border text-xs row-between gap-2 flex-wrap">
        <span class="text-muted">Tài khoản:</span>
        <strong class="text-sm font-semibold text-foreground break-all">{{ targetUser.email }}</strong>
      </div>

      <div
        v-if="errorText"
        role="alert"
        class="p-3 rounded-xl text-xs font-medium flex items-start gap-2"
        style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
      >
        <i class="fa-solid fa-circle-exclamation mt-0.5 shrink-0"></i>
        <span>{{ errorText }}</span>
      </div>

      <div>
        <label for="quota-garena-daily" class="lbl-xs">Lượt login tk/mk Garena / ngày</label>
        <input
          id="quota-garena-daily"
          v-model.number="garenaDaily"
          type="number"
          min="-1"
          max="1000"
          class="hub-input-sm tabular-nums font-semibold"
          :disabled="busy"
        />
        <div class="text-xs text-muted mt-1">-1 = ∞ · 0 = chặn</div>
      </div>
    </form>

    <template #footer>
      <button type="button" class="btn-outline-sm" :disabled="busy" @click="closeModal">
        Huỷ
      </button>
      <button
        type="submit"
        form="admin-user-quota-form"
        class="btn-merge-gold !min-h-9 !text-xs"
        :disabled="busy"
      >
        <i class="fa-solid" :class="busy ? 'fa-spinner fa-spin' : 'fa-check'"></i>
        <span>{{ busy ? 'Đang lưu...' : 'Lưu hạn mức' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
