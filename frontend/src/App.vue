<script setup>
import { onBeforeUnmount, onMounted, watch } from 'vue';
import ConfirmReauthModal from './components/common/ConfirmReauthModal.vue';
import PosterLightboxModal from './components/common/PosterLightboxModal.vue';
import PromptInputModal from './components/common/PromptInputModal.vue';
import SupportNoticePopup from './components/common/SupportNoticePopup.vue';
import ToastBar from './components/common/ToastBar.vue';
import AppSidebar from './components/layout/AppSidebar.vue';
import AppTopbar from './components/layout/AppTopbar.vue';
import MobileBottomNav from './components/layout/MobileBottomNav.vue';
import AdminNotifModal from './components/modals/AdminNotifModal.vue';
import CaptureGuideModal from './components/modals/CaptureGuideModal.vue';
import MissingEffectsModal from './components/modals/MissingEffectsModal.vue';
import NewSkinsPromptModal from './components/modals/NewSkinsPromptModal.vue';
import QuickAddModal from './components/modals/QuickAddModal.vue';
import { useTheme } from './composables/useTheme.js';
import { useAccountsStore } from './stores/accounts.js';
import { useAdminStore } from './stores/admin.js';
import { useAuthStore } from './stores/auth.js';
import { useCatalogStore } from './stores/catalog.js';
import { useStudioStore } from './stores/studio.js';
import AuthView from './views/AuthView.vue';

// Initialize theme watcher early
useTheme();

const auth = useAuthStore();
const catalog = useCatalogStore();
const accounts = useAccountsStore();
const studio = useStudioStore();
const admin = useAdminStore();

// Autohide Scrollbar active scrolling indicator (Luật I18)
const scrollTimers = new WeakMap();
function handleGlobalScrollCapture(ev) {
  const t = ev.target;
  const el = t === document ? document.documentElement : t;
  if (!el || !el.classList) return;
  el.classList.add('is-scrolling');
  const prev = scrollTimers.get(el);
  if (prev) clearTimeout(prev);
  scrollTimers.set(
    el,
    window.setTimeout(() => {
      el.classList.remove('is-scrolling');
    }, 550)
  );
}

async function bootstrapAuthenticatedData() {
  studio.loadSettings();
  const tasks = [
    catalog.fetchCatalog(),
    accounts.fetchAccounts(),
    admin.fetchGarenaStatus(),
  ];
  if (auth.isAdmin) {
    tasks.push(admin.fetchDashboardStats(), admin.fetchGarenaAdminSettings());
    admin.startNotifPolling();
  } else {
    admin.stopNotifPolling();
  }
  await Promise.allSettled(tasks);
}

watch(
  () => auth.user?.id,
  (uid, prevUid) => {
    if (uid && uid !== prevUid) {
      bootstrapAuthenticatedData();
    } else if (!uid) {
      admin.stopNotifPolling();
    }
  }
);

onMounted(async () => {
  window.addEventListener('scroll', handleGlobalScrollCapture, { capture: true, passive: true });
  await auth.checkSession();
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', handleGlobalScrollCapture, { capture: true });
});
</script>

<template>
  <!-- Boot Spinner -->
  <div v-if="!auth.sessionChecked" class="boot-loading-screen">
    <div class="boot-spinner"></div>
  </div>

  <!-- Login / Register / Reset Screen -->
  <AuthView v-else-if="!auth.isAuthenticated" />

  <!-- Main Authenticated Studio Shell -->
  <div v-else class="min-h-screen flex bg-background text-foreground">
    <AppSidebar />

    <div class="flex-1 min-w-0 flex flex-col">
      <AppTopbar />

      <main class="flex-1 p-4 sm:p-6 pb-24 lg:pb-6 max-w-[1680px] w-full">
        <RouterView />
      </main>
    </div>

    <MobileBottomNav />

    <!-- Authenticated Global Modals -->
    <CaptureGuideModal />
    <NewSkinsPromptModal />
    <MissingEffectsModal />
    <QuickAddModal />
    <AdminNotifModal v-if="auth.isAdmin" />
  </div>

  <!-- Always-available Global Overlays -->
  <SupportNoticePopup v-if="auth.sessionChecked" />
  <ConfirmReauthModal />
  <PromptInputModal />
  <PosterLightboxModal />
  <ToastBar />
</template>
