<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import { encodeDataUrlPath, sanitizeDownloadName } from '../utils/formatters.js';
import { useAuthStore } from '../stores/auth.js';
import { useUiStore } from '../stores/ui.js';

const props = defineProps({
  job: {
    type: Object,
    required: true,
  },
  cancelBusy: {
    type: Boolean,
    default: false,
  },
  fromHub: {
    type: Boolean,
    default: true,
  },
  exportFormat: {
    type: String,
    default: 'jpg',
  },
});

const emit = defineEmits(['new-order', 'cancel-job', 'open-editor', 'close', 'clear-job']);

const authStore = useAuthStore();
const ui = useUiStore();

const nowMs = ref(Date.now());
let tickTimer = null;

onMounted(() => {
  tickTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
});

const status = computed(() => String(props.job?.status || 'queued'));
const isRunning = computed(() => status.value === 'queued' || status.value === 'processing');
const isDone = computed(() => status.value === 'done');
const isFailed = computed(() => status.value === 'failed');
const isCancelled = computed(() => status.value === 'cancelled');

const currentStep = computed(() => {
  if (status.value === 'done') return 4;
  if (status.value === 'processing') return 3;
  if (status.value === 'queued') return 2;
  return 2;
});

const elapsedSeconds = computed(() => {
  const createdMs = Date.parse(props.job?.created_at || '') || nowMs.value;
  const endMs = props.job?.finished_at ? Date.parse(props.job.finished_at) || nowMs.value : nowMs.value;
  return Math.max(0, Math.floor((endMs - createdMs) / 1000));
});

const formattedElapsed = computed(() => {
  const mins = Math.floor(elapsedSeconds.value / 60);
  const secs = elapsedSeconds.value % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
});

const headerTitle = computed(() => {
  if (isDone.value) return 'HOÀN TẤT GHÉP ẢNH';
  if (isFailed.value) return 'GHÉP ẢNH KHÔNG THÀNH CÔNG';
  if (isCancelled.value) return 'ĐƠN ĐÃ ĐƯỢC HỦY';
  return 'ẢNH ĐANG XỬ LÝ';
});

const downloadUrl = computed(() => {
  const res = props.job?.result;
  const rawUrl = res?.export_url || res?.account?.export_url || '';
  const url = encodeDataUrlPath(rawUrl);
  if (!url) return '';
  const fmt = String(props.exportFormat || 'jpg').toLowerCase();
  const baseName = sanitizeDownloadName(
    String(res?.account?.account_name || props.job?.account_name || 'AoV_Anh').replace(
      /\.(png|jpe?g|webp)$/i,
      ''
    )
  );
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}dl=${encodeURIComponent(`${baseName}.${fmt}`)}&fmt=${encodeURIComponent(fmt)}&t=${Date.now()}`;
});

const previewImgUrl = computed(() => {
  const res = props.job?.result;
  const rawUrl = res?.export_url || res?.account?.export_url || '';
  const url = encodeDataUrlPath(rawUrl);
  if (!url) return '';
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}w=1200&t=${Date.now()}`;
});

const fullImgUrl = computed(() => {
  const res = props.job?.result;
  const rawUrl = res?.export_url || res?.account?.export_url || '';
  const url = encodeDataUrlPath(rawUrl);
  if (!url) return '';
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}t=${Date.now()}`;
});

const isAdmin = computed(() => Boolean(authStore.isAdmin));
const maxEdits = computed(() => Math.max(0, Number(authStore.quota?.free_edit_max_count ?? 1)));
const usedEdits = computed(() => Math.max(0, Number(props.job?.result?.account?.edit_count ?? 0)));
const editExpiresMs = computed(() => {
  const raw = String(props.job?.result?.account?.edit_expires_at || '').trim();
  if (!raw) return 0;
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
});
const editRemainingMs = computed(() => {
  if (!editExpiresMs.value) return 0;
  return Math.max(0, editExpiresMs.value - nowMs.value);
});
const editCountdownText = computed(() => {
  const ms = editRemainingMs.value;
  if (!ms || ms <= 0) return '';
  const totalMin = Math.floor(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h} giờ ${m} phút`;
});
const canEditOrder = computed(() => {
  if (isAdmin.value) return true;
  if (maxEdits.value <= 0) return false;
  if (usedEdits.value >= maxEdits.value) return false;
  if (editExpiresMs.value > 0 && editRemainingMs.value <= 0) return false;
  return true;
});
const ADMIN_ZALO_URL = 'https://zalo.me/0362590568';
function openFullLightbox() {
  const target = fullImgUrl.value || previewImgUrl.value;
  if (target) ui.lightboxUrl = target;
}
function handleEditOrderClick() {
  if (props.fromHub) {
    emit('open-editor');
  } else {
    emit('close');
  }
}

