<script setup>
import { useUiStore } from '../../stores/ui.js';

const ui = useUiStore();

function runUndo() {
  const fn = ui.toast.undoHandler;
  ui.hideToast();
  if (typeof fn === 'function') fn();
}
</script>

<template>
  <Teleport to="body">
    <Transition name="toast-slide">
      <div v-if="ui.toast.visible" class="shortcut-toast" role="status">
        <span class="min-w-0 flex-1 text-pretty">{{ ui.toast.message }}</span>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            v-if="ui.toast.undoHandler"
            type="button"
            class="shortcut-toast-btn"
            @click="runUndo"
          >
            Hoàn tác
          </button>
          <button
            type="button"
            aria-label="Đóng thông báo"
            title="Đóng"
            class="w-7 h-7 rounded-lg text-muted hover:text-foreground hover:bg-foreground/5 flex items-center justify-center transition-colors"
            @click="ui.hideToast()"
          >
            <i class="fa-solid fa-xmark text-xs" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
