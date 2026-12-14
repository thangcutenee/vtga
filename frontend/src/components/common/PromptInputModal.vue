<script setup>
import { useUiStore } from '../../stores/ui.js';
import BaseModal from './BaseModal.vue';

const ui = useUiStore();
</script>

<template>
  <BaseModal
    :open="ui.promptDialog.open"
    :title="ui.promptDialog.title"
    :close-on-backdrop="false"
    @close="ui.cancelPromptDialog()"
  >
    <form @submit.prevent="ui.submitPromptDialog()">
      <label v-if="ui.promptDialog.label" for="prompt-modal-inp" class="lbl-sm">
        {{ ui.promptDialog.label }}
      </label>
      <input
        id="prompt-modal-inp"
        v-model="ui.promptDialog.value"
        type="text"
        class="hub-input"
        :placeholder="ui.promptDialog.placeholder"
        autofocus
      />
      <div class="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          type="button"
          class="btn-secondary-ui min-h-11 md:min-h-10"
          @click="ui.cancelPromptDialog()"
        >
          Huỷ
        </button>
        <button type="submit" class="btn-merge-gold min-h-11 md:min-h-10">
          {{ ui.promptDialog.confirmLabel }}
        </button>
      </div>
    </form>
  </BaseModal>
</template>
