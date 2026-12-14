<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAccountsStore } from '../../stores/accounts.js';
import { useAdminStore } from '../../stores/admin.js';
import { useAuthStore } from '../../stores/auth.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import { emailInitial } from '../../utils/formatters.js';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const admin = useAdminStore();
const accounts = useAccountsStore();
const studio = useStudioStore();
const ui = useUiStore();

const userMenuOpen = ref(false);
const userMenuWrapRef = ref(null);

const isCollapsed = computed(() => ui.sidebarCollapsed);
const dashboardMenuOpen = ref(route.path === '/dashboard');
const activeDashboardSection = computed(() => String(route.query.section || 'overview'));

watch(
  () => route.path,
  (path) => {
    if (path === '/dashboard') {
      dashboardMenuOpen.value = true;
    }
  }
);

const navGroups = computed(() => {
  const groups = [
    {
      id: 'studio',
      label: 'Công cụ ghép',
      items: [
        {
          path: '/ghep-anh',
          label: 'Ghép ảnh',
          icon: 'fa-solid fa-wand-magic-sparkles',
          count: null,
        },
        {
          path: '/sua-vi-tri',
          label: 'Sửa vị trí',
          icon: 'fa-solid fa-table-cells-large',
          count: studio.activeSkins.length || null,
          actionable: studio.activeSkins.length > 0,
        },
        {
          path: '/anh-da-ghep',
          label: 'Ảnh đã ghép',
          icon: 'fa-solid fa-images',
          count: accounts.myAccounts.length || null,
        },
      ],
    },
    {
      id: 'personal',
      label: 'Cá nhân',
      items: [
        {
          path: '/cau-hinh',
          label: 'Cấu hình',
          icon: 'fa-solid fa-sliders',
          count: null,
        },
        {
          path: '/tai-khoan',
          label: 'Tài khoản',
          icon: 'fa-solid fa-circle-user',
          count: null,
        },
      ],
    },
  ];

  if (auth.isAdmin) {
    groups.push({
      id: 'admin',
      label: 'Quản trị',
      items: [
        {
          path: '/dashboard',
          label: 'Dashboard',
          icon: 'fa-solid fa-chart-column',
          count: admin.stats.total_users || null,
          children: [
            { id: 'overview', label: 'Tổng quan & Biểu đồ', icon: 'fa-solid fa-chart-line' },
            { id: 'users', label: 'Người dùng', icon: 'fa-solid fa-users', count: admin.stats.total_users || null },
            { id: 'codes', label: 'Giftcode & Mã', icon: 'fa-solid fa-ticket' },
            { id: 'pricing', label: 'Giá, Giới hạn & Garena', icon: 'fa-solid fa-tags' },
            { id: 'system', label: 'Hệ thống & Thông số', icon: 'fa-solid fa-microchip' },
            { id: 'audit', label: 'Nhật ký bảo mật', icon: 'fa-solid fa-shield-halved' },
          ],
        },
        {
          path: '/kho-skin',
          label: 'Kho Skin',
          icon: 'fa-solid fa-layer-group',
          count: null,
        },
        {
          path: '/train-xep-skin',
          label: 'Train Xếp Skin',
          icon: 'fa-solid fa-arrow-down-short-wide',
          count: null,
        },
        {
          path: '/backup',
          label: 'Backup & Server',
          icon: 'fa-solid fa-server',
          count: null,
        },
      ],
    });
  }

  return groups;
});

const displayUserName = computed(() => {
  const em = String(auth.user?.email || '').trim();
  if (!em) return 'Tài khoản';
  const at = em.indexOf('@');
  return at > 0 ? em.slice(0, at) : em;
});

function formatCount(n) {
  if (!n || n <= 0) return '';
  return n > 999 ? '999+' : String(n);
}

function handleDashboardParentClick() {
  if (isCollapsed.value) {
    ui.sidebarCollapsed = false;
    dashboardMenuOpen.value = true;
    if (route.path !== '/dashboard') {
      router.push({ path: '/dashboard', query: { section: 'overview' } });
    }
    return;
  }
  dashboardMenuOpen.value = !dashboardMenuOpen.value;
}

async function handleLogout() {
  userMenuOpen.value = false;
  admin.stopNotifPolling();
  await auth.logout();
}

function goProfile() {
  userMenuOpen.value = false;
  router.push('/tai-khoan');
}

function goSettings() {
  userMenuOpen.value = false;
  router.push('/cau-hinh');
}

