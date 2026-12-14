<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '../stores/auth.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useStudioStore } from '../stores/studio.js';
import { useUiStore } from '../stores/ui.js';
import { apiFetch } from '../api/client.js';
import { normalizeVi } from '../utils/formatters.js';

const router = useRouter();
const authStore = useAuthStore();
const catalogStore = useCatalogStore();
const studioStore = useStudioStore();
const ui = useUiStore();

const EVO_LEVEL_OPTIONS = [
  { val: 1, label: 'Bậc I' },
  { val: 2, label: 'Bậc II' },
  { val: 3, label: 'Bậc III' },
  { val: 4, label: 'Bậc IV' },
  { val: 5, label: 'Bậc V' },
];

function selectDefaultMinEvo(levelVal) {
  studioStore.setMinEvoLevel(levelVal, { syncOpt: true });
}

const FORMAT_OPTIONS = [
  { val: 'jpg', label: 'JPG' },
  { val: 'webp', label: 'WEBP' },
  { val: 'png', label: 'PNG' },
];

const CARD_WIDTH_OPTIONS = [
  { val: 190, label: '190px · Nhanh' },
  { val: 225, label: '225px · HD' },
  { val: 270, label: '270px · Nét' },
];

// Admin Kill Effects Manager State
const effSearchQuery = ref('');
const customEffectName = ref('');
const uploadingEffects = ref(false);
const uploadProgressText = ref('');
const effFileInputRef = ref(null);

const filteredEffects = computed(() => {
  const qNorm = normalizeVi(effSearchQuery.value);
  const list = catalogStore.effects || [];
  if (!qNorm) return list;
  return list.filter((ef) => {
    const hay = ef._searchNorm || normalizeVi(`${ef.name || ''} ${ef.hero || ''} ${ef.id || ''}`);
    return hay.includes(qNorm);
  });
});

function handleSaveConfig() {
  studioStore.saveSettings();
  ui.showToast('Đã lưu cấu hình mặc định thành công.');
}

function toggleLightroom() {
  studioStore.cfg.lightroom = !studioStore.cfg.lightroom;
}

const canUseLightroomUi = computed(() => authStore.isAdmin || studioStore.serverPosterDefaults?.editor_color_enabled === true);
const isLightroomHiddenFromUsers = computed(() => authStore.isAdmin && studioStore.serverPosterDefaults?.editor_color_enabled !== true);

function resetLightroomDefaults() {
  studioStore.cfg.lightroom = true;
  studioStore.cfg.exposureEv = 0.4;
  studioStore.cfg.saturationPct = 30;
}

// ─── Lightroom Live Canvas Preview ───────────────────────────────────────────
const sampleSkin = computed(() => (catalogStore.skins || []).find((s) => s?.image) || null);
const lrOrigCanvasRef = ref(null);
const lrGradedCanvasRef = ref(null);
let lrSampleImg = null;
const savingServerLr = ref(false);

