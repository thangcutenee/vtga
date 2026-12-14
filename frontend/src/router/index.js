import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '../stores/auth.js';
import { useStudioStore } from '../stores/studio.js';
import { useUiStore } from '../stores/ui.js';

const routes = [
  {
    path: '/',
    redirect: '/ghep-anh',
  },
  {
    path: '/dashboard',
    name: 'dashboard',
    component: () => import('../views/DashboardView.vue'),
    meta: { title: 'Dashboard quản trị', adminOnly: true },
  },
  {
    path: '/ghep-anh',
    name: 'hub',
    component: () => import('../views/HubView.vue'),
    meta: { title: 'Ghép ảnh tự động' },
  },
  {
    path: '/anh-da-ghep',
    name: 'accounts',
    component: () => import('../views/AccountsView.vue'),
    meta: { title: 'Ảnh đã ghép' },
  },
  {
    path: '/sua-vi-tri',
    name: 'editor',
    component: () => import('../views/EditorView.vue'),
    meta: { title: 'Sửa vị trí & Kết quả' },
  },
  {
    path: '/kho-skin',
    name: 'library',
    component: () => import('../views/LibraryView.vue'),
    meta: { title: 'Kho Skin', adminOnly: true },
  },
  { path: '/train-xep-skin', name: 'train-order', component: () => import('../views/SkinOrderTrainerView.vue'), meta: { title: 'Train Xếp Skin', adminOnly: true } },
  {
    path: '/cau-hinh',
    name: 'settings',
    component: () => import('../views/SettingsView.vue'),
    meta: { title: 'Cấu hình' },
  },
  {
    path: '/backup',
    name: 'backup',
    component: () => import('../views/BackupView.vue'),
    meta: { title: 'Backup & Server', adminOnly: true },
  },
  {
    path: '/tai-khoan',
    name: 'profile',
    component: () => import('../views/ProfileView.vue'),
    meta: { title: 'Tài khoản của tôi' },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/ghep-anh',
  },
];

export const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior() {
    return { top: 0 };
  },
});

router.beforeEach((to) => {
  const ui = useUiStore();
  ui.mobileDrawerOpen = false;
  ui.mobileMoreSheetOpen = false;

  const auth = useAuthStore();
  if (to.meta?.adminOnly && auth.sessionChecked && auth.isAuthenticated && !auth.isAdmin) {
    return { path: '/ghep-anh' };
  }

  if (to.path === '/ghep-anh') {
    const studio = useStudioStore();
    if (studio.isEditingSavedAccount) {
      studio.resetHubSessionState({ clearPosterPreview: true });
    }
  }
  return true;
});
