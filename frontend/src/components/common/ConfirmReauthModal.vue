<script setup>
import { ref } from 'vue';
import { useUiStore } from '../../stores/ui.js';
import BaseModal from './BaseModal.vue';

const ui = useUiStore();
const showPass = ref(false);
</script>

<template>
  <BaseModal
    :open="ui.confirmDialog.open"
    :close-on-backdrop="!ui.confirmDialog.needReauth"
    @close="ui.cancelConfirmDialog()"
  >
    <form @submit.prevent="ui.submitConfirmDialog()">
      <!-- overlay.md Confirmation Grid: Icon + Title on row 1, body full-width on < sm -->
      <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5">
        <div
          class="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
          :class="
            ui.confirmDialog.danger
              ? 'bg-[var(--danger-bg)] text-[var(--danger)]'
              : 'bg-background text-foreground'
          "
        >
          <i
            class="fa-solid text-base"
            :class="ui.confirmDialog.danger ? 'fa-triangle-exclamation' : 'fa-circle-question'"
            aria-hidden="true"
          ></i>
        </div>

        <h2 class="text-lg font-semibold text-foreground">
          {{ ui.confirmDialog.title }}
        </h2>

        <div class="col-span-2 mt-2.5 min-w-0 sm:col-span-1 sm:col-start-2 sm:mt-1">
          <p class="text-sm/6 text-muted whitespace-pre-line text-pretty">
            {{ ui.confirmDialog.message }}
          </p>

          <div v-if="ui.confirmDialog.needReauth" class="gg-sub-form mt-4">
            <label for="reauth-admin-pw" class="lbl-sm">
              Xác nhận mật khẩu Admin
            </label>
            <div class="relative">
              <input
                id="reauth-admin-pw"
                v-model="ui.confirmDialog.reauthPassword"
                :type="showPass ? 'text' : 'password'"
                class="hub-input pr-10"
                placeholder="Nhập mật khẩu hiện tại của bạn"
                autocomplete="current-password"
                autofocus
              />
              <button
                type="button"
                class="pw-eye-btn"
                aria-label="Hiện hoặc ẩn mật khẩu"
                @click="showPass = !showPass"
              >
                <i class="fa-solid" :class="showPass ? 'fa-eye-slash' : 'fa-eye'" aria-hidden="true"></i>
              </button>
            </div>
          </div>

          <p v-if="ui.confirmDialog.errorText" class="field-err mt-2.5">
            {{ ui.confirmDialog.errorText }}
          </p>
        </div>
      </div>

      <!-- Footer: text-only buttons per I1 & overlay.md -->
      <div class="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          class="btn-secondary-ui min-h-11 md:min-h-10"
          :disabled="ui.confirmDialog.busy"
          @click="ui.cancelConfirmDialog()"
        >
          Huỷ
        </button>
        <button
          type="submit"
          class="relative min-h-11 md:min-h-10 px-4"
          :class="ui.confirmDialog.danger ? 'btn-text-danger !rounded-xl !text-sm' : 'btn-merge-gold'"
          :aria-busy="ui.confirmDialog.busy || undefined"
          :disabled="ui.confirmDialog.busy"
        >
          <span :class="{ invisible: ui.confirmDialog.busy }">{{ ui.confirmDialog.confirmLabel }}</span>
          <i
            v-if="ui.confirmDialog.busy"
            class="fa-solid fa-spinner fa-spin absolute inset-0 m-auto w-4 h-4 flex items-center justify-center"
            aria-hidden="true"
          ></i>
        </button>
      </div>
    </form>
  </BaseModal>
</template>
