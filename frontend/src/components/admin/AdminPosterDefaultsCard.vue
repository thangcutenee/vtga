<script setup>
import { onMounted, reactive, ref } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useAuthStore } from '../../stores/auth.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';

const authStore = useAuthStore();
const studioStore = useStudioStore();
const ui = useUiStore();

const loading = ref(false);
const saving = ref(false);
const dirty = ref(false);
const updatedAt = ref('');

const smtpInfo = reactive({
  loaded: false,
  configured: false,
  host: '',
  port: 465,
  secure: true,
  user: '',
  from: '',
  from_name: '',
});
const smtpTestTo = ref('');
const smtpTesting = ref(false);
const smtpTestMsg = ref('');
const smtpTestOk = ref(false);

const form = reactive({
  row_gap_px: 24,
  block_gap_px: 9,
  tlt_gap_px: 24,
  outer_margin_px: 12,
  top_badge_scale: 60,
  editor_color_enabled: false,
});

function syncFromPayload(def) {
  if (!def || typeof def !== 'object') return;
  form.row_gap_px = Number(def.row_gap_px ?? 24);
  form.block_gap_px = Number(def.block_gap_px ?? 9);
  form.tlt_gap_px = Number(def.tlt_gap_px ?? 24);
  form.outer_margin_px = Number(def.outer_margin_px ?? 12);
  form.top_badge_scale = Number(def.top_badge_scale ?? 60);
  form.editor_color_enabled = def.editor_color_enabled === true;
  updatedAt.value = def.updated_at ? new Date(def.updated_at).toLocaleString('vi-VN') : '';
}

async function fetchDefaults() {
  loading.value = true;
  try {
    const res = await apiFetch('/api/admin/poster-defaults', {
      method: 'GET',
      silentErrorToast: true,
    });
    if (res?.ok && res.defaults) {
      syncFromPayload(res.defaults);
      dirty.value = false;
    }
  } finally {
    loading.value = false;
  }
}

async function fetchSmtpStatus() {
  try {
    const res = await apiFetch('/api/admin/smtp/status', {
      method: 'GET',
      silentErrorToast: true,
    });
    if (res?.ok && res.smtp) {
      const s = res.smtp;
      smtpInfo.configured = Boolean(s.configured);
      smtpInfo.host = s.host || '';
      smtpInfo.port = Number(s.port ?? 465);
      smtpInfo.secure = s.secure !== false;
      smtpInfo.user = s.user || '';
      smtpInfo.from = s.from || '';
      smtpInfo.from_name = s.from_name || '';
      smtpInfo.loaded = true;
      if (!smtpTestTo.value) {
        smtpTestTo.value = authStore.user?.email || res.smtp.from || 'admin@vtga.click';
      }
    }
  } catch {
    // bỏ qua lỗi tải trạng thái SMTP
  }
}

async function handleSendTestEmail() {
  if (smtpTesting.value) return;
  const to = String(smtpTestTo.value || '').trim();
  if (!to || !to.includes('@')) {
    ui.showToast('Vui lòng nhập email nhận thư thử hợp lệ.');
    return;
  }
  smtpTesting.value = true;
  smtpTestMsg.value = '';
  try {
    const res = await apiFetch('/api/admin/smtp/test', {
      method: 'POST',
      json: { to },
      silentErrorToast: true,
    });
    if (res?.ok) {
      smtpTestOk.value = true;
      smtpTestMsg.value =
        'Đã gửi mail test thành công tới ' +
        res.to +
        ' (' +
        (res.provider || 'smtp') +
        '). Hãy kiểm tra hộp thư (và mục Spam).';
      ui.showToast('Đã gửi mail test thành công!');
    } else {
      smtpTestOk.value = false;
      smtpTestMsg.value = res?.error || 'Không gửi được mail test.';
      ui.showToast(smtpTestMsg.value);
    }
  } catch {
    smtpTestOk.value = false;
    smtpTestMsg.value = 'Không gửi được mail test.';
    ui.showToast(smtpTestMsg.value);
  } finally {
    smtpTesting.value = false;
  }
}

function resetFactoryValues() {
  form.row_gap_px = 24;
  form.block_gap_px = 9;
  form.tlt_gap_px = 24;
  form.outer_margin_px = 12;
  form.top_badge_scale = 60;
  form.editor_color_enabled = false;
  dirty.value = true;
}

