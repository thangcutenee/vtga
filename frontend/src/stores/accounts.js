import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { apiFetch } from '../api/client.js';
import { useAuthStore } from './auth.js';

export const useAccountsStore = defineStore('accounts', () => {
  const accounts = ref([]);
  const loading = ref(false);
  const selectedIds = ref(new Set());
  const viewingOwnerEmail = ref('');
  const viewingOwnerLabel = ref('');
  let fetchSeq = 0;

  const myAccounts = computed(() => {
    const auth = useAuthStore();
    const uid = auth.user?.id || '';
    if (!uid) return [];
    return accounts.value.filter((a) => !a.owner_user_id || a.owner_user_id === uid);
  });

  async function fetchAccounts(opts = {}) {
    const reqSeq = ++fetchSeq;
    const reqEmail = String(opts?.ownerEmail ?? '').trim().toLowerCase();
    loading.value = true;
    try {
      const url = reqEmail
        ? `/api/accounts?owner_email=${encodeURIComponent(reqEmail)}`
        : '/api/accounts';
      const data = await apiFetch(url);
      if (reqSeq !== fetchSeq) return data;
      if (data.ok && Array.isArray(data.accounts)) {
        accounts.value = data.accounts;
        viewingOwnerEmail.value = String(data.filter_owner_email || '').trim().toLowerCase();
        viewingOwnerLabel.value = String(data.filter_owner_label || data.filter_owner_email || '').trim();
        const valid = new Set(data.accounts.map((a) => a.id));
        const nextSel = new Set();
        for (const id of selectedIds.value) {
          if (valid.has(id)) nextSel.add(id);
        }
        selectedIds.value = nextSel;
      }
      return data;
    } finally {
      if (reqSeq === fetchSeq) {
        loading.value = false;
      }
    }
  }

  async function getAccountDetail(id) {
    return apiFetch(`/api/accounts/get?id=${encodeURIComponent(id)}`);
  }

  async function renameAccount(id, accountName) {
    const res = await apiFetch('/api/accounts/rename', {
      method: 'POST',
      json: { id, account_name: accountName },
    });
    if (res.ok) {
      await fetchAccounts({ ownerEmail: viewingOwnerEmail.value });
    }
    return res;
  }

  async function deleteAccount(id) {
    const res = await apiFetch('/api/accounts/delete', {
      method: 'POST',
      json: { id },
    });
    if (res.ok) {
      const next = new Set(selectedIds.value);
      next.delete(id);
      selectedIds.value = next;
      await fetchAccounts({ ownerEmail: viewingOwnerEmail.value });
    }
    return res;
  }

  function toggleSelect(id) {
    const next = new Set(selectedIds.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selectedIds.value = next;
  }

  function clearSelection() {
    selectedIds.value = new Set();
  }

  function buildBatchZipUrl(format = 'jpg') {
    const ids = Array.from(selectedIds.value).join(',');
    const ownerParam = viewingOwnerEmail.value
      ? `&owner_email=${encodeURIComponent(viewingOwnerEmail.value)}`
      : '';
    return `/api/accounts/download-batch?ids=${encodeURIComponent(ids)}&fmt=${encodeURIComponent(format)}${ownerParam}`;
  }

  return {
    accounts,
    myAccounts,
    loading,
    selectedIds,
    viewingOwnerEmail,
    viewingOwnerLabel,
    fetchAccounts,
    getAccountDetail,
    renameAccount,
    deleteAccount,
    toggleSelect,
    clearSelection,
    buildBatchZipUrl,
  };
});
