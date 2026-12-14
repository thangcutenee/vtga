import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';

const SIDEBAR_KEY = 'aov_sidebar_collapsed';

export const useUiStore = defineStore('ui', () => {
  const mobileDrawerOpen = ref(false);
  const mobileMoreSheetOpen = ref(false);
  const sidebarCollapsed = ref(false);

  try {
    if (typeof localStorage !== 'undefined') {
      sidebarCollapsed.value = localStorage.getItem(SIDEBAR_KEY) === '1';
    }
  } catch {
    sidebarCollapsed.value = false;
  }

  function toggleSidebarCollapsed() {
    sidebarCollapsed.value = !sidebarCollapsed.value;
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed.value ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }

  // Modals visibility
  const captureGuideOpen = ref(false);
  const adminNotifOpen = ref(false);
  const quickAddOpen = ref(false);
  const newSkinsPromptOpen = ref(false);
  const missingEffectsOpen = ref(false);
  const lightboxUrl = ref('');

  // Shortcut / Notification Toast
  const toast = reactive({
    visible: false,
    message: '',
    undoHandler: null,
  });
  let toastTimer = 0;

  function showToast(message, opts = {}) {
    clearTimeout(toastTimer);
    // Strip leading decorative emoji so UI notifications stay crisp and consistent
    const cleanMsg = String(message || '').replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F]+\s*/u, '');
    toast.message = cleanMsg || String(message || '');
    toast.undoHandler = typeof opts.undoHandler === 'function' ? opts.undoHandler : null;
    toast.visible = true;
    toastTimer = window.setTimeout(() => {
      toast.visible = false;
      toast.undoHandler = null;
    }, opts.durationMs || 3400);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toast.visible = false;
    toast.undoHandler = null;
  }

  // Reusable Security Confirm + Admin Re-Auth Dialog
  const confirmDialog = reactive({
    open: false,
    title: '',
    message: '',
    confirmLabel: 'Xác nhận',
    danger: false,
    needReauth: false,
    reauthPassword: '',
    errorText: '',
    busy: false,
    onExecute: null,
    resolve: null,
  });

  function runConfirmedAction({
    title = 'Xác nhận thao tác',
    message = '',
    confirmLabel = 'Xác nhận',
    danger = false,
    requireReauthInitial = false,
    onExecute = null,
  }) {
    return new Promise((resolve) => {
      confirmDialog.title = title;
      confirmDialog.message = message;
      confirmDialog.confirmLabel = confirmLabel;
      confirmDialog.danger = Boolean(danger);
      confirmDialog.needReauth = Boolean(requireReauthInitial);
      confirmDialog.reauthPassword = '';
      confirmDialog.errorText = '';
      confirmDialog.busy = false;
      confirmDialog.onExecute = onExecute;
      confirmDialog.resolve = resolve;
      confirmDialog.open = true;
    });
  }

  async function submitConfirmDialog() {
    if (confirmDialog.busy) return;
    if (confirmDialog.needReauth && !confirmDialog.reauthPassword.trim()) {
      confirmDialog.errorText = 'Vui lòng nhập mật khẩu Admin để xác nhận.';
      return;
    }
    if (typeof confirmDialog.onExecute !== 'function') {
      const resFn = confirmDialog.resolve;
      confirmDialog.open = false;
      confirmDialog.resolve = null;
      if (resFn) resFn({ ok: true, confirmed: true, reauthPassword: confirmDialog.reauthPassword });
      return;
    }

    confirmDialog.busy = true;
    confirmDialog.errorText = '';
    try {
      const res = await confirmDialog.onExecute(confirmDialog.reauthPassword || undefined);
      if (res && res.need_reauth) {
        confirmDialog.needReauth = true;
        confirmDialog.errorText = res.error || 'Phiên quản trị cần xác nhận lại mật khẩu Admin.';
        confirmDialog.busy = false;
        return;
      }
      if (res && res.ok === false) {
        confirmDialog.errorText = res.error || 'Thao tác thất bại.';
        confirmDialog.busy = false;
        return;
      }
      const resFn = confirmDialog.resolve;
      confirmDialog.open = false;
      confirmDialog.busy = false;
      confirmDialog.onExecute = null;
      confirmDialog.resolve = null;
      if (resFn) resFn(res || { ok: true });
    } catch (err) {
      confirmDialog.errorText = err?.message || 'Lỗi kết nối máy chủ.';
      confirmDialog.busy = false;
    }
  }

  function cancelConfirmDialog() {
    if (confirmDialog.busy) return;
    const resFn = confirmDialog.resolve;
    confirmDialog.open = false;
    confirmDialog.onExecute = null;
    confirmDialog.resolve = null;
    if (resFn) resFn({ ok: false, cancelled: true });
  }

  // Reusable Text/Number Input Prompt Modal
  const promptDialog = reactive({
    open: false,
    title: '',
    label: '',
    value: '',
    placeholder: '',
    confirmLabel: 'Lưu',
    resolve: null,
  });

  function promptInput({
    title = 'Nhập thông tin',
    label = '',
    initialValue = '',
    placeholder = '',
    confirmLabel = 'Lưu',
  }) {
    return new Promise((resolve) => {
      promptDialog.title = title;
      promptDialog.label = label;
      promptDialog.value = String(initialValue ?? '');
      promptDialog.placeholder = placeholder;
      promptDialog.confirmLabel = confirmLabel;
      promptDialog.resolve = resolve;
      promptDialog.open = true;
    });
  }

  function submitPromptDialog() {
    const val = promptDialog.value;
    const resFn = promptDialog.resolve;
    promptDialog.open = false;
    promptDialog.resolve = null;
    if (resFn) resFn(val);
  }

  function cancelPromptDialog() {
    const resFn = promptDialog.resolve;
    promptDialog.open = false;
    promptDialog.resolve = null;
    if (resFn) resFn(null);
  }

  function hasAnyModalOpen() {
    return Boolean(
      mobileMoreSheetOpen.value ||
        captureGuideOpen.value ||
        adminNotifOpen.value ||
        quickAddOpen.value ||
        newSkinsPromptOpen.value ||
        missingEffectsOpen.value ||
        lightboxUrl.value ||
        confirmDialog.open ||
        promptDialog.open
    );
  }

  return {
    mobileDrawerOpen,
    mobileMoreSheetOpen,
    sidebarCollapsed,
    toggleSidebarCollapsed,
    captureGuideOpen,
    adminNotifOpen,
    quickAddOpen,
    newSkinsPromptOpen,
    missingEffectsOpen,
    lightboxUrl,
    toast,
    showToast,
    hideToast,
    confirmDialog,
    runConfirmedAction,
    submitConfirmDialog,
    cancelConfirmDialog,
    promptDialog,
    promptInput,
    submitPromptDialog,
    cancelPromptDialog,
    hasAnyModalOpen,
  };
});
