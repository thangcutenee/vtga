<script setup>
import { useUiStore } from '../../stores/ui.js';

const ui = useUiStore();
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-fade">
      <div
        v-if="ui.lightboxUrl"
        class="fixed inset-0 z-[260] bg-black/80 flex items-center justify-center p-4 cursor-zoom-out"
        role="dialog"
        aria-modal="true"
        aria-label="Xem ảnh phóng to"
        @click="ui.lightboxUrl = ''"
      >
        <button
          type="button"
          class="fixed top-4 right-4 w-10 h-10 rounded-full bg-surface text-foreground border border-border-strong flex items-center justify-center hover:bg-button-hover shadow-popover"
          aria-label="Đóng xem ảnh"
          title="Đóng"
          @click.stop="ui.lightboxUrl = ''"
        >
          <i class="fa-solid fa-xmark text-base"></i>
        </button>
        <img
          :src="ui.lightboxUrl"
          alt="Xem trước ảnh"
          crossorigin="anonymous"
          class="max-w-[96vw] max-h-[92vh] object-contain rounded-xl shadow-modal cursor-default"
          @click.stop
        />
      </div>
    </Transition>
  </Teleport>
</template>
