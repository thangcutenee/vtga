<script setup>
import { computed, ref } from 'vue';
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

const ADMIN_ROUTES = ['/dashboard', '/kho-skin', '/train-xep-skin', '/backup', '/tai-khoan'];

const mobileDashOpen = ref(route.path === '/dashboard');

const activeDashboardSection = computed(() => String(route.query.section || 'overview'));

const dashboardSubLinks = computed(() => [
  { id: 'overview', label: 'Tổng quan & Biểu đồ', icon: 'fa-solid fa-chart-line' },
  { id: 'users', label: 'Người dùng', icon: 'fa-solid fa-users', count: admin.stats.total_users || null },
  { id: 'codes', label: 'Giftcode & Mã giảm giá', icon: 'fa-solid fa-ticket' },
  { id: 'pricing', label: 'Giá, Giới hạn & Garena', icon: 'fa-solid fa-tags' },
  { id: 'system', label: 'Hệ thống & Thông số ảnh', icon: 'fa-solid fa-microchip' },
  { id: 'audit', label: 'Nhật ký bảo mật', icon: 'fa-solid fa-shield-halved' },
]);

const primaryTabs = computed(() => [
  {
    path: '/ghep-anh',
    label: 'Ghép ảnh',
    icon: 'fa-solid fa-wand-magic-sparkles',
    badge: null,
  },
  {
    path: '/sua-vi-tri',
    label: 'Sửa vị trí',
    icon: 'fa-solid fa-table-cells-large',
    badge: studio.activeSkins.length || null,
  },
  {
    path: '/anh-da-ghep',
    label: 'Lịch sử',
    icon: 'fa-solid fa-images',
    badge: accounts.myAccounts.length || null,
  },
  {
    path: '/cau-hinh',
    label: 'Cấu hình',
    icon: 'fa-solid fa-sliders',
    badge: null,
  },
]);

const isMoreActive = computed(() => ADMIN_ROUTES.includes(route.path));

const moreSheetLinks = computed(() => {
  const list = [];
  if (auth.isAdmin) {
    list.push(
      {
        path: '/dashboard',
        label: 'Dashboard quản trị',
        desc: 'Thống kê người dùng, công suất & nhật ký bảo mật',
        icon: 'fa-solid fa-chart-column',
        count: admin.stats.total_users || null,
        isDashboardAccordion: true,
      },
      {
        path: '/kho-skin',
        label: 'Kho Skin hệ thống',
        desc: 'Quản lý danh mục trang phục, Tag bậc & thứ tự ưu tiên',
        icon: 'fa-solid fa-layer-group',
        count: null,
      },
      {
        path: '/train-xep-skin',
        label: 'Train Xếp Skin',
        desc: 'Tự xếp thứ tự toàn Kho & tạo cụm skin đứng cạnh nhau',
        icon: 'fa-solid fa-arrow-down-short-wide',
        count: null,
      },
      {
        path: '/backup',
        label: 'Backup & Server',
        desc: 'Sao lưu ZIP, dọn rác máy chủ & cấu hình Proxy Garena',
        icon: 'fa-solid fa-server',
        count: null,
      }
    );
  }
  list.push({
    path: '/tai-khoan',
    label: 'Tài khoản của tôi',
    desc: 'Thông tin cá nhân, phiên thiết bị & đổi mật khẩu',
    icon: 'fa-solid fa-circle-user',
    count: null,
  });
  return list;
});

function navigateFromSheet(path) {
  ui.mobileMoreSheetOpen = false;
  router.push(path);
}

function navigateDashboardSection(sectionId) {
  ui.mobileMoreSheetOpen = false;
  router.push({ path: '/dashboard', query: { section: sectionId } });
}

async function handleMobileLogout() {
  ui.mobileMoreSheetOpen = false;
  admin.stopNotifPolling();
  await auth.logout();
}
</script>

