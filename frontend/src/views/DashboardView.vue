<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { apiFetch } from '../api/client.js';
import AdminDeleteUserModal from '../components/admin/AdminDeleteUserModal.vue';
import AdminPosterDefaultsCard from '../components/admin/AdminPosterDefaultsCard.vue';
import AdminQueueMonitorCard from '../components/admin/AdminQueueMonitorCard.vue';
import AdminResetPassModal from '../components/admin/AdminResetPassModal.vue';
import AdminStorageCleanupCard from '../components/admin/AdminStorageCleanupCard.vue';
import AdminUserQuotaModal from '../components/admin/AdminUserQuotaModal.vue';
import AdminUserWalletModal from '../components/admin/AdminUserWalletModal.vue';
import EditWatermarkOverlay from '../components/editor/EditWatermarkOverlay.vue';
import { useAdminStore } from '../stores/admin.js';
import { useAuthStore } from '../stores/auth.js';
import { useUiStore } from '../stores/ui.js';
import {
  emailInitial,
  formatAuditAction,
  formatPlanBadgeInfo,
  formatRelativeVi,
  formatVnd,
} from '../utils/formatters.js';

const route = useRoute();
const adminStore = useAdminStore();
const authStore = useAuthStore();
const ui = useUiStore();

const DASHBOARD_SECTION_META = {
  overview: {
    title: 'Tổng quan & Biểu đồ',
    desc: 'Thống kê nhanh toàn hệ thống, tài khoản đăng ký mới và sản lượng ảnh 30 ngày',
  },
  users: {
    title: 'Quản lý người dùng',
    desc: 'Tìm kiếm, lọc tài khoản, nạp ví VNĐ, cấp lượt ghép, khoá hoặc đặt lại mật khẩu',
  },
  codes: {
    title: 'Giftcode & Mã giảm giá',
    desc: 'Tạo và quản lý mã kích hoạt lượt ghép, cộng ví VNĐ và mã giảm giá',
  },
  pricing: {
    title: 'Giá ghép, Giới hạn & Garena',
    desc: 'Bật/tắt chế độ giới hạn, đơn giá VNĐ, đăng ký mới, chống clone, Garena và Watermark',
  },
  system: {
    title: 'Hệ thống & Thông số ảnh',
    desc: 'Giám sát hàng chờ xử lý thời gian thực, dọn rác lưu trữ và khoảng cách ảnh mặc định',
  },
  audit: {
    title: 'Nhật ký bảo mật',
    desc: 'Theo dõi lịch sử đăng nhập, thao tác quản trị và các thay đổi quan trọng trên hệ thống',
  },
};
const activeSection = computed(() => {
  const raw = String(route.query.section || 'overview');
  return raw in DASHBOARD_SECTION_META ? raw : 'overview';
});
const activeSectionMeta = computed(() => DASHBOARD_SECTION_META[activeSection.value]);

const refreshBusy = ref(false);
const maxUsersInput = ref(0);
const maxUsersDirty = ref(false);

const searchInput = ref(adminStore.usersState.q || '');
const openMenuUserId = ref('');

const resetModalOpen = ref(false);
const deleteModalOpen = ref(false);
const quotaModalOpen = ref(false);
const walletModalOpen = ref(false);
const modalTargetUser = ref(null);

// Limit Mode, New User Defaults & VND Render Price local form synced from adminStore.limitSettings
const limitBusy = ref(false);
const garenaToggleBusy = ref(false);
const garenaEnabled = computed(() => Boolean(adminStore.garenaStatus.enabled));
const defaultPosterCreditsInput = ref(0);
const defaultBalanceVndInput = ref(0);
const defaultGarenaDailyInput = ref(0);
const renderPriceVndInput = ref(0);
const freeEditMaxInput = ref(1);
const freeEditWindowHoursInput = ref(24);
const editWmLine1Input = ref('VTGA.CLICK');
const editWmLine2Input = ref('CHƯA THANH TOÁN');
const limitFormDirty = ref(false);
const wmFormDirty = ref(false);

// Giftcode & Discount Voucher generator state
const codeFormOpen = ref(false);
const codeBusy = ref(false);
const codeKind = ref('gift'); // 'gift' | 'discount'
const codePosterCredits = ref(5);
const codeBonusVnd = ref(0);
const codeGarenaDaily = ref(0);
const codeDurationDays = ref(30);
const codeDiscountType = ref('percent'); // 'percent' | 'fixed'
const codeDiscountValue = ref(20);
const codeDiscountMode = ref('uses'); // 'uses' | 'days'
const codeDiscountUses = ref(5);
const codeMaxUses = ref(1);
const codeCount = ref(1);
const codeCustom = ref('');
const codeNote = ref('');
const lastCreatedCodes = ref([]);

watch(
  () => [
    adminStore.limitSettings.default_new_user_poster_credits,
    adminStore.limitSettings.default_new_user_balance_vnd,
    adminStore.limitSettings.default_new_user_garena_daily,
    adminStore.limitSettings.render_price_vnd,
    adminStore.limitSettings.free_edit_max_count,
    adminStore.limitSettings.free_edit_window_hours,
  ],
  ([defCredits, defBalance, defGarena, priceVnd, maxEdits, winHours]) => {
    if (!limitFormDirty.value) {
      defaultPosterCreditsInput.value = Math.max(0, Number(defCredits ?? 0));
      defaultBalanceVndInput.value = Math.max(0, Number(defBalance ?? 0));
      defaultGarenaDailyInput.value = Number(defGarena ?? 0);
      renderPriceVndInput.value = Math.max(0, Number(priceVnd ?? 0));
      freeEditMaxInput.value = Math.max(0, Number(maxEdits ?? 1));
      freeEditWindowHoursInput.value = Math.max(1, Number(winHours ?? 24));
    }
  },
  { immediate: true }
);

watch(
  () => [
    adminStore.limitSettings.edit_watermark_line1,
    adminStore.limitSettings.edit_watermark_line2,
  ],
  ([l1, l2]) => {
    if (!wmFormDirty.value) {
      editWmLine1Input.value = String(l1 ?? 'VTGA.CLICK');
      editWmLine2Input.value = String(l2 ?? 'CHƯA THANH TOÁN');
    }
  },
  { immediate: true }
);

let autoTimer = 0;
let searchDebounce = 0;

watch(
  () => adminStore.stats.max_users,
  (val) => {
    if (!maxUsersDirty.value) {
      maxUsersInput.value = Number(val || 0);
    }
  },
  { immediate: true }
);

function isSelf(u) {
  return Boolean(u && authStore.user && u.id === authStore.user.id);
}

// Capacity calculation
const capacityPct = computed(() => {
  const max = Number(adminStore.stats.max_users || 0);
  const cur = Number(adminStore.stats.total_users || 0);
  if (max <= 0) return 0;
  return Math.min(100, Math.round((cur / max) * 100));
});

const capacityLevelClass = computed(() => {
  if (Number(adminStore.stats.max_users || 0) <= 0) return '';
  if (capacityPct.value >= 90) return 'danger';
  if (capacityPct.value >= 75) return 'warn';
  return '';
});

// 30-day Bar Charts
const signupSeries = computed(() => {
  const list = Array.isArray(adminStore.stats.daily_signups) ? adminStore.stats.daily_signups : [];
  const max = Math.max(1, ...list.map((d) => Number(d.count || 0)));
  const sum = list.reduce((acc, d) => acc + Number(d.count || 0), 0);
  return {
    items: list.map((d) => ({
      date: d.date,
      count: Number(d.count || 0),
      heightPct: d.count > 0 ? Math.max(8, Math.round((Number(d.count) / max) * 100)) : 2,
    })),
    max,
    sum,
    startLabel: list[0]?.date?.slice(5) || '',
    midLabel: list[Math.floor(list.length / 2)]?.date?.slice(5) || '',
    endLabel: list[list.length - 1]?.date?.slice(5) || '',
  };
});

const posterSeries = computed(() => {
  const list = Array.isArray(adminStore.stats.daily_posters) ? adminStore.stats.daily_posters : [];
  const max = Math.max(1, ...list.map((d) => Number(d.count || 0)));
  const sum = list.reduce((acc, d) => acc + Number(d.count || 0), 0);
  return {
    items: list.map((d) => ({
      date: d.date,
      count: Number(d.count || 0),
      heightPct: d.count > 0 ? Math.max(8, Math.round((Number(d.count) / max) * 100)) : 2,
    })),
    max,
    sum,
    startLabel: list[0]?.date?.slice(5) || '',
    midLabel: list[Math.floor(list.length / 2)]?.date?.slice(5) || '',
    endLabel: list[list.length - 1]?.date?.slice(5) || '',
  };
});

function buildPageSlots(total, cur) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  if (cur <= 4) {
    return [1, 2, 3, 4, 5, '...', total];
  }
  if (cur >= total - 3) {
    return [1, '...', total - 4, total - 3, total - 2, total - 1, total];
  }
  return [1, '...', cur - 1, cur, cur + 1, '...', total];
}

const userPageSlots = computed(() =>
  buildPageSlots(adminStore.usersState.total_pages || 1, adminStore.usersState.page || 1)
);

const auditPageSlots = computed(() =>
  buildPageSlots(adminStore.auditState.total_pages || 1, adminStore.auditState.page || 1)
);

async function handleManualRefresh() {
  refreshBusy.value = true;
  try {
    await adminStore.refreshDashboardAll();
  } finally {
    refreshBusy.value = false;
  }
}

async function handleToggleRegister() {
  const nextVal = !adminStore.stats.allow_register;
  const res = await adminStore.toggleAllowRegister(nextVal);
  if (res.ok) {
    authStore.allowRegister = Boolean(res.allow_register);
    ui.showToast(
      res.allow_register
        ? 'Đã mở đăng ký tài khoản mới.'
        : 'Đã khoá chức năng đăng ký tài khoản mới.'
    );
    adminStore.fetchAuditLogs();
  }
}

async function handleSaveMaxUsers() {
  const parsed = Number.parseInt(String(maxUsersInput.value ?? '0'), 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100000) {
    ui.showToast('Giới hạn user phải là số nguyên từ 0 đến 100000.');
    return;
  }

  const res = await ui.runConfirmedAction({
    title: 'Cập nhật giới hạn tổng tài khoản',
    message:
      parsed === 0
        ? 'Đặt giới hạn về 0 (không giới hạn số lượng tài khoản đăng ký)?'
        : `Đặt giới hạn tối đa ${parsed} tài khoản trên toàn hệ thống?`,
    confirmLabel: 'Lưu giới hạn',
    onExecute: (reauthPw) => adminStore.saveMaxUsers(parsed, reauthPw),
  });

  if (res && res.ok && !res.cancelled) {
    maxUsersDirty.value = false;
    maxUsersInput.value = Number(adminStore.stats.max_users || 0);
    ui.showToast('Đã lưu giới hạn số lượng user.');
  }
}

function onSearchInput() {
  clearTimeout(searchDebounce);
  searchDebounce = window.setTimeout(() => {
    adminStore.fetchAdminUsers({ q: searchInput.value.trim(), page: 1 });
  }, 300);
}

function clearSearch() {
  searchInput.value = '';
  clearTimeout(searchDebounce);
  adminStore.fetchAdminUsers({ q: '', page: 1 });
}