// Bảng tra cứu sRGB -> Linear (256 phần tử).
const LR_S2L_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  LR_S2L_LUT[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

// Bảng tra cứu Linear -> sRGB (4096 bước + biên).
const LR_L2S_SIZE = 4096;
const LR_L2S_LUT = new Uint8Array(4097);
for (let i = 0; i <= LR_L2S_SIZE; i++) {
  const lin = i / LR_L2S_SIZE;
  const out = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
  LR_L2S_LUT[i] = Math.round(Math.max(0, Math.min(1, out)) * 255);
}

// Copy chính xác công thức Lightroom 2018 (PV4 — Linear ProPhoto RGB) từ
// backend src/processor/constants.js.
function applyLightroom2018ToRgbaData(data, exposureEv, saturationPct) {
  const ev = Number(exposureEv ?? 0);
  const sat = Number(saturationPct ?? 0);
  const doExp = Math.abs(ev) > 0.001;
  const doSat = Math.abs(sat) > 0.1;
  if (!doExp && !doSat) return;

  const expA = doExp ? Math.pow(2.0, 1.5 * ev) : 1.0;
  const expAm1 = expA - 1.0;
  const satFactor = doSat ? Math.max(0.0, 1.0 + (sat / 100.0) * 1.05) : 1.0;

  for (let i = 0; i < data.length; i += 4) {
    const r = LR_S2L_LUT[data[i]];
    const g = LR_S2L_LUT[data[i + 1]];
    const b = LR_S2L_LUT[data[i + 2]];

    // Linear sRGB (D65) -> Linear ProPhoto RGB (D50)
    let pr = 0.529317 * r + 0.330092 * g + 0.140588 * b;
    let pg = 0.098368 * r + 0.873465 * g + 0.028169 * b;
    let pb = 0.016879 * r + 0.117663 * g + 0.865457 * b;

    if (doExp) {
      pr = pr <= 0 ? 0 : pr >= 1 ? 1 : (expA * pr) / (1.0 + expAm1 * pr);
      pg = pg <= 0 ? 0 : pg >= 1 ? 1 : (expA * pg) / (1.0 + expAm1 * pg);
      pb = pb <= 0 ? 0 : pb >= 1 ? 1 : (expA * pb) / (1.0 + expAm1 * pb);
    }

    if (doSat) {
      const y = 0.2880402 * pr + 0.7118741 * pg + 0.0000857 * pb;
      pr = y + (pr - y) * satFactor; if (pr < 0) pr = 0;
      pg = y + (pg - y) * satFactor; if (pg < 0) pg = 0;
      pb = y + (pb - y) * satFactor; if (pb < 0) pb = 0;
    }

    // Linear ProPhoto (D50) -> Linear sRGB (D65)
    const sr = 2.034193 * pr - 0.727420 * pg - 0.306766 * pb;
    const sg = -0.228811 * pr + 1.231729 * pg - 0.002922 * pb;
    const sb = -0.008565 * pr - 0.153273 * pg + 1.161839 * pb;

    data[i] = LR_L2S_LUT[sr <= 0 ? 0 : sr >= 1 ? LR_L2S_SIZE : (sr * LR_L2S_SIZE + 0.5) | 0];
    data[i + 1] = LR_L2S_LUT[sg <= 0 ? 0 : sg >= 1 ? LR_L2S_SIZE : (sg * LR_L2S_SIZE + 0.5) | 0];
    data[i + 2] = LR_L2S_LUT[sb <= 0 ? 0 : sb >= 1 ? LR_L2S_SIZE : (sb * LR_L2S_SIZE + 0.5) | 0];
  }
}

function renderLightroomSample() {
  const origCanvas = lrOrigCanvasRef.value;
  const gradedCanvas = lrGradedCanvasRef.value;
  if (!origCanvas || !gradedCanvas || !lrSampleImg) return;

  const w = 180;
  const h = Math.round((w * 539) / 382);
  origCanvas.width = w;
  origCanvas.height = h;
  gradedCanvas.width = w;
  gradedCanvas.height = h;

  const origCtx = origCanvas.getContext('2d');
  const gradedCtx = gradedCanvas.getContext('2d');
  if (!origCtx || !gradedCtx) return;

  origCtx.drawImage(lrSampleImg, 0, 0, w, h);

  if (studioStore.cfg.lightroom) {
    const srcData = origCtx.getImageData(0, 0, w, h);
    applyLightroom2018ToRgbaData(srcData.data, studioStore.cfg.exposureEv, studioStore.cfg.saturationPct);
    gradedCtx.putImageData(srcData, 0, 0);
  } else {
    gradedCtx.drawImage(lrSampleImg, 0, 0, w, h);
  }
}

watch(
  sampleSkin,
  (skin) => {
    if (!skin?.image) {
      lrSampleImg = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      lrSampleImg = img;
      nextTick(() => renderLightroomSample());
    };
    img.onerror = () => {
      lrSampleImg = null;
    };
    img.src = skin.image;
  },
  { immediate: true }
);

watch(
  () => [studioStore.cfg.lightroom, studioStore.cfg.exposureEv, studioStore.cfg.saturationPct],
  () => renderLightroomSample()
);

async function handleSaveServerLightroom() {
  if (savingServerLr.value) return;
  savingServerLr.value = true;
  try {
    const res = await apiFetch('/api/admin/poster-defaults', {
      method: 'POST',
      json: {
        lightroom_enabled: Boolean(studioStore.cfg.lightroom),
        exposure_ev: Number(studioStore.cfg.exposureEv),
        saturation_pct: Number(studioStore.cfg.saturationPct),
      },
    });
    if (res.ok) {
      studioStore.applyServerPosterDefaults(res.defaults, { force: true });
      ui.showToast('Đã lưu cấu hình Lightroom mặc định cho toàn hệ thống.');
    } else {
      ui.showToast(res.error || 'Không thể lưu cấu hình mặc định toàn Server.');
    }
  } finally {
    savingServerLr.value = false;
  }
}

async function handleEffectFilesSelected(e) {
  const files = Array.from(e.target.files || []).filter((f) => f && f.type?.startsWith('image/'));
  if (files.length === 0) return;

  uploadingEffects.value = true;
  let successCount = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      uploadProgressText.value = `Đang tải lên (${i + 1}/${files.length}): ${file.name}`;
      const stem = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      const nameToUse =
        files.length === 1 && customEffectName.value.trim()
          ? customEffectName.value.trim()
          : stem || `Hiệu ứng mới ${i + 1}`;

      const buf = await file.arrayBuffer();
      const res = await catalogStore.uploadAsset({
        queryParams: { kind: 'effect', name: nameToUse },
        arrayBuffer: buf,
      });
      if (res.ok) successCount++;
    }

    if (successCount > 0) {
      customEffectName.value = '';
      ui.showToast(`Đã thêm ${successCount} hiệu ứng hạ vào Kho.`);
    } else {
      ui.showToast('Không thể tải ảnh hiệu ứng lên.');
    }
  } finally {
    uploadingEffects.value = false;
    uploadProgressText.value = '';
    if (effFileInputRef.value) effFileInputRef.value.value = '';
  }
}

