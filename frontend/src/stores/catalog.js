import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { apiFetch } from '../api/client.js';
import { normalizeVi } from '../utils/formatters.js';
import { DEFAULT_SKIN_TAGS } from '../utils/skinRules.js';
import { useUiStore } from './ui.js';

export const useCatalogStore = defineStore('catalog', () => {
  const skins = ref([]);
  const effects = ref([]);
  const evoBadges = ref([]);
  const topBadges = ref([]);
  const ignoredSkins = ref([]);
  const skinTags = ref([...DEFAULT_SKIN_TAGS]);
  const customOrderActive = ref(false);
  const skinClusters = ref([]);
  const lanUrl = ref(typeof window !== 'undefined' ? window.location.origin : '');
  const loading = ref(false);

  // Library 40-level Undo Stack
  const libUndoStack = ref([]);
  const libUndoBusy = ref(false);

  const skinsById = computed(() => {
    const map = new Map();
    for (const s of skins.value) {
      map.set(s.id, s);
    }
    return map;
  });

  const evoBadgesById = computed(() =>
    Object.fromEntries((evoBadges.value || []).map((b) => [b.id, b.image]))
  );

  const topBadgesById = computed(() =>
    Object.fromEntries((topBadges.value || []).map((b) => [b.id, b.image]))
  );

  const catalogContext = computed(() => ({
    skinTags: skinTags.value,
    customOrderActive: customOrderActive.value,
    skinClusters: skinClusters.value,
    skins: skins.value,
  }));

  async function fetchCatalog() {
    loading.value = true;
    try {
      const data = await apiFetch(`/api/catalog?t=${Date.now()}`);
      if (data.ok) {
        skins.value = (data.skins || []).map((s) => ({
          ...s,
          _searchNorm: normalizeVi(`${s.name || ''} ${s.search_text || ''} ${s.id || ''}`),
        }));
        effects.value = (data.effects || []).map((e) => ({
          ...e,
          _searchNorm: normalizeVi(`${e.name || ''} ${e.hero || ''} ${(e.skin_keywords || []).join(' ')}`),
        }));
        evoBadges.value = data.evo_badges || [];
        topBadges.value = data.top_badges || [];
        ignoredSkins.value = data.ignored_skins || [];
        skinTags.value =
          Array.isArray(data.skin_tags) && data.skin_tags.length > 0
            ? data.skin_tags
            : [...DEFAULT_SKIN_TAGS];
        customOrderActive.value = Boolean(data.custom_order_active);
        skinClusters.value = Array.isArray(data.skin_clusters) ? data.skin_clusters : [];
        if (data.lan_url) lanUrl.value = data.lan_url;
      }
      return data;
    } finally {
      loading.value = false;
    }
  }

  function pushLibUndo(entry) {
    libUndoStack.value.push(entry);
    if (libUndoStack.value.length > 40) {
      libUndoStack.value.shift();
    }
  }

  async function undoLibAction() {
    const ui = useUiStore();
    if (libUndoBusy.value || libUndoStack.value.length === 0) return;
    const item = libUndoStack.value.pop();
    libUndoBusy.value = true;
    try {
      if (item.kind === 'delete' && item.records?.length) {
        const res = await apiFetch('/api/library/restore-skins', {
          method: 'POST',
          json: { records: item.records },
        });
        if (res.ok) {
          await fetchCatalog();
          ui.showToast(`↩️ Đã khôi phục ${res.restored || item.records.length} skin.`);
        }
      } else if (item.kind === 'tag' && item.prev?.length) {
        for (const p of item.prev) {
          await apiFetch('/api/library/update-skin', {
            method: 'POST',
            json: { id: p.id, tier: p.tier, yellow_ss_tag: p.yellow_ss_tag },
          });
        }
        await fetchCatalog();
        ui.showToast(`↩️ Đã hoàn tác đổi Tag (${item.prev.length} skin).`);
      }
    } finally {
      libUndoBusy.value = false;
    }
  }

  async function updateSkin(payload, recordUndo = true) {
    const ui = useUiStore();
    const prevSk = skinsById.value.get(payload.id);
    const res = await apiFetch('/api/library/update-skin', {
      method: 'POST',
      json: payload,
    });
    if (res.ok) {
      if (recordUndo && prevSk && payload.tier !== undefined && payload.tier !== prevSk.tier) {
        pushLibUndo({
          kind: 'tag',
          prev: [{ id: prevSk.id, tier: prevSk.tier || '', yellow_ss_tag: Boolean(prevSk.yellow_ss_tag) }],
        });
      }
      await fetchCatalog();
    }
    return res;
  }

  async function deleteSkin(id) {
    const ui = useUiStore();
    const res = await apiFetch('/api/library/delete-skin', {
      method: 'POST',
      json: { id },
    });
    if (res.ok) {
      if (res.undo_record) {
        pushLibUndo({ kind: 'delete', records: [res.undo_record] });
      }
      await fetchCatalog();
      ui.showToast('🗑️ Đã xoá skin khỏi Kho.', {
        undoHandler: res.undo_record ? () => undoLibAction() : null,
      });
    }
    return res;
  }

  async function batchUpdateTag(ids, tier) {
    const ui = useUiStore();
    const prev = ids
      .map((id) => skinsById.value.get(id))
      .filter(Boolean)
      .map((s) => ({ id: s.id, tier: s.tier || '', yellow_ss_tag: Boolean(s.yellow_ss_tag) }));
    const res = await apiFetch('/api/library/batch-update-tag', {
      method: 'POST',
      json: { ids, tier },
    });
    if (res.ok) {
      if (prev.length) pushLibUndo({ kind: 'tag', prev });
      await fetchCatalog();
      ui.showToast(`✅ Đã cập nhật Tag cho ${ids.length} skin.`, {
        undoHandler: () => undoLibAction(),
      });
    }
    return res;
  }

  async function batchDelete(ids) {
    const ui = useUiStore();
    const res = await apiFetch('/api/library/batch-delete', {
      method: 'POST',
      json: { ids },
    });
    if (res.ok) {
      if (res.undo_records?.length) {
        pushLibUndo({ kind: 'delete', records: res.undo_records });
      }
      await fetchCatalog();
      ui.showToast(`🗑️ Đã xoá ${res.deleted || ids.length} skin.`, {
        undoHandler: res.undo_records?.length ? () => undoLibAction() : null,
      });
    }
    return res;
  }

  async function uploadAsset({ queryParams, arrayBuffer }) {
    const qs = new URLSearchParams(queryParams).toString();
    const res = await apiFetch(`/api/library/upload-asset?${qs}`, {
      method: 'POST',
      rawBytes: arrayBuffer,
      silentErrorToast: true,
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function replaceSkinImage({ id, name, tier, arrayBuffer }) {
    const qs = new URLSearchParams({
      id,
      ...(name ? { name } : {}),
      ...(tier !== undefined ? { tier } : {}),
    }).toString();
    const res = await apiFetch(`/api/library/replace-skin-image?${qs}`, {
      method: 'POST',
      rawBytes: arrayBuffer,
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function saveTags(tags) {
    const res = await apiFetch('/api/library/tags/save', {
      method: 'POST',
      json: { tags },
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function saveSkinsBatch(items) {
    const res = await apiFetch('/api/library/save-skins-batch', {
      method: 'POST',
      json: { items },
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function ignoreSkinsBatch(items) {
    const res = await apiFetch('/api/library/ignore-skins-batch', {
      method: 'POST',
      json: { items },
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function unignoreSkin(payload) {
    const res = await apiFetch('/api/library/unignore-skin', {
      method: 'POST',
      json: payload,
    });
    if (res.ok) {
      await fetchCatalog();
    }
    return res;
  }

  async function findDuplicates() {
    return apiFetch('/api/library/find-duplicates');
  }

  async function updateEffect(id, name) {
    const res = await apiFetch('/api/library/update-effect', {
      method: 'POST',
      json: { id, name },
    });
    if (res.ok) await fetchCatalog();
    return res;
  }

  async function deleteEffect(id) {
    const res = await apiFetch('/api/library/delete-effect', {
      method: 'POST',
      json: { id },
    });
    if (res.ok) await fetchCatalog();
    return res;
  }

  async function learnOrder(skinIds) {
    const res = await apiFetch('/api/rules/learn-order', {
      method: 'POST',
      json: { skin_ids: skinIds },
    });
    if (res.ok) await fetchCatalog();
    return res;
  }

  async function saveSkinClusters(nextClusters) {
    const res = await apiFetch('/api/rules/clusters', {
      method: 'POST',
      json: { skin_clusters: Array.isArray(nextClusters) ? nextClusters : [] },
    });
    if (res.ok && Array.isArray(res.skin_clusters)) {
      skinClusters.value = res.skin_clusters;
    }
    return res;
  }

  return {
    skins,
    effects,
    evoBadges,
    topBadges,
    ignoredSkins,
    skinTags,
    skinClusters,
    customOrderActive,
    lanUrl,
    loading,
    libUndoStack,
    libUndoBusy,
    skinsById,
    evoBadgesById,
    topBadgesById,
    catalogContext,
    fetchCatalog,
    undoLibAction,
    updateSkin,
    deleteSkin,
    batchUpdateTag,
    batchDelete,
    uploadAsset,
    replaceSkinImage,
    saveTags,
    saveSkinsBatch,
    ignoreSkinsBatch,
    unignoreSkin,
    findDuplicates,
    updateEffect,
    deleteEffect,
    learnOrder,
    saveSkinClusters,
  };
});