function onUserFilterChange(overrides) {
  adminStore.fetchAdminUsers({ ...overrides, page: 1 });
}

function changeUsersPage(nextPage) {
  const p = Math.max(1, Math.min(adminStore.usersState.total_pages, nextPage));
  if (p !== adminStore.usersState.page) {
    adminStore.fetchAdminUsers({ page: p });
  }
}

function toggleActionMenu(userId) {
  openMenuUserId.value = openMenuUserId.value === userId ? '' : userId;
}

function closeActionMenu() {
  openMenuUserId.value = '';
}

function openResetPassModal(u) {
  closeActionMenu();
  modalTargetUser.value = u;
  resetModalOpen.value = true;
}

function openQuotaModal(u) {
  closeActionMenu();
  if (u.role === 'admin') return;
  modalTargetUser.value = u;
  quotaModalOpen.value = true;
}

function openWalletModal(u) {
  closeActionMenu();
  if (u.role === 'admin') return;
  modalTargetUser.value = u;
  walletModalOpen.value = true;
}

async function handleToggleGarenaEnabled() {
  if (garenaToggleBusy.value) return;
  garenaToggleBusy.value = true;
  try {
    const nextEnabled = !garenaEnabled.value;
    const res = await adminStore.toggleGarenaEnabled(nextEnabled);
    if (res.ok) {
      ui.showToast(
        nextEnabled
          ? 'Đã BẬT tính năng nhập tài khoản / mật khẩu Garena.'
          : 'Đã TẮT tính năng Garena và ẩn toàn bộ mục giới hạn lượt login Garena / ngày.'
      );
    } else {
      ui.showToast(res.error || 'Không thể đổi trạng thái tính năng Garena.');
    }
  } finally {
    garenaToggleBusy.value = false;
  }
}

async function handleToggleLimitMode() {
  if (limitBusy.value) return;
  limitBusy.value = true;
  try {
    const nextEnabled = !adminStore.limitSettings.enabled;
    const res = await adminStore.saveLimitSettings({ enabled: nextEnabled });
    if (res.ok) {
      ui.showToast(
        nextEnabled
          ? 'Đã BẬT chế độ giới hạn hạn mức & chống Acc Clone.'
          : 'Đã TẮT chế độ giới hạn hạn mức (mọi tài khoản ghép tự do).'
      );
    } else {
      ui.showToast(res.error || 'Không thể đổi trạng thái chế độ giới hạn.');
    }
  } finally {
    limitBusy.value = false;
  }
}

async function handleToggleAntiCloneOption(field) {
  if (limitBusy.value) return;
  limitBusy.value = true;
  try {
    const nextVal = !adminStore.limitSettings[field];
    const res = await adminStore.saveLimitSettings({ [field]: nextVal });
    if (res.ok) {
      ui.showToast('Đã cập nhật quy tắc chống tạo Acc Clone.');
    }
  } finally {
    limitBusy.value = false;
  }
}

async function handleSaveLimitConfig() {
  if (limitBusy.value) return;
  limitBusy.value = true;
  try {
    const res = await adminStore.saveLimitSettings({
      default_new_user_poster_daily: 0,
      default_new_user_balance_vnd: Math.max(0, Math.trunc(Number(defaultBalanceVndInput.value ?? 0))),
      default_new_user_poster_credits: Math.max(0, Math.trunc(Number(defaultPosterCreditsInput.value ?? 0))),
      default_new_user_garena_daily: Number(defaultGarenaDailyInput.value ?? 0),
      render_price_vnd: Math.max(0, Math.trunc(Number(renderPriceVndInput.value ?? 0))),
      free_edit_max_count: Math.max(0, Math.min(10, Math.trunc(Number(freeEditMaxInput.value ?? 1)))),
      free_edit_window_hours: Math.max(1, Math.min(168, Math.trunc(Number(freeEditWindowHoursInput.value ?? 24)))),
    });
    if (res.ok) {
      limitFormDirty.value = false;
      defaultBalanceVndInput.value = Math.max(0, Number(res.settings.default_new_user_balance_vnd ?? 0));
      defaultPosterCreditsInput.value = Math.max(0, Number(res.settings.default_new_user_poster_credits ?? 0));
      defaultGarenaDailyInput.value = Number(res.settings.default_new_user_garena_daily ?? 0);
      renderPriceVndInput.value = Math.max(0, Number(res.settings.render_price_vnd ?? 0));
      freeEditMaxInput.value = Number(res.settings.free_edit_max_count ?? 1);
      freeEditWindowHoursInput.value = Number(res.settings.free_edit_window_hours ?? 24);
      ui.showToast('Đã lưu quy tắc tài khoản mới, đơn giá/tấm & chính sách chỉnh sửa.');
    } else {
      ui.showToast(res.error || 'Không thể lưu cấu hình.');
    }
  } finally {
    limitBusy.value = false;
  }
}

async function handleToggleEditWatermark() {
  if (limitBusy.value) return;
  limitBusy.value = true;
  try {
    const nextVal = !adminStore.limitSettings.edit_watermark_enabled;
    const res = await adminStore.saveLimitSettings({ edit_watermark_enabled: nextVal });
    if (res.ok) {
      ui.showToast(
        nextVal
          ? 'Đã BẬT chèn Watermark chéo lúc khách hàng sửa ảnh.'
          : 'Đã TẮT chèn Watermark lúc sửa ảnh.'
      );
    } else {
      ui.showToast(res.error || 'Không thể đổi trạng thái Watermark.');
    }
  } finally {
    limitBusy.value = false;
  }
}

async function handleSaveWatermarkText() {
  if (limitBusy.value) return;
  limitBusy.value = true;
  try {
    const res = await adminStore.saveLimitSettings({
      edit_watermark_line1: String(editWmLine1Input.value || '').trim().slice(0, 40),
      edit_watermark_line2: String(editWmLine2Input.value || '').trim().slice(0, 40),
    });
    if (res.ok) {
      wmFormDirty.value = false;
      editWmLine1Input.value = res.settings.edit_watermark_line1;
      editWmLine2Input.value = res.settings.edit_watermark_line2;
      ui.showToast('Đã lưu nội dung Watermark lúc sửa ảnh.');
    } else {
      ui.showToast(res.error || 'Không thể lưu nội dung Watermark.');
    }
  } finally {
    limitBusy.value = false;
  }
}

async function handleCreateCodes() {
  if (codeBusy.value) return;
  codeBusy.value = true;
  try {
    const payload =
      codeKind.value === 'discount'
        ? {
            code_kind: 'discount',
            discount_type: codeDiscountType.value,
            discount_value: Math.max(0, Math.trunc(Number(codeDiscountValue.value || 0))),
            discount_mode: codeDiscountMode.value,
            discount_uses: Math.max(1, Math.trunc(Number(codeDiscountUses.value || 1))),
            duration_days: Math.max(1, Math.trunc(Number(codeDurationDays.value || 7))),
            max_uses: Math.max(1, Number(codeMaxUses.value || 1)),
            count: codeCustom.value.trim() ? 1 : Math.max(1, Math.min(50, Number(codeCount.value || 1))),
            custom_code: codeCustom.value.trim(),
            note: codeNote.value.trim(),
          }
        : {
            code_kind: 'gift',
            poster_quota_daily: 0,
            poster_credits: Math.max(0, Number(codePosterCredits.value ?? 0)),
            bonus_vnd: Math.max(0, Math.trunc(Number(codeBonusVnd.value ?? 0))),
            garena_quota_daily: garenaEnabled.value ? Number(codeGarenaDaily.value ?? 0) : 0,
            duration_days: garenaEnabled.value ? Math.max(0, Number(codeDurationDays.value ?? 0)) : 0,
            max_uses: Math.max(1, Number(codeMaxUses.value || 1)),
            count: codeCustom.value.trim() ? 1 : Math.max(1, Math.min(50, Number(codeCount.value || 1))),
            custom_code: codeCustom.value.trim(),
            note: codeNote.value.trim(),
          };
    const res = await adminStore.createActivationCodes(payload);
    if (!res.ok) {
      ui.showToast(res.error || 'Không thể tạo mã.');
      return;
    }
    lastCreatedCodes.value = res.codes || [];
    codeCustom.value = '';
    ui.showToast(`Đã tạo ${lastCreatedCodes.value.length} mã mới.`);
  } finally {
    codeBusy.value = false;
  }
}

async function copyCodeText(txt, label = 'Đã sao chép mã.') {
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    ui.showToast(label);
  } catch {
    ui.showToast(txt);
  }
}

async function handleDeleteCode(codeObj) {
  const res = await ui.runConfirmedAction({
    title: 'Xoá mã ưu đãi',
    message: `Thu hồi và xoá mã "${codeObj.code}"? Người dùng chưa nhập mã này sẽ không thể sử dụng nữa.`,
    confirmLabel: 'Xoá mã',
    danger: true,
    onExecute: () => adminStore.deleteActivationCode(codeObj.code),
  });
  if (res && res.ok && !res.cancelled) {
    ui.showToast(`Đã xoá mã ${codeObj.code}.`);
  }
}

function formatCodeSummary(c) {
  if (c.code_kind === 'discount') {
    const valTxt =
      c.discount_type === 'fixed' ? `Giảm ${formatVnd(c.discount_value)}` : `Giảm ${c.discount_value}%`;
    const scopeTxt =
      c.discount_mode === 'days'
        ? `trong ${c.duration_days} ngày`
        : `cho ${c.discount_uses} lượt ghép`;
    return `Voucher · ${valTxt} ${scopeTxt}`;
  }

  const parts = [];
  if (c.poster_credits > 0) parts.push(`+${c.poster_credits} lượt ghép (0đ)`);
  if (c.bonus_vnd > 0) parts.push(`+${formatVnd(c.bonus_vnd)}`);

  if (c.garena_quota_daily === -1) parts.push('∞ Garena/ngày');
  else if (c.garena_quota_daily > 0) parts.push(`${c.garena_quota_daily} Garena/ngày`);

  if (c.garena_quota_daily !== 0 && c.duration_days > 0) {
    parts.push(`Hạn ${c.duration_days} ngày`);
  } else if (c.garena_quota_daily !== 0) {
    parts.push('Vĩnh viễn');
  }

  return parts.length > 0 ? `Giftcode · ${parts.join(' · ')}` : 'Giftcode';
}

function openDeleteUserModal(u) {
  closeActionMenu();
  if (isSelf(u)) return;
  modalTargetUser.value = u;
  deleteModalOpen.value = true;
}

async function handleToggleUserStatus(u) {
  closeActionMenu();
  if (isSelf(u)) return;
  const isLocked = u.status === 'locked';
  const nextStatus = isLocked ? 'active' : 'locked';

  const res = await ui.runConfirmedAction({
    title: isLocked ? 'Mở khoá tài khoản' : 'Khoá tài khoản người dùng',
    message: isLocked
      ? `Mở khoá cho phép ${u.email} đăng nhập trở lại?`
      : `Khoá tài khoản ${u.email}? Mọi phiên đăng nhập hiện tại của người dùng này sẽ bị ngắt ngay lập tức.`,
    confirmLabel: isLocked ? 'Mở khoá' : 'Khoá tài khoản',
    danger: !isLocked,
    onExecute: () =>
      apiFetch('/api/admin/users/set-status', {
        method: 'POST',
        json: { id: u.id, status: nextStatus },
        silentErrorToast: true,
      }),
  });

  if (res && res.ok && !res.cancelled) {
    ui.showToast(
      isLocked ? `Đã mở khoá ${u.email}.` : `Đã khoá tài khoản ${u.email}.`
    );
    adminStore.refreshDashboardAll();
  }
}

