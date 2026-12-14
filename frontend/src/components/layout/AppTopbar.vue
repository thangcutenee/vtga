<script setup>
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useTheme } from '../../composables/useTheme.js';
import { useAdminStore } from '../../stores/admin.js';
import { useAuthStore } from '../../stores/auth.js';
import { useUiStore } from '../../stores/ui.js';
import { emailInitial, formatVnd } from '../../utils/formatters.js';

const THEME_OPTIONS = [
  { key: 'system', icon: 'fa-solid fa-desktop', label: 'Hệ thống' },
  { key: 'light', icon: 'fa-solid fa-sun', label: 'Sáng' },
  { key: 'dark', icon: 'fa-solid fa-moon', label: 'Tối' },
];

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const admin = useAdminStore();
const ui = useUiStore();
const { mode, themeMeta, setTheme, cycleTheme } = useTheme();

const STUDIO_TOOL_PATHS = new Set(['/ghep-anh', '/sua-vi-tri', '/anh-da-ghep']);
const showCaptureGuideBtn = computed(() => STUDIO_TOOL_PATHS.has(route.path));
const pageTitle = computed(() => route.meta?.title || 'Vuthangghepanh');
const notifCount = computed(() => admin.notifications.length);

// Ensure strictly ONE <h1> per page (shell.md line 374):
// EditorView starts directly with the dual-column workspace without an internal <h1>,
// while other views render their own descriptive header <h1>.
const topbarUsesH1 = computed(() => route.path === '/sua-vi-tri');
</script>

<template>
  <header class="sticky top-0 z-40 h-14 lg:h-16 bg-surface border-b border-border px-4 sm:px-6 flex items-center justify-between gap-3">
    <!-- Left: Desktop Sidebar Toggle / Mobile Brand + Route Label -->
    <div class="flex items-center gap-2.5 min-w-0">
      <button
        type="button"
        class="hidden lg:inline-flex w-9 h-9 rounded-xl items-center justify-center text-muted hover:text-foreground hover:bg-foreground/5 transition-colors outline-none"
        :aria-label="ui.sidebarCollapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'"
        :aria-expanded="!ui.sidebarCollapsed"
        :title="ui.sidebarCollapsed ? 'Mở rộng menu' : 'Thu gọn menu'"
        @click="ui.toggleSidebarCollapsed()"
      >
        <i
          class="fa-solid text-sm"
          :class="ui.sidebarCollapsed ? 'fa-indent' : 'fa-outdent'"
          aria-hidden="true"
        ></i>
      </button>

      <!-- Mobile Brand Badge -->
      <RouterLink
        to="/ghep-anh"
        class="lg:hidden w-8 h-8 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shrink-0 outline-none"
        aria-label="Trang chủ AoV Studio"
      >
        <i class="fa-solid fa-shield-halved text-xs" aria-hidden="true"></i>
      </RouterLink>

      <h1
        v-if="topbarUsesH1"
        class="text-base font-semibold text-foreground truncate"
      >
        {{ pageTitle }}
      </h1>
      <p
        v-else
        class="text-sm sm:text-base font-medium text-muted lg:text-foreground truncate"
      >
        {{ pageTitle }}
      </p>
    </div>

    <!-- Right: Equal-height Controls (shell.md: gap-2, uniform h-9) -->
    <div class="flex items-center gap-2 shrink-0">
      <!-- User VND Wallet Balance Chip -->
      <RouterLink
        v-if="auth.user && !auth.isAdmin && auth.quota"
        to="/tai-khoan"
        class="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-background hover:bg-button-hover px-2.5 text-xs font-semibold text-foreground tabular-nums transition-colors"
        title="Xem ví VNĐ, hạn mức và lịch sử giao dịch"
      >
        <i class="fa-solid fa-wallet text-primary text-xs" aria-hidden="true"></i>
        <span>{{ formatVnd(auth.quota.balance_vnd || 0) }}</span>
      </RouterLink>

      <!-- Capture Guide Button (only shown on the 3 Studio tool routes) -->
      <button
        v-if="showCaptureGuideBtn"
        type="button"
        class="inline-flex h-9 items-center justify-center gap-2 rounded-lg px-2.5 sm:px-3 text-sm font-medium text-muted hover:text-foreground hover:bg-foreground/5 transition-colors outline-none"
        title="Hướng dẫn chụp màn hình chuẩn"
        aria-label="Hướng dẫn chụp màn hình chuẩn"
        @click="ui.captureGuideOpen = true"
      >
        <i class="fa-solid fa-book-open text-xs" aria-hidden="true"></i>
        <span class="hidden md:inline">Hướng dẫn chụp</span>
      </button>

      <!-- Mobile Compact Theme Button (< sm) to prevent title truncation at 375px -->
      <button
        type="button"
        class="sm:hidden inline-flex w-9 h-9 items-center justify-center rounded-lg text-muted hover:text-foreground hover:bg-foreground/5 transition-colors outline-none"
        :aria-label="themeMeta.title"
        :title="themeMeta.title"
        @click="cycleTheme"
      >
        <i :class="[themeMeta.icon, 'text-sm']" aria-hidden="true"></i>
      </button>

      <!-- Direct 3-Option Segmented Theme Switcher on sm+ (M31: no blind cycling) -->
      <div
        role="radiogroup"
        aria-label="Chế độ giao diện"
        class="hidden sm:inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background border border-border h-9"
      >
        <button
          v-for="opt in THEME_OPTIONS"
          :key="opt.key"
          type="button"
          role="radio"
          :aria-checked="mode === opt.key"
          :aria-label="`Giao diện ${opt.label}`"
          :title="`Giao diện: ${opt.label}`"
          class="inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors outline-none"
          :class="
            mode === opt.key
              ? 'bg-surface text-foreground shadow-xs'
              : 'text-muted hover:text-foreground'
          "
          @click="setTheme(opt.key)"
        >
          <i :class="[opt.icon, 'text-[11px]']" aria-hidden="true"></i>
          <span class="hidden xl:inline">{{ opt.label }}</span>
        </button>
      </div>

      <!-- Admin Notification Bell (icon-only per shell.md) -->
      <button
        v-if="auth.isAdmin"
        type="button"
        class="relative inline-flex w-9 h-9 items-center justify-center rounded-lg text-muted hover:text-foreground hover:bg-foreground/5 transition-colors outline-none"
        aria-label="Hộp thư thông báo Admin"
        title="Hộp thư thông báo Admin"
        @click="ui.adminNotifOpen = true"
      >
        <i class="fa-solid fa-bell text-sm" aria-hidden="true"></i>
        <span
          v-if="notifCount > 0"
          class="absolute top-1 right-1 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-semibold tabular-nums flex items-center justify-center"
        >
          {{ notifCount > 99 ? '99+' : notifCount }}
        </span>
      </button>

      <!-- Mobile User Avatar (on lg+, account lives in Sidebar bottom NavUser) -->
      <button
        v-if="auth.user"
        type="button"
        class="lg:hidden inline-flex w-9 h-9 items-center justify-center rounded-xl hover:bg-foreground/5 transition-colors outline-none"
        aria-label="Tài khoản của tôi"
        title="Tài khoản của tôi"
        @click="router.push('/tai-khoan')"
      >
        <span class="w-7 h-7 rounded-full bg-primary-light text-primary text-xs font-semibold flex items-center justify-center">
          {{ emailInitial(auth.user.email) }}
        </span>
      </button>
    </div>
  </header>
</template>
