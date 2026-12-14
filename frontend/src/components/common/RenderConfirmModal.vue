<script setup>
import { computed, ref, watch } from 'vue';
import BaseModal from './BaseModal.vue';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import { formatDiscountLabel, formatVnd } from '../../utils/formatters.js';

const props = defineProps({
  open: { type: Boolean, default: false },
  mode: { type: String, default: 'hub' }, // 'hub' | 'editor'
  initialMethod: { type: String, default: 'auto' }, // 'auto' | 'credit' | 'wallet'
  busy: { type: Boolean, default: false },
  resultUrl: { type: String, default: '' },
  resultMeta: { type: Object, default: null },
});

const emit = defineEmits(['close', 'update:open', 'confirm', 'clone-new']);

const studio = useStudioStore();
const ui = useUiStore();

// Selected payment method: 'credit' | 'wallet'
const selectedMethod = ref('credit');

const preview = computed(() =>
  studio.buildBillingPreview({
    isReedit: props.mode === 'editor' && Boolean(studio.accountId),
    skinCount: studio.activeSkins.length,
  })
);

function pickDefaultMethod() {
  const p = preview.value;
  const init = String(props.initialMethod || 'auto');
  if (!p.isReedit) {
    if (init === 'wallet' && p.unitPriceVnd > 0) return 'wallet';
    if (init === 'credit' && p.credits > 0) return 'credit';
  }
  return p.credits > 0 ? 'credit' : 'wallet';
}

watch(
  () => [props.open, props.initialMethod, preview.value.credits, preview.value.needsPay],
  () => {
    if (props.open) {
      selectedMethod.value = pickDefaultMethod();
    }
  },
  { immediate: true }
);

const showPaymentChooser = computed(() => {
  const p = preview.value;
  if (p.editLimitReached || p.editExpired) return false;
  return Boolean(p.needsPay);
});

const memoMissingOnOpen = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      memoMissingOnOpen.value = !String(studio.accountName || '').trim();
    }
  },
  { immediate: true }
);

const totalSkinsDisplay = computed(() => {
  const pCount = Number(studio.profile?.skins_count);
  if (Number.isInteger(pCount) && pCount > 0) {
    return `${pCount} trang phục`;
  }
  return `${studio.skins.length} trang phục`;
});

const activeOptionsText = computed(() => {
  const list = [];
  if (studio.optAutoTLT) list.push(`Lọc tỉ lệ thắng (≥${studio.minTLTPct}%)`);
  if (studio.optTltHorizontal) list.push('TLT dàn ngang');
  if (studio.optAutoQH) list.push('In Quân Huy');
  if (studio.optAutoGold) list.push('In số Vàng');
  if (studio.optPrintMemo) list.push('In mã ghi nhớ');
  if (studio.optVipCard) list.push('Thẻ VIP');
  if (studio.optTopBannerProfile && studio.profile?.full_screen_url) list.push('Banner hồ sơ');
  if (studio.optCustomAvatar && studio.profile?.custom_avatar_url) list.push('Avatar riêng');
  if (
    studio.optShowItems &&
    ((studio.daQuyQty || 0) > 0 ||
      (studio.theDoiTenQty || 0) > 0 ||
      (studio.gtsXanhQty || 0) > 0 ||
      (studio.gtsHongQty || 0) > 0)
  ) {
    list.push('Vật phẩm túi đồ');
  }
  if (studio.selectedEffectIds && studio.selectedEffectIds.length > 0) {
    list.push(`Hiệu ứng hạ (${studio.selectedEffectIds.length})`);
  }
  if (studio.optKeepLowSkin) list.push('Giữ skin bậc A');
  if (studio.optKeepLowEvo) list.push('Giữ EVO bậc thấp');
  if (studio.cfg?.bigSSSLogo) list.push('Logo SSS lớn');
  return list.length ? list.join(', ') : 'Mặc định';
});