async function handleToggleUserRole(u) {
  closeActionMenu();
  if (isSelf(u)) return;
  const isAdm = u.role === 'admin';
  const nextRole = isAdm ? 'user' : 'admin';

  const res = await ui.runConfirmedAction({
    title: isAdm ? 'Hạ quyền xuống Thành viên' : 'Nâng quyền lên Quản trị viên',
    message: isAdm
      ? `Hạ quyền ${u.email} xuống Thành viên (User)? Phiên đăng nhập hiện tại của họ sẽ bị đăng xuất.`
      : `Cấp toàn quyền Quản trị viên (Admin) cho ${u.email}?`,
    confirmLabel: isAdm ? 'Hạ quyền' : 'Cấp quyền Admin',
    danger: isAdm,
    onExecute: (reauthPw) =>
      apiFetch('/api/admin/users/set-role', {
        method: 'POST',
        json: {
          id: u.id,
          role: nextRole,
          ...(reauthPw ? { re_auth_password: reauthPw } : {}),
        },
        silentErrorToast: true,
      }),
  });

  if (res && res.ok && !res.cancelled) {
    ui.showToast(
      isAdm
        ? `Đã hạ quyền ${u.email} xuống Thành viên.`
        : `Đã nâng quyền ${u.email} lên Admin.`
    );
    adminStore.refreshDashboardAll();
  }
}

async function handleRevokeSessions(u) {
  closeActionMenu();
  const res = await ui.runConfirmedAction({
    title: 'Thu hồi phiên đăng nhập',
    message: isSelf(u)
      ? 'Đăng xuất tất cả các thiết bị khác của bạn (giữ lại phiên hiện tại)?'
      : `Thu hồi toàn bộ phiên đăng nhập đang hoạt động của ${u.email}?`,
    confirmLabel: 'Thu hồi phiên',
    danger: true,
    onExecute: () =>
      apiFetch('/api/admin/users/revoke-sessions', {
        method: 'POST',
        json: { id: u.id },
        silentErrorToast: true,
      }),
  });

  if (res && res.ok && !res.cancelled) {
    ui.showToast(`Đã thu hồi ${res.revoked ?? 0} phiên của ${u.email}.`);
    adminStore.refreshDashboardAll();
  }
}

function onModalActionSuccess() {
  adminStore.refreshDashboardAll();
}

// Audit Logs
function onAuditActionFilterChange(e) {
  adminStore.fetchAuditLogs({ action: e.target.value, page: 1 });
}

function changeAuditPage(nextPage) {
  const p = Math.max(1, Math.min(adminStore.auditState.total_pages, nextPage));
  if (p !== adminStore.auditState.page) {
    adminStore.fetchAuditLogs({ page: p });
  }
}

function formatAuditDetail(log) {
  const d = log?.detail;
  if (!d || typeof d !== 'object') return '';
  const parts = [];
  if (d.role) parts.push(`vai trò: ${d.role}`);
  if (d.status) parts.push(`trạng thái: ${d.status}`);
  if (d.allow_register !== undefined) parts.push(`mở ĐK: ${d.allow_register ? 'Bật' : 'Tắt'}`);
  if (d.max_users !== undefined) parts.push(`giới hạn: ${d.max_users}`);
  if (d.revoked !== undefined) parts.push(`thu hồi: ${d.revoked} phiên`);
  if (d.failed_count) parts.push(`sai ${d.failed_count} lần (${d.lock_minutes}p)`);
  if (d.restored_files !== undefined) parts.push(`${d.restored_files} tệp`);
  if (d.full !== undefined) parts.push(d.full ? 'Full ZIP' : 'Fast ZIP');
  if (d.enabled !== undefined) parts.push(`chế độ limit: ${d.enabled ? 'Bật' : 'Tắt'}`);
  if (d.plan_tier) parts.push(`gói: ${d.plan_tier}`);
  if (d.code) parts.push(`mã: ${d.code}`);
  if (d.count && Array.isArray(d.sample)) parts.push(`${d.count} mã (${d.sample[0] || ''})`);
  return parts.join(' · ');
}

function handleGlobalClick(e) {
  if (!openMenuUserId.value) return;
  if (!e.target.closest('.dash-action-wrap')) {
    openMenuUserId.value = '';
  }
}

function handleGlobalKeydown(e) {
  if (e.key === 'Escape' && openMenuUserId.value) {
    openMenuUserId.value = '';
  }
}

function handleVisibilityChange() {
  if (!document.hidden) {
    adminStore.refreshDashboardAll();
  }
}

onMounted(() => {
  adminStore.refreshDashboardAll();
  window.addEventListener('click', handleGlobalClick);
  window.addEventListener('keydown', handleGlobalKeydown);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  autoTimer = window.setInterval(() => {
    if (!document.hidden) {
      adminStore.refreshDashboardAll();
    }
  }, 60_000);
});