function stepState(stepNum) {
  if (isDone.value) return 'done';
  if (isFailed.value || isCancelled.value) {
    if (stepNum === 1) return 'done';
    if (stepNum === currentStep.value) return 'error';
    return 'pending';
  }
  if (stepNum < currentStep.value) return 'done';
  if (stepNum === currentStep.value) return 'active';
  return 'pending';
}

watch(
  () => props.job?.id,
  () => {
    nowMs.value = Date.now();
  }
);
</script>

<template>
  <div v-if="isDone && previewImgUrl" class="mx-auto max-w-3xl space-y-4 py-2">
    <!-- Khối 1 — Box báo lỗi Admin -->
    <div class="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 sm:p-5 space-y-3">
      <div class="flex items-start gap-2.5">
        <i class="fa-solid fa-circle-exclamation text-amber-500 text-base mt-0.5 shrink-0" aria-hidden="true"></i>
        <div class="space-y-1.5 text-xs sm:text-sm leading-relaxed text-foreground">
          <p class="font-bold text-amber-700 dark:text-amber-300">
            Ảnh ghép bị sai, lệch hoặc thiếu chi tiết?
          </p>
          <p class="text-foreground/90">
            <strong class="font-semibold">Đừng vội ghép lại nhiều lần</strong> — mỗi lần tạo đơn mới đều sẽ trừ lượt hoặc số dư ví, và nếu nguyên nhân do hệ thống thì ghép lại vẫn có thể lặp lỗi tương tự.
          </p>
          <p class="text-foreground/90">
            Hãy <strong class="font-semibold">gửi ảnh lỗi qua Zalo cho Admin</strong> để được kiểm tra, cập nhật sửa trực tiếp trên hệ thống và <strong class="font-semibold">hỗ trợ ghép lại miễn phí</strong> đơn này cho bạn.
          </p>
        </div>
      </div>
      <a
        :href="ADMIN_ZALO_URL"
        target="_blank"
        rel="noopener noreferrer"
        class="btn-merge-gold w-full py-2.5 text-xs sm:text-sm font-bold tracking-wide uppercase flex items-center justify-center gap-2"
      >
        <i class="fa-solid fa-headset text-xs" aria-hidden="true"></i>
        <span>LIÊN HỆ ADMIN HỖ TRỢ</span>
      </a>
    </div>

    <!-- Khối 2 — Ảnh kết quả phóng to được -->
    <div class="studio-card p-3 sm:p-4 space-y-2.5">
      <div
        class="overflow-hidden rounded-xl border border-border bg-black/35 cursor-zoom-in"
        role="button"
        tabindex="0"
        aria-label="Nhấp vào ảnh để phóng to"
        @click="openFullLightbox"
        @keydown.enter.prevent="openFullLightbox"
      >
        <img
          :src="previewImgUrl"
          :alt="job.account_name || 'Ảnh đã ghép'"
          class="mx-auto max-h-[540px] w-full object-contain"
        />
      </div>
      <p class="text-center text-xs text-muted">
        Nhấp vào ảnh để phóng to
      </p>
    </div>

    <!-- Khối 3 — 2 nút lớn toàn chiều rộng + thông tin lượt sửa -->
    <div class="space-y-3">
      <a
        v-if="downloadUrl"
        :href="downloadUrl"
        download
        class="btn-merge-gold w-full py-3 text-sm font-bold tracking-wide uppercase flex items-center justify-center gap-2"
      >
        <i class="fa-solid fa-download text-xs" aria-hidden="true"></i>
        <span>TẢI ẢNH VỀ MÁY</span>
      </a>

      <button
        v-if="canEditOrder"
        type="button"
        class="relative w-full rounded-xl bg-gradient-to-r from-indigo-600 via-violet-600 to-purple-600 hover:from-indigo-500 hover:via-violet-500 hover:to-purple-500 text-white py-3 text-sm font-bold tracking-wide uppercase shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
        @click="handleEditOrderClick"
      >
        <span class="absolute -top-2 right-3 rounded-full bg-rose-500 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white shadow">
          NEW
        </span>
        <i class="fa-solid fa-wand-magic-sparkles text-xs" aria-hidden="true"></i>
        <span>SỬA ẢNH</span>
      </button>

      <p class="text-center text-xs text-muted tabular-nums">
        <template v-if="canEditOrder">
          <template v-if="editCountdownText">
            Còn <strong class="text-foreground">{{ editCountdownText }}</strong> để chỉnh ·
          </template>
          mỗi đơn chỉ được chỉnh miễn phí <strong class="text-foreground">{{ maxEdits }}</strong> lần (đã dùng {{ usedEdits }}/{{ maxEdits }})
        </template>
        <template v-else>
          Đơn này đã dùng hết lượt chỉnh miễn phí ({{ usedEdits }}/{{ maxEdits }}) hoặc đã quá hạn chỉnh sửa.
        </template>
      </p>
    </div>

    <!-- Khối 4 — 2 nút phụ ngang ở dưới cùng -->
    <div class="flex flex-wrap items-center justify-center gap-2.5 pt-1">
      <button
        type="button"
        class="btn-secondary-ui px-5 py-2.5 text-sm font-medium"
        @click="emit('new-order')"
      >
        <i class="fa-solid fa-plus text-xs" aria-hidden="true"></i>
        <span>Ghép order mới</span>
      </button>
      <RouterLink
        to="/anh-da-ghep"
        class="btn-secondary-ui px-5 py-2.5 text-sm font-medium inline-flex items-center gap-2"
        @click="emit('clear-job')"
      >
        <i class="fa-solid fa-clock-rotate-left text-xs" aria-hidden="true"></i>
        <span>Xem lịch sử</span>
      </RouterLink>
    </div>
  </div>

  <div v-else class="mx-auto max-w-3xl space-y-5 py-2">
    <h2 class="text-center text-lg sm:text-xl font-bold tracking-wide text-foreground">
      {{ headerTitle }}
    </h2>

    <div class="studio-card p-5 sm:p-7 space-y-6">
      <!-- Order Meta Header -->
      <div class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs sm:text-sm text-muted">
        <span>Order</span>
        <span class="font-mono font-semibold text-amber-400">
          {{ job.order_code || job.id }}
        </span>
        <span>·</span>
        <span>Tool xử lý lần lượt từng order</span>
        <span
          v-if="job.server_throttled && isRunning"
          class="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300"
        >
          <i class="fa-solid fa-gauge-high text-[10px]"></i>
          Chống nghẽn tự động
        </span>
      </div>

      <!-- 4-Step Vertical Timeline -->
      <ol class="relative space-y-5 pl-1">
        <!-- Step 1 -->
        <li class="relative flex items-start gap-4">
          <div class="relative flex flex-col items-center">
            <span
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-colors"
              :class="
                stepState(1) === 'done'
                  ? 'bg-emerald-500 text-white'
                  : 'border border-border bg-surface text-muted'
              "
            >
              <i v-if="stepState(1) === 'done'" class="fa-solid fa-check"></i>
              <span v-else>1</span>
            </span>
            <span class="mt-1.5 h-8 w-px bg-border"></span>
          </div>
          <div class="min-w-0 pt-0.5">
            <p class="text-sm font-semibold text-foreground">Đã nhận đủ ảnh</p>
            <p class="mt-0.5 text-xs text-muted">Ảnh đã lên server an toàn.</p>
          </div>
        </li>

        <!-- Step 2 -->
        <li class="relative flex items-start gap-4">
          <div class="relative flex flex-col items-center">
            <span
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-all"
              :class="
                stepState(2) === 'done'
                  ? 'bg-emerald-500 text-white'
                  : stepState(2) === 'active'
                    ? 'border-2 border-amber-400 bg-amber-500/15 text-amber-300 ring-4 ring-amber-400/15'
                    : stepState(2) === 'error'
                      ? 'border-2 border-red-400 bg-red-500/15 text-red-300'
                      : 'border border-border bg-surface text-muted'
              "
            >
              <i v-if="stepState(2) === 'done'" class="fa-solid fa-check"></i>
              <i v-else-if="stepState(2) === 'error'" class="fa-solid fa-xmark"></i>
              <span v-else>2</span>
            </span>
            <span class="mt-1.5 h-11 w-px bg-border"></span>
          </div>
          <div class="min-w-0 flex-1 pt-0.5">
            <div class="flex flex-wrap items-center gap-2">
              <p
                class="text-sm font-semibold"
                :class="stepState(2) === 'active' ? 'text-amber-300' : 'text-foreground'"
              >
                Đang chuẩn bị order
              </p>
              <span
                v-if="status === 'queued' && job.queue_position > 0"
                class="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 tabular-nums"
              >
                <i class="fa-solid fa-hourglass-half text-[10px]"></i>
                Vị trí #{{ job.queue_position }}
                <template v-if="job.jobs_ahead > 0">
                  · {{ job.jobs_ahead }} đơn phía trước
                </template>
              </span>
            </div>
            <p class="mt-0.5 text-xs text-muted leading-relaxed">
              Hệ thống tải ảnh về và xếp order vào lượt xử lý.
              <br />
              Ghép lâu là do lượng order đông, không phải lỗi ảnh của bạn.
            </p>
            <div
              v-if="status === 'queued'"
              class="mt-2 flex flex-wrap items-center gap-3 text-xs"
            >
              <span v-if="job.estimated_wait_sec > 0" class="text-muted tabular-nums">
                Dự kiến khoảng ~{{ job.estimated_wait_sec }} giây
              </span>
              <button
                type="button"
                class="text-xs font-medium text-red-400 hover:text-red-300 underline underline-offset-2 disabled:opacity-50"
                :disabled="cancelBusy"
                @click="emit('cancel-job', job.id)"
              >
                {{ cancelBusy ? 'Đang hủy...' : 'Hủy đơn này (hoàn 100%)' }}
              </button>
            </div>
          </div>
        </li>

        <!-- Step 3 -->
        <li class="relative flex items-start gap-4">
          <div class="relative flex flex-col items-center">
            <span
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-all"
              :class="
                stepState(3) === 'done'
                  ? 'bg-emerald-500 text-white'
                  : stepState(3) === 'active'
                    ? 'border-2 border-primary bg-primary/15 text-primary ring-4 ring-primary/15'
                    : stepState(3) === 'error'
                      ? 'border-2 border-red-400 bg-red-500/15 text-red-300'
                      : 'border border-border bg-surface text-muted'
              "
            >
              <i v-if="stepState(3) === 'done'" class="fa-solid fa-check"></i>
              <i v-else-if="stepState(3) === 'active'" class="fa-solid fa-spinner fa-spin"></i>
              <i v-else-if="stepState(3) === 'error'" class="fa-solid fa-xmark"></i>
              <span v-else>3</span>
            </span>
            <span class="mt-1.5 h-8 w-px bg-border"></span>
          </div>
          <div class="min-w-0 pt-0.5">
            <p
              class="text-sm font-semibold"
              :class="stepState(3) === 'active' ? 'text-primary' : 'text-foreground'"
            >
              Đang ghép ảnh của bạn
            </p>
            <p class="mt-0.5 text-xs text-muted">
              Tool đọc thông tin từng ảnh và ghép thành ảnh tổng.
            </p>
          </div>
        </li>

        <!-- Step 4 -->
        <li class="relative flex items-start gap-4">
          <div class="relative flex flex-col items-center">
            <span
              class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-colors"
              :class="
                stepState(4) === 'done'
                  ? 'bg-emerald-500 text-white ring-4 ring-emerald-500/20'
                  : 'border border-border bg-surface text-muted'
              "
            >
              <i v-if="stepState(4) === 'done'" class="fa-solid fa-check"></i>
              <span v-else>4</span>
            </span>
          </div>
          <div class="min-w-0 pt-0.5">
            <p
              class="text-sm font-semibold"
              :class="stepState(4) === 'done' ? 'text-emerald-400' : 'text-foreground'"
            >
              Hoàn tất
            </p>
            <p class="mt-0.5 text-xs text-muted">Ảnh ghép sẵn sàng để tải về.</p>
          </div>
        </li>
      </ol>

      <!-- Error / Cancelled Banner -->
      <div
        v-if="isFailed || isCancelled"
        class="rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-xs sm:text-sm text-red-300 space-y-1"
      >
        <p class="font-semibold">
          <i class="fa-solid fa-circle-exclamation mr-1.5"></i>
          {{ isCancelled ? 'Đơn đã được hủy theo yêu cầu.' : job.error_message || 'Quá trình ghép ảnh gặp lỗi.' }}
        </p>
        <p class="text-xs text-red-200/80">
          Hệ thống đã tự động hoàn 100% lượt ghép / tiền ví VNĐ (nếu có trừ trước đó).
        </p>
      </div>

      <!-- Green Notice Callout -->
      <div
        v-if="isRunning"
        class="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-3 text-xs sm:text-sm text-emerald-300"
      >
        Bạn có thể đóng trang — order vẫn tiếp tục chạy. Vào mục
        <RouterLink
          to="/anh-da-ghep"
          class="font-semibold underline underline-offset-2 hover:text-emerald-200"
        >
          Ảnh đã ghép
        </RouterLink>
        để xem kết quả.
      </div>

      <!-- Elapsed Timer -->
      <div class="text-center text-xs sm:text-sm text-muted tabular-nums">
        {{ isDone ? 'Thời gian xử lý:' : 'Đã chờ:' }}
        <strong class="ml-1 font-mono text-foreground">{{ formattedElapsed }}</strong>
      </div>
    </div>

    <!-- Bottom CTA Button -->
    <div class="flex items-center justify-center gap-3">
      <button
        type="button"
        class="btn-secondary-ui px-5 py-2.5 text-sm font-medium"
        @click="emit('new-order')"
      >
        <i class="fa-solid fa-plus text-xs"></i>
        <span>{{ fromHub ? 'Ghép order mới' : 'Đóng & tiếp tục' }}</span>
      </button>
    </div>
  </div>
</template>
