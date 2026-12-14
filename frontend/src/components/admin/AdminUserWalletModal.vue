<script setup>
import { computed, ref, watch } from 'vue';
import { useAdminStore } from '../../stores/admin.js';
import { useUiStore } from '../../stores/ui.js';
import { formatDiscountLabel, formatVnd } from '../../utils/formatters.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  targetUser: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'success']);

const adminStore = useAdminStore();
const ui = useUiStore();

const walletAction = ref('add'); // 'add' | 'subtract' | 'set' | 'keep'
const amountVnd = ref(0);
const creditsAction = ref('keep'); // 'keep' | 'add' | 'subtract' | 'set'
const creditsAmount = ref(0);
const clearDiscount = ref(false);
const note = ref('');

const busy = ref(false);
const errorText = ref('');
const historyLoading = ref(false);
const transactions = ref([]);

const currentBalance = computed(() => Math.max(0, Number(props.targetUser?.quota?.balance_vnd || 0)));
const currentCredits = computed(() => Math.max(0, Number(props.targetUser?.quota?.poster_credits || 0)));
const activeDiscount = computed(() => props.targetUser?.quota?.active_discount || null);

const previewBalance = computed(() => {
  const amt = Math.max(0, Math.trunc(Number(amountVnd.value || 0)));
  if (walletAction.value === 'add') return currentBalance.value + amt;
  if (walletAction.value === 'subtract') return Math.max(0, currentBalance.value - amt);
  if (walletAction.value === 'set') return amt;
  return currentBalance.value;
});

const previewCredits = computed(() => {
  const amt = Math.max(0, Math.trunc(Number(creditsAmount.value || 0)));
  if (creditsAction.value === 'add') return currentCredits.value + amt;
  if (creditsAction.value === 'subtract') return Math.max(0, currentCredits.value - amt);
  if (creditsAction.value === 'set') return amt;
  return currentCredits.value;
});

async function loadHistory(userId) {
  if (!userId) return;
  historyLoading.value = true;
  try {
    const res = await adminStore.fetchUserWalletHistory(userId, 10);
    transactions.value = res.ok && Array.isArray(res.transactions) ? res.transactions : [];
  } finally {
    historyLoading.value = false;
  }
}

watch(
  () => [props.open, props.targetUser],
  ([isOpen, u]) => {
    if (isOpen && u) {
      walletAction.value = 'add';
      amountVnd.value = 0;
      creditsAction.value = 'keep';
      creditsAmount.value = 0;
      clearDiscount.value = false;
      note.value = '';
      busy.value = false;
      errorText.value = '';
      loadHistory(u.id);
    }
  },
  { immediate: true }
);

function setQuickVnd(val) {
  if (walletAction.value === 'keep') walletAction.value = 'add';
  amountVnd.value = val;
}

function closeModal() {
  if (busy.value) return;
  emit('update:open', false);
  emit('close');
}

