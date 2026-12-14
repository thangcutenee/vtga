import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { apiFetch } from '../api/client.js';

export const useAuthStore = defineStore('auth', () => {
  const sessionChecked = ref(false);
  const user = ref(null);
  const quota = ref(null);
  const limitEnabled = ref(false);
  const allowRegister = ref(true);
  const hasUsers = ref(true);
  const googleLoginEnabled = ref(false);
  const posterDefaults = ref(null);
  const posterRetention = ref({ enabled: false, value: 7, unit: 'days', hours: 168, skip_admin: true });

  const isAuthenticated = computed(() => Boolean(user.value && user.value.id));
  const isAdmin = computed(() => user.value?.role === 'admin');

  function setQuota(nextQuota) {
    if (nextQuota && typeof nextQuota === 'object') {
      quota.value = nextQuota;
      limitEnabled.value = Boolean(nextQuota.limit_enabled);
    }
  }

  function setPosterDefaults(nextDefaults) {
    if (nextDefaults && typeof nextDefaults === 'object') {
      posterDefaults.value = { ...nextDefaults };
    }
  }

  function setPosterRetention(nextRetention) {
    if (nextRetention && typeof nextRetention === 'object') {
      posterRetention.value = { ...nextRetention };
    }
  }

  async function checkSession() {
    try {
      const data = await apiFetch('/api/auth/me', {
        skipAuthRedirect: true,
        silentErrorToast: true,
      });
      allowRegister.value = data.allow_register !== false;
      hasUsers.value = Boolean(data.has_users);
      googleLoginEnabled.value = Boolean(data.google_login_enabled);
      limitEnabled.value = Boolean(data.limit_enabled || data.quota?.limit_enabled);
      if (data.poster_defaults) setPosterDefaults(data.poster_defaults);
      if (data.poster_retention) setPosterRetention(data.poster_retention);
      if (data.ok && data.authenticated && data.user) {
        user.value = data.user;
        quota.value = data.quota || null;
      } else {
        user.value = null;
        quota.value = null;
      }
    } catch {
      user.value = null;
      quota.value = null;
    } finally {
      sessionChecked.value = true;
    }
    return user.value;
  }

  async function login(email, password) {
    const res = await apiFetch('/api/auth/login', {
      method: 'POST',
      json: { email, password },
      skipAuthRedirect: true,
      silentErrorToast: true,
    });
    if (res.ok && res.user) {
      user.value = res.user;
      if (res.quota) setQuota(res.quota);
    }
    return res;
  }

  async function register(email, password, activationCode = '') {
    const cleanCode = String(activationCode || '').trim();
    const res = await apiFetch('/api/auth/register', {
      method: 'POST',
      json: {
        email,
        password,
        ...(cleanCode ? { activation_code: cleanCode } : {}),
      },
      skipAuthRedirect: true,
      silentErrorToast: true,
    });
    if (res.ok && res.user) {
      user.value = res.user;
      hasUsers.value = true;
      if (res.quota) setQuota(res.quota);
    }
    return res;
  }

  async function redeemActivationCode(code) {
    const res = await apiFetch('/api/account/redeem-code', {
      method: 'POST',
      json: { code: String(code || '').trim() },
      silentErrorToast: true,
    });
    if (res.ok && res.quota) {
      setQuota(res.quota);
    }
    return res;
  }

  async function requestPasswordReset(email) {
    return apiFetch('/api/auth/request-reset', {
      method: 'POST',
      json: { email },
      skipAuthRedirect: true,
      silentErrorToast: true,
    });
  }

  async function resetPassword(email, code, password) {
    const res = await apiFetch('/api/auth/reset-password', {
      method: 'POST',
      json: { email, code, password },
      skipAuthRedirect: true,
      silentErrorToast: true,
    });
    if (res.ok && res.user) {
      user.value = res.user;
      await checkSession();
    }
    return res;
  }

  async function logout() {
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      json: {},
      skipAuthRedirect: true,
      silentErrorToast: true,
    });
    user.value = null;
    quota.value = null;
    await checkSession();
  }

  function clearSessionOn401() {
    user.value = null;
    quota.value = null;
    checkSession();
  }

  return {
    sessionChecked,
    user,
    quota,
    limitEnabled,
    allowRegister,
    hasUsers,
    googleLoginEnabled,
    posterDefaults,
    posterRetention,
    isAuthenticated,
    isAdmin,
    setQuota,
    setPosterDefaults,
    setPosterRetention,
    checkSession,
    login,
    register,
    redeemActivationCode,
    requestPasswordReset,
    resetPassword,
    logout,
    clearSessionOn401,
  };
});