async function handleRenameEffect(ef) {
  const nextName = await ui.promptInput({
    title: 'Đổi tên hiệu ứng hạ',
    label: 'Tên hiệu ứng hiển thị và từ khoá nhận diện tướng',
    initialValue: ef.name || '',
    placeholder: 'VD: Hạ Nakroth Thứ Nguyên Vệ Thần',
    confirmLabel: 'Lưu tên',
  });
  if (nextName === null) return;
  const trimmed = String(nextName).trim();
  if (!trimmed || trimmed === ef.name) return;

  const res = await catalogStore.updateEffect(ef.id, trimmed);
  if (res.ok) {
    ui.showToast(`Đã đổi tên thành "${trimmed}".`);
  } else {
    ui.showToast(res.error || 'Không thể đổi tên hiệu ứng.');
  }
}

async function handleDeleteEffect(ef) {
  const res = await ui.runConfirmedAction({
    title: 'Xoá hiệu ứng hạ',
    message: `Xoá hiệu ứng "${ef.name}" khỏi Kho hệ thống?`,
    confirmLabel: 'Xoá hiệu ứng',
    danger: true,
    onExecute: () => catalogStore.deleteEffect(ef.id),
  });
  if (res && res.ok && !res.cancelled) {
    ui.showToast('Đã xoá hiệu ứng hạ khỏi Kho.');
  }
}

onMounted(() => {
  if (authStore.isAdmin && catalogStore.effects.length === 0 && !catalogStore.loading) {
    catalogStore.fetchCatalog();
  }
  if ((catalogStore.skins || []).length === 0) {
    catalogStore.fetchCatalog();
  }
});
</script>

