<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { apiFetch } from '../../api/client.js';
import BaseModal from '../common/BaseModal.vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  slide: { type: Object, default: null },
  datadomeCookie: { type: String, default: '' },
  isAdmin: { type: Boolean, default: false },
});

const emit = defineEmits(['update:open', 'close', 'verified', 'reload-slide']);

const USER_GENERIC_ERR = 'Lỗi vui lòng thử lại sau';

const bgImgRef = ref(null);
const pieceImgRef = ref(null);
const trackRef = ref(null);
const thumbRef = ref(null);

const captchaId = ref('');
const yCoordinate = ref(0);
const bgSrc = ref('');
const pieceSrc = ref('');

const naturalW = ref(320);
const naturalH = ref(160);
const pieceNaturalW = ref(60);
const displayW = ref(320);

const dragging = ref(false);
const verifying = ref(false);
const reloading = ref(false);
const startClientX = ref(0);
const startMs = ref(0);
const currentPx = ref(0);
const maxTrackPx = ref(260);

const msgText = ref('');
const msgTone = ref('info'); // 'info' | 'err'
let reloadTimer = 0;

function formatErr(detail) {
  return props.isAdmin ? detail : USER_GENERIC_ERR;
}

function syncStageMetrics() {
  if (bgImgRef.value) {
    if (bgImgRef.value.naturalWidth) naturalW.value = bgImgRef.value.naturalWidth;
    if (bgImgRef.value.naturalHeight) naturalH.value = bgImgRef.value.naturalHeight;
    if (bgImgRef.value.clientWidth) displayW.value = bgImgRef.value.clientWidth;
  }
  if (pieceImgRef.value && pieceImgRef.value.naturalWidth) {
    pieceNaturalW.value = pieceImgRef.value.naturalWidth;
  }
}

const scaleFactor = computed(() => {
  const disp = displayW.value || 320;
  const nat = Math.max(1, naturalW.value || 320);
  return disp / nat;
});

const pieceStyle = computed(() => ({
  width: `${Math.round(pieceNaturalW.value * scaleFactor.value)}px`,
  top: `${Math.round(yCoordinate.value * scaleFactor.value)}px`,
  left: `${Math.round(currentPx.value)}px`,
}));

const thumbStyle = computed(() => ({
  left: `${2 + Math.round(currentPx.value)}px`,
}));

const fillStyle = computed(() => ({
  width: currentPx.value > 0 ? `${Math.round(currentPx.value + 22)}px` : '0px',
}));

const hintStyle = computed(() => ({
  opacity: dragging.value || currentPx.value > 4 ? '0' : '1',
}));

function resetSlider() {
  dragging.value = false;
  currentPx.value = 0;
}

function applySlidePayload(slide) {
  clearTimeout(reloadTimer);
  resetSlider();
  verifying.value = false;
  reloading.value = false;
  msgText.value = '';
  msgTone.value = 'info';
  if (!slide) return;

  captchaId.value = String(slide.captcha_id || '');
  yCoordinate.value = Number(slide.y_coordinate || 0);
  bgSrc.value = slide.bg_b64 ? `data:image/png;base64,${slide.bg_b64}` : '';
  pieceSrc.value = slide.puzzle_b64 ? `data:image/png;base64,${slide.puzzle_b64}` : '';

  nextTick(() => {
    syncStageMetrics();
  });
}

watch(
  () => [props.open, props.slide],
  ([isOpen, slide]) => {
    if (isOpen && slide) {
      applySlidePayload(slide);
    } else if (!isOpen) {
      clearTimeout(reloadTimer);
      detachGlobalDragListeners();
      resetSlider();
    }
  },
  { immediate: true }
);

function handleClose() {
  clearTimeout(reloadTimer);
  detachGlobalDragListeners();
  resetSlider();
  emit('update:open', false);
  emit('close');
}

function getClientX(ev) {
  if (ev.touches && ev.touches[0]) return ev.touches[0].clientX;
  if (ev.changedTouches && ev.changedTouches[0]) return ev.changedTouches[0].clientX;
  return ev.clientX;
}

function onDragStart(ev) {
  if (verifying.value || reloading.value || !captchaId.value) return;
  syncStageMetrics();
  const trackEl = trackRef.value;
  const thumbEl = thumbRef.value;
  if (!trackEl || !thumbEl) return;

  const trackRect = trackEl.getBoundingClientRect();
  const thumbW = thumbEl.offsetWidth || 40;
  const dispW = bgImgRef.value?.clientWidth || displayW.value || trackRect.width;
  const pieceW = pieceImgRef.value?.offsetWidth || Math.round(pieceNaturalW.value * scaleFactor.value) || 50;

  maxTrackPx.value = Math.max(40, Math.min(trackRect.width - thumbW - 4, dispW - pieceW));
  dragging.value = true;
  startClientX.value = getClientX(ev);
  startMs.value = Date.now();
  currentPx.value = 0;

  window.addEventListener('mousemove', onDragMove);
  window.addEventListener('touchmove', onDragMove, { passive: false });
  window.addEventListener('mouseup', onDragEnd);
  window.addEventListener('touchend', onDragEnd);
}

function onDragMove(ev) {
  if (!dragging.value) return;
  if (ev.cancelable) ev.preventDefault();
  const dx = getClientX(ev) - startClientX.value;
  currentPx.value = Math.max(0, Math.min(maxTrackPx.value, dx));
}

function detachGlobalDragListeners() {
  window.removeEventListener('mousemove', onDragMove);
  window.removeEventListener('touchmove', onDragMove);
  window.removeEventListener('mouseup', onDragEnd);
  window.removeEventListener('touchend', onDragEnd);
}