const topPriceLeft = computed(() => {
  if (!showPaymentChooser.value) {
    if (preview.value.isAdmin) return 'Tài khoản Admin · Miễn phí';
    if (!preview.value.limitEnabled) return 'Chế độ ghép tự do · Miễn phí';
    if (preview.value.isReedit && preview.value.deltaSkins === 0) return 'Chỉnh sửa trong hạn mức đơn gốc';
    return 'Miễn phí';
  }
  if (effectivePaymentMethod.value === 'credit') {
    return `Dùng 1 lượt ghép (hiện có ${preview.value.credits} lượt)`;
  }
  if (preview.value.unitPriceVnd > 0) {
    if (preview.value.isReedit) {
      return `+${preview.value.deltaSkins} ảnh × ${formatVnd(preview.value.unitPriceVnd)}`;
    }
    return `${preview.value.skinCount} ảnh × ${formatVnd(preview.value.unitPriceVnd)}`;
  }
  return 'Thanh toán Ví VNĐ';
});

const effectivePaymentMethod = computed(() => {
  const p = preview.value;
  if (!showPaymentChooser.value) return 'auto';
  if (p.credits <= 0) return 'wallet';
  return selectedMethod.value === 'wallet' ? 'wallet' : 'credit';
});

const isConfirmDisabled = computed(() => {
  if (props.busy) return true;
  if (preview.value.editLimitReached || preview.value.editExpired) return true;
  if (!showPaymentChooser.value) return false;

  if (effectivePaymentMethod.value === 'credit') {
    return preview.value.credits <= 0;
  }
  if (effectivePaymentMethod.value === 'wallet') {
    return preview.value.unitPriceVnd <= 0 || preview.value.balanceVnd < preview.value.finalVnd;
  }
  return false;
});

const modalTitle = computed(() =>
  props.mode === 'editor' ? 'Xuất ảnh chất lượng gốc HD' : 'Xác nhận ghép ảnh'
);

const confirmBtnText = computed(() => {
  if (props.busy) {
    return props.mode === 'editor' ? 'Đang xử lý vẽ lại...' : 'Đang ghép ảnh...';
  }
  if (!showPaymentChooser.value) {
    return props.mode === 'editor' ? 'Gửi máy xử lý vẽ lại (0đ)' : 'Xác nhận ghép ảnh (0đ)';
  }
  if (effectivePaymentMethod.value === 'credit') {
    return props.mode === 'editor'
      ? 'Xác nhận xuất ảnh (-1 lượt ghép)'
      : 'Xác nhận ghép ảnh (-1 lượt ghép)';
  }
  const vndTxt = formatVnd(preview.value.finalVnd);
  return props.mode === 'editor'
    ? `Xác nhận xuất ảnh (-${vndTxt})`
    : `Xác nhận ghép ảnh (-${vndTxt})`;
});

const formatUpper = computed(() => String(studio.cfg.format || 'jpg').toUpperCase());

function handleClose() {
  if (props.busy) return;
  emit('update:open', false);
  emit('close');
}

function handleConfirm() {
  if (isConfirmDisabled.value) return;
  emit('confirm', { paymentMethod: effectivePaymentMethod.value });
}

function openResultLightbox() {
  if (props.resultUrl) {
    ui.lightboxUrl = props.resultUrl;
  }
}
</script>

