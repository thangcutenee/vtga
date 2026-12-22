import { defineStore } from 'pinia';
import { reactive, ref } from 'vue';
import { apiFetch } from '../api/client.js';
import { useAuthStore } from './auth.js';

export const useAdminStore = defineStore('admin', () => {
  const stats = ref({
    total_users: 0,
    max_users: 0,
    admin_count: 0,
    member_count: 0,
    new_users_7d: 0,
    new_users_7d_pct: 0,
    active_users_15m: 0,
    locked_users: 0,
    total_posters: 0,
    posters_today: 0,
    allow_register: true,
    limit_enabled: false,
    activated_users: 0,
    unactivated_users: 0,
    total_balance_vnd: 0,
    active_codes: 0,
    daily_signups: [],
    daily_posters: [],
  });
  const lastStatsUpdated = ref('');

  const usersState = reactive({
    users: [],
    total: 0,
    page: 1,
    limit: 20,
    total_pages: 1,
    q: '',
    role: '',
    status: '',
    tier: '',
    sort: 'created_desc',
    loading: false,
    error: '',
  });

  const auditState = reactive({
    logs: [],
    actions: [],
    total: 0,
    page: 1,
    limit: 50,
    total_pages: 1,
    action: '',
    loading: false,
  });

  const notifications = ref([]);
  const garenaStatus = reactive({
    checked: false,
    enabled: false,
    can_use: false,
    is_admin: false,
    quota: null,
    plan_quota: null,
  });

  const limitSettings = reactive({
    enabled: false,
    render_price_vnd: 0,
    default_new_user_poster_daily: 0,
    default_new_user_poster_credits: 0,
    default_new_user_balance_vnd: 0,
    default_new_user_garena_daily: 0,
    normalize_gmail_aliases: true,
    block_disposable_emails: true,
    edit_watermark_enabled: true,
    edit_watermark_line1: 'VTGA.CLICK',
    edit_watermark_line2: 'CHƯA THANH TOÁN',
    free_edit_max_count: 1,
    free_edit_window_hours: 24,
    loading: false,
  });

  const codesState = reactive({
    codes: [],
    loading: false,
  });

  const garenaAdmin = reactive({
    settings: {
      enabled: true,
      admin_bypass_limits: true,
      max_concurrent: 6,
      max_queue: 30,
      user_cooldown_sec: 15,
      same_account_cooldown_sec: 45,
      user_hourly_limit: 10,
      user_daily_limit: 40,
      ip_hourly_limit: 15,
      ip_daily_limit: 60,
      max_consecutive_auth_fails: 5,
      auth_fail_lockout_sec: 600,
      proxy_mode: 'direct_fallback',
      proxy_max_retries: 2,
      proxy_datadome_cooldown_sec: 300,
      proxies: '',
    },
    stats: null,
    proxy_summary: null,
    loading: false,
  });

  let notifTimer = 0;

  async function fetchDashboardStats() {
    const data = await apiFetch('/api/admin/dashboard/stats', { silentErrorToast: true });
    if (data.ok) {
      stats.value = { ...stats.value, ...data };
      const now = new Date();
      lastStatsUpdated.value = now.toTimeString().slice(0, 8);
    }
    return data;
  }

  async function fetchAdminUsers(overrides = {}) {
    Object.assign(usersState, overrides);
    usersState.loading = true;
    usersState.error = '';
    try {
      const qs = new URLSearchParams({
        q: usersState.q || '',
        role: usersState.role || '',
        status: usersState.status || '',
        tier: usersState.tier || '',
        sort: usersState.sort || 'created_desc',
        page: String(usersState.page || 1),
        limit: String(usersState.limit || 20),
      }).toString();
      const data = await apiFetch(`/api/admin/users?${qs}`, { silentErrorToast: true });
      if (data.ok) {
        usersState.users = data.users || [];
        usersState.total = Number(data.total || 0);
        usersState.total_pages = Math.max(1, Number(data.total_pages || 1));
      } else {
        usersState.error = data.error || 'Không tải được danh sách tài khoản.';
      }
      return data;
    } catch (err) {
      usersState.error = err?.message || 'Lỗi kết nối.';
      return { ok: false, error: usersState.error };
    } finally {
      usersState.loading = false;
    }
  }

  async function fetchAuditLogs(overrides = {}) {
    Object.assign(auditState, overrides);
    auditState.loading = true;
    try {
      const qs = new URLSearchParams({
        page: String(auditState.page || 1),
        limit: String(auditState.limit || 50),
        action: auditState.action || '',
      }).toString();
      const data = await apiFetch(`/api/admin/audit-logs?${qs}`, { silentErrorToast: true });
      if (data.ok) {
        auditState.logs = data.logs || [];
        auditState.actions = data.actions || [];
        auditState.total = Number(data.total || 0);
        auditState.total_pages = Math.max(1, Number(data.total_pages || 1));
      }
      return data;
    } finally {
      auditState.loading = false;
    }
  }

  async function fetchLimitSettings() {
    const auth = useAuthStore();
    if (!auth.isAdmin) return { ok: false };
    limitSettings.loading = true;
    try {
      const data = await apiFetch('/api/admin/limit/settings', { silentErrorToast: true });
      if (data.ok && data.settings) {
        Object.assign(limitSettings, data.settings);
      }
      return data;
    } finally {
      limitSettings.loading = false;
    }
  }

  async function saveLimitSettings(partialPayload) {
    const res = await apiFetch('/api/admin/limit/settings', {
      method: 'POST',
      json: partialPayload,
      silentErrorToast: true,
    });
    if (res.ok && res.settings) {
      Object.assign(limitSettings, res.settings);
      stats.value.limit_enabled = Boolean(res.settings.enabled);
      const auth = useAuthStore();
      auth.limitEnabled = Boolean(res.settings.enabled);
      await Promise.all([fetchDashboardStats(), fetchAdminUsers(), fetchAuditLogs()]);
    }
    return res;
  }

  async function setUserQuota(payload) {
    const res = await apiFetch('/api/admin/users/set-quota', {
      method: 'POST',
      json: payload,
      silentErrorToast: true,
    });
    if (res.ok) {
      await Promise.all([fetchDashboardStats(), fetchAdminUsers(), fetchAuditLogs()]);
    }
    return res;
  }

  async function adjustUserWallet(payload) {
    const res = await apiFetch('/api/admin/users/adjust-wallet', {
      method: 'POST',
      json: payload,
      silentErrorToast: true,
    });
    if (res.ok) {
      await Promise.all([fetchDashboardStats(), fetchAdminUsers(), fetchAuditLogs()]);
    }
    return res;
  }

  async function fetchUserWalletHistory(userId, limit = 20) {
    const qs = new URLSearchParams({ id: userId || '', limit: String(limit) }).toString();
    return apiFetch(`/api/admin/users/wallet-history?${qs}`, { silentErrorToast: true });
  }

  async function fetchActivationCodes() {
    const auth = useAuthStore();
    if (!auth.isAdmin) return { ok: false };
    codesState.loading = true;
    try {
      const data = await apiFetch('/api/admin/codes?limit=100', { silentErrorToast: true });
      if (data.ok && Array.isArray(data.codes)) {
        codesState.codes = data.codes;
      }
      return data;
    } finally {
      codesState.loading = false;
    }
  }

  async function createActivationCodes(payload) {
    const res = await apiFetch('/api/admin/codes/create', {
      method: 'POST',
      json: payload,
      silentErrorToast: true,
    });
    if (res.ok) {
      await Promise.all([fetchActivationCodes(), fetchDashboardStats(), fetchAuditLogs()]);
    }
    return res;
  }

  async function deleteActivationCode(code) {
    const res = await apiFetch('/api/admin/codes/delete', {
      method: 'POST',
      json: { code },
      silentErrorToast: true,
    });
    if (res.ok) {
      await Promise.all([fetchActivationCodes(), fetchDashboardStats(), fetchAuditLogs()]);
    }
    return res;
  }

  async function refreshDashboardAll() {
    await Promise.all([
      fetchDashboardStats(),
      fetchAdminUsers(),
      fetchAuditLogs(),
      fetchLimitSettings(),
      fetchActivationCodes(),
      fetchGarenaStatus(),
    ]);
  }

  async function toggleAllowRegister(allow) {
    const res = await apiFetch('/api/auth/toggle-register', {
      method: 'POST',
      json: { allow_register: Boolean(allow) },
    });
    if (res.ok) {
      stats.value.allow_register = Boolean(res.allow_register);
    }
    return res;
  }

  async function saveMaxUsers(maxUsers, reauthPassword) {
    const res = await apiFetch('/api/admin/settings/max-users', {
      method: 'POST',
      json: {
        max_users: Number(maxUsers || 0),
        ...(reauthPassword ? { re_auth_password: reauthPassword } : {}),
      },
      silentErrorToast: true,
    });
    if (res.ok) {
      stats.value.max_users = Number(res.max_users ?? maxUsers);
      await fetchAuditLogs();
    }
    return res;
  }

  async function fetchNotifications() {
    const auth = useAuthStore();
    if (!auth.isAdmin) return;
    const data = await apiFetch(`/api/admin/notifications?t=${Date.now()}`, {
      silentErrorToast: true,
    });
    if (data.ok && Array.isArray(data.notifications)) {
      notifications.value = data.notifications.map((n) => {
        let parsedDetail = n.detail || {};
        if (!n.detail && typeof n.detail_json === 'string') {
          try {
            parsedDetail = JSON.parse(n.detail_json || '{}');
          } catch {
            parsedDetail = {};
          }
        }
        return { ...n, detail: parsedDetail };
      });
    }
  }

  async function dismissNotification(payload) {
    const res = await apiFetch('/api/admin/notifications/dismiss', {
      method: 'POST',
      json: payload,
    });
    if (res.ok) {
      await fetchNotifications();
    }
    return res;
  }

  function startNotifPolling() {
    stopNotifPolling();
    fetchNotifications();
    notifTimer = window.setInterval(() => {
      if (!document.hidden) {
        fetchNotifications();
      }
    }, 30_000);
  }

  function stopNotifPolling() {
    if (notifTimer) {
      clearInterval(notifTimer);
      notifTimer = 0;
    }
  }

  async function fetchGarenaStatus() {
    const data = await apiFetch('/api/garena/status', { silentErrorToast: true });
    garenaStatus.checked = true;
    if (data.ok) {
      garenaStatus.enabled = Boolean(data.enabled);
      garenaStatus.can_use = Boolean(data.can_use);
      garenaStatus.is_admin = Boolean(data.is_admin);
      garenaStatus.quota = data.quota || null;
      garenaStatus.plan_quota = data.plan_quota || null;
      if (data.plan_quota) {
        const auth = useAuthStore();
        auth.setQuota(data.plan_quota);
      }
    }
    return data;
  }

  async function fetchGarenaAdminSettings() {
    const auth = useAuthStore();
    if (!auth.isAdmin) return;
    garenaAdmin.loading = true;
    try {
      const data = await apiFetch('/api/admin/garena/settings', { silentErrorToast: true });
      if (data.ok) {
        if (data.settings) {
          const proxiesTxt = Array.isArray(data.settings.proxies)
            ? data.settings.proxies.join('\n')
            : String(data.settings.proxies || '');
          Object.assign(garenaAdmin.settings, data.settings, { proxies: proxiesTxt });
        }
        garenaAdmin.stats = data.stats || null;
        garenaAdmin.proxy_summary = data.proxy_summary || null;
      }
      return data;
    } finally {
      garenaAdmin.loading = false;
    }
  }

  async function saveGarenaAdminSettings(payload) {
    const data = await apiFetch('/api/admin/garena/settings', {
      method: 'POST',
      json: payload,
    });
    if (data.ok) {
      if (data.settings) {
        const proxiesTxt = Array.isArray(data.settings.proxies)
          ? data.settings.proxies.join('\n')
          : String(data.settings.proxies || '');
        Object.assign(garenaAdmin.settings, data.settings, { proxies: proxiesTxt });
      }
      if (data.stats) garenaAdmin.stats = data.stats;
      if (data.proxy_summary) garenaAdmin.proxy_summary = data.proxy_summary;
      await fetchGarenaStatus();
    }
    return data;
  }

  async function toggleGarenaEnabled(nextEnabled) {
    const data = await apiFetch('/api/admin/garena/settings', {
      method: 'POST',
      json: { enabled: Boolean(nextEnabled) },
      silentErrorToast: true,
    });
    if (data.ok && data.settings) {
      garenaAdmin.settings.enabled = Boolean(data.settings.enabled);
      garenaStatus.enabled = Boolean(data.settings.enabled);
      await fetchGarenaStatus();
    }
    return data;
  }

  async function clearGarenaLockouts() {
    const data = await apiFetch('/api/admin/garena/clear-lockouts', {
      method: 'POST',
      json: {},
    });
    if (data.ok) {
      if (data.stats) garenaAdmin.stats = data.stats;
      await fetchGarenaAdminSettings();
    }
    return data;
  }

  return {
    stats,
    lastStatsUpdated,
    usersState,
    auditState,
    notifications,
    garenaStatus,
    garenaAdmin,
    limitSettings,
    codesState,
    fetchDashboardStats,
    fetchAdminUsers,
    fetchAuditLogs,
    fetchLimitSettings,
    saveLimitSettings,
    setUserQuota,
    adjustUserWallet,
    fetchUserWalletHistory,
    fetchActivationCodes,
    createActivationCodes,
    deleteActivationCode,
    refreshDashboardAll,
    toggleAllowRegister,
    saveMaxUsers,
    fetchNotifications,
    dismissNotification,
    startNotifPolling,
    stopNotifPolling,
    fetchGarenaStatus,
    fetchGarenaAdminSettings,
    saveGarenaAdminSettings,
    toggleGarenaEnabled,
    clearGarenaLockouts,
  };
});