function onDragEnd() {
  if (!dragging.value) return;
  dragging.value = false;
  detachGlobalDragListeners();

  const moved = currentPx.value;
  const endMs = Date.now();
  if (moved < 8) {
    resetSlider();
    return;
  }
  submitVerify(moved, startMs.value, endMs);
}

async function reloadCaptcha() {
  if (reloading.value) return;
  clearTimeout(reloadTimer);
  reloading.value = true;
  verifying.value = false;
  msgTone.value = 'info';
  msgText.value = 'Đang tải mảnh ghép mới...';

  try {
    const res = await apiFetch('/api/garena/captcha/generate', {
      method: 'POST',
      json: { datadome_cookie: props.datadomeCookie || '' },
      silentErrorToast: true,
    });
    if (res.ok && res.captcha_id) {
      applySlidePayload(res);
      emit('reload-slide', res);
    } else {
      msgTone.value = 'err';
      msgText.value = formatErr(res.message || res.error || 'Không tải được ảnh mới.');
      resetSlider();
    }
  } catch (err) {
    msgTone.value = 'err';
    msgText.value = formatErr(`Lỗi kết nối: ${err?.message || 'Không xác định'}`);
    resetSlider();
  } finally {
    reloading.value = false;
  }
}

async function submitVerify(displayOffsetX, dragStartMs, dragEndMs) {
  syncStageMetrics();
  const dispW = bgImgRef.value?.clientWidth || displayW.value || 320;
  const natW = Math.max(1, naturalW.value || 320);
  const naturalX = Math.round((displayOffsetX * natW) / Math.max(1, dispW));

  verifying.value = true;
  msgTone.value = 'info';
  msgText.value = 'Đang xác thực mảnh ghép...';

  try {
    const res = await apiFetch('/api/garena/captcha/verify', {
      method: 'POST',
      json: {
        captcha_id: captchaId.value,
        x_pixels: naturalX,
        start_ms: dragStartMs,
        end_ms: dragEndMs,
        datadome_cookie: props.datadomeCookie || '',
      },
      silentErrorToast: true,
    });

    if (res.ok && res.captcha_token) {
      const token = res.captcha_token;
      handleClose();
      emit('verified', token);
      return;
    }

    msgTone.value = 'err';
    msgText.value = formatErr(res.message || res.error || 'Vị trí kéo chưa khớp, đang tải lại...');
    reloadTimer = window.setTimeout(() => {
      reloadCaptcha();
    }, 650);
  } catch (err) {
    msgTone.value = 'err';
    msgText.value = formatErr(`Lỗi xác thực: ${err?.message || 'Không xác định'}`);
    resetSlider();
  } finally {
    verifying.value = false;
  }
}

onBeforeUnmount(() => {
  clearTimeout(reloadTimer);
  detachGlobalDragListeners();
});
</script>

<template>
  <BaseModal :open="open" :close-on-backdrop="false" @close="handleClose">
    <template #header>
      <h3 class="text-base font-bold text-foreground flex items-center gap-2">
        <i class="fa-solid fa-puzzle-piece text-primary"></i>
        <span>Xác Thực Garena SlideCaptcha</span>
      </h3>
    </template>

    <div class="space-y-3">
      <p class="hint-xs">
        Kéo thanh trượt bên dưới sao cho mảnh ghép khớp đúng vị trí trên hình để hoàn tất đăng nhập.
      </p>

      <div class="slide-cap-stage">
        <img
          v-if="bgSrc"
          ref="bgImgRef"
          :src="bgSrc"
          class="slide-cap-bg"
          alt="SlideCaptcha Background"
          draggable="false"
          @load="syncStageMetrics"
        />
        <img
          v-if="pieceSrc"
          ref="pieceImgRef"
          :src="pieceSrc"
          class="slide-cap-piece"
          :style="pieceStyle"
          alt="Puzzle Piece"
          draggable="false"
          @load="syncStageMetrics"
        />
      </div>

      <div ref="trackRef" class="slide-cap-track">
        <div class="slide-cap-fill" :style="fillStyle"></div>
        <div class="slide-cap-hint" :style="hintStyle">
          Kéo sang phải để ghép hình <i class="fa-solid fa-arrow-right ml-1.5 text-xs"></i>
        </div>
        <div
          ref="thumbRef"
          class="slide-cap-thumb"
          :style="thumbStyle"
          role="slider"
          aria-label="Kéo mảnh ghép"
          @mousedown.prevent="onDragStart"
          @touchstart.prevent="onDragStart"
        >
          <i
            class="fa-solid text-sm"
            :class="verifying || reloading ? 'fa-spinner fa-spin' : 'fa-arrow-right'"
          ></i>
        </div>
      </div>

      <div
        class="hint-xs font-semibold min-h-[18px] flex items-center gap-1.5"
        :class="msgTone === 'err' ? 'text-[var(--error-strong)]' : 'text-primary'"
      >
        <template v-if="msgText">
          <i
            class="fa-solid"
            :class="msgTone === 'err' ? 'fa-circle-exclamation' : 'fa-spinner fa-spin'"
          ></i>
          <span>{{ msgText }}</span>
        </template>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="btn-outline-sm"
        :disabled="reloading || verifying"
        @click="reloadCaptcha"
      >
        <i class="fa-solid fa-rotate" :class="{ 'fa-spin': reloading }"></i>
        <span>Đổi ảnh khác</span>
      </button>
      <button type="button" class="btn-outline-sm" @click="handleClose">
        <span>Huỷ</span>
      </button>
    </template>
  </BaseModal>
</template>
