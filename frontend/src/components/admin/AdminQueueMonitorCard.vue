<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useUiStore } from '../../stores/ui.js';

const ui = useUiStore();

const loading = ref(false);
const saving = ref(false);
const settingsOpen = ref(false);
const formDirty = ref(false);
const statusData = ref(null);

const form = reactive({
  max_concurrent_normal: 2,
  max_concurrent_throttled: 1,
  cpu_high_pct: 85,
  cpu_sustain_sec: 5,
  slow_render_sec: 6,
  max_pending_per_user: 3,
  admin_priority: true,
  scan_queue_on_high_cpu: true,
});

let pollTimer = null;
let isUnmounted = false;

const monitor = computed(() => statusData.value?.monitor || null);
const queue = computed(() => statusData.value?.queue || null);

const cpuBarClass = computed(() => {
  const pct = Number(monitor.value?.cpu_pct || 0);
  if (pct >= Number(form.cpu_high_pct || 85)) return 'bg-red-500';
  if (pct >= 65) return 'bg-amber-400';
  return 'bg-emerald-500';
});

const avgRenderLabel = computed(() => {
  const ms = Number(monitor.value?.avg_render_ms || 0);
  if (!ms) return 'Chưa có mẫu';
  return `${(ms / 1000).toFixed(1)}s / đơn`;
});

function syncFormFromServer(s) {
  if (!s || formDirty.value) return;
  form.max_concurrent_normal = Number(s.max_concurrent_normal ?? 2);
  form.max_concurrent_throttled = Number(s.max_concurrent_throttled ?? 1);
  form.cpu_high_pct = Number(s.cpu_high_pct ?? 85);
  form.cpu_sustain_sec = Number(s.cpu_sustain_sec ?? 5);
  form.slow_render_sec = Number(s.slow_render_sec ?? 6);
  form.max_pending_per_user = Number(s.max_pending_per_user ?? 3);
  form.admin_priority = s.admin_priority !== false;
  form.scan_queue_on_high_cpu = s.scan_queue_on_high_cpu !== false;
}

async function fetchStatus(showSpinner = false) {
  if (isUnmounted) return;
  if (showSpinner) loading.value = true;
  try {
    const res = await apiFetch('/api/admin/queue/status', {
      method: 'GET',
      silentErrorToast: true,
    });
    if (!isUnmounted && res?.ok) {
      statusData.value = res;
      syncFormFromServer(res.settings);
    }
  } finally {
    if (showSpinner && !isUnmounted) loading.value = false;
  }
}

async function handleSaveSettings() {
  if (saving.value) return;
  saving.value = true;
  try {
    const res = await apiFetch('/api/admin/queue/settings', {
      method: 'POST',
      json: { ...form },
      silentErrorToast: true,
    });
    if (res?.ok) {
      formDirty.value = false;
      statusData.value = res;
      syncFormFromServer(res.settings);
      ui.showToast('Đã lưu cấu hình hàng chờ & ngưỡng chống nghẽn server.');
    } else {
      ui.showToast(res?.error || 'Không thể lưu cấu hình hàng chờ.');
    }
  } finally {
    saving.value = false;
  }
}

async function handleCancelQueuedJob(job) {
  const res = await apiFetch('/api/render/jobs/cancel', {
    method: 'POST',
    json: { id: job.id },
    silentErrorToast: true,
  });
  if (res?.ok) {
    ui.showToast(`Đã hủy đơn ${job.order_code} và hoàn 100% lượt/VNĐ cho khách.`);
    fetchStatus(false);
  } else {
    ui.showToast(res?.error || 'Không thể hủy đơn này.');
  }
}

onMounted(() => {
  fetchStatus(true);
  pollTimer = setInterval(() => {
    if (!document.hidden) {
      fetchStatus(false);
    }
  }, 3000);
});

