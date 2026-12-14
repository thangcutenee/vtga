<script setup>
import { onBeforeUnmount, onMounted, watch } from 'vue';

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: '' },
  wide: { type: Boolean, default: false },
  medium: { type: Boolean, default: false },
  closeOnBackdrop: { type: Boolean, default: true },
});

const emit = defineEmits(['close', 'update:open']);

function requestClose() {
  emit('update:open', false);
  emit('close');
}

function onBackdropClick(e) {
  if (props.closeOnBackdrop && e.target === e.currentTarget) {
    requestClose();
  }
}

function onKeyDown(e) {
  if (e.key === 'Escape' && props.open) {
    e.stopPropagation();
    requestClose();
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (typeof document !== 'undefined') {
      document.body.style.overflow = isOpen ? 'hidden' : '';
    }
  }
);

onMounted(() => {
  window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown);
  if (typeof document !== 'undefined') {
    document.body.style.overflow = '';
  }
});
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-fade">
      <div v-if="open" class="modal-overlay" @mousedown="onBackdropClick">
        <div
          class="modal-card"
          :class="{ 'wide-modal': wide, 'medium-modal': !wide && medium }"
          role="dialog"
          aria-modal="true"
        >
          <!-- Mobile grabber pill -->
          <div class="sm:hidden w-10 h-1 rounded-full bg-border-strong mx-auto mb-3" aria-hidden="true"></div>

          <div v-if="title || $slots.header" class="row-between pb-3 mb-3.5 border-b border-border">
            <slot name="header">
              <h3 class="text-lg font-semibold text-foreground">{{ title }}</h3>
            </slot>
            <button
              type="button"
              aria-label="Đóng hộp thoại"
              title="Đóng (Esc)"
              class="w-8 h-8 rounded-lg flex items-center justify-center text-muted hover:text-foreground hover:bg-foreground/5 transition-colors shrink-0"
              @click="requestClose"
            >
              <i class="fa-solid fa-xmark text-sm" aria-hidden="true"></i>
            </button>
          </div>

          <slot />

          <div v-if="$slots.footer" class="modal-footer">
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