function handleOutsideClick(e) {
  if (!userMenuOpen.value) return;
  if (userMenuWrapRef.value && !userMenuWrapRef.value.contains(e.target)) {
    userMenuOpen.value = false;
  }
}

onMounted(() => {
  window.addEventListener('click', handleOutsideClick);
});

onBeforeUnmount(() => {
  window.removeEventListener('click', handleOutsideClick);
});
</script>

<template>
  <!-- Desktop Collapsible Sidebar (lg+); Mobile uses MobileBottomNav -->
  <aside
    class="hidden lg:flex flex-col justify-between shrink-0 bg-surface sticky top-0 h-screen overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none select-none dark:border-r dark:border-border"
    :class="isCollapsed ? 'w-16' : 'w-60'"
  >
    <!-- Top Brand Bar (h-16 aligned with AppTopbar border-b) -->
    <div>
      <div class="h-16 px-4 border-b border-border flex items-center gap-3 overflow-hidden whitespace-nowrap">
        <RouterLink
          to="/ghep-anh"
          class="w-8 h-8 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shrink-0 outline-none"
          title="Vuthangghepanh"
        >
          <i class="fa-solid fa-shield-halved text-sm" aria-hidden="true"></i>
        </RouterLink>
        <RouterLink
          to="/ghep-anh"
          class="min-w-0 flex items-center text-[15px] font-bold tracking-tight text-foreground truncate transition-opacity duration-150 outline-none"
          :class="isCollapsed ? 'opacity-0 pointer-events-none' : 'opacity-100'"
        >
          Vuthangghepanh
        </RouterLink>
      </div>

      <!-- Navigation Groups (icons centered at x=32px when w-16: px-3 [12] + link px-3 [12] + half icon [8] = 32) -->
      <nav aria-label="Điều hướng chính" class="px-3 py-3 overflow-y-auto max-h-[calc(100vh-8.5rem)]">
        <div
          v-for="(grp, gIdx) in navGroups"
          :key="grp.id"
          :class="gIdx > 0 ? 'mt-4' : ''"
        >
          <!-- Group Heading / Collapsed Divider Dash -->
          <div class="relative h-7 px-3 flex items-center overflow-hidden">
            <span
              class="text-xs font-medium uppercase tracking-wide text-muted whitespace-nowrap transition-opacity duration-150"
              :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
            >
              {{ grp.label }}
            </span>
            <span
              aria-hidden="true"
              class="absolute left-3 w-4 h-px bg-border-strong transition-opacity duration-150"
              :class="isCollapsed ? 'opacity-100' : 'opacity-0'"
            ></span>
          </div>

          <div class="app-sidebar-nav">
            <template v-for="item in grp.items" :key="item.path">
              <template v-if="item.children && item.children.length">
                <button
                  type="button"
                  class="nav-link w-full text-left"
                  :class="{ active: route.path === item.path }"
                  :aria-expanded="!isCollapsed && dashboardMenuOpen"
                  :title="isCollapsed ? item.label : undefined"
                  @click="handleDashboardParentClick"
                >
                  <i
                    v-if="!isCollapsed"
                    class="fa-solid fa-chevron-down text-[11px] text-muted shrink-0 transition-transform duration-200"
                    :class="dashboardMenuOpen ? 'rotate-180' : ''"
                    aria-hidden="true"
                  ></i>
                  <i :class="[item.icon, 'nav-icon']" aria-hidden="true"></i>
                  <span
                    class="min-w-0 flex-1 truncate transition-opacity duration-150"
                    :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
                  >
                    {{ item.label }}
                  </span>
                </button>
                <div
                  v-show="!isCollapsed"
                  class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
                  :class="dashboardMenuOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
                >
                  <div class="min-h-0 overflow-hidden">
                    <div class="ml-4 pl-2.5 py-1 border-l border-border space-y-0.5">
                      <RouterLink
                        v-for="sub in item.children"
                        :key="sub.id"
                        :to="{ path: '/dashboard', query: { section: sub.id } }"
                        class="flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors outline-none"
                        :class="
                          route.path === '/dashboard' && activeDashboardSection === sub.id
                            ? 'bg-primary-light text-primary font-semibold'
                            : 'text-muted hover:text-foreground hover:bg-item-hover'
                        "
                      >
                        <i :class="[sub.icon, 'w-4 text-center text-xs shrink-0']" aria-hidden="true"></i>
                        <span class="min-w-0 flex-1 truncate">{{ sub.label }}</span>
                        <span v-if="sub.count" class="text-xs font-semibold tabular-nums opacity-80">
                          {{ formatCount(sub.count) }}
                        </span>
                      </RouterLink>
                    </div>
                  </div>
                </div>
              </template>
              <RouterLink
                v-else
                :to="item.path"
                class="nav-link"
                :class="{ active: route.path === item.path }"
                :aria-current="route.path === item.path ? 'page' : undefined"
                :aria-label="
                  isCollapsed
                    ? item.count
                      ? `${item.label} (${item.count})`
                      : item.label
                    : undefined
                "
                :title="
                  isCollapsed
                    ? item.count
                      ? `${item.label} · ${item.count}`
                      : item.label
                    : undefined
                "
              >
                <i :class="[item.icon, 'nav-icon']" aria-hidden="true"></i>
                <span
                  class="min-w-0 flex-1 truncate transition-opacity duration-150"
                  :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
                >
                  {{ item.label }}
                </span>

                <template v-if="item.count">
                  <span
                    aria-hidden="true"
                    class="nav-count"
                    :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
                  >
                    {{ formatCount(item.count) }}
                  </span>
                  <span
                    v-if="item.actionable"
                    aria-hidden="true"
                    class="absolute left-6 top-2.5 w-1.5 h-1.5 rounded-full bg-primary transition-opacity duration-150"
                    :class="isCollapsed ? 'opacity-100' : 'opacity-0'"
                  ></span>
                </template>
              </RouterLink>
            </template>
          </div>
        </div>
      </nav>
    </div>

    <!-- Bottom Account Row (shell.md NavUser: px-3 + row px-1 + w-8 avatar -> center 32px) -->
    <div v-if="auth.user" ref="userMenuWrapRef" class="relative px-3 py-3 border-t border-border">
      <button
        type="button"
        class="flex h-10 w-full items-center gap-2.5 overflow-hidden whitespace-nowrap rounded-xl px-1 text-left transition-colors outline-none"
        :class="isCollapsed ? '' : 'hover:bg-item-hover'"
        :aria-expanded="userMenuOpen"
        aria-label="Menu tài khoản"
        :title="isCollapsed ? auth.user.email : undefined"
        @click.stop="userMenuOpen = !userMenuOpen"
      >
        <span
          class="w-8 h-8 rounded-full bg-primary-light text-primary text-xs font-semibold flex items-center justify-center shrink-0 transition-shadow"
          :class="isCollapsed ? 'hover:ring-2 hover:ring-foreground/15' : ''"
        >
          {{ emailInitial(auth.user.email) }}
        </span>
        <span
          class="min-w-0 flex-1 truncate text-sm font-medium text-foreground transition-opacity duration-150"
          :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
        >
          {{ displayUserName }}
        </span>
        <i
          class="fa-solid fa-angles-up-down text-xs text-muted shrink-0 pr-1.5 transition-opacity duration-150"
          :class="isCollapsed ? 'opacity-0' : 'opacity-100'"
          aria-hidden="true"
        ></i>
      </button>

      <!-- Account Popover (opens upward) -->
      <Teleport to="body">
        <Transition name="pop-fade">
          <div
            v-if="userMenuOpen"
            class="fixed left-3 bottom-16 z-[140] w-56 rounded-2xl border border-border bg-surface-overlay p-1 shadow-popover"
            @click.stop
          >
            <div class="px-3 py-2 border-b border-border mb-1">
              <div class="text-xs font-medium text-foreground truncate" :title="auth.user.email">
                {{ auth.user.email }}
              </div>
              <div class="text-[11px] text-muted mt-0.5">
                {{ auth.isAdmin ? 'Quản trị viên' : 'Thành viên' }}
              </div>
            </div>

            <button
              type="button"
              class="dash-action-item"
              @click="goProfile"
            >
              <i class="fa-solid fa-circle-user w-4 text-center text-muted" aria-hidden="true"></i>
              <span>Tài khoản của tôi</span>
            </button>

            <button
              type="button"
              class="dash-action-item"
              @click="goSettings"
            >
              <i class="fa-solid fa-sliders w-4 text-center text-muted" aria-hidden="true"></i>
              <span>Cấu hình mặc định</span>
            </button>

            <div class="my-1 border-t border-border"></div>

            <button
              type="button"
              class="dash-action-item danger"
              @click="handleLogout"
            >
              <i class="fa-solid fa-right-from-bracket w-4 text-center" aria-hidden="true"></i>
              <span>Đăng xuất</span>
            </button>
          </div>
        </Transition>
      </Teleport>
    </div>
  </aside>
</template>
