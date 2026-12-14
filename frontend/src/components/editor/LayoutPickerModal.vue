<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import BaseModal from '../common/BaseModal.vue';
import { useStudioStore } from '../../stores/studio.js';
import { formatVnd } from '../../utils/formatters.js';

const SHAPE_TABS = [
  { key: 'chu_nhat', label: 'Dài (Ngang)' },
  { key: 'vuong', label: 'Cao (Nhiều hàng)' },
  { key: 'tu_dong', label: 'Tự động' },
];

const props = defineProps({
  open: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'update:open', 'select']);

const studio = useStudioStore();
const activeTab = ref('chu_nhat');
const listScrollRef = ref(null);

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      activeTab.value = studio.frameShape || 'chu_nhat';
      await nextTick();
      const activeEl = listScrollRef.value?.querySelector('[data-current-layout="1"]');
      if (activeEl) {
        activeEl.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    }
  }
);

const candidates = computed(() =>
  studio.getLayoutCandidatesForShape(activeTab.value, { includeRowVariants: true })
);
const totalPool = computed(() => studio.totalEligiblePoolCount);
const reserveCount = computed(() => Math.max(0, totalPool.value - studio.activeSkins.length));
const billing = computed(() => studio.editBillingPreview);

function isCurrentCandidate(c) {
  return (
    c.skinSlots === studio.activeSkins.length &&
    c.baseN === studio.baseN &&
    c.shapeMode === studio.frameShape &&
    c.rows === studio.currentLayoutRowsCount
  );
}

function getDiffBadge(c) {
  const isReedit = Boolean(studio.accountId);
  const baseline = isReedit ? billing.value.paidBaseline : studio.activeSkins.length;
  const diff = c.skinSlots - baseline;

  if (isReedit) {
    if (diff === 0) {
      return { text: 'Như đơn gốc', tone: 'green' };
    }
    if (diff < 0) {
      return { text: `${diff} tấm · không hoàn tiền`, tone: 'amber' };
    }
    const extraVnd = diff * billing.value.unitPriceVnd;
    if (billing.value.limitEnabled && !billing.value.isAdmin) {
      if (billing.value.unitPriceVnd > 0) {
        return { text: `+${diff} tấm · Trả thêm ${formatVnd(extraVnd)}`, tone: 'rose' };
      }
      if (billing.value.credits > 0) {
        return { text: `+${diff} tấm · 1 lượt ghép`, tone: 'rose' };
      }
    }
    return { text: `+${diff} tấm`, tone: 'blue' };
  }

  // Unsaved session preview
  if (diff === 0) return { text: 'Đang chọn', tone: 'green' };
  const unit = billing.value.unitPriceVnd;
  if (billing.value.limitEnabled && !billing.value.isAdmin && unit > 0) {
    return { text: `${formatVnd(c.skinSlots * unit)}`, tone: diff > 0 ? 'rose' : 'amber' };
  }
  return { text: diff > 0 ? `+${diff} tấm` : `${diff} tấm`, tone: 'amber' };
}

function selectCandidate(c) {
  if (c.skinSlots > totalPool.value) return;
  emit('select', c);
  emit('update:open', false);
  emit('close');
}

function handleClose() {
  emit('update:open', false);
  emit('close');
}
</script>

<template>
  <BaseModal :open="open" title="Đổi bố cục" @close="handleClose">
    <div class="space-y-3.5">
      <!-- 3 Shape Tabs -->
      <div class="flex items-center gap-2">
        <button
          v-for="tab in SHAPE_TABS"
          :key="tab.key"
          type="button"
          class="px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
          :class="
            activeTab === tab.key
              ? 'bg-primary text-white border-primary'
              : 'bg-background text-foreground border-border hover:border-border-strong'
          "
          @click="activeTab = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>

      <!-- Info Note -->
      <p class="text-xs text-muted leading-relaxed">
        Tất cả các mức bên dưới đều <b>khít 100% hàng cuối</b> (tuyệt đối không hở ô trống).
        Thêm tấm: lấy skin dự bị đã quét chưa dùng (còn <b>{{ reserveCount }} skin</b>)
        <template v-if="billing.limitEnabled && !billing.isAdmin && billing.unitPriceVnd > 0">
          , tính thêm theo số tấm tăng × đơn giá (<b>{{ formatVnd(billing.unitPriceVnd) }}/tấm</b>) hoặc <b>1 lượt ghép</b>.
          <b>Bớt tấm không được hoàn tiền.</b>
        </template>
      </p>

      <!-- Scrollable Candidate List -->
      <div
        ref="listScrollRef"
        class="max-h-[55vh] overflow-y-auto space-y-2 pr-1"
      >
        <div v-if="candidates.length === 0" class="py-8 text-center text-xs text-muted">
          Chưa có cấu hình khít hàng phù hợp cho chế độ này.
        </div>

        <button
          v-for="c in candidates"
          :key="`${c.shapeMode}_${c.skinSlots}_${c.baseN}_${c.rows}`"
          type="button"
          :disabled="c.skinSlots > totalPool"
          :data-current-layout="isCurrentCandidate(c) ? '1' : undefined"
          class="w-full text-left p-3 rounded-xl border transition-all flex items-center justify-between gap-3"
          :class="[
            c.skinSlots > totalPool
              ? 'opacity-45 cursor-not-allowed bg-background/60 border-border'
              : isCurrentCandidate(c)
                ? 'border-primary bg-primary-light/35 ring-1 ring-primary/40'
                : 'border-border bg-surface hover:border-primary/50 hover:bg-background',
          ]"
          @click="selectCandidate(c)"
        >
          <div class="min-w-0">
            <div class="text-sm font-bold text-foreground tabular-nums">
              {{ c.skinSlots }} tấm
            </div>
            <div class="text-xs text-muted mt-0.5 tabular-nums">
              {{ c.rows }} hàng · Form {{ c.formula }}
              <span v-if="c.skinSlots > totalPool" class="text-[var(--danger)] font-medium">
                · không đủ skin (tối đa {{ totalPool }})
              </span>
            </div>
          </div>

          <span
            class="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold tabular-nums whitespace-nowrap"
            :class="{
              'bg-emerald-500/15 text-emerald-500': getDiffBadge(c).tone === 'green',
              'bg-amber-500/15 text-amber-500': getDiffBadge(c).tone === 'amber',
              'bg-rose-500/15 text-rose-500': getDiffBadge(c).tone === 'rose',
              'bg-primary-light text-primary': getDiffBadge(c).tone === 'blue',
            }"
          >
            {{ getDiffBadge(c).text }}
          </span>
        </button>
      </div>
    </div>
  </BaseModal>
</template>