<template>
  <BaseModal
    :open="open"
    :title="modalTitle"
    :medium="!resultUrl"
    :wide="Boolean(resultUrl)"
    :close-on-backdrop="!busy"
    @close="handleClose"
  >
    <div class="space-y-4">
      <!-- Result View (Editor after clean HD export completes) -->
      <template v-if="resultUrl && mode === 'editor'">
        <div
          class="p-3 rounded-xl border border-emerald-500/30 text-xs flex flex-wrap items-center justify-between gap-2"
          style="background: var(--success-bg); color: var(--success)"
        >
          <span class="font-semibold flex items-center gap-1.5">
            <i class="fa-solid fa-circle-check"></i>
            <span>Xuất ảnh HD sạch thành công! (Không watermark)</span>
          </span>
          <span v-if="resultMeta?.width" class="tabular-nums font-medium">
            {{ resultMeta.width }}×{{ resultMeta.height }}px · Form {{ resultMeta.formula }}
          </span>
        </div>

        <div class="rounded-xl border border-border bg-background p-2 flex items-center justify-center max-h-[56vh] overflow-auto">
          <img
            :src="resultUrl"
            alt="Ảnh HD đã xuất"
            class="max-w-full max-h-[52vh] object-contain rounded-lg cursor-zoom-in block"
            title="Bấm để phóng to ảnh gốc"
            @click="openResultLightbox"
          />
        </div>

        <div class="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button type="button" class="btn-outline-sm min-h-10 px-4" @click="openResultLightbox">
            <i class="fa-solid fa-magnifying-glass-plus text-xs"></i>
            <span>Phóng to</span>
          </button>
          <a
            v-if="studio.downloadPosterUrl"
            :href="studio.downloadPosterUrl"
            :download="studio.downloadPosterFilename"
            class="btn-merge-gold min-h-10 px-5 text-sm"
          >
            <i class="fa-solid fa-download text-xs"></i>
            <span>Tải ảnh (.{{ formatUpper }})</span>
          </a>
          <button type="button" class="btn-outline-sm min-h-10 px-4" @click="handleClose">
            Đóng
          </button>
        </div>
      </template>

      <!-- Pre-confirm Summary & Payment Method Chooser -->
      <template v-else>
        <!-- Top Price Box (Free / Credit / Wallet) -->
        <div
          v-if="!(preview.isReedit && (preview.editLimitReached || preview.editExpired))"
          class="rounded-xl border border-amber-500/35 bg-amber-500/12 px-4 py-3 flex items-center justify-between gap-3"
        >
          <span class="text-sm font-medium text-amber-600 dark:text-amber-300 tabular-nums">{{ topPriceLeft }}</span>
          <div class="text-right tabular-nums">
            <strong
              v-if="!showPaymentChooser"
              class="text-lg font-extrabold text-amber-600 dark:text-amber-300"
            >0 đ</strong>
            <strong
              v-else-if="effectivePaymentMethod === 'credit'"
              class="text-lg font-extrabold text-amber-600 dark:text-amber-300"
            >-1 lượt</strong>
            <template v-else>
              <template v-if="preview.unitPriceVnd > 0">
                <span
                  v-if="preview.finalVnd < preview.baseTotalVnd"
                  class="text-xs text-muted line-through mr-1.5 font-normal"
                >
                  {{ formatVnd(preview.baseTotalVnd) }}
                </span>
                <strong class="text-lg font-extrabold text-amber-600 dark:text-amber-300">{{ formatVnd(preview.finalVnd) }}</strong>
              </template>
              <strong v-else class="text-sm font-bold text-muted">Chưa bật giá</strong>
            </template>
          </div>
        </div>

        <!-- Order Layout Summary -->
        <div class="rounded-xl border border-border bg-background/70 px-4 divide-y divide-border text-sm">
          <div class="py-2.5 row-between gap-3">
            <span class="text-muted">Số trang phục</span>
            <span class="font-semibold text-foreground tabular-nums">{{ totalSkinsDisplay }}</span>
          </div>
          <div class="py-2.5 row-between gap-3">
            <span class="text-muted">Khung hình</span>
            <span class="font-semibold text-foreground">
              {{ studio.currentShapeLabel }}
              <span class="text-xs font-normal text-muted ml-1">({{ studio.currentLayoutRowsCount }} hàng · Form {{ studio.formulaLabel }})</span>
            </span>
          </div>
          <div class="py-2.5 row-between gap-3">
            <span class="text-muted">Mã ghi nhớ</span>
            <span v-if="studio.accountName.trim()" class="font-semibold text-foreground truncate max-w-[260px]">{{ studio.accountName.trim() }}</span>
            <span v-else class="text-muted italic">(chưa nhập)</span>
          </div>
          <div class="py-2.5 row-between gap-3">
            <span class="text-muted">Số lượng ảnh muốn ghép</span>
            <span class="font-semibold text-foreground tabular-nums">{{ preview.skinCount }}</span>
          </div>
          <div v-if="preview.isReedit" class="py-2.5 row-between gap-3">
            <span class="text-muted">So với đơn gốc ({{ preview.paidBaseline }} tấm)</span>
            <span
              class="font-semibold tabular-nums"
              :class="
                preview.diffSkins > 0
                  ? 'text-[var(--danger)]'
                  : preview.diffSkins < 0
                    ? 'text-[var(--warning)]'
                    : 'text-[var(--success)]'
              "
            >
              <template v-if="preview.diffSkins === 0">Như đơn gốc (0đ)</template>
              <template v-else-if="preview.diffSkins < 0">
                {{ preview.diffSkins }} tấm · Không hoàn tiền (0đ)
              </template>
              <template v-else>
                +{{ preview.deltaSkins }} tấm tăng thêm
              </template>
            </span>
          </div>
          <div class="py-2.5 text-xs sm:text-sm text-muted leading-relaxed">
            Tùy chọn đang bật: <strong class="font-semibold text-foreground">{{ activeOptionsText }}</strong>
          </div>
        </div>

        <!-- Missing Memo Warning + Quick Input -->
        <div
          v-if="memoMissingOnOpen"
          class="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 space-y-2"
        >
          <div class="text-xs text-amber-700 dark:text-amber-300">
            Bạn chưa nhập <strong class="font-semibold">mã ghi nhớ</strong> — nên đặt mã để dễ tìm lại đơn trong lịch sử.
          </div>
          <input
            v-model="studio.accountName"
            type="text"
            class="hub-input-sm bg-surface"
            placeholder="Nhập nhanh mã ghi nhớ / tên tài khoản tại đây (tuỳ chọn)..."
          />
        </div>

        <!-- Edit Policy / Reduction Notices (Editor Re-edit) -->
        <div
          v-if="preview.isReedit && preview.editLimitReached"
          class="p-3 rounded-xl border border-rose-500/30 text-xs space-y-2"
          style="background: var(--danger-bg); color: var(--danger)"
        >
          <div class="font-semibold">
            Đơn này đã dùng hết {{ preview.maxEdits }} lần xuất chỉnh sửa miễn phí.
          </div>
          <p class="opacity-90">
            Bạn có thể tách bố cục hiện tại thành một đơn mới để xuất ảnh mới.
          </p>
          <button
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs bg-surface text-foreground"
            @click="emit('clone-new')"
          >
            <i class="fa-solid fa-copy text-xs"></i>
            <span>Chuyển thành đơn ghép mới</span>
          </button>
        </div>

        <div
          v-else-if="preview.isReedit && preview.editExpired"
          class="p-3 rounded-xl border border-rose-500/30 text-xs space-y-2"
          style="background: var(--danger-bg); color: var(--danger)"
        >
          <div class="font-semibold">
            Đơn này đã quá thời hạn {{ preview.editWindowHours }} giờ chỉnh sửa.
          </div>
          <button
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs bg-surface text-foreground"
            @click="emit('clone-new')"
          >
            <i class="fa-solid fa-copy text-xs"></i>
            <span>Chuyển thành đơn ghép mới</span>
          </button>
        </div>

        <template v-else>
          <div
            v-if="preview.isReedit && preview.diffSkins < 0"
            class="p-3 rounded-xl bg-[var(--warning-bg)] border border-amber-400/30 text-[var(--warning)] text-xs"
          >
            Bạn bớt <b>{{ Math.abs(preview.diffSkins) }} tấm</b> so với đơn gốc.
            <b>Bớt tấm không được hoàn tiền.</b>
          </div>

          <div
            v-if="preview.isReedit && preview.limitEnabled && !preview.isAdmin"
            class="p-3 rounded-xl bg-[var(--warning-bg)] border border-amber-400/30 text-[var(--warning)] text-xs"
          >
            Mỗi đơn chỉ được xuất ảnh chỉnh <b>{{ preview.maxEdits }} lần</b> trong
            <b>{{ preview.editWindowHours }} giờ</b>. Hãy kiểm tra kỹ vị trí trước khi gửi!
          </div>

          <!-- Payment Method Chooser: 2 primary currencies only (Lượt ghép -> Ví VNĐ) -->
          <div v-if="showPaymentChooser" class="space-y-2.5">
            <div class="text-xs font-semibold text-foreground">
              Chọn phương thức thanh toán
              <span v-if="preview.credits > 0" class="font-normal text-muted">
                (mặc định ưu tiên Lượt ghép → Ví VNĐ)
              </span>
            </div>

            <!-- Option 1: Use 1 Lượt ghép (shown when user has credits > 0) -->
            <label
              v-if="preview.credits > 0"
              class="flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors select-none"
              :class="
                effectivePaymentMethod === 'credit'
                  ? 'border-primary bg-primary-light/40'
                  : 'border-border bg-background hover:border-border-strong'
              "
            >
              <input
                v-model="selectedMethod"
                type="radio"
                value="credit"
                class="mt-0.5 shrink-0"
              />
              <div class="flex-1 min-w-0">
                <div class="row-between gap-2">
                  <span class="text-sm font-semibold text-foreground">
                    Dùng 1 lượt ghép
                  </span>
                  <span class="text-xs font-bold text-primary tabular-nums">
                    -1 lượt (0đ)
                  </span>
                </div>
                <div class="text-xs text-muted mt-0.5 tabular-nums">
                  Hiện có <b>{{ preview.credits }} lượt ghép</b> ·
                  {{
                    preview.isReedit
                      ? `Dùng 1 lượt ghép để nâng thêm +${preview.deltaSkins} tấm`
                      : `Áp dụng cho toàn bộ ${preview.skinCount} tấm của ảnh này`
                  }}
                </div>
              </div>
            </label>

            <!-- Option 2: Pay with VND Wallet -->
            <label
              class="flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors select-none"
              :class="
                effectivePaymentMethod === 'wallet'
                  ? 'border-primary bg-primary-light/40'
                  : 'border-border bg-background hover:border-border-strong'
              "
            >
              <input
                v-model="selectedMethod"
                type="radio"
                value="wallet"
                :disabled="preview.credits <= 0"
                class="mt-0.5 shrink-0"
              />
              <div class="flex-1 min-w-0 space-y-1">
                <div class="row-between gap-2">
                  <span class="text-sm font-semibold text-foreground">
                    Thanh toán bằng Ví VNĐ
                  </span>
                  <span class="text-sm font-bold text-foreground tabular-nums">
                    <template v-if="preview.unitPriceVnd > 0">
                      <span
                        v-if="preview.finalVnd < preview.baseTotalVnd"
                        class="text-xs text-muted line-through mr-1.5 font-normal"
                      >
                        {{ formatVnd(preview.baseTotalVnd) }}
                      </span>
                      {{ formatVnd(preview.finalVnd) }}
                    </template>
                    <template v-else>Chưa bật giá VNĐ</template>
                  </span>
                </div>

                <div v-if="preview.unitPriceVnd > 0" class="text-xs text-muted tabular-nums">
                  <template v-if="preview.isReedit">
                    Tính thêm: <b>+{{ preview.deltaSkins }} tấm × {{ formatVnd(preview.unitPriceVnd) }}</b>
                  </template>
                  <template v-else>
                    Công thức: <b>{{ preview.skinCount }} tấm × {{ formatVnd(preview.unitPriceVnd) }}</b>
                  </template>
                  <span
                    v-if="preview.activeDiscount && preview.finalVnd < preview.baseTotalVnd"
                    class="ml-1.5 text-[var(--success)] font-medium"
                  >
                    ({{ formatDiscountLabel(preview.activeDiscount) }})
                  </span>
                </div>

                <div class="row-between gap-2 text-xs tabular-nums">
                  <span class="text-muted">Số dư ví hiện tại:</span>
                  <span
                    class="font-semibold"
                    :class="
                      preview.balanceVnd >= preview.finalVnd && preview.unitPriceVnd > 0
                        ? 'text-[var(--success)]'
                        : 'text-[var(--danger)]'
                    "
                  >
                    {{ formatVnd(preview.balanceVnd) }}
                    <template v-if="preview.walletShortfall > 0">
                      (thiếu {{ formatVnd(preview.walletShortfall) }})
                    </template>
                  </span>
                </div>
              </div>
            </label>
          </div>
        </template>

        <!-- Action Footer -->
        <div class="space-y-2 pt-1">
          <button
            v-if="!preview.editLimitReached && !preview.editExpired"
            type="button"
            class="btn-merge-gold w-full min-h-11 text-sm sm:text-base font-bold justify-center"
            :disabled="isConfirmDisabled"
            @click="handleConfirm"
          >
            <i
              class="fa-solid text-xs"
              :class="busy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"
              aria-hidden="true"
            ></i>
            <span>{{ confirmBtnText }}</span>
          </button>
          <button
            type="button"
            class="btn-outline-sm w-full min-h-10 text-sm font-medium justify-center"
            :disabled="busy"
            @click="handleClose"
          >
            Sửa lại
          </button>
        </div>
      </template>
    </div>
  </BaseModal>
</template>