async function handleSubmit() {
  if (busy.value || !props.targetUser?.id) return;
  errorText.value = '';

  const effectiveWalletAction =
    walletAction.value !== 'set' && Number(amountVnd.value || 0) === 0 ? 'keep' : walletAction.value;
  const effectiveCreditsAction =
    creditsAction.value !== 'set' && Number(creditsAmount.value || 0) === 0 ? 'keep' : creditsAction.value;

  if (effectiveWalletAction === 'keep' && effectiveCreditsAction === 'keep' && !clearDiscount.value) {
    errorText.value = 'Vui lòng nhập số tiền VNĐ, số lượt ghép cần điều chỉnh hoặc chọn thao tác.';
    return;
  }

  busy.value = true;
  try {
    const res = await adminStore.adjustUserWallet({
      id: props.targetUser.id,
      wallet_action: effectiveWalletAction,
      amount_vnd: Math.max(0, Math.trunc(Number(amountVnd.value || 0))),
      credits_action: effectiveCreditsAction,
      credits_amount: Math.max(0, Math.trunc(Number(creditsAmount.value || 0))),
      clear_discount: clearDiscount.value,
      note: note.value.trim(),
    });
    if (!res.ok) {
      errorText.value = res.error || 'Không thể cập nhật ví VNĐ.';
      return;
    }
    ui.showToast(`Đã cập nhật ví & lượt ghép cho ${props.targetUser.email}.`);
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
    title="Ví VNĐ & Lượt ghép tài khoản"
    max-width="max-w-lg"
    :close-on-backdrop="!busy"
    @close="closeModal"
  >
    <form
      v-if="targetUser"
      id="admin-user-wallet-form"
      class="space-y-4"
      @submit.prevent="handleSubmit"
    >
      <!-- Summary Box -->
      <div class="p-3.5 rounded-xl bg-background border border-border space-y-2 text-xs">
        <div class="row-between gap-2 flex-wrap">
          <span class="text-muted">Tài khoản:</span>
          <strong class="text-sm font-semibold text-foreground break-all">{{ targetUser.email }}</strong>
        </div>
        <div class="grid grid-cols-2 gap-2 pt-1.5 border-t border-border">
          <div>
            <div class="text-muted">Số dư ví hiện tại</div>
            <div class="text-base font-bold text-primary tabular-nums">
              {{ formatVnd(currentBalance) }}
            </div>
          </div>
          <div>
            <div class="text-muted">Lượt ghép miễn phí (0đ)</div>
            <div class="text-base font-bold text-foreground tabular-nums">
              {{ currentCredits }} lượt
            </div>
          </div>
        </div>
        <div
          v-if="activeDiscount"
          class="pt-1.5 border-t border-border flex items-center justify-between gap-2 flex-wrap"
        >
          <span class="text-muted">
            Voucher đang áp:
            <strong class="text-foreground">{{ formatDiscountLabel(activeDiscount) }}</strong>
          </span>
          <label class="inline-flex items-center gap-1.5 cursor-pointer select-none text-rose-500 font-medium">
            <input v-model="clearDiscount" type="checkbox" class="rounded" />
            <span>Gỡ voucher</span>
          </label>
        </div>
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

      <!-- VND Adjustment -->
      <div class="space-y-2">
        <div class="row-between gap-2">
          <span class="lbl-sm !mb-0">Điều chỉnh số dư ví (VNĐ)</span>
          <span class="text-xs text-muted tabular-nums">
            Sau lưu: <strong class="text-foreground">{{ formatVnd(previewBalance) }}</strong>
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <select
            v-model="walletAction"
            class="hub-select-sm sm:col-span-5"
            aria-label="Thao tác ví VNĐ"
            :disabled="busy"
          >
            <option value="add">Cộng tiền (+)</option>
            <option value="subtract">Trừ tiền (-)</option>
            <option value="set">Đặt lại số dư (=)</option>
            <option value="keep">Giữ nguyên</option>
          </select>

          <input
            v-model.number="amountVnd"
            type="number"
            min="0"
            step="1000"
            placeholder="Nhập số tiền VNĐ"
            class="hub-input-sm sm:col-span-7 tabular-nums font-semibold"
            :disabled="busy || walletAction === 'keep'"
          />
        </div>

        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="preset in [10000, 20000, 50000, 100000, 500000]"
            :key="preset"
            type="button"
            class="btn-outline-sm !min-h-7 !px-2 !text-xs tabular-nums"
            :disabled="busy"
            @click="setQuickVnd(preset)"
          >
            {{ formatVnd(preset) }}
          </button>
        </div>
      </div>

      <!-- Extra Credits Adjustment -->
      <div class="space-y-2 pt-2 border-t border-border">
        <div class="row-between gap-2">
          <span class="lbl-sm !mb-0">Lượt ghép miễn phí (1 lượt = 1 ảnh 0đ)</span>
          <span class="text-xs text-muted tabular-nums">
            Sau lưu: <strong class="text-foreground">{{ previewCredits }} lượt</strong>
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <select
            v-model="creditsAction"
            class="hub-select-sm sm:col-span-5"
            aria-label="Thao tác lượt ghép"
            :disabled="busy"
          >
            <option value="keep">Giữ nguyên</option>
            <option value="add">Tặng thêm (+)</option>
            <option value="subtract">Trừ bớt (-)</option>
            <option value="set">Đặt lại (=)</option>
          </select>

          <input
            v-model.number="creditsAmount"
            type="number"
            min="0"
            max="100000"
            placeholder="Số lượt ghép"
            class="hub-input-sm sm:col-span-7 tabular-nums font-semibold"
            :disabled="busy || creditsAction === 'keep'"
          />
        </div>
      </div>

      <!-- Note -->
      <div>
        <label for="wallet-note-input" class="lbl-xs">Ghi chú giao dịch (tuỳ chọn)</label>
        <input
          id="wallet-note-input"
          v-model="note"
          type="text"
          maxlength="160"
          placeholder="VD: Nạp chuyển khoản, tặng test web..."
          class="hub-input-sm"
          :disabled="busy"
        />
      </div>

      <!-- Recent Transactions -->
      <div class="pt-2 border-t border-border space-y-2">
        <div class="text-xs font-semibold text-foreground">Lịch sử ví gần nhất</div>
        <div v-if="historyLoading" class="text-xs text-muted py-1">
          <i class="fa-solid fa-spinner fa-spin mr-1"></i> Đang tải lịch sử...
        </div>
        <div v-else-if="transactions.length === 0" class="text-xs text-muted py-1">
          Chưa có giao dịch VNĐ nào.
        </div>
        <div v-else class="max-h-40 overflow-y-auto divide-y divide-border rounded-xl border border-border bg-background text-xs">
          <div
            v-for="tx in transactions"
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
    </form>

    <template #footer>
      <button type="button" class="btn-outline-sm" :disabled="busy" @click="closeModal">
        Huỷ
      </button>
      <button
        type="submit"
        form="admin-user-wallet-form"
        class="btn-merge-gold !min-h-9 !text-xs"
        :disabled="busy"
      >
        <i class="fa-solid" :class="busy ? 'fa-spinner fa-spin' : 'fa-wallet'"></i>
        <span>{{ busy ? 'Đang lưu...' : 'Cập nhật ví & lượt ghép' }}</span>
      </button>
    </template>
  </BaseModal>
</template>