async function handleSave() {
  if (saving.value) return;
  saving.value = true;
  try {
    const res = await apiFetch('/api/admin/poster-defaults', {
      method: 'POST',
      json: {
        row_gap_px: Number(form.row_gap_px),
        block_gap_px: Number(form.block_gap_px),
        tlt_gap_px: Number(form.tlt_gap_px),
        outer_margin_px: Number(form.outer_margin_px),
        top_badge_scale: Number(form.top_badge_scale),
        editor_color_enabled: Boolean(form.editor_color_enabled),
      },
      silentErrorToast: true,
    });
    if (res?.ok && res.defaults) {
      syncFromPayload(res.defaults);
      dirty.value = false;
      authStore.setPosterDefaults(res.defaults);
      studioStore.applyServerPosterDefaults(res.defaults, { force: true });
      ui.showToast('Đã lưu mặc định Khoảng cách & Cỡ huy hiệu Top cho toàn server.');
    } else {
      ui.showToast(res?.error || 'Không thể lưu mặc định ảnh.');
    }
  } finally {
    saving.value = false;
  }
}

async function toggleEditorColorEnabled() {
  if (saving.value) return;
  form.editor_color_enabled = !form.editor_color_enabled;
  saving.value = true;
  try {
    const res = await apiFetch('/api/admin/poster-defaults', {
      method: 'POST',
      json: { editor_color_enabled: Boolean(form.editor_color_enabled) },
      silentErrorToast: true,
    });
    if (res?.ok && res.defaults) {
      syncFromPayload(res.defaults);
      dirty.value = false;
      authStore.setPosterDefaults(res.defaults);
      studioStore.applyServerPosterDefaults(res.defaults, { force: true });
      ui.showToast(
        form.editor_color_enabled
          ? 'Đã bật nút Chỉnh màu trong trang Sửa vị trí.'
          : 'Đã tắt nút Chỉnh màu trong trang Sửa vị trí.'
      );
    } else {
      form.editor_color_enabled = !form.editor_color_enabled;
      ui.showToast(res?.error || 'Không thể lưu mặc định ảnh.');
    }
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  fetchDefaults();
  fetchSmtpStatus();
});
</script>