onBeforeUnmount(() => {
  isUnmounted = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>

<template>
  <div class="studio-card p-4 sm:p-5 space-y-4">
    <!-- Card Header -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-sm sm:text-base font-semibold text-foreground">
            <i class="fa-solid fa-server text-primary mr-1.5 text-xs"></i>
            Hàng chờ ghép ảnh & Tải Server (Adaptive FIFO)
          </h2>
          <span
            v-if="monitor"
            class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            :class="
              monitor.throttled
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
            "
          >
            <span
              class="h-1.5 w-1.5 rounded-full"
              :class="monitor.throttled ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'"
            ></span>
            {{ monitor.throttled ? 'Đang tự điều tiết FIFO' : 'Bình thường' }}
          </span>
        </div>
        <p class="hint-xs mt-0.5 truncate">
          <template v-if="monitor?.cpu_model">
            {{ monitor.cpu_model }} ({{ monitor.cpu_cores }} luồng) ·
          </template>
          Tự động xếp hàng FIFO & hạ luồng khi CPU quá tải hoặc thời gian ghép tăng cao.
        </p>
      </div>

      <div class="flex items-center gap-2 shrink-0">
        <button
          type="button"
          class="btn-outline-sm !min-h-8 !px-3 !text-xs"
          @click="settingsOpen = !settingsOpen"
        >
          <i class="fa-solid fa-sliders text-xs"></i>
          <span>{{ settingsOpen ? 'Ẩn ngưỡng' : 'Chỉnh ngưỡng' }}</span>
        </button>
        <button
          type="button"
          class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
          :disabled="loading"
          title="Làm mới tải server"
          @click="fetchStatus(true)"
        >
          <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': loading }"></i>
        </button>
      </div>
    </div>

    <!-- Real-time 4-metric Strip -->
    <div v-if="monitor && queue" class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <!-- CPU -->
      <div class="rounded-xl border border-border bg-background/60 p-3 space-y-1.5">
        <div class="flex items-center justify-between text-xs text-muted">
          <span>CPU thực tế</span>
          <span class="font-semibold text-foreground tabular-nums">{{ monitor.cpu_pct }}%</span>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-border">
          <div
            class="h-full rounded-full transition-all duration-300"
            :class="cpuBarClass"
            :style="{ width: `${Math.min(100, Math.max(2, monitor.cpu_pct))}%` }"
          ></div>
        </div>
        <div class="text-[11px] text-muted tabular-nums">
          Ngưỡng {{ form.cpu_high_pct }}% · Cao liên tục {{ monitor.sustained_high_sec }}s
        </div>
      </div>

      <!-- RAM -->
      <div class="rounded-xl border border-border bg-background/60 p-3 space-y-1.5">
        <div class="flex items-center justify-between text-xs text-muted">
          <span>RAM hệ thống</span>
          <span class="font-semibold text-foreground tabular-nums">{{ monitor.ram_pct }}%</span>
        </div>
        <div class="h-2 w-full overflow-hidden rounded-full bg-border">
          <div
            class="h-full rounded-full bg-primary transition-all duration-300"
            :style="{ width: `${Math.min(100, Math.max(2, monitor.ram_pct))}%` }"
          ></div>
        </div>
        <div class="text-[11px] text-muted tabular-nums">
          {{ (monitor.ram_used_mb / 1024).toFixed(1) }} / {{ (monitor.ram_total_mb / 1024).toFixed(1) }} GB · Node {{ monitor.process_rss_mb }} MB
        </div>
      </div>

      <!-- Render Queue -->
      <div class="rounded-xl border border-border bg-background/60 p-3 space-y-1">
        <div class="text-xs text-muted">Hàng chờ ghép ảnh</div>
        <div class="text-lg font-semibold text-foreground tabular-nums">
          {{ queue.active_count }}/{{ queue.effective_concurrency }}
          <span class="text-xs font-normal text-muted">đang ghép</span>
          <span class="mx-1 text-muted">·</span>
          <span :class="queue.queued_count > 0 ? 'text-amber-400' : 'text-foreground'">
            {{ queue.queued_count }}
          </span>
          <span class="text-xs font-normal text-muted">đang đợi</span>
        </div>
        <div class="text-[11px] text-muted tabular-nums">
          Quét ảnh: {{ queue.scan_active_count }} chạy · {{ queue.scan_queued_count }} đợi
        </div>
      </div>

      <!-- Average Render Speed -->
      <div class="rounded-xl border border-border bg-background/60 p-3 space-y-1">
        <div class="text-xs text-muted">Tốc độ ghép trung bình</div>
        <div class="text-lg font-semibold text-foreground tabular-nums">
          {{ avgRenderLabel }}
        </div>
        <div class="text-[11px] text-muted truncate">
          <template v-if="monitor.throttle_reasons?.length">
            {{ monitor.throttle_reasons[0] }}
          </template>
          <template v-else>
            Tự hạ xuống {{ form.max_concurrent_throttled }} luồng nếu &gt; {{ form.slow_render_sec }}s
          </template>
        </div>
      </div>
    </div>

    <!-- Active / Queued Orders List -->
    <div v-if="queue?.jobs?.length" class="space-y-2">
      <div class="text-xs font-medium text-muted">
        Đơn đang chạy / xếp hàng ({{ queue.jobs.length }})
      </div>
      <div class="space-y-1.5 max-h-56 overflow-y-auto pr-1">
        <div
          v-for="job in queue.jobs"
          :key="job.id"
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/50 px-3 py-2 text-xs"
        >
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="font-mono font-semibold text-amber-400">{{ job.order_code }}</span>
            <span class="text-foreground truncate max-w-[180px]">{{ job.user_email || job.user_id }}</span>
            <span
              class="rounded-full px-2 py-0.5 text-[11px] font-medium"
              :class="
                job.status === 'processing'
                  ? 'bg-primary/15 text-primary'
                  : 'bg-amber-500/15 text-amber-300'
              "
            >
              {{ job.status === 'processing' ? 'Đang ghép' : `Xếp hàng #${job.queue_position || 1}` }}
            </span>
            <span v-if="job.priority > 0" class="rounded-full bg-purple-500/15 px-2 py-0.5 text-[10px] font-semibold text-purple-300">
              Admin ưu tiên
            </span>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span class="text-[11px] text-muted tabular-nums">{{ job.elapsed_sec }}s</span>
            <button
              v-if="job.status === 'queued'"
              type="button"
              class="text-[11px] font-medium text-red-400 hover:text-red-300 underline"
              @click="handleCancelQueuedJob(job)"
            >
              Hủy & hoàn tiền
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Collapsible Threshold Settings Form -->
    <div v-if="settingsOpen" class="border-t border-border pt-4 space-y-4">
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
        <label class="space-y-1">
          <span class="text-muted font-medium">Luồng ghép bình thường</span>
          <input
            v-model.number="form.max_concurrent_normal"
            type="number"
            min="1"
            max="16"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">i7-5600U (2 nhân / 4 luồng) khuyến nghị: 2</span>
        </label>

        <label class="space-y-1">
          <span class="text-muted font-medium">Luồng khi quá tải (Throttled)</span>
          <input
            v-model.number="form.max_concurrent_throttled"
            type="number"
            min="1"
            max="8"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">Khuyến nghị: 1 luồng để CPU không bao giờ đơ</span>
        </label>

        <label class="space-y-1">
          <span class="text-muted font-medium">Ngưỡng CPU cao (%)</span>
          <input
            v-model.number="form.cpu_high_pct"
            type="number"
            min="40"
            max="99"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">Mặc định 85% (tự xả tải khi hạ dưới {{ Math.max(30, form.cpu_high_pct - 15) }}%)</span>
        </label>

        <label class="space-y-1">
          <span class="text-muted font-medium">CPU cao liên tục (giây)</span>
          <input
            v-model.number="form.cpu_sustain_sec"
            type="number"
            min="1"
            max="60"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">Vượt quá số giây này sẽ tự siết hàng chờ FIFO</span>
        </label>

        <label class="space-y-1">
          <span class="text-muted font-medium">Ngưỡng thời gian ghép chậm (giây)</span>
          <input
            v-model.number="form.slow_render_sec"
            type="number"
            min="1"
            max="60"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">TB 5 đơn gần nhất vượt mốc này sẽ siết FIFO</span>
        </label>

        <label class="space-y-1">
          <span class="text-muted font-medium">Tối đa đơn chờ / user thường</span>
          <input
            v-model.number="form.max_pending_per_user"
            type="number"
            min="1"
            max="20"
            class="field-input w-full"
            @input="formDirty = true"
          />
          <span class="block text-[11px] text-muted">Chống 1 tài khoản spam dồn hàng chờ (Admin không giới hạn)</span>
        </label>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-4 text-xs">
          <label class="inline-flex items-center gap-2 cursor-pointer">
            <input
              v-model="form.admin_priority"
              type="checkbox"
              class="accent-primary"
              @change="formDirty = true"
            />
            <span class="text-foreground">Ưu tiên đơn Admin lên đầu hàng chờ</span>
          </label>
          <label class="inline-flex items-center gap-2 cursor-pointer">
            <input
              v-model="form.scan_queue_on_high_cpu"
              type="checkbox"
              class="accent-primary"
              @change="formDirty = true"
            />
            <span class="text-foreground">Tự xếp hàng FIFO cho Quét ảnh khi CPU cao</span>
          </label>
        </div>

        <button
          type="button"
          class="btn-primary !min-h-9 !px-4 !text-xs"
          :disabled="saving"
          @click="handleSaveSettings"
        >
          <i class="fa-solid text-xs" :class="saving ? 'fa-spinner fa-spin' : 'fa-floppy-disk'"></i>
          <span>{{ saving ? 'Đang lưu...' : 'Lưu ngưỡng hàng chờ' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