<template>
  <div class="space-y-5 page-enter max-w-5xl">
    <!-- Page Header (Single H1, text-xl font-semibold) -->
    <div>
      <h1 class="text-xl font-semibold text-foreground">Cấu hình hệ thống</h1>
      <p class="hint-xs mt-1">
        Tuỳ chỉnh thông số xuất ảnh mặc định, bộ lọc màu Lightroom, kho hiệu ứng hạ và bảo mật tài khoản
      </p>
    </div>

    <!-- Card 1: Default Studio Configuration -->
    <section class="studio-card p-5 sm:p-6 space-y-5">
      <div class="pb-3.5 border-b border-border">
        <h2 class="text-base font-semibold text-foreground">Cấu hình ghép & xuất ảnh mặc định</h2>
        <p class="hint-xs mt-0.5">Áp dụng tự động cho mọi phiên ghép ảnh trên thiết bị này</p>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-5">
        <!-- Min EVO Level -->
        <div class="space-y-2">
          <div>
            <label class="lbl-sm !mb-0.5">Bậc Tiến Hoá (EVO) tối thiểu tự giữ lại</label>
            <p class="hint-xs">
              Thẻ EVO dưới bậc này sẽ tự động ẩn khi quét, trừ khi bật giữ EVO bậc thấp ở màn ghép.
            </p>
          </div>
          <div class="seg-track !grid grid-cols-5">
            <button
              v-for="opt in EVO_LEVEL_OPTIONS"
              :key="opt.val"
              type="button"
              class="mode-tab-btn !px-1 !text-xs"
              :class="{ active: Number(studioStore.cfg.minEvoLevel) === opt.val }"
              @click="selectDefaultMinEvo(opt.val)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <!-- Export Image Format -->
        <div class="space-y-2">
          <div>
            <label class="lbl-sm !mb-0.5">Định dạng tệp ảnh xuất ra</label>
            <p class="hint-xs">
              JPG nhẹ tương thích · WEBP nén cao · PNG nguyên bản không nén.
            </p>
          </div>
          <div class="seg-track !grid grid-cols-3">
            <button
              v-for="opt in FORMAT_OPTIONS"
              :key="opt.val"
              type="button"
              class="mode-tab-btn !text-xs"
              :class="{ active: studioStore.cfg.format === opt.val }"
              @click="studioStore.cfg.format = opt.val"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <!-- Card Resolution Width -->
        <div class="space-y-2 md:col-span-2">
          <div>
            <label class="lbl-sm !mb-0.5">Độ phân giải chiều ngang mỗi thẻ Skin</label>
            <p class="hint-xs">
              Mức 225px cho độ sắc nét cân bằng dung lượng tốt nhất khi gửi qua Zalo và Messenger.
            </p>
          </div>
          <div class="seg-track !grid grid-cols-3 max-w-md">
            <button
              v-for="opt in CARD_WIDTH_OPTIONS"
              :key="opt.val"
              type="button"
              class="mode-tab-btn !px-1.5 !text-xs"
              :class="{ active: Number(studioStore.cfg.cardWidth) === opt.val }"
              @click="studioStore.cfg.cardWidth = opt.val"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <!-- Lightroom Color Grading Section (Switch row per choice-controls.md) -->
      <div v-if="canUseLightroomUi" class="gg-sub-form space-y-4">
        <div class="flex items-start justify-between gap-3 flex-wrap">
          <div class="flex items-center gap-3 min-w-0 flex-1">
            <button
              id="lightroom-switch"
              type="button"
              role="switch"
              class="ui-switch"
              :aria-checked="Boolean(studioStore.cfg.lightroom)"
              @click="toggleLightroom"
            >
              <span class="ui-switch-thumb"></span>
            </button>
            <div class="min-w-0 cursor-pointer select-none" @click="toggleLightroom">
              <div class="text-sm font-medium text-foreground">
                Bộ lọc màu Lightroom (Tăng sáng & tươi màu Ảnh)
                <span
                  v-if="isLightroomHiddenFromUsers"
                  class="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-500 align-middle"
                >
                  Đang ẩn với User
                </span>
              </div>
              <div class="hint-xs">
                Cân chỉnh độ phơi sáng và độ rực màu trực tiếp khi xuất ảnh HD
              </div>
            </div>
          </div>

          <button
            type="button"
            class="btn-outline-sm !min-h-[32px] !px-3 !text-xs"
            @click="resetLightroomDefaults"
          >
            <span>Đặt lại chuẩn (+0.4 EV / +30%)</span>
          </button>
        </div>

        <div
          class="grid grid-cols-1 sm:grid-cols-2 gap-4 transition-opacity"
          :class="{ 'opacity-45 pointer-events-none': !studioStore.cfg.lightroom }"
        >
          <!-- Exposure EV Slider -->
          <div class="space-y-2">
            <div class="row-between text-xs">
              <label for="cfg-exposure-range" class="font-medium text-foreground">
                Độ phơi sáng (Exposure EV)
              </label>
              <span class="det-chip !py-0.5 !px-2 !text-xs">
                {{ Number(studioStore.cfg.exposureEv) >= 0 ? '+' : '' }}{{ Number(studioStore.cfg.exposureEv).toFixed(2) }} EV
              </span>
            </div>
            <input
              id="cfg-exposure-range"
              v-model.number="studioStore.cfg.exposureEv"
              type="range"
              min="-0.5"
              max="1.2"
              step="0.05"
              class="w-full"
            />
          </div>

          <!-- Saturation Pct Slider -->
          <div class="space-y-2">
            <div class="row-between text-xs">
              <label for="cfg-sat-range" class="font-medium text-foreground">
                Độ bão hoà màu (Saturation)
              </label>
              <span class="det-chip !py-0.5 !px-2 !text-xs">
                {{ Number(studioStore.cfg.saturationPct) >= 0 ? '+' : '' }}{{ studioStore.cfg.saturationPct }}%
              </span>
            </div>
            <input
              id="cfg-sat-range"
              v-model.number="studioStore.cfg.saturationPct"
              type="range"
              min="-30"
              max="80"
              step="5"
              class="w-full"
            />
          </div>
        </div>

        <!-- Live Canvas Preview: Ảnh gốc ↔ Sau Lightroom -->
        <div class="flex items-start gap-3 flex-wrap">
          <div class="flex flex-col items-center gap-1.5">
            <span class="text-[11px] font-medium text-muted">Ảnh gốc</span>
            <canvas
              ref="lrOrigCanvasRef"
              class="rounded-lg border border-border bg-muted/20"
              style="width: 110px; aspect-ratio: 382 / 539;"
            ></canvas>
          </div>
          <div class="flex flex-col items-center gap-1.5">
            <span class="text-[11px] font-medium text-muted">
              Sau Lightroom ({{
                studioStore.cfg.lightroom
                  ? `${Number(studioStore.cfg.exposureEv) >= 0 ? '+' : ''}${Number(studioStore.cfg.exposureEv).toFixed(2)} EV / ${Number(studioStore.cfg.saturationPct) >= 0 ? '+' : ''}${studioStore.cfg.saturationPct}%`
                  : 'Đang tắt'
              }})
            </span>
            <canvas
              ref="lrGradedCanvasRef"
              class="rounded-lg border border-border bg-muted/20"
              style="width: 110px; aspect-ratio: 382 / 539;"
            ></canvas>
          </div>
        </div>
      </div>

      <div class="pt-1 flex justify-end gap-2 flex-wrap">
        <button
          v-if="authStore.isAdmin"
          type="button"
          class="btn-outline-sm"
          :disabled="savingServerLr"
          @click="handleSaveServerLightroom"
        >
          <i
            class="fa-solid text-xs"
            :class="savingServerLr ? 'fa-spinner fa-spin' : 'fa-server'"
          ></i>
          <span>Lưu Lightroom mặc định toàn Server</span>
        </button>
        <button type="button" class="btn-merge-gold" @click="handleSaveConfig">
          <span>Lưu cấu hình mặc định</span>
        </button>
      </div>
    </section>

    <!-- Card 2 (Admin-only): Kill Effects Manager -->
    <section
      v-if="authStore.isAdmin"
      class="studio-card p-5 sm:p-6 space-y-4"
    >
      <div class="row-between flex-wrap gap-3 pb-3.5 border-b border-border">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-base font-semibold text-foreground">Quản lý Kho Hiệu ứng hạ</h2>
            <span class="det-chip">{{ catalogStore.effects.length }}</span>
          </div>
          <p class="hint-xs mt-0.5">
            Tải lên một hoặc nhiều ảnh hiệu ứng hạ cùng lúc, đổi tên gợi ý tướng hoặc xoá mẫu cũ
          </p>
        </div>
      </div>

      <!-- Multi-file Upload Box -->
      <div class="gg-sub-form space-y-3">
        <div class="text-xs font-medium text-foreground">
          Thêm ảnh Hiệu ứng hạ mới (hỗ trợ chọn nhiều tệp cùng lúc)
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <input
            v-model="customEffectName"
            type="text"
            placeholder="Tên hiệu ứng (tuỳ chọn khi tải 1 ảnh, để trống lấy theo tên tệp)"
            class="hub-input-sm flex-1 min-w-[220px]"
            :disabled="uploadingEffects"
          />

          <label
            class="btn-outline-sm !min-h-[38px] md:!min-h-[36px] cursor-pointer"
            :class="{ 'opacity-50 pointer-events-none': uploadingEffects }"
          >
            <i
              class="fa-solid text-xs"
              :class="uploadingEffects ? 'fa-spinner fa-spin' : 'fa-arrow-up-from-bracket'"
            ></i>
            <span>{{ uploadingEffects ? 'Đang tải...' : 'Chọn ảnh tải lên' }}</span>
            <input
              ref="effFileInputRef"
              type="file"
              accept="image/*"
              multiple
              class="hidden"
              :disabled="uploadingEffects"
              @change="handleEffectFilesSelected"
            />
          </label>
        </div>
        <div v-if="uploadProgressText" class="text-xs text-primary font-medium">
          {{ uploadProgressText }}
        </div>
      </div>

      <!-- Search Filter -->
      <div class="row-between flex-wrap gap-2.5">
        <div class="relative flex-1 min-w-[220px] max-w-sm">
          <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs text-muted">
            <i class="fa-solid fa-magnifying-glass"></i>
          </span>
          <input
            v-model="effSearchQuery"
            type="text"
            placeholder="Tìm hiệu ứng theo tên hoặc tướng..."
            class="hub-input-sm !pl-8 !pr-8"
          />
          <span v-if="effSearchQuery" class="absolute inset-y-0 right-2.5 flex items-center">
            <button
              type="button"
              class="relative before:absolute before:-inset-2 text-muted hover:text-foreground text-xs"
              aria-label="Xoá từ khoá tìm kiếm"
              @click="effSearchQuery = ''"
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </span>
        </div>
        <span class="text-xs text-muted tabular-nums">
          Hiển thị <strong class="text-foreground font-medium">{{ filteredEffects.length }}</strong> hiệu ứng
        </span>
      </div>

      <!-- Effects Grid -->
      <div v-if="filteredEffects.length === 0" class="py-10 text-center text-xs text-muted">
        Không tìm thấy hiệu ứng nào khớp từ khoá.
      </div>

      <div v-else class="mini-effects-grid !max-h-[400px] pr-1">
        <div
          v-for="ef in filteredEffects"
          :key="ef.id"
          class="mini-eff-card !cursor-default flex flex-col"
        >
          <img
            :src="`${ef.image}?w=240`"
            :alt="ef.name"
            loading="lazy"
            decoding="async"
          />
          <div :title="ef.name">{{ ef.name }}</div>
          <div class="flex gap-1.5 px-2 pb-2 mt-auto">
            <button
              type="button"
              class="lib-act-btn"
              title="Đổi tên hiệu ứng"
              @click="handleRenameEffect(ef)"
            >
              Sửa
            </button>
            <button
              type="button"
              class="lib-act-btn danger"
              title="Xoá hiệu ứng"
              @click="handleDeleteEffect(ef)"
            >
              Xoá
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Card 3: Security & Password Shortcut -->
    <section class="studio-card p-5 row-between flex-wrap gap-4">
      <div class="flex items-start gap-3.5">
        <div class="w-10 h-10 rounded-xl bg-primary-light text-primary flex items-center justify-center text-sm shrink-0">
          <i class="fa-solid fa-shield-halved"></i>
        </div>
        <div>
          <h2 class="text-base font-semibold text-foreground">Bảo mật tài khoản & mật khẩu</h2>
          <p class="hint-xs mt-0.5">
            Đổi mật khẩu đăng nhập cá nhân, kiểm tra danh sách thiết bị đang hoạt động và đăng xuất từ xa
          </p>
        </div>
      </div>

      <button
        type="button"
        class="btn-outline-sm"
        @click="router.push('/tai-khoan')"
      >
        <span>Quản lý tài khoản</span>
        <i class="fa-solid fa-arrow-right text-[11px]"></i>
      </button>
    </section>
  </div>
</template>