<template>
  <div class="studio-card p-4 sm:p-5 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h2 class="text-sm sm:text-base font-semibold text-foreground">
          <i class="fa-solid fa-ruler-combined text-primary mr-1.5 text-xs"></i>
          Mặc định Khoảng cách (px) &amp; Cỡ huy hiệu Top (%) toàn server
        </h2>
        <p class="hint-xs mt-0.5">
          Lưu tại đây sẽ tự động cập nhật mặc định cho mọi tài khoản trên hệ thống (người dùng vẫn có thể kéo chỉnh tạm trong trình sửa).
          <span v-if="updatedAt" class="text-foreground/80 ml-1">· Cập nhật: {{ updatedAt }}</span>
        </p>
      </div>

      <button
        type="button"
        class="btn-outline-sm !min-h-8 !px-2.5 !text-xs shrink-0"
        :disabled="loading"
        title="Tải lại cấu hình"
        @click="fetchDefaults"
      >
        <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': loading }"></i>
      </button>
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
      <label class="flex flex-col gap-1.5 bg-background border border-border rounded-xl px-3.5 py-3">
        <span class="row-between">
          <span class="text-muted">Khoảng cách Hàng</span>
          <b class="tabular-nums text-foreground">{{ form.row_gap_px }}px</b>
        </span>
        <input
          v-model.number="form.row_gap_px"
          type="range"
          min="0"
          max="100"
          step="1"
          class="w-full"
          @input="dirty = true"
        />
      </label>

      <label class="flex flex-col gap-1.5 bg-background border border-border rounded-xl px-3.5 py-3">
        <span class="row-between">
          <span class="text-muted">Khoảng cách Khối ngang</span>
          <b class="tabular-nums text-foreground">{{ form.block_gap_px }}px</b>
        </span>
        <input
          v-model.number="form.block_gap_px"
          type="range"
          min="0"
          max="60"
          step="1"
          class="w-full"
          @input="dirty = true"
        />
      </label>

      <label class="flex flex-col gap-1.5 bg-background border border-border rounded-xl px-3.5 py-3">
        <span class="row-between">
          <span class="text-muted">Khoảng cách Skin và TLT</span>
          <b class="tabular-nums text-foreground">{{ form.tlt_gap_px }}px</b>
        </span>
        <input
          v-model.number="form.tlt_gap_px"
          type="range"
          min="0"
          max="100"
          step="1"
          class="w-full"
          @input="dirty = true"
        />
      </label>

      <label class="flex flex-col gap-1.5 bg-background border border-border rounded-xl px-3.5 py-3">
        <span class="row-between">
          <span class="text-muted">Lề viền ngoài</span>
          <b class="tabular-nums text-foreground">{{ form.outer_margin_px }}px</b>
        </span>
        <input
          v-model.number="form.outer_margin_px"
          type="range"
          min="0"
          max="60"
          step="1"
          class="w-full"
          @input="dirty = true"
        />
      </label>

      <label class="flex flex-col gap-1.5 bg-background border border-border rounded-xl px-3.5 py-3">
        <span class="row-between">
          <span class="text-muted">Cỡ huy hiệu Top</span>
          <b class="tabular-nums text-foreground">{{ form.top_badge_scale }}%</b>
        </span>
        <input
          v-model.number="form.top_badge_scale"
          type="range"
          min="30"
          max="95"
          step="1"
          class="w-full"
          @input="dirty = true"
        />
      </label>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="btn-outline-sm flex-1 !min-h-10 !text-xs"
          @click="resetFactoryValues"
        >
          <i class="fa-solid fa-rotate-left text-xs text-muted"></i>
          <span>Chuẩn gốc</span>
        </button>
        <button
          type="button"
          class="btn-primary flex-1 !min-h-10 !text-xs"
          :disabled="saving"
          @click="handleSave"
        >
          <i class="fa-solid text-xs" :class="saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
          <span>{{ saving ? 'Đang lưu...' : 'Lưu toàn server' }}</span>
        </button>
      </div>
    </div>

    <div
      class="flex items-center justify-between gap-3 rounded-xl bg-background border border-border px-3.5 py-3"
    >
      <div class="flex items-center gap-3 min-w-0">
        <button
          type="button"
          role="switch"
          class="ui-switch shrink-0"
          :aria-checked="Boolean(form.editor_color_enabled)"
          :disabled="saving"
          @click="toggleEditorColorEnabled"
        >
          <span class="ui-switch-thumb"></span>
        </button>
        <div class="min-w-0">
          <div class="text-xs font-semibold text-foreground">
            Cho phép User chỉnh màu Lightroom (Cài đặt &amp; Sửa vị trí)
          </div>
          <p class="hint-xs mt-0.5">
            Mặc định tắt (ẩn với User ở cả trang Cài đặt lẫn Sửa vị trí); bật để cho User tự chỉnh sáng &amp; độ tươi màu.
          </p>
        </div>
      </div>
      <span
        class="text-[11px] font-semibold px-2 py-1 rounded-full shrink-0"
        :class="
          form.editor_color_enabled
            ? 'bg-primary/15 text-primary'
            : 'bg-muted/15 text-muted'
        "
      >
        {{ form.editor_color_enabled ? 'Đang bật' : 'Đang tắt' }}
      </span>
    </div>

    <div class="rounded-xl bg-background border border-border px-3.5 py-3 space-y-2.5">
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0">
          <div class="text-xs font-semibold text-foreground">
            Email Quên mật khẩu (SMTP trong .env)
          </div>
          <p v-if="smtpInfo.configured" class="hint-xs mt-0.5">
            Đang dùng: {{ smtpInfo.from || smtpInfo.user }} · {{ smtpInfo.host }}:{{ smtpInfo.port }}
          </p>
          <p v-else class="hint-xs mt-0.5">
            Chưa điền SMTP_HOST / SMTP_USER / SMTP_PASS trong file .env
          </p>
        </div>
        <span
          class="text-[11px] font-semibold px-2 py-1 rounded-full shrink-0"
          :class="
            smtpInfo.configured
              ? 'bg-emerald-500/15 text-emerald-500'
              : 'bg-amber-500/15 text-amber-500'
          "
        >
          {{ smtpInfo.configured ? 'Đã cấu hình' : 'Chưa cấu hình' }}
        </span>
      </div>

      <div class="flex flex-col sm:flex-row gap-2">
        <input
          v-model.trim="smtpTestTo"
          type="email"
          placeholder="Nhập email nhận thư thử..."
          class="input-base !min-h-9 !text-xs flex-1"
          :disabled="smtpTesting"
        />
        <button
          type="button"
          class="btn-outline-sm !min-h-9 !px-3.5 !text-xs shrink-0"
          :disabled="smtpTesting || !smtpInfo.configured"
          @click="handleSendTestEmail"
        >
          <i
            class="fa-solid text-xs"
            :class="smtpTesting ? 'fa-spinner fa-spin' : 'fa-paper-plane'"
          ></i>
          <span>{{ smtpTesting ? 'Đang gửi...' : 'Gửi mail test' }}</span>
        </button>
      </div>

      <p
        v-if="smtpTestMsg"
        class="text-[11px] leading-relaxed"
        :class="smtpTestOk ? 'text-emerald-500' : 'text-[var(--danger)]'"
      >
        {{ smtpTestMsg }}
      </p>
    </div>
  </div>
</template>