onBeforeUnmount(() => {
  clearInterval(autoTimer);
  clearTimeout(searchDebounce);
  window.removeEventListener('click', handleGlobalClick);
  window.removeEventListener('keydown', handleGlobalKeydown);
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>

<template>
  <div class="space-y-5 page-enter">
    <!-- Top Header (Single H1, text-xl font-semibold) -->
    <div class="row-between flex-wrap gap-3">
      <div>
        <h1 class="text-xl font-semibold text-foreground">Dashboard · {{ activeSectionMeta.title }}</h1>
        <p class="hint-xs mt-1">
          {{ activeSectionMeta.desc }}
          <span v-if="adminStore.lastStatsUpdated" class="ml-1 font-medium text-foreground tabular-nums">
            · Cập nhật lúc {{ adminStore.lastStatsUpdated }}
          </span>
        </p>
      </div>

      <button
        type="button"
        class="btn-outline-sm"
        :disabled="refreshBusy"
        @click="handleManualRefresh"
      >
        <i class="fa-solid fa-arrows-rotate text-xs" :class="{ 'fa-spin': refreshBusy }"></i>
        <span>Làm mới</span>
      </button>
    </div>

    <!-- Asian Bento 2-Col Mobile / 3-Col Tablet / 6-Col Desktop KPI Grid (R2 stat metric grid) -->
    <div v-if="activeSection === 'overview'" class="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
      <!-- 1. Tổng user -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Tổng tài khoản</div>
        <div class="text-xl sm:text-2xl font-semibold text-foreground tabular-nums">
          {{ adminStore.stats.total_users }}
          <span class="text-xs sm:text-sm font-medium text-muted">
            / {{ adminStore.stats.max_users > 0 ? adminStore.stats.max_users : '∞' }}
          </span>
        </div>
        <div class="hint-xs mt-1 truncate">
          {{
            adminStore.stats.max_users > 0
              ? `Đã dùng ${capacityPct}% giới hạn`
              : 'Không giới hạn số lượng'
          }}
        </div>
      </div>

      <!-- 2. Admin / Thành viên -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Admin / Thành viên</div>
        <div class="text-xl sm:text-2xl font-semibold text-foreground tabular-nums">
          {{ adminStore.stats.admin_count }}
          <span class="text-muted font-normal">/</span>
          {{ adminStore.stats.member_count }}
        </div>
        <div class="hint-xs mt-1 truncate">Quản trị & thành viên</div>
      </div>

      <!-- 3. User mới 7 ngày -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Mới 7 ngày</div>
        <div class="flex items-baseline gap-1.5 flex-wrap">
          <span class="text-xl sm:text-2xl font-semibold text-foreground tabular-nums">
            {{ adminStore.stats.new_users_7d }}
          </span>
          <span
            class="text-[11px] font-medium px-1.5 py-0.5 rounded-full tabular-nums"
            :style="
              adminStore.stats.new_users_7d_pct >= 0
                ? 'background: var(--success-bg); color: var(--success)'
                : 'background: var(--danger-bg); color: var(--danger)'
            "
          >
            {{ adminStore.stats.new_users_7d_pct >= 0 ? '+' : '-' }}{{ Math.abs(adminStore.stats.new_users_7d_pct) }}%
          </span>
        </div>
        <div class="hint-xs mt-1 truncate">So với 7 ngày trước</div>
      </div>

      <!-- 4. Đang hoạt động -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Đang online</div>
        <div class="text-xl sm:text-2xl font-semibold tabular-nums" style="color: var(--success)">
          {{ adminStore.stats.active_users_15m }}
        </div>
        <div class="hint-xs mt-1 truncate">Trong 15 phút qua</div>
      </div>

      <!-- 5. Bị khoá -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Đang khoá</div>
        <div
          class="text-xl sm:text-2xl font-semibold tabular-nums"
          :style="adminStore.stats.locked_users > 0 ? 'color: var(--danger)' : ''"
        >
          {{ adminStore.stats.locked_users }}
        </div>
        <div class="hint-xs mt-1 truncate">Tài khoản tạm khoá</div>
      </div>

      <!-- 6. Tổng ảnh đã ghép -->
      <div class="studio-card p-3.5 sm:p-4">
        <div class="text-xs font-medium text-muted mb-1.5">Tổng ảnh</div>
        <div class="flex items-baseline gap-1.5 flex-wrap">
          <span class="text-xl sm:text-2xl font-semibold text-foreground tabular-nums">
            {{ adminStore.stats.total_posters }}
          </span>
          <span
            class="text-[11px] font-medium px-1.5 py-0.5 rounded-full tabular-nums"
            style="background: var(--success-bg); color: var(--success)"
          >
            +{{ adminStore.stats.posters_today }}
          </span>
        </div>
        <div class="hint-xs mt-1 truncate">Lưu trên máy chủ</div>
      </div>
    </div>

    <!-- Real-time Server Load & Adaptive FIFO Render Queue Monitor -->
    <AdminQueueMonitorCard v-if="activeSection === 'system'" />

    <!-- Server-wide Default Poster Spacing & Top Badge Scale -->
    <AdminPosterDefaultsCard v-if="activeSection === 'system'" />

    <!-- Storage Usage, Auto-Delete Expired Posters & Scheduled Junk Cleanup -->
    <AdminStorageCleanupCard v-if="activeSection === 'system'" />

    <!-- 2 Pure-CSS 30-Day Bar Charts -->
    <div v-if="activeSection === 'overview'" class="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <!-- Signups 30d -->
      <section class="studio-card p-4 sm:p-5">
        <div class="row-between mb-3">
          <div>
            <h2 class="text-sm font-semibold text-foreground">Tài khoản đăng ký mới (30 ngày)</h2>
            <p class="hint-xs tabular-nums">
              Tổng 30 ngày: <strong class="text-foreground font-medium">{{ signupSeries.sum }}</strong> tài khoản
            </p>
          </div>
          <span class="det-chip">Đỉnh: {{ signupSeries.max }}/ngày</span>
        </div>

        <div class="dash-bar-chart">
          <div class="dash-bar-plot">
            <div
              v-for="item in signupSeries.items"
              :key="item.date"
              class="dash-bar-col"
              :title="`${item.date}: ${item.count} đăng ký mới`"
            >
              <div
                class="dash-bar-rect"
                :class="{ 'is-zero': item.count === 0 }"
                :style="{ height: `${item.heightPct}%` }"
              ></div>
            </div>
          </div>
          <div class="dash-bar-axis">
            <span>{{ signupSeries.startLabel }}</span>
            <span>{{ signupSeries.midLabel }}</span>
            <span>{{ signupSeries.endLabel }}</span>
          </div>
        </div>
      </section>

      <!-- Posters 30d -->
      <section class="studio-card p-4 sm:p-5">
        <div class="row-between mb-3">
          <div>
            <h2 class="text-sm font-semibold text-foreground">Sản lượng ảnh đã ghép (30 ngày)</h2>
            <p class="hint-xs tabular-nums">
              Tổng 30 ngày: <strong class="text-foreground font-medium">{{ posterSeries.sum }}</strong> ảnh
            </p>
          </div>
          <span class="det-chip">Đỉnh: {{ posterSeries.max }}/ngày</span>
        </div>

        <div class="dash-bar-chart">
          <div class="dash-bar-plot">
            <div
              v-for="item in posterSeries.items"
              :key="item.date"
              class="dash-bar-col"
              :title="`${item.date}: ${item.count} ảnh đã ghép`"
            >
              <div
                class="dash-bar-rect bar-emerald"
                :class="{ 'is-zero': item.count === 0 }"
                :style="{ height: `${item.heightPct}%` }"
              ></div>
            </div>
          </div>
          <div class="dash-bar-axis">
            <span>{{ posterSeries.startLabel }}</span>
            <span>{{ posterSeries.midLabel }}</span>
            <span>{{ posterSeries.endLabel }}</span>
          </div>
        </div>
      </section>
    </div>

    <!-- Registration & Capacity Policy Card -->
    <section v-if="activeSection === 'pricing'" class="studio-card p-4 sm:p-5">
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-5 items-center">
        <!-- Registration Switch Row -->
        <div class="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-background border border-border">
          <div class="min-w-0 cursor-pointer select-none" @click="handleToggleRegister">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm font-semibold text-foreground">Cho phép đăng ký tài khoản mới</span>
              <span
                class="status-pill"
                :class="adminStore.stats.allow_register ? 'status-active' : 'status-locked'"
              >
                {{ adminStore.stats.allow_register ? 'Đang mở' : 'Đang đóng' }}
              </span>
            </div>
            <p class="hint-xs mt-1">
              Khi tắt, khách mới không thể tự tạo tài khoản trên màn hình đăng nhập.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch"
            :aria-checked="Boolean(adminStore.stats.allow_register)"
            @click="handleToggleRegister"
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>

        <!-- Max Users & Capacity Bar -->
        <div class="space-y-2.5">
          <div class="row-between flex-wrap gap-2">
            <label for="dash-max-users-input" class="lbl-sm !mb-0">
              Giới hạn tổng số tài khoản (0 = Không giới hạn)
            </label>
            <div class="flex items-center gap-2">
              <input
                id="dash-max-users-input"
                v-model.number="maxUsersInput"
                type="number"
                min="0"
                max="100000"
                class="hub-input-sm !w-28 font-semibold tabular-nums"
                @input="maxUsersDirty = true"
              />
              <button
                type="button"
                class="btn-outline-sm !min-h-[38px] md:!min-h-[36px]"
                @click="handleSaveMaxUsers"
              >
                <span>Lưu giới hạn</span>
              </button>
            </div>
          </div>

          <div class="dash-progress-track">
            <div
              class="dash-progress-fill"
              :class="capacityLevelClass"
              :style="{
                width: adminStore.stats.max_users > 0 ? `${capacityPct}%` : '100%',
                opacity: adminStore.stats.max_users > 0 ? 1 : 0.25,
              }"
            ></div>
          </div>

          <div class="row-between text-xs text-muted tabular-nums">
            <span v-if="adminStore.stats.max_users > 0">
              Công suất:
              <strong class="text-foreground font-medium">
                {{ adminStore.stats.total_users }} / {{ adminStore.stats.max_users }}
              </strong>
              ({{ capacityPct }}%)
            </span>
            <span v-else>Đang mở không giới hạn số lượng tài khoản (0).</span>
            <span
              v-if="capacityPct >= 90 && adminStore.stats.max_users > 0"
              class="font-medium"
              style="color: var(--danger)"
            >
              Sắp chạm trần giới hạn
            </span>
          </div>
        </div>
      </div>
    </section>

    <!-- Limit Mode, Garena Toggle, New User Defaults, VND Pricing & Anti-Clone Master Control Card -->
    <section v-if="activeSection === 'pricing'" class="studio-card p-4 sm:p-5 space-y-4">
      <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <!-- Switch 1: Limit Mode -->
        <div class="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-background border border-border">
          <div class="min-w-0 cursor-pointer select-none" @click="handleToggleLimitMode">
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-sm font-semibold text-foreground">
                Chế độ giới hạn &amp; thu phí VNĐ
              </h2>
              <span
                class="status-pill"
                :class="adminStore.limitSettings.enabled ? 'status-active' : ''"
              >
                {{ adminStore.limitSettings.enabled ? 'Đang bật' : 'Đang tắt (Ghép tự do)' }}
              </span>
            </div>
            <p class="hint-xs mt-1">
              Sử dụng 2 đơn vị chính: Lượt ghép (0đ) và Ví VNĐ (Số tấm × Đơn giá, mặc định ưu tiên Lượt ghép → Ví VNĐ).
            </p>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch shrink-0"
            :disabled="limitBusy"
            :aria-checked="Boolean(adminStore.limitSettings.enabled)"
            aria-label="Bật hoặc tắt chế độ giới hạn hạn mức"
            @click="handleToggleLimitMode"
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>

        <!-- Switch 2: Garena Login Feature ON/OFF -->
        <div class="flex items-center justify-between gap-4 p-3.5 rounded-xl bg-background border border-border">
          <div class="min-w-0 cursor-pointer select-none" @click="handleToggleGarenaEnabled">
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-sm font-semibold text-foreground">
                Nhập tài khoản | mật khẩu Garena
              </h2>
              <span
                class="status-pill"
                :class="garenaEnabled ? 'status-active' : 'status-locked'"
              >
                {{ garenaEnabled ? 'Đang bật' : 'Đang tắt' }}
              </span>
            </div>
            <p class="hint-xs mt-1">
              Khi tắt: ẩn mục nhập tk/mk Garena với người dùng (Admin vẫn dùng được để test) và tắt toàn bộ mục giới hạn lượt login Garena / ngày.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch shrink-0"
            :disabled="garenaToggleBusy"
            :aria-checked="garenaEnabled"
            aria-label="Bật hoặc tắt tính năng đăng nhập Garena"
            @click="handleToggleGarenaEnabled"
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>
      </div>

      <!-- Dedicated Box: Auto Welcome Bonus for New Accounts -->
      <div class="p-3.5 sm:p-4 rounded-xl bg-background border border-primary/30 space-y-3">
        <div class="row-between flex-wrap gap-2">
          <div>
            <div class="text-sm font-semibold text-foreground flex items-center gap-2">
              <i class="fa-solid fa-gift text-primary text-xs" aria-hidden="true"></i>
              <span>Quà tặng tự động khi tạo tài khoản mới</span>
            </div>
            <div class="text-xs text-muted mt-0.5">
              Tự động cộng lượt ghép và tiền vào ví VNĐ ngay khi khách đăng ký nick mới (áp dụng cả Email &amp; Google)
            </div>
          </div>
          <span class="det-chip tabular-nums">
            {{
              Number(defaultPosterCreditsInput || 0) > 0 || Number(defaultBalanceVndInput || 0) > 0
                ? `Tặng ngay: +${Math.max(0, Number(defaultPosterCreditsInput || 0))} lượt · +${formatVnd(Math.max(0, Number(defaultBalanceVndInput || 0)))}`
                : 'Đang tắt (0 lượt · 0đ)'
            }}
          </span>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div class="sm:col-span-4">
            <label for="dash-def-credits" class="lbl-xs">Lượt ghép tặng nick mới</label>
            <input
              id="dash-def-credits"
              v-model.number="defaultPosterCreditsInput"
              type="number"
              min="0"
              max="10000"
              placeholder="0"
              class="hub-input-sm tabular-nums font-semibold"
              @input="limitFormDirty = true"
            />
          </div>

          <div class="sm:col-span-4">
            <label for="dash-def-balance" class="lbl-xs">Số tiền tặng nick mới (VNĐ)</label>
            <input
              id="dash-def-balance"
              v-model.number="defaultBalanceVndInput"
              type="number"
              min="0"
              step="1000"
              max="100000000"
              placeholder="0"
              class="hub-input-sm tabular-nums font-semibold"
              @input="limitFormDirty = true"
            />
          </div>

          <div class="sm:col-span-4 flex sm:justify-end">
            <button
              type="button"
              class="btn-merge-gold !min-h-9 px-4 w-full sm:w-auto"
              :disabled="limitBusy"
              @click="handleSaveLimitConfig"
            >
              <span>Lưu quà nick mới</span>
            </button>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <!-- Left 7 cols: Default New User Limits & VND Render Price -->
        <div class="lg:col-span-7 p-3.5 rounded-xl bg-background border border-border space-y-3">
          <div class="row-between flex-wrap gap-2">
            <div>
              <div class="text-sm font-semibold text-foreground">
                Đơn giá / tấm skin (VNĐ) &amp; Hạn chỉnh sửa
              </div>
              <div class="text-xs text-muted mt-0.5">
                Tiền VNĐ = Số tấm skin × Đơn giá (VD: 200đ/tấm). Nếu có lượt ghép: mỗi lần ghép hoặc sửa tăng tấm = 1 lượt ghép.
              </div>
            </div>
            <span class="det-chip tabular-nums">
              Tổng số dư ví: {{ formatVnd(adminStore.stats.total_balance_vnd || 0) }}
            </span>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 items-end">
            <div v-if="garenaEnabled">
              <label for="dash-def-garena" class="lbl-xs">Garena/ngày</label>
              <input
                id="dash-def-garena"
                v-model.number="defaultGarenaDailyInput"
                type="number"
                min="-1"
                max="1000"
                class="hub-input-sm tabular-nums font-semibold"
                @input="limitFormDirty = true"
              />
            </div>

            <div>
              <label for="dash-render-price" class="lbl-xs">Đơn giá / tấm (VNĐ)</label>
              <input
                id="dash-render-price"
                v-model.number="renderPriceVndInput"
                type="number"
                min="0"
                step="50"
                max="10000000"
                placeholder="200"
                class="hub-input-sm tabular-nums font-semibold"
                @input="limitFormDirty = true"
              />
            </div>

            <div>
              <label for="dash-edit-max" class="lbl-xs">Lần sửa/đơn</label>
              <input
                id="dash-edit-max"
                v-model.number="freeEditMaxInput"
                type="number"
                min="0"
                max="10"
                class="hub-input-sm tabular-nums font-semibold"
                @input="limitFormDirty = true"
              />
            </div>

            <div>
              <label for="dash-edit-hours" class="lbl-xs">Hạn sửa (giờ)</label>
              <input
                id="dash-edit-hours"
                v-model.number="freeEditWindowHoursInput"
                type="number"
                min="1"
                max="168"
                class="hub-input-sm tabular-nums font-semibold"
                @input="limitFormDirty = true"
              />
            </div>

            <div class="col-span-2 sm:col-span-3 flex justify-end">
              <button
                type="button"
                class="btn-outline-sm !min-h-9 px-4"
                :disabled="limitBusy"
                @click="handleSaveLimitConfig"
              >
                <span>Lưu đơn giá &amp; hạn sửa</span>
              </button>
            </div>
          </div>
        </div>

        <!-- Right 5 cols: Anti-Clone Email Guards -->
        <div class="lg:col-span-5 p-3.5 rounded-xl bg-background border border-border space-y-3">
          <div class="text-sm font-semibold text-foreground">Lớp lọc đăng ký chống spam clone</div>

          <div class="flex items-center justify-between gap-3">
            <div
              class="min-w-0 cursor-pointer select-none"
              @click="handleToggleAntiCloneOption('normalize_gmail_aliases')"
            >
              <div class="text-xs font-medium text-foreground">Gộp biến thể dấu chấm &amp; dấu cộng Gmail</div>
              <div class="text-xs text-muted">Chặn a.b+clone1@gmail.com tạo lại hộp thư cũ</div>
            </div>
            <button
              type="button"
              role="switch"
              class="ui-switch shrink-0"
              :disabled="limitBusy"
              :aria-checked="Boolean(adminStore.limitSettings.normalize_gmail_aliases)"
              @click="handleToggleAntiCloneOption('normalize_gmail_aliases')"
            >
              <span class="ui-switch-thumb"></span>
            </button>
          </div>

          <div class="border-t border-border pt-2.5 flex items-center justify-between gap-3">
            <div
              class="min-w-0 cursor-pointer select-none"
              @click="handleToggleAntiCloneOption('block_disposable_emails')"
            >
              <div class="text-xs font-medium text-foreground">Chặn tên miền email ảo 10 phút</div>
              <div class="text-xs text-muted">Từ chối yopmail, tempmail, mailinator...</div>
            </div>
            <button
              type="button"
              role="switch"
              class="ui-switch shrink-0"
              :disabled="limitBusy"
              :aria-checked="Boolean(adminStore.limitSettings.block_disposable_emails)"
              @click="handleToggleAntiCloneOption('block_disposable_emails')"
            >
              <span class="ui-switch-thumb"></span>
            </button>
          </div>
        </div>
      </div>

      <!-- Edit-Mode Repeating Diagonal Watermark Control (Admin Toggleable) -->
      <div class="p-3.5 rounded-xl bg-background border border-border space-y-3">
        <div class="flex items-center justify-between gap-4">
          <div class="min-w-0 cursor-pointer select-none" @click="handleToggleEditWatermark">
            <div class="flex items-center gap-2 flex-wrap">
              <div class="text-sm font-semibold text-foreground">
                Chèn Watermark chéo lúc khách sửa ảnh
              </div>
              <span
                class="status-pill"
                :class="adminStore.limitSettings.edit_watermark_enabled ? 'status-active' : 'status-locked'"
              >
                {{ adminStore.limitSettings.edit_watermark_enabled ? 'Đang bật' : 'Đang tắt' }}
              </span>
            </div>
            <p class="text-xs text-muted mt-0.5">
              Phủ kín chữ chéo 2 dòng lên bản xem trước lúc chỉnh sửa để chống chụp màn hình; bản xuất HD chính thức luôn sạch không có watermark.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            class="ui-switch shrink-0"
            :disabled="limitBusy"
            :aria-checked="Boolean(adminStore.limitSettings.edit_watermark_enabled)"
            aria-label="Bật hoặc tắt Watermark lúc sửa ảnh"
            @click="handleToggleEditWatermark"
          >
            <span class="ui-switch-thumb"></span>
          </button>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div class="md:col-span-4">
            <label for="dash-wm-line1" class="lbl-xs">Dòng 1 Watermark</label>
            <input
              id="dash-wm-line1"
              v-model="editWmLine1Input"
              type="text"
              maxlength="40"
              placeholder="VTGA.CLICK"
              class="hub-input-sm font-semibold"
              @input="wmFormDirty = true"
            />
          </div>

          <div class="md:col-span-4">
            <label for="dash-wm-line2" class="lbl-xs">Dòng 2 Watermark</label>
            <input
              id="dash-wm-line2"
              v-model="editWmLine2Input"
              type="text"
              maxlength="40"
              placeholder="CHƯA THANH TOÁN"
              class="hub-input-sm font-semibold"
              @input="wmFormDirty = true"
            />
          </div>

          <div class="md:col-span-2">
            <div class="relative h-10 rounded-lg overflow-hidden border border-border-strong bg-gradient-to-br from-indigo-900 via-purple-800 to-fuchsia-900">
              <EditWatermarkOverlay
                :visible="Boolean(adminStore.limitSettings.edit_watermark_enabled)"
                :line1="editWmLine1Input"
                :line2="editWmLine2Input"
                :compact="true"
              />
            </div>
          </div>

          <div class="md:col-span-2">
            <button
              type="button"
              class="btn-outline-sm w-full justify-center !min-h-10"
              :disabled="limitBusy"
              @click="handleSaveWatermarkText"
            >
              <span>Lưu chữ</span>
            </button>
          </div>
        </div>
      </div>
    </section>

    <!-- Giftcode & Discount Voucher Management Card -->
    <section
      v-if="activeSection === 'codes'"
      class="studio-card p-4 sm:p-5 space-y-4"
    >
      <div class="row-between flex-wrap gap-3">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h2 class="text-base font-semibold text-foreground">Giftcode &amp; Mã giảm giá ghép ảnh</h2>
            <span class="det-chip tabular-nums">
              {{ adminStore.stats.active_codes || 0 }} mã khả dụng
            </span>
          </div>
          <p class="hint-xs mt-0.5">
            Tạo Giftcode tặng lượt ghép (0đ) / cộng ví VNĐ, hoặc tạo Voucher giảm giá (% / VNĐ) cho chương trình marketing
          </p>
        </div>

        <button
          type="button"
          class="btn-merge-gold !min-h-9 !px-3.5 !text-xs"
          @click="codeFormOpen = !codeFormOpen"
        >
          <i class="fa-solid" :class="codeFormOpen ? 'fa-chevron-up' : 'fa-plus'"></i>
          <span>{{ codeFormOpen ? 'Thu gọn khung tạo mã' : 'Tạo mã mới' }}</span>
        </button>
      </div>

      <!-- Newly Created Codes Copy Box -->
      <div
        v-if="lastCreatedCodes.length > 0"
        class="p-3.5 rounded-xl border border-emerald-500/30 space-y-2"
        style="background: var(--success-bg)"
      >
        <div class="row-between flex-wrap gap-2">
          <span class="text-xs font-semibold" style="color: var(--success)">
            Vừa tạo thành công {{ lastCreatedCodes.length }} mã mới:
          </span>
          <button
            type="button"
            class="btn-outline-sm !min-h-8 !px-3 !text-xs"
            @click="copyCodeText(lastCreatedCodes.join('\n'), 'Đã sao chép toàn bộ mã mới tạo.')"
          >
            <i class="fa-regular fa-copy text-xs"></i>
            <span>Sao chép tất cả</span>
          </button>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="c in lastCreatedCodes"
            :key="c"
            type="button"
            class="px-2.5 py-1.5 min-h-8 rounded-lg bg-surface border border-border-strong font-mono text-xs font-semibold text-foreground hover:bg-button-hover inline-flex items-center gap-1.5"
            @click="copyCodeText(c)"
          >
            <span>{{ c }}</span>
            <i class="fa-regular fa-copy text-muted"></i>
          </button>
        </div>
      </div>

      <!-- Smooth Collapsible Code Generator Form -->
      <div v-if="codeFormOpen" class="p-4 rounded-xl bg-background border border-border space-y-4">
        <!-- Code Kind Selector: Giftcode vs Discount Voucher -->
        <div class="max-w-md">
          <div class="lbl-xs">Chọn loại mã</div>
          <div role="radiogroup" aria-label="Loại mã ưu đãi" class="seg-track">
            <button
              type="button"
              role="radio"
              :aria-checked="codeKind === 'gift'"
              class="mode-tab-btn !text-xs"
              :class="{ active: codeKind === 'gift' }"
              @click="codeKind = 'gift'"
            >
              Giftcode (Lượt / VNĐ)
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="codeKind === 'discount'"
              class="mode-tab-btn !text-xs"
              :class="{ active: codeKind === 'discount' }"
              @click="codeKind = 'discount'"
            >
              Voucher giảm giá ghép
            </button>
          </div>
        </div>

        <!-- Giftcode Fields (Lượt ghép & Ví VNĐ; Garena daily only when Garena is ON) -->
        <div
          v-if="codeKind === 'gift'"
          class="grid grid-cols-2 gap-3 items-end"
          :class="garenaEnabled ? 'sm:grid-cols-4' : 'sm:grid-cols-2'"
        >
          <div>
            <label for="code-poster-credits" class="lbl-xs">Cộng lượt ghép (0đ)</label>
            <input
              id="code-poster-credits"
              v-model.number="codePosterCredits"
              type="number"
              min="0"
              max="100000"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div>
            <label for="code-bonus-vnd" class="lbl-xs">Cộng ví VNĐ</label>
            <input
              id="code-bonus-vnd"
              v-model.number="codeBonusVnd"
              type="number"
              min="0"
              step="1000"
              max="100000000"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div v-if="garenaEnabled">
            <label for="code-garena-daily" class="lbl-xs">Login tk/mk / ngày</label>
            <input
              id="code-garena-daily"
              v-model.number="codeGarenaDaily"
              type="number"
              min="-1"
              max="1000"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div v-if="garenaEnabled">
            <label for="code-duration-days" class="lbl-xs">Hạn Garena (0=Vĩnh viễn)</label>
            <input
              id="code-duration-days"
              v-model.number="codeDurationDays"
              type="number"
              min="0"
              max="3650"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>
        </div>

        <!-- Discount Voucher Fields -->
        <div v-else class="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div class="sm:col-span-3">
            <label for="code-disc-type" class="lbl-xs">Kiểu giảm giá</label>
            <select id="code-disc-type" v-model="codeDiscountType" class="hub-select-sm">
              <option value="percent">Giảm theo %</option>
              <option value="fixed">Giảm tiền VNĐ</option>
            </select>
          </div>

          <div class="sm:col-span-3">
            <label for="code-disc-val" class="lbl-xs">
              {{ codeDiscountType === 'percent' ? 'Mức giảm (%)' : 'Mức giảm (VNĐ)' }}
            </label>
            <input
              id="code-disc-val"
              v-model.number="codeDiscountValue"
              type="number"
              :min="codeDiscountType === 'percent' ? 1 : 100"
              :max="codeDiscountType === 'percent' ? 100 : 10000000"
              :step="codeDiscountType === 'percent' ? 5 : 500"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div class="sm:col-span-3">
            <label for="code-disc-mode" class="lbl-xs">Hiệu lực Voucher</label>
            <select id="code-disc-mode" v-model="codeDiscountMode" class="hub-select-sm">
              <option value="uses">Theo số lần ghép</option>
              <option value="days">Theo số ngày</option>
            </select>
          </div>

          <div v-if="codeDiscountMode === 'uses'" class="sm:col-span-3">
            <label for="code-disc-uses" class="lbl-xs">Số lần ghép được giảm</label>
            <input
              id="code-disc-uses"
              v-model.number="codeDiscountUses"
              type="number"
              min="1"
              max="10000"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div v-else class="sm:col-span-3">
            <label for="code-disc-days" class="lbl-xs">Số ngày áp dụng</label>
            <input
              id="code-disc-days"
              v-model.number="codeDurationDays"
              type="number"
              min="1"
              max="3650"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div class="sm:col-span-2">
            <label for="code-max-uses" class="lbl-xs">Lượt nhập / mã</label>
            <input
              id="code-max-uses"
              v-model.number="codeMaxUses"
              type="number"
              min="1"
              max="10000"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div class="sm:col-span-2">
            <label for="code-batch-count" class="lbl-xs">Số lượng mã</label>
            <input
              id="code-batch-count"
              v-model.number="codeCount"
              type="number"
              min="1"
              max="50"
              :disabled="Boolean(codeCustom.trim())"
              class="hub-input-sm tabular-nums font-semibold"
            />
          </div>

          <div class="sm:col-span-3">
            <label for="code-custom-str" class="lbl-xs">Mã tự đặt (tuỳ chọn)</label>
            <input
              id="code-custom-str"
              v-model="codeCustom"
              type="text"
              maxlength="32"
              placeholder="Để trống tự sinh"
              class="hub-input-sm font-mono uppercase"
            />
          </div>

          <div class="sm:col-span-3">
            <label for="code-note-str" class="lbl-xs">Ghi chú mã</label>
            <input
              id="code-note-str"
              v-model="codeNote"
              type="text"
              maxlength="120"
              placeholder="VD: Event test web"
              class="hub-input-sm"
            />
          </div>

          <div class="sm:col-span-2">
            <button
              type="button"
              class="btn-merge-gold w-full justify-center !min-h-9 !text-xs"
              :disabled="codeBusy"
              @click="handleCreateCodes"
            >
              <i class="fa-solid" :class="codeBusy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"></i>
              <span>{{ codeBusy ? 'Đang tạo...' : 'Tạo mã' }}</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Desktop Activation Codes Table -->
      <div v-if="adminStore.codesState.codes.length > 0" class="hidden md:block">
        <table class="w-full text-left border-collapse dash-table">
          <thead>
            <tr>
              <th>Mã ưu đãi</th>
              <th>Quyền lợi</th>
              <th class="text-right">Lượt dùng</th>
              <th>Ghi chú &amp; ngày tạo</th>
              <th class="text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in adminStore.codesState.codes.slice(0, 15)" :key="c.code">
              <td class="whitespace-nowrap">
                <button
                  type="button"
                  class="px-2.5 py-1 min-h-8 rounded-lg bg-background border border-border-strong font-mono text-xs font-semibold text-foreground hover:bg-button-hover inline-flex items-center gap-1.5"
                  title="Bấm để sao chép mã"
                  @click="copyCodeText(c.code)"
                >
                  <span>{{ c.code }}</span>
                  <i class="fa-regular fa-copy text-muted"></i>
                </button>
              </td>
              <td class="text-xs text-foreground">
                {{ formatCodeSummary(c) }}
              </td>
              <td class="text-right whitespace-nowrap tabular-nums">
                <span
                  class="status-pill"
                  :class="c.is_active ? 'status-active' : 'status-locked'"
                >
                  {{ c.used_count }} / {{ c.max_uses }}
                </span>
              </td>
              <td class="text-xs text-muted">
                <span v-if="c.note" class="text-foreground font-medium mr-1.5">{{ c.note }}</span>
                <span class="tabular-nums">({{ (c.created_at || '').slice(0, 10) }})</span>
              </td>
              <td class="text-right whitespace-nowrap">
                <button
                  type="button"
                  class="btn-text-danger !min-h-8 !px-2.5 !text-xs"
                  @click="handleDeleteCode(c)"
                >
                  <i class="fa-regular fa-trash-can text-xs"></i>
                  <span>Xoá</span>
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Mobile Activation Codes Card List -->
      <div v-if="adminStore.codesState.codes.length > 0" class="md:hidden space-y-2">
        <div
          v-for="c in adminStore.codesState.codes.slice(0, 10)"
          :key="c.code"
          class="p-3 rounded-xl border border-border bg-background space-y-2 text-xs"
        >
          <div class="row-between gap-2">
            <button
              type="button"
              class="px-2.5 py-1 min-h-8 rounded-lg bg-surface border border-border-strong font-mono text-xs font-semibold text-foreground inline-flex items-center gap-1.5"
              @click="copyCodeText(c.code)"
            >
              <span>{{ c.code }}</span>
              <i class="fa-regular fa-copy text-muted"></i>
            </button>
            <span
              class="status-pill tabular-nums"
              :class="c.is_active ? 'status-active' : 'status-locked'"
            >
              {{ c.used_count }}/{{ c.max_uses }} lượt
            </span>
          </div>
          <div class="text-foreground">{{ formatCodeSummary(c) }}</div>
          <div class="row-between gap-2 pt-1 border-t border-border">
            <span class="text-muted truncate min-w-0 flex-1">{{ c.note || (c.created_at || '').slice(0, 10) }}</span>
            <button
              type="button"
              class="btn-text-danger !min-h-8 !px-2.5 !text-xs shrink-0 whitespace-nowrap"
              @click="handleDeleteCode(c)"
            >
              Xoá mã
            </button>
          </div>
        </div>
      </div>

      <div
        v-if="!adminStore.codesState.loading && adminStore.codesState.codes.length === 0"
        class="text-xs text-muted py-2"
      >
        Chưa có mã nào. Nhấn <strong>Tạo mã mới</strong> để tạo Giftcode hoặc Voucher giảm giá.
      </div>
    </section>

    <!-- User Management Card -->
    <section v-if="activeSection === 'users'" class="studio-card p-4 sm:p-5 space-y-4">
      <div class="row-between flex-wrap gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-base font-semibold text-foreground">Quản lý tài khoản người dùng</h2>
            <span class="det-chip">{{ adminStore.usersState.total }}</span>
          </div>
          <p class="hint-xs mt-0.5">Tìm kiếm, phân quyền, khoá tài khoản, thu hồi phiên hoặc đặt lại mật khẩu</p>
        </div>

        <!-- Filters Toolbar -->
        <div class="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <div class="relative flex-1 min-w-[180px] sm:w-60">
            <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs text-muted">
              <i class="fa-solid fa-magnifying-glass"></i>
            </span>
            <input
              v-model="searchInput"
              type="text"
              placeholder="Tìm theo email..."
              class="hub-input-sm !pl-8 !pr-8"
              @input="onSearchInput"
            />
            <span v-if="searchInput" class="absolute inset-y-0 right-2.5 flex items-center">
              <button
                type="button"
                class="relative before:absolute before:-inset-2 text-muted hover:text-foreground text-xs"
                aria-label="Xoá tìm kiếm"
                @click="clearSearch"
              >
                <i class="fa-solid fa-xmark"></i>
              </button>
            </span>
          </div>

          <select
            :value="adminStore.usersState.role"
            class="hub-select-sm !w-auto"
            aria-label="Lọc theo vai trò"
            @change="onUserFilterChange({ role: $event.target.value })"
          >
            <option value="">Tất cả vai trò</option>
            <option value="admin">Admin</option>
            <option value="user">Thành viên</option>
          </select>

          <select
            :value="adminStore.usersState.tier"
            class="hub-select-sm !w-auto"
            aria-label="Lọc theo hạn mức & ví"
            @change="onUserFilterChange({ tier: $event.target.value })"
          >
            <option value="">Tất cả hạn mức</option>
            <option value="has_quota">Đã cấp lượt</option>
            <option value="has_balance">Có số dư VNĐ</option>
            <option value="no_quota">Chưa cấp lượt (0)</option>
            <option value="expired">Đã hết hạn Giftcode</option>
          </select>

          <select
            :value="adminStore.usersState.status"
            class="hub-select-sm !w-auto"
            aria-label="Lọc theo trạng thái"
            @change="onUserFilterChange({ status: $event.target.value })"
          >
            <option value="">Tất cả trạng thái</option>
            <option value="active">Đang hoạt động</option>
            <option value="locked">Đang bị khoá</option>
          </select>

          <select
            :value="adminStore.usersState.sort"
            class="hub-select-sm !w-auto"
            aria-label="Thứ tự sắp xếp"
            @change="onUserFilterChange({ sort: $event.target.value })"
          >
            <option value="created_desc">Mới tạo nhất</option>
            <option value="created_asc">Cũ nhất</option>
            <option value="last_login_desc">Đăng nhập gần đây</option>
            <option value="posters_desc">Ghép nhiều ảnh nhất</option>
            <option value="balance_desc">Số dư VNĐ cao nhất</option>
            <option value="email_asc">Email A → Z</option>
          </select>
        </div>
      </div>

      <!-- Error notice -->
      <div
        v-if="adminStore.usersState.error"
        role="alert"
        class="p-3 rounded-xl text-xs font-medium"
        style="background: var(--error-bg); color: var(--error-strong); border: 1px solid var(--error-border)"
      >
        {{ adminStore.usersState.error }}
      </div>

      <!-- Desktop 6-Column Balanced Table (Fits 1280px cleanly with zero horizontal scroll per R9) -->
      <div class="hidden md:block">
        <table class="w-full text-left border-collapse dash-table">
          <thead>
            <tr>
              <th>Tài khoản</th>
              <th>Vai trò</th>
              <th>Trạng thái</th>
              <th class="text-right">Ảnh / Phiên</th>
              <th>Hoạt động & ngày tạo</th>
              <th class="text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="adminStore.usersState.loading && adminStore.usersState.users.length === 0">
              <td colspan="6" class="text-center py-8 text-muted">
                <i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Đang tải danh sách tài khoản...
              </td>
            </tr>
            <tr v-else-if="adminStore.usersState.users.length === 0">
              <td colspan="6" class="text-center py-8 text-muted">
                Không tìm thấy tài khoản nào khớp bộ lọc.
              </td>
            </tr>
            <tr v-for="u in adminStore.usersState.users" :key="u.id">
              <!-- Col 1: Account + ID -->
              <td>
                <div class="flex items-center gap-2.5">
                  <div class="w-8 h-8 rounded-full bg-primary-light text-primary font-semibold text-xs flex items-center justify-center shrink-0">
                    {{ emailInitial(u.email) }}
                  </div>
                  <div class="min-w-0">
                    <div class="font-medium text-foreground flex items-center gap-1.5">
                      <span class="truncate max-w-[240px]">{{ u.email }}</span>
                      <span
                        v-if="isSelf(u)"
                        class="px-1.5 py-0.5 rounded bg-primary-light text-primary text-[10px] font-semibold"
                      >
                        Bạn
                      </span>
                    </div>
                    <div class="text-xs text-muted font-mono">{{ u.id }}</div>
                  </div>
                </div>
              </td>

              <!-- Col 2: Role, Daily Limits & VND Wallet -->
              <td class="whitespace-nowrap">
                <div class="flex flex-col items-start gap-1">
                  <span class="admin-role-badge" :class="{ 'role-admin': u.role === 'admin' }">
                    {{ u.role === 'admin' ? 'Admin' : 'Thành viên' }}
                  </span>
                  <div v-if="u.role !== 'admin'" class="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      class="px-2 py-0.5 min-h-7 rounded-lg border border-border bg-background hover:bg-button-hover text-xs font-medium text-foreground inline-flex items-center gap-1 tabular-nums transition-colors"
                      title="Chỉnh ví VNĐ & lượt ghép"
                      @click="openWalletModal(u)"
                    >
                      <i class="fa-solid fa-wallet text-[11px] text-emerald-500"></i>
                      <span>{{ formatVnd(u.quota?.balance_vnd || 0) }}</span>
                      <span class="text-muted">· {{ u.quota?.poster_credits || 0 }} lượt ghép</span>
                    </button>
                    <button
                      v-if="garenaEnabled"
                      type="button"
                      class="px-2 py-0.5 min-h-7 rounded-lg border border-border bg-background hover:bg-button-hover text-xs font-medium text-foreground inline-flex items-center gap-1 tabular-nums transition-colors"
                      title="Chỉnh lượt login Garena / ngày"
                      @click="openQuotaModal(u)"
                    >
                      <i class="fa-solid fa-sliders text-[11px] text-primary"></i>
                      <span>{{ formatPlanBadgeInfo(u.quota, u.role).detail }}</span>
                    </button>
                  </div>
                </div>
              </td>

              <!-- Col 3: Status -->
              <td class="whitespace-nowrap">
                <span
                  class="status-pill"
                  :class="u.status === 'locked' ? 'status-locked' : 'status-active'"
                >
                  <span
                    v-if="u.is_online"
                    class="w-1.5 h-1.5 rounded-full inline-block"
                    style="background: var(--success)"
                  ></span>
                  {{ u.status === 'locked' ? 'Bị khoá' : u.is_online ? 'Online' : 'Hoạt động' }}
                </span>
              </td>

              <!-- Col 4: Posters & Active Sessions -->
              <td class="text-right whitespace-nowrap tabular-nums">
                <div class="font-medium text-foreground">{{ u.poster_count }} ảnh</div>
                <div class="text-xs text-muted">{{ u.active_sessions }} phiên</div>
              </td>

              <!-- Col 5: Activity & Created Date -->
              <td class="whitespace-nowrap">
                <div class="text-xs text-foreground">
                  {{ formatRelativeVi(u.last_seen_at || u.last_login_at) }}
                </div>
                <div class="text-xs text-muted tabular-nums">
                  Tạo: {{ (u.created_at || '').slice(0, 10) }}
                </div>
              </td>

              <!-- Col 6: Actions Menu -->
              <td class="text-right">
                <div class="dash-action-wrap">
                  <button
                    type="button"
                    class="relative before:absolute before:-inset-1.5 w-8 h-8 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground transition"
                    aria-label="Tuỳ chọn quản trị tài khoản"
                    title="Tuỳ chọn quản trị"
                    @click.stop="toggleActionMenu(u.id)"
                  >
                    <i class="fa-solid fa-ellipsis-vertical"></i>
                  </button>

                  <Transition name="pop-fade">
                    <div v-if="openMenuUserId === u.id" class="dash-action-menu" @click.stop>
                      <button
                        v-if="u.role !== 'admin'"
                        type="button"
                        class="dash-action-item"
                        @click="openWalletModal(u)"
                      >
                        <i class="fa-solid fa-wallet w-4 text-center text-emerald-500"></i>
                        <span>Ví VNĐ &amp; Lượt ghép</span>
                      </button>

                      <button
                        v-if="u.role !== 'admin' && garenaEnabled"
                        type="button"
                        class="dash-action-item"
                        @click="openQuotaModal(u)"
                      >
                        <i class="fa-solid fa-sliders w-4 text-center text-primary"></i>
                        <span>Hạn mức Login Garena / ngày</span>
                      </button>

                      <button
                        type="button"
                        class="dash-action-item"
                        @click="openResetPassModal(u)"
                      >
                        <i class="fa-solid fa-key w-4 text-center text-muted"></i>
                        <span>Đặt lại mật khẩu</span>
                      </button>

                      <button
                        type="button"
                        class="dash-action-item"
                        :disabled="isSelf(u)"
                        @click="handleToggleUserStatus(u)"
                      >
                        <i
                          class="fa-solid w-4 text-center text-muted"
                          :class="u.status === 'locked' ? 'fa-lock-open' : 'fa-lock'"
                        ></i>
                        <span>{{ u.status === 'locked' ? 'Mở khoá tài khoản' : 'Khoá tài khoản' }}</span>
                      </button>

                      <button
                        type="button"
                        class="dash-action-item"
                        :disabled="isSelf(u)"
                        @click="handleToggleUserRole(u)"
                      >
                        <i
                          class="fa-solid w-4 text-center text-muted"
                          :class="u.role === 'admin' ? 'fa-user-minus' : 'fa-user-shield'"
                        ></i>
                        <span>
                          {{ u.role === 'admin' ? 'Hạ xuống Thành viên' : 'Nâng quyền Admin' }}
                        </span>
                      </button>

                      <button
                        type="button"
                        class="dash-action-item"
                        @click="handleRevokeSessions(u)"
                      >
                        <i class="fa-solid fa-plug-circle-xmark w-4 text-center text-muted"></i>
                        <span>Thu hồi mọi phiên ({{ u.active_sessions }})</span>
                      </button>

                      <div class="my-0.5 border-t border-border"></div>

                      <button
                        type="button"
                        class="dash-action-item danger"
                        :disabled="isSelf(u)"
                        @click="openDeleteUserModal(u)"
                      >
                        <i class="fa-regular fa-trash-can w-4 text-center"></i>
                        <span>Xoá vĩnh viễn</span>
                      </button>
                    </div>
                  </Transition>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Mobile Card List (< md) -->
      <div class="md:hidden space-y-2.5">
        <div
          v-if="adminStore.usersState.users.length === 0"
          class="text-center py-6 text-xs text-muted"
        >
          {{
            adminStore.usersState.loading
              ? 'Đang tải danh sách tài khoản...'
              : 'Không tìm thấy tài khoản nào khớp bộ lọc.'
          }}
        </div>

        <div
          v-for="u in adminStore.usersState.users"
          :key="u.id"
          class="p-3.5 rounded-xl border border-border bg-background space-y-2.5"
        >
          <div class="row-between items-start">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-full bg-primary-light text-primary font-semibold text-xs flex items-center justify-center shrink-0">
                {{ emailInitial(u.email) }}
              </div>
              <div class="min-w-0">
                <div class="font-semibold text-sm text-foreground truncate flex items-center gap-1.5">
                  <span class="truncate">{{ u.email }}</span>
                  <span
                    v-if="isSelf(u)"
                    class="px-1.5 py-0.5 rounded bg-primary-light text-primary text-[10px] font-semibold shrink-0"
                  >
                    Bạn
                  </span>
                </div>
                <div class="text-xs text-muted font-mono">{{ u.id }}</div>
              </div>
            </div>

            <!-- Mobile Action Menu -->
            <div class="dash-action-wrap shrink-0">
              <button
                type="button"
                class="relative before:absolute before:-inset-1.5 w-8 h-8 rounded-lg border border-border-strong bg-surface inline-flex items-center justify-center text-muted"
                aria-label="Tuỳ chọn quản trị tài khoản"
                @click.stop="toggleActionMenu(u.id)"
              >
                <i class="fa-solid fa-ellipsis-vertical"></i>
              </button>

              <Transition name="pop-fade">
                <div v-if="openMenuUserId === u.id" class="dash-action-menu" @click.stop>
                  <button
                    v-if="u.role !== 'admin'"
                    type="button"
                    class="dash-action-item"
                    @click="openWalletModal(u)"
                  >
                    <i class="fa-solid fa-wallet w-4 text-center text-emerald-500"></i>
                    <span>Ví VNĐ &amp; Lượt ghép</span>
                  </button>
                  <button
                    v-if="u.role !== 'admin' && garenaEnabled"
                    type="button"
                    class="dash-action-item"
                    @click="openQuotaModal(u)"
                  >
                    <i class="fa-solid fa-sliders w-4 text-center text-primary"></i>
                    <span>Hạn mức Login Garena / ngày</span>
                  </button>
                  <button type="button" class="dash-action-item" @click="openResetPassModal(u)">
                    <i class="fa-solid fa-key w-4 text-center text-muted"></i>
                    <span>Đặt lại mật khẩu</span>
                  </button>
                  <button
                    type="button"
                    class="dash-action-item"
                    :disabled="isSelf(u)"
                    @click="handleToggleUserStatus(u)"
                  >
                    <i
                      class="fa-solid w-4 text-center text-muted"
                      :class="u.status === 'locked' ? 'fa-lock-open' : 'fa-lock'"
                    ></i>
                    <span>{{ u.status === 'locked' ? 'Mở khoá tài khoản' : 'Khoá tài khoản' }}</span>
                  </button>
                  <button
                    type="button"
                    class="dash-action-item"
                    :disabled="isSelf(u)"
                    @click="handleToggleUserRole(u)"
                  >
                    <i
                      class="fa-solid w-4 text-center text-muted"
                      :class="u.role === 'admin' ? 'fa-user-minus' : 'fa-user-shield'"
                    ></i>
                    <span>{{ u.role === 'admin' ? 'Hạ xuống Thành viên' : 'Nâng quyền Admin' }}</span>
                  </button>
                  <button type="button" class="dash-action-item" @click="handleRevokeSessions(u)">
                    <i class="fa-solid fa-plug-circle-xmark w-4 text-center text-muted"></i>
                    <span>Thu hồi mọi phiên ({{ u.active_sessions }})</span>
                  </button>
                  <div class="my-0.5 border-t border-border"></div>
                  <button
                    type="button"
                    class="dash-action-item danger"
                    :disabled="isSelf(u)"
                    @click="openDeleteUserModal(u)"
                  >
                    <i class="fa-regular fa-trash-can w-4 text-center"></i>
                    <span>Xoá vĩnh viễn</span>
                  </button>
                </div>
              </Transition>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <span class="admin-role-badge" :class="{ 'role-admin': u.role === 'admin' }">
              {{ u.role === 'admin' ? 'Admin' : 'Thành viên' }}
            </span>
            <span
              class="status-pill"
              :class="u.status === 'locked' ? 'status-locked' : 'status-active'"
            >
              {{ u.status === 'locked' ? 'Bị khoá' : u.is_online ? 'Online' : 'Hoạt động' }}
            </span>
            <button
              v-if="u.role !== 'admin'"
              type="button"
              class="px-2.5 py-1 min-h-8 rounded-lg border border-border-strong bg-surface text-xs font-medium text-foreground inline-flex items-center gap-1 tabular-nums"
              @click="openWalletModal(u)"
            >
              <i class="fa-solid fa-wallet text-emerald-500 text-xs"></i>
              <span>{{ formatVnd(u.quota?.balance_vnd || 0) }}</span>
              <span class="text-muted">· {{ u.quota?.poster_credits || 0 }} lượt ghép</span>
            </button>
            <button
              v-if="u.role !== 'admin' && garenaEnabled"
              type="button"
              class="px-2.5 py-1 min-h-8 rounded-lg border border-border-strong bg-surface text-xs font-medium text-foreground inline-flex items-center gap-1 tabular-nums"
              @click="openQuotaModal(u)"
            >
              <i class="fa-solid fa-sliders text-primary text-xs"></i>
              <span>{{ formatPlanBadgeInfo(u.quota, u.role).detail }}</span>
            </button>
            <span class="det-chip !py-0.5 !px-2 !text-xs">{{ u.poster_count }} ảnh</span>
            <span class="det-chip !py-0.5 !px-2 !text-xs">{{ u.active_sessions }} phiên</span>
          </div>

          <div class="row-between text-xs text-muted pt-1.5 border-t border-border tabular-nums">
            <span>Hoạt động: {{ formatRelativeVi(u.last_seen_at || u.last_login_at) }}</span>
            <span>Tạo: {{ (u.created_at || '').slice(0, 10) }}</span>
          </div>
        </div>
      </div>

      <!-- Canonical 7-Slot Desktop / Compact Mobile Pagination -->
      <div
        v-if="adminStore.usersState.total_pages > 1"
        class="row-between flex-wrap gap-3 pt-3 border-t border-border text-xs"
      >
        <span class="text-muted tabular-nums">
          Trang <strong class="text-foreground font-medium">{{ adminStore.usersState.page }}</strong> /
          {{ adminStore.usersState.total_pages }} ({{ adminStore.usersState.total }} tài khoản)
        </span>

        <!-- Mobile Compact Prev / Next -->
        <div class="flex sm:hidden items-center gap-1.5">
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !px-3"
            :disabled="adminStore.usersState.page <= 1"
            @click="changeUsersPage(adminStore.usersState.page - 1)"
          >
            Trước
          </button>
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !px-3"
            :disabled="adminStore.usersState.page >= adminStore.usersState.total_pages"
            @click="changeUsersPage(adminStore.usersState.page + 1)"
          >
            Sau
          </button>
        </div>

        <!-- Desktop 7-Slot Pagination -->
        <div class="hidden sm:flex items-center gap-1">
          <button
            type="button"
            class="w-8 h-8 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground disabled:opacity-40"
            aria-label="Trang trước"
            :disabled="adminStore.usersState.page <= 1"
            @click="changeUsersPage(adminStore.usersState.page - 1)"
          >
            <i class="fa-solid fa-chevron-left text-[11px]"></i>
          </button>
          <template v-for="(slot, idx) in userPageSlots" :key="`${slot}_${idx}`">
            <span
              v-if="slot === '...'"
              class="w-8 h-8 inline-flex items-center justify-center text-muted select-none"
            >
              …
            </span>
            <button
              v-else
              type="button"
              class="w-8 h-8 rounded-lg text-xs font-medium tabular-nums transition-colors"
              :class="
                slot === adminStore.usersState.page
                  ? 'bg-secondary text-foreground font-semibold'
                  : 'text-muted hover:bg-button-hover hover:text-foreground'
              "
              @click="changeUsersPage(slot)"
            >
              {{ slot }}
            </button>
          </template>
          <button
            type="button"
            class="w-8 h-8 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground disabled:opacity-40"
            aria-label="Trang sau"
            :disabled="adminStore.usersState.page >= adminStore.usersState.total_pages"
            @click="changeUsersPage(adminStore.usersState.page + 1)"
          >
            <i class="fa-solid fa-chevron-right text-[11px]"></i>
          </button>
        </div>
      </div>
    </section>

    <!-- Security Audit Log Card -->
    <section v-if="activeSection === 'audit'" class="studio-card p-4 sm:p-5 space-y-4">
      <div class="row-between flex-wrap gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h2 class="text-base font-semibold text-foreground">Nhật ký bảo mật (Audit Log)</h2>
            <span class="det-chip">{{ adminStore.auditState.total }}</span>
          </div>
          <p class="hint-xs mt-0.5">Ghi nhận các sự kiện đăng nhập khoá, đổi mật khẩu, phân quyền và sao lưu</p>
        </div>

        <select
          :value="adminStore.auditState.action"
          class="hub-select-sm !w-full sm:!w-64"
          aria-label="Lọc sự kiện bảo mật"
          @change="onAuditActionFilterChange"
        >
          <option value="">Tất cả sự kiện bảo mật</option>
          <option v-for="act in adminStore.auditState.actions" :key="act" :value="act">
            {{ formatAuditAction(act) }}
          </option>
        </select>
      </div>

      <!-- Desktop 5-Column Audit Table -->
      <div class="hidden md:block">
        <table class="w-full text-left border-collapse dash-table">
          <thead>
            <tr>
              <th>Thời gian</th>
              <th>Người thực hiện</th>
              <th>Hành động</th>
              <th>Đối tượng / chi tiết</th>
              <th>Địa chỉ IP</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="adminStore.auditState.loading && adminStore.auditState.logs.length === 0">
              <td colspan="5" class="text-center py-8 text-muted">
                <i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Đang tải nhật ký bảo mật...
              </td>
            </tr>
            <tr v-else-if="adminStore.auditState.logs.length === 0">
              <td colspan="5" class="text-center py-8 text-muted">
                Chưa có bản ghi nhật ký bảo mật nào.
              </td>
            </tr>
            <tr v-for="log in adminStore.auditState.logs" :key="log.id">
              <td class="text-xs text-muted tabular-nums whitespace-nowrap">
                {{ log.created_at }}
              </td>
              <td class="font-medium text-xs break-all">
                {{ log.actor_email || log.actor_id || 'Hệ thống' }}
              </td>
              <td class="whitespace-nowrap">
                <span class="det-chip !py-0.5 !px-2.5 !text-xs">
                  {{ formatAuditAction(log.action) }}
                </span>
              </td>
              <td class="text-xs">
                <span v-if="log.target_email || log.target_id" class="font-medium text-foreground">
                  {{ log.target_email || log.target_id }}
                </span>
                <span
                  v-if="formatAuditDetail(log)"
                  class="text-muted"
                  :class="{ 'ml-1.5': log.target_email || log.target_id }"
                >
                  ({{ formatAuditDetail(log) }})
                </span>
                <span
                  v-if="!log.target_email && !log.target_id && !formatAuditDetail(log)"
                  class="text-muted"
                >
                  —
                </span>
              </td>
              <td class="text-xs font-mono text-muted whitespace-nowrap">
                {{ log.ip || '—' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Mobile Audit Log Cards (< md, zero overflowing unpinned table per R9) -->
      <div class="md:hidden space-y-2">
        <div
          v-if="adminStore.auditState.logs.length === 0"
          class="text-center py-6 text-xs text-muted"
        >
          {{
            adminStore.auditState.loading
              ? 'Đang tải nhật ký bảo mật...'
              : 'Chưa có bản ghi nhật ký bảo mật nào.'
          }}
        </div>

        <div
          v-for="log in adminStore.auditState.logs"
          :key="log.id"
          class="p-3 rounded-xl border border-border bg-background space-y-1.5 text-xs"
        >
          <div class="row-between gap-2 flex-wrap">
            <span class="det-chip !py-0.5 !px-2 !text-[11px]">
              {{ formatAuditAction(log.action) }}
            </span>
            <span class="text-muted tabular-nums">{{ log.created_at }}</span>
          </div>
          <div class="font-medium text-foreground break-all">
            {{ log.actor_email || log.actor_id || 'Hệ thống' }}
          </div>
          <div
            v-if="log.target_email || log.target_id || formatAuditDetail(log)"
            class="text-muted"
          >
            <span v-if="log.target_email || log.target_id" class="text-foreground">
              → {{ log.target_email || log.target_id }}
            </span>
            <span v-if="formatAuditDetail(log)" class="ml-1">
              ({{ formatAuditDetail(log) }})
            </span>
          </div>
          <div class="text-muted font-mono">IP: {{ log.ip || '—' }}</div>
        </div>
      </div>

      <!-- Audit Log Pagination -->
      <div
        v-if="adminStore.auditState.total_pages > 1"
        class="row-between flex-wrap gap-3 pt-3 border-t border-border text-xs"
      >
        <span class="text-muted tabular-nums">
          Trang <strong class="text-foreground font-medium">{{ adminStore.auditState.page }}</strong> /
          {{ adminStore.auditState.total_pages }} ({{ adminStore.auditState.total }} sự kiện)
        </span>

        <div class="flex sm:hidden items-center gap-1.5">
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !px-3"
            :disabled="adminStore.auditState.page <= 1"
            @click="changeAuditPage(adminStore.auditState.page - 1)"
          >
            Trước
          </button>
          <button
            type="button"
            class="btn-outline-sm !min-h-[34px] !px-3"
            :disabled="adminStore.auditState.page >= adminStore.auditState.total_pages"
            @click="changeAuditPage(adminStore.auditState.page + 1)"
          >
            Sau
          </button>
        </div>

        <div class="hidden sm:flex items-center gap-1">
          <button
            type="button"
            class="w-8 h-8 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground disabled:opacity-40"
            aria-label="Trang trước"
            :disabled="adminStore.auditState.page <= 1"
            @click="changeAuditPage(adminStore.auditState.page - 1)"
          >
            <i class="fa-solid fa-chevron-left text-[11px]"></i>
          </button>
          <template v-for="(slot, idx) in auditPageSlots" :key="`${slot}_${idx}`">
            <span
              v-if="slot === '...'"
              class="w-8 h-8 inline-flex items-center justify-center text-muted select-none"
            >
              …
            </span>
            <button
              v-else
              type="button"
              class="w-8 h-8 rounded-lg text-xs font-medium tabular-nums transition-colors"
              :class="
                slot === adminStore.auditState.page
                  ? 'bg-secondary text-foreground font-semibold'
                  : 'text-muted hover:bg-button-hover hover:text-foreground'
              "
              @click="changeAuditPage(slot)"
            >
              {{ slot }}
            </button>
          </template>
          <button
            type="button"
            class="w-8 h-8 rounded-lg border border-border-strong bg-surface hover:bg-button-hover inline-flex items-center justify-center text-muted hover:text-foreground disabled:opacity-40"
            aria-label="Trang sau"
            :disabled="adminStore.auditState.page >= adminStore.auditState.total_pages"
            @click="changeAuditPage(adminStore.auditState.page + 1)"
          >
            <i class="fa-solid fa-chevron-right text-[11px]"></i>
          </button>
        </div>
      </div>
    </section>

    <!-- Admin Modals -->
    <AdminResetPassModal
      v-model:open="resetModalOpen"
      :target-user="modalTargetUser"
      @success="onModalActionSuccess"
    />
    <AdminDeleteUserModal
      v-model:open="deleteModalOpen"
      :target-user="modalTargetUser"
      @success="onModalActionSuccess"
    />
    <AdminUserQuotaModal
      v-model:open="quotaModalOpen"
      :target-user="modalTargetUser"
      @success="onModalActionSuccess"
    />
    <AdminUserWalletModal
      v-model:open="walletModalOpen"
      :target-user="modalTargetUser"
      @success="onModalActionSuccess"
    />
  </div>
</template>
