<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';

const STORAGE_KEY = 'aov_support_popup_hide_until';
const HIDE_DURATION_MS = 24 * 60 * 60 * 1000;
const ZALO_URL = 'http://zalo.me/0362590568';

const open = ref(false);

function shouldShowPopup() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return true;
    const hideUntil = Number(raw);
    if (!Number.isFinite(hideUntil)) return true;
    return Date.now() >= hideUntil;
  } catch {
    return true;
  }
}

function dismissNow() {
  open.value = false;
}

function dismissFor24h() {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(Date.now() + HIDE_DURATION_MS));
  } catch {
    // Ignore storage errors in restricted browsing modes
  }
  open.value = false;
}

function onBackdropClick(e) {
  if (e.target === e.currentTarget) {
    dismissNow();
  }
}

function onKeyDown(e) {
  if (e.key === 'Escape' && open.value) {
    e.stopPropagation();
    dismissNow();
  }
}

onMounted(() => {
  if (shouldShowPopup()) {
    open.value = true;
  }
  window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-fade">
      <div
        v-if="open"
        class="fixed inset-0 z-[190] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
        @mousedown="onBackdropClick"
      >
        <div
          class="w-full max-w-[340px] rounded-2xl border border-border-strong bg-surface-overlay p-4 shadow-popover space-y-4"
          role="dialog"
          aria-modal="true"
          aria-label="Thông báo hỗ trợ"
        >
          <div class="flex items-start gap-3">
            <span
              class="w-9 h-9 rounded-xl bg-primary-light text-primary flex items-center justify-center shrink-0 mt-0.5"
              aria-hidden="true"
            >
              <i class="fa-solid fa-headset text-sm"></i>
            </span>
            <p class="text-sm leading-relaxed text-foreground text-pretty pt-1">
              Báo lỗi, cần dùng thử inbox
              <a
                :href="ZALO_URL"
                target="_blank"
                rel="noopener noreferrer"
                class="font-semibold text-primary underline underline-offset-2 hover:opacity-85 transition-opacity"
              >Zalo</a>
            </p>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="btn-outline-sm !min-h-9 justify-center text-xs font-semibold"
              @click="dismissNow"
            >
              Tắt
            </button>
            <button
              type="button"
              class="btn-outline-sm !min-h-9 justify-center text-xs font-semibold border-primary/40 text-primary hover:bg-primary-light"
              @click="dismissFor24h"
            >
              Tắt trong 24h
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
