import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { configureApiClient } from './api/client.js';
import { router } from './router/index.js';
import { useAdminStore } from './stores/admin.js';
import { useAuthStore } from './stores/auth.js';
import { useUiStore } from './stores/ui.js';
import './styles/main.css';

// Auto-retry images that drop during high-concurrency HTTP/1.1 bursts
document.addEventListener(
  'error',
  (e) => {
    const img = e.target;
    if (
      !img ||
      img.tagName !== 'IMG' ||
      !img.src ||
      img.src.startsWith('data:') ||
      img.src.startsWith('blob:')
    ) {
      return;
    }
    const tries = Number(img.dataset.retry || 0);
    if (tries >= 4) return;
    img.dataset.retry = String(tries + 1);
    let base =
      img.dataset.origSrc ||
      (img.dataset.origSrc = img.src
        .replace(/([?&])_r=\d+&?/, '$1')
        .replace(/[?&]$/, ''));
    if (tries === 1 && /\/data\/saved_posters\/[^?]+\.(png|webp)(\?|$)/i.test(base)) {
      base = base.replace(/\.(png|webp)(\?|$)/i, '.jpg$2');
      img.dataset.origSrc = base;
    }
    setTimeout(() => {
      img.src = `${base}${base.includes('?') ? '&' : '?'}_r=${Date.now()}`;
    }, 400 * (tries + 1));
  },
  true
);

// Autohide thin scrollbar active scrolling indicator
let scrollActiveTimer = 0;
window.addEventListener(
  'scroll',
  () => {
    document.documentElement.classList.add('is-scrolling');
    clearTimeout(scrollActiveTimer);
    scrollActiveTimer = window.setTimeout(() => {
      document.documentElement.classList.remove('is-scrolling');
    }, 800);
  },
  { passive: true }
);

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.use(router);

const authStore = useAuthStore();
const uiStore = useUiStore();
const adminStore = useAdminStore();

configureApiClient({
  onUnauthorized: () => {
    adminStore.stopNotifPolling();
    authStore.clearSessionOn401();
  },
  onToast: (msg) => {
    uiStore.showToast(msg);
  },
});

app.mount('#app');