<template>
  <!-- Mobile 5-Tab Bottom Navigation Bar (< lg, shell.md lines 116-127) -->
  <nav
    aria-label="Điều hướng di động"
    class="lg:hidden fixed inset-x-0 bottom-0 z-50 bg-surface border-t border-border pb-[env(safe-area-inset-bottom,0px)] select-none"
  >
    <div class="grid grid-cols-5 h-16">
      <RouterLink
        v-for="tab in primaryTabs"
        :key="tab.path"
        :to="tab.path"
        :aria-current="route.path === tab.path ? 'page' : undefined"
        class="relative flex flex-col items-center justify-center gap-1 text-xs transition-colors outline-none"
        :class="
          route.path === tab.path
            ? 'text-primary font-medium'
            : 'text-muted hover:text-foreground'
        "
        @click="ui.mobileMoreSheetOpen = false"
      >
        <span class="relative inline-flex items-center justify-center w-6 h-5">
          <i :class="[tab.icon, 'text-base']" aria-hidden="true"></i>
          <!-- Negative top/right offset anchors count pill over top-right corner of 24x20 icon box without shifting label baseline -->
          <span
            v-if="tab.badge && tab.badge > 0"
            class="absolute -top-1.5 -right-3 min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-[10px] font-semibold tabular-nums flex items-center justify-center"
          >
            {{ tab.badge > 99 ? '99+' : tab.badge }}
          </span>
        </span>
        <span class="truncate max-w-full px-1">{{ tab.label }}</span>
      </RouterLink>

      <!-- 5th Tab: Direct Profile for Members, or "Thêm / Quản trị" Sheet Trigger for All/Admin -->
      <button
        type="button"
        :aria-expanded="ui.mobileMoreSheetOpen"
        class="relative flex flex-col items-center justify-center gap-1 text-xs transition-colors outline-none"
        :class="
          isMoreActive || ui.mobileMoreSheetOpen
            ? 'text-primary font-medium'
            : 'text-muted hover:text-foreground'
        "
        @click="ui.mobileMoreSheetOpen = !ui.mobileMoreSheetOpen"
      >
        <span class="relative inline-flex items-center justify-center w-6 h-5">
          <i
            class="fa-solid text-base"
            :class="auth.isAdmin ? 'fa-grid-2 fa-th-large' : 'fa-circle-user'"
            aria-hidden="true"
          ></i>
        </span>
        <span class="truncate max-w-full px-1">{{ auth.isAdmin ? 'Quản trị' : 'Tài khoản' }}</span>
      </button>
    </div>
  </nav>

  <!-- Mobile Bottom Sheet for More / Admin + Account + Logout (500ms in / 350ms out) -->
  <Teleport to="body">
    <Transition name="sheet-backdrop">
      <div
        v-if="ui.mobileMoreSheetOpen"
        class="lg:hidden fixed inset-0 z-[150] bg-black/20"
        @click="ui.mobileMoreSheetOpen = false"
      ></div>
    </Transition>

    <Transition name="sheet-up">
      <div
        v-if="ui.mobileMoreSheetOpen"
        role="dialog"
        aria-modal="true"
        aria-label="Menu mở rộng"
        class="lg:hidden fixed inset-x-0 bottom-0 z-[160] rounded-t-2xl border-t border-border bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-modal space-y-3"
      >
        <div class="w-10 h-1 rounded-full bg-border-strong mx-auto" aria-hidden="true"></div>

        <!-- Account Summary Row -->
        <div
          v-if="auth.user"
          class="flex items-center justify-between gap-3 p-3 rounded-xl bg-background border border-border"
        >
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-10 h-10 rounded-full bg-primary-light text-primary text-sm font-semibold flex items-center justify-center shrink-0">
              {{ emailInitial(auth.user.email) }}
            </span>
            <div class="min-w-0">
              <div class="text-sm font-semibold text-foreground truncate">{{ auth.user.email }}</div>
              <div class="text-xs text-muted">
                {{ auth.isAdmin ? 'Quản trị viên hệ thống' : 'Thành viên Studio' }}
              </div>
            </div>
          </div>

          <button
            type="button"
            class="btn-text-danger shrink-0"
            @click="handleMobileLogout"
          >
            <i class="fa-solid fa-right-from-bracket text-xs" aria-hidden="true"></i>
            <span>Đăng xuất</span>
          </button>
        </div>

        <!-- Navigation Items -->
        <div class="divide-y divide-border rounded-xl border border-border bg-surface overflow-hidden">
          <template v-for="item in moreSheetLinks" :key="item.path">
            <div v-if="item.isDashboardAccordion">
              <button
                type="button"
                class="w-full flex items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface-hover"
                :class="route.path === item.path ? 'bg-primary-light/60' : ''"
                :aria-expanded="mobileDashOpen"
                @click="mobileDashOpen = !mobileDashOpen"
              >
                <i
                  class="fa-solid fa-chevron-down text-xs text-muted shrink-0 transition-transform duration-200"
                  :class="mobileDashOpen ? 'rotate-180' : ''"
                  aria-hidden="true"
                ></i>
                <span
                  class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                  :class="
                    route.path === item.path
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background text-foreground'
                  "
                >
                  <i :class="[item.icon, 'text-sm']" aria-hidden="true"></i>
                </span>
                <div class="min-w-0 flex-1">
                  <div class="text-sm font-medium text-foreground flex items-center gap-2">
                    <span class="truncate">{{ item.label }}</span>
                    <span v-if="item.count" class="text-xs text-muted tabular-nums">({{ item.count }})</span>
                  </div>
                  <div class="text-xs text-muted truncate">{{ item.desc }}</div>
                </div>
              </button>

              <div
                class="grid transition-all duration-200 ease-out"
                :class="mobileDashOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
              >
                <div class="overflow-hidden">
                  <div class="px-3.5 pb-3 pt-1 space-y-1">
                    <button
                      v-for="sub in dashboardSubLinks"
                      :key="sub.id"
                      type="button"
                      class="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-left transition-colors"
                      :class="
                        activeDashboardSection === sub.id
                          ? 'bg-primary-light text-primary'
                          : 'hover:bg-surface-hover text-foreground'
                      "
                      @click="navigateDashboardSection(sub.id)"
                    >
                      <i
                        :class="[sub.icon, 'text-sm w-4 text-center shrink-0']"
                        :style="activeDashboardSection === sub.id ? 'color: var(--color-primary)' : ''"
                        aria-hidden="true"
                      ></i>
                      <span class="text-sm flex-1 truncate">{{ sub.label }}</span>
                      <span v-if="sub.count" class="text-xs text-muted tabular-nums">({{ sub.count }})</span>
                      <i
                        v-if="activeDashboardSection === sub.id"
                        class="fa-solid fa-check text-xs shrink-0"
                        :style="'color: var(--color-primary)'"
                        aria-hidden="true"
                      ></i>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <button
              v-else
              type="button"
              class="w-full flex items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-surface-hover"
              :class="route.path === item.path ? 'bg-primary-light/60' : ''"
              @click="navigateFromSheet(item.path)"
            >
              <span
                class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
                :class="
                  route.path === item.path
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-foreground'
                "
              >
                <i :class="[item.icon, 'text-sm']" aria-hidden="true"></i>
              </span>
              <div class="min-w-0 flex-1">
                <div class="text-sm font-medium text-foreground flex items-center gap-2">
                  <span class="truncate">{{ item.label }}</span>
                  <span v-if="item.count" class="text-xs text-muted tabular-nums">({{ item.count }})</span>
                </div>
                <div class="text-xs text-muted truncate">{{ item.desc }}</div>
              </div>
              <i class="fa-solid fa-chevron-right text-xs text-muted shrink-0" aria-hidden="true"></i>
            </button>
          </template>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
