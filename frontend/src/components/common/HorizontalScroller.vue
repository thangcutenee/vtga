<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

const scrollerRef = ref(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
let resizeObs = null;

function updateFlags() {
  const el = scrollerRef.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 1;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
}

function scrollByPage(dir) {
  const el = scrollerRef.value;
  if (!el) return;
  el.scrollBy({
    left: dir * Math.max(140, Math.round(el.clientWidth * 0.8)),
    behavior: 'smooth',
  });
}

const maskStyle = computed(() => {
  const l = canScrollLeft.value ? '32px' : '0px';
  const r = canScrollRight.value ? '32px' : '0px';
  if (!canScrollLeft.value && !canScrollRight.value) return {};
  const grad = `linear-gradient(to right, transparent, #000 ${l}, #000 calc(100% - ${r}), transparent)`;
  return {
    maskImage: grad,
    WebkitMaskImage: grad,
  };
});

onMounted(() => {
  nextTick(() => {
    updateFlags();
    if (typeof ResizeObserver !== 'undefined' && scrollerRef.value) {
      resizeObs = new ResizeObserver(updateFlags);
      resizeObs.observe(scrollerRef.value);
    }
  });
  window.addEventListener('resize', updateFlags, { passive: true });
});

onBeforeUnmount(() => {
  if (resizeObs) {
    resizeObs.disconnect();
    resizeObs = null;
  }
  window.removeEventListener('resize', updateFlags);
});

defineExpose({ updateFlags });
</script>

<template>
  <div class="relative min-w-0">
    <div
      ref="scrollerRef"
      class="scrollbar-clean overflow-x-auto py-0.5"
      :style="maskStyle"
      @scroll.passive="updateFlags"
    >
      <div class="flex items-center gap-1.5 px-0.5">
        <slot />
        <div class="w-1 shrink-0" aria-hidden="true"></div>
      </div>
    </div>

    <div
      v-if="canScrollLeft"
      class="pointer-events-none absolute inset-y-0 left-0 hidden items-center any-pointer-fine:flex"
    >
      <button
        type="button"
        aria-label="Cuộn sang trái"
        title="Cuộn sang trái"
        class="pointer-events-auto w-8 h-8 rounded-full border border-border-strong bg-surface text-muted hover:text-foreground hover:bg-button-hover flex items-center justify-center shadow-xs transition-colors"
        @click="scrollByPage(-1)"
      >
        <i class="fa-solid fa-chevron-left text-[11px]" aria-hidden="true"></i>
      </button>
    </div>

    <div
      v-if="canScrollRight"
      class="pointer-events-none absolute inset-y-0 right-0 hidden items-center any-pointer-fine:flex"
    >
      <button
        type="button"
        aria-label="Cuộn sang phải"
        title="Cuộn sang phải"
        class="pointer-events-auto w-8 h-8 rounded-full border border-border-strong bg-surface text-muted hover:text-foreground hover:bg-button-hover flex items-center justify-center shadow-xs transition-colors"
        @click="scrollByPage(1)"
      >
        <i class="fa-solid fa-chevron-right text-[11px]" aria-hidden="true"></i>
      </button>
    </div>
  </div>
</template>
