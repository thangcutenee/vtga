<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import HorizontalScroller from '../components/common/HorizontalScroller.vue';
import RenderConfirmModal from '../components/common/RenderConfirmModal.vue';
import GarenaCheckerPanel from '../components/hub/GarenaCheckerPanel.vue';
import ProcessingOrderView from '../components/ProcessingOrderView.vue';
import { useAdminStore } from '../stores/admin.js';
import { useAuthStore } from '../stores/auth.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useStudioStore } from '../stores/studio.js';
import { useUiStore } from '../stores/ui.js';
import { formatDiscountLabel, formatVnd, normalizeVi } from '../utils/formatters.js';
import { FORMULA_PRESETS } from '../utils/posterLayout.js';
import { BAG_ITEM_DEFS, EVO_ROMAN_LABELS, resolveVipInfo, parseVipQh, MIN_VIP_CARD_QH, RANK_TAG_OPTIONS } from '../utils/skinRules.js';

const router = useRouter();
const authStore = useAuthStore();
const adminStore = useAdminStore();
const catalogStore = useCatalogStore();
const studio = useStudioStore();
const ui = useUiStore();

const isDragOver = ref(false);
const pasteBusy = ref(false);

// Collapsible alternative source panels (text list & Garena)
const textListOpen = ref(false);
const garenaOpen = ref(false);

// Smooth grid-rows accordion states (no <details>)
const effectsOpen = ref(false);
const bagItemsOpen = ref(false);
const filtersOpen = ref(true);

// Text skin matcher local state
const textSkinInput = ref('');
const textMatchBusy = ref(false);
const textMatchSummary = ref('');
const textMatchTone = ref('muted'); // 'muted' | 'ok' | 'warn' | 'err'
const txtFileInputRef = ref(null);

// Kill effects picker filter
const effectSearch = ref('');

// Custom file labels
const customBannerFileName = ref('');
const customAvatarFileName = ref('');

// Activation code inline state
const redeemCodeInput = ref('');
const redeemBusy = ref(false);
const redeemInlineOpen = ref(false);

// Hub merge confirmation dialog
const mergeConfirmOpen = ref(false);

// Validation state: required profile screenshot (shown only after clicking Merge without one)
const uploadCardRef = ref(null);
const missingProfileError = ref(false);

watch(
  () => studio.hasProfileScreenshot,
  (hasProfile) => {
    if (hasProfile) missingProfileError.value = false;
  }
);

async function handleHubRedeemCode() {
  const code = redeemCodeInput.value.trim();
  if (!code || redeemBusy.value) {
    ui.showToast('Vui lòng nhập Giftcode hoặc Mã giảm giá.');
    return;
  }
  redeemBusy.value = true;
  try {
    const res = await authStore.redeemActivationCode(code);
    if (!res.ok) {
      ui.showToast(res.error || 'Mã không hợp lệ.');
      return;
    }
    redeemCodeInput.value = '';
    redeemInlineOpen.value = false;
    await adminStore.fetchGarenaStatus();
    ui.showToast(res.message || `Áp dụng mã ${res.code} thành công!`);
  } finally {
    redeemBusy.value = false;
  }
}

const canUseGarena = computed(() => Boolean(adminStore.garenaStatus.can_use));

watch(canUseGarena, (ok) => {
  if (!ok) {
    garenaOpen.value = false;
  }
});

const scanPercent = computed(() => {
  const total = Number(studio.scanProgress.total || 0);
  const done = Number(studio.scanProgress.done || 0);
  if (total <= 0) return 0;
  return Math.min(100, Math.round((done / total) * 100));
});

const hasAnyDetectedData = computed(() =>
  Boolean(
    studio.hasActiveProfileData ||
      studio.skins.length > 0 ||
      studio.topTinh.length > 0 ||
      studio.evoWheels.length > 0 ||
      studio.uaThich.length > 0 ||
      studio.selectedEffectIds.length > 0 ||
      studio.activeVipPayload ||
      String(studio.profile.rank_stars || '').trim()
  )
);

const activeBagItemsCount = computed(() => studio.activeItemsPayload.length);

const activeFilterBadgesCount = computed(() => {
  let c = 0;
  if (studio.optAutoTLT) c++;
  if (studio.optAutoGold) c++;
  if (studio.optAutoQH) c++;
  if (studio.optKeepLowEvo) c++;
  if (studio.optKeepLowSkin) c++;
  if (studio.optTopBannerProfile) c++;
  if (studio.optCustomAvatar) c++;
  if (studio.optVipCard) c++;
  if (studio.activeRankTagPayload) c++;
  if (studio.cfg.bigSSSLogo) c++;
  return c;
});

const vipPreviewLabel = computed(() => {
  if (!studio.optVipCard) return '';
  const info = resolveVipInfo(studio.vipQh);
  if (!info) return '';
  return `VIP ${info.level} (${info.text})`;
});

const vipBelowMinNotice = computed(() => {
  if (!studio.optVipCard) return false;
  const qh = parseVipQh(studio.vipQh);
  return qh !== null && qh < MIN_VIP_CARD_QH;
});

const sortedFilteredEffects = computed(() => {
  const q = normalizeVi(effectSearch.value);
  const pickedOrder = new Map(studio.selectedEffectIds.map((id, i) => [id, i]));
  const list = (catalogStore.effects || []).filter((eff) => {
    if (!q) return true;
    const hay =
      eff._searchNorm ||
      normalizeVi(`${eff.name || ''} ${eff.hero || ''} ${(eff.skin_keywords || []).join(' ')}`);
    return hay.includes(q);
  });

  list.sort((a, b) => {
    const pa = pickedOrder.has(a.id) ? pickedOrder.get(a.id) : 1e9;
    const pb = pickedOrder.has(b.id) ? pickedOrder.get(b.id) : 1e9;
    if (pa !== pb) return pa - pb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });

  return list;
});

function toThumb(url) {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:') || url.includes('w=')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}w=180`;
}

// Dynamic description synced 1-to-1 with SettingsView's cfg.minEvoLevel
const hubMinEvoLevel = computed(() =>
  Math.max(1, Math.min(5, Math.trunc(Number(studio.cfg.minEvoLevel || 3))))
);

const hubLowEvoDesc = computed(() => {
  const minLvl = hubMinEvoLevel.value;
  if (minLvl <= 1) {
    return 'Cấu hình hiện đang tự giữ tất cả Tiến hoá từ Bậc I trở lên';
  }
  const hiddenRomans = [];
  for (let i = 1; i < minLvl; i++) {
    hiddenRomans.push(EVO_ROMAN_LABELS[i] || String(i));
  }
  const minRoman = EVO_ROMAN_LABELS[minLvl] || String(minLvl);
  return `Lấy cả bậc ${hiddenRomans.join(', ')} (mặc định lọc từ Bậc ${minRoman} trở lên)`;
});

const effectiveHubMethod = computed(() => {
  const b = studio.hubBillingPreview;
  if (b.isAdmin || !b.limitEnabled) return 'free';
  return b.credits > 0 ? 'credit' : 'wallet';
});

const hubPriceSummary = computed(() => {
  const b = studio.hubBillingPreview;
  const method = effectiveHubMethod.value;
  const activeCnt = studio.activeSkins.length;
  const limNum = parseInt(String(studio.targetLimit ?? '').trim(), 10);
  const estCount = activeCnt > 0 ? activeCnt : Number.isFinite(limNum) && limNum > 0 ? limNum : 0;
  const unitPrice = Number(b.unitPriceVnd || 0);

  const baseVnd = estCount > 0 && unitPrice > 0 ? estCount * unitPrice : 0;
  const walletVnd = baseVnd > 0 ? studio.computeDiscountedTotal(baseVnd, b.activeDiscount) : 0;

  const isFreePass = method === 'free' || method === 'credit';
  const displayVnd = isFreePass ? 0 : walletVnd;
  const crossedVnd = isFreePass ? (walletVnd > 0 ? walletVnd : 0) : walletVnd < baseVnd ? baseVnd : 0;

  let caption = 'Chưa chọn ảnh';
  if (activeCnt > 0) {
    if (method === 'credit') {
      caption = `${activeCnt} tấm · Dùng 1 lượt ghép`;
    } else {
      caption =
        unitPrice > 0
          ? `${activeCnt} tấm × ${formatVnd(unitPrice)}`
          : `${activeCnt} tấm · ${studio.currentLayoutRowsCount} hàng`;
    }
  } else if (estCount > 0) {
    caption =
      unitPrice > 0
        ? `Chưa chọn ảnh · mốc ${estCount} tấm`
        : `Chưa chọn ảnh · dự kiến ${estCount} tấm`;
  }

  let badge = '';
  let badgeTone = 'neutral';
  if (b.isAdmin) {
    badge = 'Admin · 0đ';
    badgeTone = 'green';
  } else if (!b.limitEnabled) {
    badge = 'Miễn phí';
    badgeTone = 'green';
  } else if (method === 'credit') {
    badge = 'Lượt ghép · -1 lượt';
    badgeTone = 'blue';
  } else if (b.credits > 0) {
    badge = 'Có lượt ghép';
    badgeTone = 'blue';
  }

  return {
    estCount,
    unitPrice,
    baseVnd,
    walletVnd,
    displayVnd,
    crossedVnd,
    caption,
    badge,
    badgeTone,
  };
});

// Re-run auto filters and layout calculations when filter options, minEvoLevel, or limit change
watch(
  () => [
    studio.optAutoTLT,
    studio.minTLTPct,
    studio.optKeepLowEvo,
    studio.cfg.minEvoLevel,
    studio.optKeepLowSkin,
    studio.layoutMode,
    studio.targetLimit,
    studio.frameShape,
  ],
  () => {
    studio.applyAutoFiltersAndLimit();
  }
);

watch(
  () => [studio.formulaPreset, studio.customBaseN],
  () => {
    studio.recalculateLayoutBaseN();
  }
);

// Print Memo takes strict priority over Gold/QH when both are checked (never force-uncheck each other)
function onCurrencyOrMemoToggle() {
  studio.recalculateLayoutBaseN();
}

// Upload, Drag-Drop & Clipboard Paste handlers
function dataUrlToImageFile(dataUrl, fallbackName) {
  try {
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl || '');
    if (!match) return null;
    const mime = match[1];
    const bin = atob(match[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
    return new File([bytes], fallbackName || `clipboard_${Date.now()}.${ext}`, { type: mime });
  } catch {
    return null;
  }
}

function isTxtFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return name.endsWith('.txt') || type === 'text/plain';
}

async function handleTxtFilesUpload(txtFiles, { source = 'txt', resetFirst = true } = {}) {
  const MAX_SIZE = 2 * 1024 * 1024;
  if (txtFiles.some((f) => f.size > MAX_SIZE)) {
    ui.showToast('File .txt quá lớn (tối đa 2MB mỗi file).');
    return false;
  }
  const contents = await Promise.all(txtFiles.map((f) => f.text()));
  const combinedText = contents.filter((t) => t && t.trim()).join('\n');
  if (!combinedText.trim()) {
    textMatchTone.value = 'warn';
    textMatchSummary.value = 'File .txt đang trống, không có nội dung để nhận diện.';
    if (source !== 'txt') {
      studio.setScanFeedback('warn', 'File .txt đang trống, không có nội dung để nhận diện.', { source });
    }
    return false;
  }
  if (resetFirst) {
    studio.resetHubSessionState({ clearPosterPreview: true });
    customBannerFileName.value = '';
    customAvatarFileName.value = '';
    textMatchSummary.value = '';
  }
  textSkinInput.value = combinedText;
  textListOpen.value = true;
  await runTextSkinMatch();
  const fileLabel = txtFiles.length === 1 ? txtFiles[0].name : `${txtFiles.length} file .txt`;
  if (textMatchSummary.value) {
    if (source !== 'txt') {
      studio.setScanFeedback(
        textMatchTone.value === 'ok' ? 'success' : textMatchTone.value === 'err' ? 'error' : 'warn',
        `Đã nạp ${fileLabel}: ${textMatchSummary.value}`,
        { source }
      );
    }
    ui.showToast(`Đã nạp ${fileLabel} — ${textMatchSummary.value}`);
  }
  return true;
}

async function handleMixedFiles(fileList, source) {
  const arr = Array.from(fileList || []);
  const txtFiles = arr.filter(isTxtFile);
  const imgFiles = arr.filter((f) => !isTxtFile(f));
  if (txtFiles.length > 0) {
    await handleTxtFilesUpload(txtFiles, { source, resetFirst: true });
  }
  if (imgFiles.length > 0) {
    await studio.scanImageFiles(imgFiles, { source });
  }
}

async function onTxtFileInputChange(ev) {
  const files = Array.from(ev.target?.files || []);
  if (ev.target) ev.target.value = '';
  if (files.length > 0) {
    await handleTxtFilesUpload(files, { source: 'txt', resetFirst: true });
  }
}

function onFileInputChange(ev) {
  const files = ev.target?.files;
  if (files && files.length > 0) {
    handleMixedFiles(files, 'upload');
  }
  if (ev.target) ev.target.value = '';
}

function onDropzoneDrop(ev) {
  isDragOver.value = false;
  const files = ev.dataTransfer?.files;
  if (files && files.length > 0) {
    handleMixedFiles(files, 'drop');
  } else {
    studio.setScanFeedback('error', 'Không nhận được tệp ảnh từ thao tác kéo thả.', { source: 'drop' });
  }
}

function handleGlobalPaste(ev) {
  if (ui.hasAnyModalOpen() || document.querySelector('.modal-overlay')) return;
  const activeEl = document.activeElement;
  const activeTag = activeEl?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeEl?.isContentEditable) return;

  const items = Array.from(ev.clipboardData?.items || []);
  const imageFiles = [];
  for (const item of items) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) imageFiles.push(f);
    }
  }
  if (imageFiles.length === 0 && ev.clipboardData?.files?.length) {
    for (const f of Array.from(ev.clipboardData.files)) {
      if (f.type?.startsWith('image/')) imageFiles.push(f);
    }
  }
  if (imageFiles.length === 0) {
    const html = ev.clipboardData?.getData?.('text/html') || '';
    const m = /<img[^>]+src=["'](data:image\/[^"']+)["']/i.exec(html);
    if (m?.[1]) {
      const f = dataUrlToImageFile(m[1], `clipboard_${Date.now()}.png`);
      if (f) imageFiles.push(f);
    }
  }
  if (imageFiles.length > 0) {
    ev.preventDefault();
    studio.scanImageFiles(imageFiles, { source: 'paste' });
  } else {
    studio.setScanFeedback(
      'error',
      'Không dán được ảnh — Clipboard không có ảnh (hãy chụp màn hình hoặc sao chép ảnh rồi nhấn Ctrl + V).',
      { source: 'paste' }
    );
  }
}

async function handleClipboardButtonPaste() {
  if (pasteBusy.value) return;
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    studio.setScanFeedback(
      'error',
      'Trình duyệt không hỗ trợ nút dán ảnh tự động — hãy nhấn phím tắt Ctrl + V trên trang.',
      { source: 'paste' }
    );
    return;
  }

  pasteBusy.value = true;
  if (!studio.scanProgress.active) {
    studio.setScanFeedback('reading', 'Đang đọc ảnh từ Clipboard...', { source: 'paste' });
  }
  try {
    const clipItems = await navigator.clipboard.read();
    const files = [];
    let idx = 1;
    for (const clipItem of clipItems) {
      const imgType = clipItem.types.find((t) => t.startsWith('image/'));
      if (imgType) {
        const blob = await clipItem.getType(imgType);
        const ext = (imgType.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
        files.push(new File([blob], `clipboard_${Date.now()}_${idx++}.${ext}`, { type: imgType }));
      }
    }
    if (files.length === 0) {
      studio.setScanFeedback(
        'error',
        'Không dán được ảnh — Không tìm thấy ảnh nào trong khay nhớ tạm (Clipboard).',
        { source: 'paste' }
      );
      return;
    }
    await studio.scanImageFiles(files, { source: 'paste' });
  } catch {
    studio.setScanFeedback(
      'error',
      'Không thể đọc Clipboard tự động (chưa cấp quyền) — bạn hãy nhấn trực tiếp Ctrl + V trên trang.',
      { source: 'paste' }
    );
  } finally {
    pasteBusy.value = false;
  }
}

function handleResetSession() {
  studio.resetHubSessionState({ clearPosterPreview: true });
  customBannerFileName.value = '';
  customAvatarFileName.value = '';
  textMatchSummary.value = '';
  missingProfileError.value = false;
  ui.showToast('Đã làm mới phiên ghép ảnh.');
}

// Text Skin List Matcher
async function runTextSkinMatch() {
  const raw = textSkinInput.value.trim();
  if (!raw) {
    textMatchTone.value = 'warn';
    textMatchSummary.value = 'Hãy dán danh sách tên trang phục trước khi bấm Khớp ngay.';
    return;
  }
  if (textMatchBusy.value) return;
  textMatchBusy.value = true;
  try {
    const res = await studio.matchTextSkinList(raw);
    if (!res.ok) {
      textMatchTone.value = 'err';
      textMatchSummary.value = `Lỗi khớp danh sách: ${res.error || 'Không xác định'}`;
      return;
    }
    const matchedCount = Array.isArray(res.skins) ? res.skins.length : 0;
    const unmatchedCount = Array.isArray(res.unmatched) ? res.unmatched.length : 0;
    const totalInput = Number(res.total_input || matchedCount + unmatchedCount);

    const extraInfo = [];
    if (res.account_name) {
      extraInfo.push(`TK: ${res.account_name}`);
    }
    if (res.currency?.coupons !== null && res.currency?.coupons !== undefined) {
      extraInfo.push(`QH hiện tại: ${Number(res.currency.coupons).toLocaleString('vi-VN')}`);
    }
    if (res.currency?.recharged_coupons !== null && res.currency?.recharged_coupons !== undefined) {
      extraInfo.push(`QH đã nạp: ${Number(res.currency.recharged_coupons).toLocaleString('vi-VN')}`);
    }
    if (res.currency?.gold !== null && res.currency?.gold !== undefined) {
      extraInfo.push(`Vàng: ${Number(res.currency.gold).toLocaleString('vi-VN')}`);
    }
    if (res.bag_items?.da_quy !== null && res.bag_items?.da_quy !== undefined) {
      extraInfo.push(`Đá quý: ${Number(res.bag_items.da_quy)}`);
    }
    if (res.bag_items?.the_doi_ten !== null && res.bag_items?.the_doi_ten !== undefined) {
      extraInfo.push(`Thẻ đổi tên: ${Number(res.bag_items.the_doi_ten)}`);
    }
    if (res.bag_items?.gts_xanh !== null && res.bag_items?.gts_xanh !== undefined) {
      extraInfo.push(`GTS Xanh: ${Number(res.bag_items.gts_xanh)}`);
    }
    if (res.bag_items?.gts_hong !== null && res.bag_items?.gts_hong !== undefined) {
      extraInfo.push(`GTS Hồng: ${Number(res.bag_items.gts_hong)}`);
    }
    const extraSuffix = extraInfo.length > 0 ? ` · ${extraInfo.join(' · ')}` : '';

    if (matchedCount === 0) {
      if (extraInfo.length > 0) {
        textMatchTone.value = 'ok';
        textMatchSummary.value =
          `Đã nhận diện ${extraInfo.join(' · ')}` +
          (unmatchedCount > 0 ? ` (bỏ qua ${unmatchedCount} mục không thuộc Kho).` : '.');
      } else {
        textMatchTone.value = 'warn';
        textMatchSummary.value = `Không có skin nào khớp trong Kho (đã bỏ qua ${unmatchedCount}/${totalInput} tên thường/ngoài Kho).`;
      }
    } else {
      textMatchTone.value = 'ok';
      textMatchSummary.value =
        `Đã khớp ${matchedCount}/${totalInput} trang phục trong Kho${extraSuffix}` +
        (unmatchedCount > 0 ? ` · Bỏ qua ${unmatchedCount} tên ngoài Kho.` : '.');
    }
  } catch (err) {
    textMatchTone.value = 'err';
    textMatchSummary.value = `Lỗi kết nối máy chủ: ${err?.message || 'Không xác định'}`;
  } finally {
    textMatchBusy.value = false;
  }
}

async function pasteAndMatchSkinList() {
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
    ui.showToast('Vui lòng nhấn Ctrl + V trực tiếp vào ô văn bản.');
    return;
  }
  try {
    const txt = await navigator.clipboard.readText();
    if (!txt || !txt.trim()) {
      ui.showToast('Clipboard hiện đang trống.');
      return;
    }
    textSkinInput.value = txt;
    await runTextSkinMatch();
  } catch {
    ui.showToast('Không thể đọc Clipboard tự động — vui lòng dán thủ công vào ô.');
  }
}

function clearTextSkinBox() {
  textSkinInput.value = '';
  textMatchSummary.value = '';
  textMatchTone.value = 'muted';
}

function toggleEffectPick(effId) {
  const idx = studio.selectedEffectIds.indexOf(effId);
  if (idx >= 0) {
    studio.selectedEffectIds.splice(idx, 1);
  } else {
    studio.selectedEffectIds.push(effId);
  }
  studio.recalculateLayoutBaseN();
}

async function handleCustomBannerFile(ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (!file) return;
  const res = await studio.uploadCustomProfileBanner(file);
  if (res?.ok && studio.profile.full_screen_url) {
    customBannerFileName.value = file.name;
    ui.showToast(`Đã nạp ảnh Thông tin kiện tướng: ${file.name}`);
  } else {
    ui.showToast(res?.error || 'Không thể nhận diện ảnh Thông tin kiện tướng.');
  }
}

async function handleCustomAvatarFile(ev) {
  const file = ev.target?.files?.[0];
  if (ev.target) ev.target.value = '';
  if (!file) return;
  const res = await studio.uploadCustomAvatar(file);
  if (res?.ok && studio.profile.custom_avatar_url) {
    customAvatarFileName.value = file.name;
    ui.showToast(`Đã cập nhật ảnh đại diện: ${file.name}`);
  } else {
    ui.showToast(res?.error || 'Không thể tải ảnh đại diện.');
  }
}

function isBagItemShown(key) {
  return Boolean(studio.optShowItems && studio.itemVis[key] !== false);
}

function toggleBagItemEye(key) {
  if (!studio.optShowItems) {
    studio.optShowItems = true;
    studio.itemVis[key] = true;
    return;
  }
  studio.itemVis[key] = studio.itemVis[key] === false;
}

function onBagItemQtyInput(def, ev) {
  const qty = Math.max(0, parseInt(ev.target.value, 10) || 0);
  studio[def.qtyProp] = qty;
  if (qty > 0 && def.key !== 'gts_xanh' && def.key !== 'gts_hong') {
    studio.optShowItems = true;
    studio.itemVis[def.key] = true;
  }
}

function resetTargetLimitToAll() {
  studio.targetLimit = '';
}

const maxAvailableSkins = computed(() => Number(studio.totalEligiblePoolCount || 0));

function isChipExceedingPool(chip) {
  if (!chip || !chip.value) return false;
  const maxPool = maxAvailableSkins.value;
  if (maxPool <= 0) return false;
  const val = parseInt(String(chip.value), 10);
  return Number.isFinite(val) && val > maxPool;
}

function handleSelectLimitChip(chip) {
  if (!chip) return;
  if (isChipExceedingPool(chip)) {
    ui.showToast(`Acc hiện chỉ có tối đa ${maxAvailableSkins.value} skin hợp lệ.`);
    return;
  }
  studio.targetLimit = chip.value;
}

function onTargetLimitInput() {
  const maxPool = maxAvailableSkins.value;
  if (maxPool <= 0) return;
  const raw = String(studio.targetLimit ?? '').trim();
  if (!raw) return;
  const n = parseInt(raw, 10);
  if (Number.isFinite(n) && n > maxPool) {
    studio.targetLimit = String(maxPool);
    ui.showToast(`Không thể chọn vượt quá số skin hiện có (tối đa ${maxPool} skin hợp lệ).`);
  }
}

watch(maxAvailableSkins, (newMax) => {
  if (newMax <= 0) return;
  const raw = String(studio.targetLimit ?? '').trim();
  if (!raw) return;
  const n = parseInt(raw, 10);
  if (Number.isFinite(n) && n > newMax) {
    studio.targetLimit = '';
  }
});

function selectHubFrameShape(shapeKey) {
  studio.frameShape = shapeKey;
  studio.layoutMode = 'limit';
}

function handleProceedMerge() {
  if (!authStore.isAdmin && !studio.hasProfileScreenshot) {
    missingProfileError.value = true;
    ui.showToast('Vui lòng tải lên ít nhất 1 ảnh chụp màn hình hồ sơ tài khoản để ghép ảnh.');
    uploadCardRef.value?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  missingProfileError.value = false;
  if (
    studio.activeSkins.length === 0 &&
    !studio.profile.avatar_url &&
    studio.activeTopTinh.length === 0
  ) {
    ui.showToast('Vui lòng nạp ảnh hoặc chọn trang phục trước khi ghép.');
    return;
  }
  // Ensure 100% exact-fit layout & fresh order (not accidentally overwriting an old order from Hub)
  if (studio.accountId && !studio.isEditingSavedAccount) {
    studio.cloneOrderAsNew();
  }
  studio.applyAutoFiltersAndLimit();
  mergeConfirmOpen.value = true;
}

async function handleConfirmHubMerge({ paymentMethod }) {
  if (studio.renderBusy) return;
  const res = await studio.enqueueRenderPoster({
    fromHub: true,
    paymentMethod,
  });
  if (res && res.ok) {
    mergeConfirmOpen.value = false;
  }
}

function handleNewOrderFromProcessing() {
  studio.clearActiveRenderJob();
  studio.resetHubSessionState({ clearPosterPreview: true });
  customBannerFileName.value = '';
  customAvatarFileName.value = '';
  textMatchSummary.value = '';
  missingProfileError.value = false;
}

function handleOpenEditorFromProcessing() {
  studio.clearActiveRenderJob();
  router.push('/sua-vi-tri');
}

onMounted(() => {
  window.addEventListener('paste', handleGlobalPaste);
});

onBeforeUnmount(() => {
  window.removeEventListener('paste', handleGlobalPaste);
});
</script>

<template>
  <section class="page-enter space-y-5">
    <ProcessingOrderView
      v-if="studio.activeRenderJob && studio.activeRenderJob.fromHub"
      :job="studio.activeRenderJob"
      :cancel-busy="studio.cancelJobBusy"
      :from-hub="true"
      :export-format="studio.cfg.format"
      @new-order="handleNewOrderFromProcessing"
      @cancel-job="studio.cancelActiveRenderJob"
      @open-editor="handleOpenEditorFromProcessing"
      @clear-job="studio.clearActiveRenderJob()"
    />

    <template v-else>
    <!-- Page Header (shell.md: text-xl font-semibold, single h1) -->
    <header class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 flex-1">
        <h1 class="text-xl font-semibold text-foreground text-balance">
          Ghép ảnh tự động
        </h1>
        <p class="mt-1 max-w-[58ch] text-sm text-muted text-pretty">
          Nạp ảnh chụp màn hình, dán danh sách tên skin hoặc đồng bộ trực tiếp từ tài khoản Garena để xuất ảnh HD.
        </p>
      </div>

      <div v-if="hasAnyDetectedData" class="flex shrink-0 items-center gap-2">
        <button
          type="button"
          class="btn-text-danger"
          @click="handleResetSession"
        >
          <i class="fa-solid fa-rotate-left text-xs" aria-hidden="true"></i>
          <span>Làm mới phiên</span>
        </button>
      </div>
    </header>

    <!-- User Wallet, Daily Limits & Giftcode/Voucher Bar (Shown to non-admin users when Limit Mode is ON) -->
    <div
      v-if="authStore.quota?.limit_enabled && !authStore.isAdmin"
      class="studio-card p-3.5 sm:p-4 space-y-3"
    >
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div class="min-w-0 space-y-1.5">
          <div class="flex flex-wrap items-center gap-2">
            <span class="det-chip font-bold text-primary tabular-nums">
              <i class="fa-solid fa-wallet text-xs mr-1"></i>
              Ví: {{ formatVnd(authStore.quota.balance_vnd || 0) }}
            </span>

            <span class="det-chip font-semibold text-primary tabular-nums">
              <i class="fa-solid fa-ticket text-xs mr-1"></i>
              Lượt ghép: {{ authStore.quota.poster_credits || 0 }} lượt
            </span>

            <span
              v-if="adminStore.garenaStatus.enabled && authStore.quota.garena_quota_daily !== 0"
              class="det-chip tabular-nums"
            >
              Login Garena:
              {{
                authStore.quota.garena_remaining_daily === -1
                  ? 'Không giới hạn'
                  : `Còn ${authStore.quota.garena_remaining_daily}/${authStore.quota.garena_quota_daily}`
              }}
            </span>

            <span
              v-if="authStore.quota.render_price_vnd > 0"
              class="det-chip tabular-nums"
            >
              Đơn giá:
              <strong class="text-foreground">
                {{ formatVnd(authStore.quota.render_price_vnd) }}/tấm
              </strong>
            </span>

            <span
              v-if="authStore.quota.active_discount"
              class="status-pill status-active tabular-nums"
            >
              <i class="fa-solid fa-tag text-[10px]"></i>
              {{ formatDiscountLabel(authStore.quota.active_discount) }}
            </span>

            <span v-if="authStore.quota.plan_expires_at" class="text-xs text-muted tabular-nums">
              Hạn {{ authStore.quota.plan_expires_at.slice(0, 10) }}
            </span>
          </div>

          <p v-if="!authStore.quota.can_render" class="text-xs text-muted">
            <template v-if="authStore.quota.render_price_vnd > 0">
              Bạn đã hết lượt ghép và số dư ví chưa đủ
              <strong class="text-foreground tabular-nums">
                {{ formatVnd(authStore.quota.effective_render_price_vnd) }}
              </strong>
              để ghép ảnh. Hãy nhập Giftcode / Mã giảm giá hoặc liên hệ Admin nạp thêm VNĐ.
            </template>
            <template v-else>
              Bạn đã hết lượt ghép để ghép ảnh. Hãy nhập Giftcode hoặc liên hệ Admin cấp thêm lượt.
            </template>
          </p>
        </div>

        <button
          v-if="authStore.quota.can_render"
          type="button"
          class="btn-outline-sm !min-h-8 !px-3 !text-xs shrink-0 self-start sm:self-center"
          @click="redeemInlineOpen = !redeemInlineOpen"
        >
          <i class="fa-solid fa-ticket text-xs text-primary"></i>
          <span>{{ redeemInlineOpen ? 'Đóng ô nhập mã' : 'Nhập Giftcode / Mã giảm giá' }}</span>
        </button>
      </div>

      <form
        v-if="!authStore.quota.can_render || redeemInlineOpen"
        class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
        @submit.prevent="handleHubRedeemCode"
      >
        <input
          v-model="redeemCodeInput"
          type="text"
          maxlength="32"
          placeholder="Nhập Giftcode hoặc Mã giảm giá (VD: AOV-XXXX, SALE-XXXX)..."
          aria-label="Giftcode hoặc Mã giảm giá"
          class="hub-input-sm font-mono uppercase w-full sm:flex-1"
          :disabled="redeemBusy"
        />
        <button
          type="submit"
          class="btn-merge-gold !min-h-9 !px-4 !text-xs shrink-0 justify-center"
          :disabled="redeemBusy || !redeemCodeInput.trim()"
        >
          <i class="fa-solid" :class="redeemBusy ? 'fa-spinner fa-spin' : 'fa-ticket'"></i>
          <span>{{ redeemBusy ? 'Đang kiểm tra...' : 'Áp dụng mã' }}</span>
        </button>
      </form>
    </div>

    <!-- 2-Column Studio Workspace -->
    <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <!-- LEFT COLUMN (7/12): 3-MODE SOURCE WORKSPACE + ACCORDION MODULES -->
      <div class="lg:col-span-7 space-y-4 min-w-0">
        <!-- CARD 1: SCREENSHOT UPLOAD + COLLAPSIBLE TEXT LIST & GARENA -->
        <div ref="uploadCardRef" class="studio-card p-4 sm:p-5 space-y-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-9 h-9 rounded-full bg-primary-light text-primary flex items-center justify-center shrink-0">
                <i class="fa-solid fa-cloud-arrow-up text-sm" aria-hidden="true"></i>
              </div>
              <div class="min-w-0">
                <h2 class="text-base font-semibold text-foreground leading-snug">
                  Tải ảnh chụp tài khoản <span class="text-red-500" aria-hidden="true">*</span>
                </h2>
                <p class="text-xs text-muted mt-0.5 text-pretty">
                  {{
                    adminStore.garenaStatus.enabled
                      ? 'Tải ảnh hồ sơ, skin, rank, top — có thể kết hợp thêm danh sách hoặc Garena bên dưới'
                      : 'Tải ảnh hồ sơ, skin, rank, top — có thể kết hợp thêm danh sách bên dưới'
                  }}
                </p>
              </div>
            </div>

            <button
              type="button"
              class="btn-outline-sm shrink-0"
              :disabled="pasteBusy"
              @click="handleClipboardButtonPaste"
            >
              <i
                class="fa-solid text-xs text-primary"
                :class="pasteBusy ? 'fa-spinner fa-spin' : 'fa-copy'"
                aria-hidden="true"
              ></i>
              <span>Dán ảnh (Ctrl+V)</span>
            </button>
          </div>

          <!-- Primary Screenshot Upload / Drag-Drop Zone -->
          <label
            class="block rounded-2xl border-2 border-dashed border-border-strong bg-background/50 p-6 sm:p-7 text-center transition-colors cursor-pointer"
            :class="
              isDragOver
                ? '!border-primary !bg-primary-light/60'
                : missingProfileError
                  ? '!border-red-500 !bg-red-500/10 hover:!bg-red-500/15'
                  : 'hover:border-primary/50 hover:bg-background-hover/50'
            "
            @dragover.prevent="isDragOver = true"
            @dragleave="isDragOver = false"
            @drop.prevent="onDropzoneDrop"
          >
            <input
              type="file"
              multiple
              accept="image/*,.txt,text/plain"
              hidden
              @change="onFileInputChange"
            />
            <div
              class="w-11 h-11 rounded-xl border flex items-center justify-center mx-auto mb-3 transition-colors"
              :class="
                missingProfileError
                  ? 'bg-red-500/15 border-red-500/35 text-red-500'
                  : 'bg-primary-light/80 border-primary/20 text-primary'
              "
            >
              <i class="fa-solid fa-cloud-arrow-up text-base" aria-hidden="true"></i>
            </div>
            <div class="text-sm font-semibold text-foreground">
              Nhấp để chọn ảnh / file .txt hoặc kéo thả vào đây
            </div>
            <div class="text-xs text-muted mt-1 text-pretty">
              Chọn nhiều ảnh hoặc file .txt danh sách skin, kéo thả, hoặc nhấn
              <strong class="font-semibold text-foreground">Ctrl + V</strong>
              để dán ảnh
            </div>
          </label>

          <!-- Unified Upload / Drop / Clipboard Paste Status & Progress Bar -->
          <div
            v-if="studio.scanProgress.active || studio.scanProgress.status !== 'idle'"
            class="scan-prog"
            :class="{
              'scan-prog--success': !studio.scanProgress.active && studio.scanProgress.status === 'success',
              'scan-prog--warn': !studio.scanProgress.active && studio.scanProgress.status === 'warn',
              'scan-prog--error': !studio.scanProgress.active && studio.scanProgress.status === 'error',
            }"
            role="status"
            aria-live="polite"
          >
            <div class="scan-prog-top items-center gap-2">
              <span class="min-w-0 flex-1 text-pretty leading-snug">
                <i
                  class="fa-solid mr-1.5"
                  :class="
                    studio.scanProgress.active || studio.scanProgress.status === 'reading'
                      ? 'fa-spinner fa-spin'
                      : studio.scanProgress.status === 'success'
                        ? 'fa-circle-check'
                        : studio.scanProgress.status === 'warn'
                          ? 'fa-triangle-exclamation'
                          : 'fa-circle-xmark'
                  "
                  aria-hidden="true"
                ></i>
                <template v-if="studio.scanProgress.active">
                  {{ studio.scanProgress.source === 'paste' ? 'Đang dán & quét' : 'Đang quét' }}
                  {{ studio.scanProgress.done }}/{{ studio.scanProgress.total }}:
                  {{ studio.scanProgress.currentFile }}
                </template>
                <template v-else>
                  {{ studio.scanProgress.message }}
                </template>
              </span>

              <div class="flex items-center gap-2 shrink-0">
                <span class="tabular-nums font-semibold">
                  <template v-if="studio.scanProgress.active">{{ scanPercent }}%</template>
                  <template v-else-if="studio.scanProgress.status === 'reading'">...</template>
                  <template v-else-if="studio.scanProgress.status === 'error'">Lỗi</template>
                  <template v-else>100%</template>
                </span>
                <button
                  v-if="!studio.scanProgress.active && studio.scanProgress.status !== 'reading'"
                  type="button"
                  class="scan-prog-close"
                  aria-label="Đóng thông báo"
                  @click="studio.clearScanFeedback()"
                >
                  <i class="fa-solid fa-xmark text-[11px]" aria-hidden="true"></i>
                </button>
              </div>
            </div>
            <div class="scan-prog-bar">
              <div
                class="scan-prog-fill"
                :class="{ 'scan-prog-fill--indeterminate': !studio.scanProgress.active && studio.scanProgress.status === 'reading' }"
                :style="{
                  width: studio.scanProgress.active
                    ? `${scanPercent}%`
                    : studio.scanProgress.status === 'reading'
                      ? '40%'
                      : '100%',
                }"
              ></div>
            </div>
          </div>

          <!-- Collapsible Alternative Sources: Text Skin List & Garena -->
          <div class="space-y-2.5">
            <!-- Accordion: Text Skin List -->
            <div class="rounded-xl border border-border-strong bg-surface overflow-hidden">
              <button
                type="button"
                :aria-expanded="textListOpen"
                class="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-foreground hover:bg-background-hover/50 transition-colors outline-none"
                @click="textListOpen = !textListOpen"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <i class="fa-solid fa-list-ul text-primary w-4 text-center shrink-0" aria-hidden="true"></i>
                  <span class="truncate">Dùng danh sách trang phục thay vì ảnh</span>
                </span>
                <i
                  class="fa-solid fa-caret-down text-xs text-muted shrink-0 transition-[rotate,color] duration-200 group-hover:text-foreground motion-reduce:transition-none"
                  :class="{ 'rotate-180': textListOpen }"
                  aria-hidden="true"
                ></i>
              </button>

              <div
                :inert="!textListOpen"
                class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
                :class="textListOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
              >
                <div class="min-h-0 overflow-hidden">
                  <div class="px-4 pb-4 pt-3 border-t border-border space-y-3">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                      <label for="hub-text-skins" class="lbl-sm !mb-0">
                        Danh sách tên trang phục
                      </label>
                      <div class="flex items-center gap-2 flex-wrap">
                        <input
                          ref="txtFileInputRef"
                          type="file"
                          accept=".txt,text/plain"
                          multiple
                          hidden
                          @change="onTxtFileInputChange"
                        />
                        <button
                          type="button"
                          class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
                          :disabled="textMatchBusy"
                          @click="txtFileInputRef?.click()"
                        >
                          <i class="fa-solid fa-file-arrow-up text-xs text-primary" aria-hidden="true"></i>
                          <span>Tải file .txt</span>
                        </button>
                        <button
                          type="button"
                          class="btn-outline-sm !min-h-8 !px-2.5 !text-xs"
                          :disabled="textMatchBusy"
                          @click="pasteAndMatchSkinList"
                        >
                          <i class="fa-solid fa-clipboard text-xs text-muted" aria-hidden="true"></i>
                          <span>Dán &amp; Khớp luôn</span>
                        </button>
                      </div>
                    </div>

                    <textarea
                      id="hub-text-skins"
                      v-model="textSkinInput"
                      class="gg-textarea"
                      rows="4"
                      placeholder="Ví dụ: Nakroth Thứ Nguyên Vệ Thần, Raz Chiến Thần Muay Thái, Liliana Nguyệt Mị Ly..."
                      @keydown.ctrl.enter.prevent="runTextSkinMatch"
                      @keydown.meta.enter.prevent="runTextSkinMatch"
                    ></textarea>

                    <div class="flex flex-wrap items-center justify-between gap-2">
                      <span
                        class="hint-xs flex-1 min-w-[180px] text-pretty"
                        :class="{
                          '!text-[var(--success)] font-medium': textMatchTone === 'ok',
                          '!text-[var(--warning)] font-medium': textMatchTone === 'warn',
                          '!text-[var(--error-strong)] font-medium': textMatchTone === 'err',
                        }"
                      >
                        <template v-if="textMatchSummary">
                          {{ textMatchSummary }}
                        </template>
                        <template v-else>
                          Hỗ trợ ngăn cách bằng dấu phẩy, gạch đứng hoặc xuống dòng (Ctrl + Enter để khớp nhanh).
                        </template>
                      </span>

                      <div class="flex items-center gap-2">
                        <button
                          type="button"
                          class="btn-outline-sm"
                          :disabled="textMatchBusy || !textSkinInput"
                          @click="clearTextSkinBox"
                        >
                          Xoá ô
                        </button>
                        <button
                          type="button"
                          class="btn-merge-gold min-h-9 px-4 text-xs"
                          :aria-busy="textMatchBusy || undefined"
                          :disabled="textMatchBusy"
                          @click="runTextSkinMatch"
                        >
                          <i
                            class="fa-solid text-xs"
                            :class="textMatchBusy ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'"
                            aria-hidden="true"
                          ></i>
                          <span>Khớp Kho Skin</span>
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Accordion: Garena Auto Checker -->
            <div
              v-if="canUseGarena"
              class="rounded-xl border border-border-strong bg-surface overflow-hidden"
            >
              <button
                type="button"
                :aria-expanded="garenaOpen"
                class="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-semibold text-foreground hover:bg-background-hover/50 transition-colors outline-none"
                @click="garenaOpen = !garenaOpen"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <i class="fa-solid fa-key text-amber-500 w-4 text-center shrink-0" aria-hidden="true"></i>
                  <span class="truncate">Nhập tài khoản | mật khẩu Garena để lấy thông tin skin</span>
                  <span
                    v-if="authStore.isAdmin && !adminStore.garenaStatus.enabled"
                    class="px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
                    style="background: var(--warning-bg); color: var(--warning)"
                  >
                    Chỉ Admin (đang tắt với user)
                  </span>
                </span>
                <i
                  class="fa-solid fa-caret-down text-xs text-muted shrink-0 transition-[rotate,color] duration-200 group-hover:text-foreground motion-reduce:transition-none"
                  :class="{ 'rotate-180': garenaOpen }"
                  aria-hidden="true"
                ></i>
              </button>

              <div
                :inert="!garenaOpen"
                class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
                :class="garenaOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
              >
                <div class="min-h-0 overflow-hidden">
                  <div class="px-4 pb-4 pt-3 border-t border-border">
                    <GarenaCheckerPanel embedded />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Admin Missing Effects Alert Bar -->
          <div
            v-if="authStore.isAdmin && studio.missingEffects.length > 0"
            class="rounded-xl bg-[var(--warning-bg)] border border-amber-400/35 text-[var(--warning)] p-3 flex items-center justify-between gap-2 flex-wrap text-xs"
          >
            <div class="font-medium flex items-center gap-2">
              <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
              <span>Phát hiện {{ studio.missingEffects.length }} hiệu ứng hạ chưa có trong Kho hệ thống</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                class="btn-outline-sm !min-h-8 !px-3 !text-xs"
                @click="ui.missingEffectsOpen = true"
              >
                Xem &amp; Bổ sung
              </button>
              <button
                type="button"
                aria-label="Ẩn thông báo"
                class="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-black/5"
                @click="studio.missingEffects = []"
              >
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </div>

          <!-- Detected Session Chips Summary -->
          <div
            v-if="hasAnyDetectedData"
            class="rounded-xl bg-[var(--success-bg)] border border-emerald-500/20 p-3 flex flex-wrap items-center gap-1.5 text-xs"
          >
            <span class="font-semibold text-[var(--success)] inline-flex items-center gap-1.5 mr-1">
              <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
              <span>Đã nhận:</span>
            </span>

            <span v-if="studio.hasProfileScreenshot" class="det-chip">
              Hồ sơ
            </span>

            <span class="det-chip">
              Skin hợp lệ: <strong class="text-primary">{{ studio.eligibleCatalogSkinCount }}</strong>
            </span>

            <span v-if="studio.activeTopTinh.length > 0" class="det-chip">
              Top: {{ studio.activeTopTinh.length }}
            </span>

            <span v-if="studio.activeEvoWheels.length > 0" class="det-chip">
              Vòng EVO: {{ studio.activeEvoWheels.length }}
            </span>

            <span v-if="studio.uaThich.length > 0" class="det-chip">
              TLT: {{ studio.activeUaThich.length }}/{{ studio.uaThich.length }}
            </span>

            <span v-if="studio.selectedEffectIds.length > 0" class="det-chip">
              Hiệu ứng hạ: {{ studio.selectedEffectIds.length }}
            </span>

            <span v-if="studio.activeVipPayload" class="det-chip">
              VIP {{ studio.activeVipPayload.level }}
            </span>

            <span v-if="studio.profile.rank_stars" class="det-chip">
              Sao Rank: {{ studio.profile.rank_stars }}
            </span>
          </div>

          <!-- Missing Profile Screenshot Validation Message -->
          <p
            v-if="missingProfileError"
            role="alert"
            class="flex items-center gap-1.5 text-xs sm:text-sm font-medium text-red-500 pt-0.5"
          >
            <i class="fa-solid fa-circle-exclamation text-xs shrink-0" aria-hidden="true"></i>
            <span>Vui lòng tải lên ít nhất 1 ảnh chụp màn hình hồ sơ tài khoản để ghép ảnh.</span>
          </p>
        </div>

        <!-- CARD 2: SMOOTH ACCORDION MODULES (EFFECTS, BAG ITEMS, ADVANCED FILTERS) -->
        <div class="studio-card divide-y divide-border overflow-hidden">
          <!-- Accordion 1: Kill Effects Picker -->
          <div>
            <h3>
              <button
                type="button"
                :aria-expanded="effectsOpen"
                class="group flex w-full items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left text-sm font-medium text-foreground outline-none"
                @click="effectsOpen = !effectsOpen"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <i class="fa-solid fa-wand-sparkles text-muted w-4 text-center shrink-0" aria-hidden="true"></i>
                  <span class="truncate">Hiệu ứng &amp; Nút hiệu ứng hạ</span>
                  <span
                    v-if="studio.selectedEffectIds.length > 0"
                    class="rounded-full bg-primary-light text-primary px-2 py-0.5 text-xs font-medium tabular-nums"
                  >
                    {{ studio.selectedEffectIds.length }} đã chọn
                  </span>
                </span>
                <i
                  class="fa-solid fa-chevron-down text-xs text-muted shrink-0 transition-[rotate,color] duration-200 group-hover:text-foreground motion-reduce:transition-none"
                  :class="{ 'rotate-180': effectsOpen }"
                  aria-hidden="true"
                ></i>
              </button>
            </h3>

            <div
              :inert="!effectsOpen"
              class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
              :class="effectsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
            >
              <div class="min-h-0 overflow-hidden">
                <div class="px-4 sm:px-5 pb-4 space-y-3">
                  <div class="relative">
                    <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-xs text-muted" aria-hidden="true">
                      <i class="fa-solid fa-magnifying-glass"></i>
                    </span>
                    <input
                      v-model="effectSearch"
                      type="text"
                      class="hub-input-sm !pl-8 !pr-8"
                      placeholder="Tìm hiệu ứng..."
                    />
                    <span v-if="effectSearch" class="absolute inset-y-0 right-2.5 flex items-center">
                      <button
                        type="button"
                        aria-label="Xoá tìm kiếm hiệu ứng"
                        class="relative before:absolute before:-inset-2 text-muted hover:text-foreground text-xs"
                        @click="effectSearch = ''"
                      >
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                      </button>
                    </span>
                  </div>

                  <div v-if="sortedFilteredEffects.length === 0" class="py-6 text-center hint-xs">
                    Không tìm thấy hiệu ứng nào phù hợp từ khoá.
                  </div>

                  <div v-else class="mini-effects-grid">
                    <div
                      v-for="eff in sortedFilteredEffects"
                      :key="eff.id"
                      class="mini-eff-card"
                      :class="{ picked: studio.selectedEffectIds.includes(eff.id) }"
                      @click="toggleEffectPick(eff.id)"
                    >
                      <img
                        :src="toThumb(eff.image)"
                        :alt="eff.name"
                        loading="lazy"
                        decoding="async"
                      />
                      <div :title="eff.name">
                        <i
                          v-if="studio.selectedEffectIds.includes(eff.id)"
                          class="fa-solid fa-circle-check text-primary mr-1"
                          aria-hidden="true"
                        ></i>
                        <span>{{ eff.name }}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Accordion 2: Bag Items -->
          <div>
            <h3>
              <button
                type="button"
                :aria-expanded="bagItemsOpen"
                class="group flex w-full items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left text-sm font-medium text-foreground outline-none"
                @click="bagItemsOpen = !bagItemsOpen"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <i class="fa-solid fa-gem text-muted w-4 text-center shrink-0" aria-hidden="true"></i>
                  <span class="truncate">Đạo cụ hiển thị trên ảnh</span>
                  <span
                    v-if="activeBagItemsCount > 0"
                    class="rounded-full bg-[var(--success-bg)] text-[var(--success)] px-2 py-0.5 text-xs font-medium tabular-nums"
                  >
                    {{ activeBagItemsCount }} món
                  </span>
                </span>
                <i
                  class="fa-solid fa-chevron-down text-xs text-muted shrink-0 transition-[rotate,color] duration-200 group-hover:text-foreground motion-reduce:transition-none"
                  :class="{ 'rotate-180': bagItemsOpen }"
                  aria-hidden="true"
                ></i>
              </button>
            </h3>

            <div
              :inert="!bagItemsOpen"
              class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
              :class="bagItemsOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
            >
              <div class="min-h-0 overflow-hidden">
                <div class="px-4 sm:px-5 pb-4 space-y-3">
                  <div class="flex items-center justify-between gap-2 flex-wrap">
                    <span class="hint-xs">Tự động nhận từ ảnh túi đồ hoặc Garena; bạn có thể sửa số lượng trực tiếp.</span>
                    <button
                      type="button"
                      class="item-vis-master-btn"
                      :class="{ active: studio.optShowItems }"
                      @click="studio.optShowItems = !studio.optShowItems"
                    >
                      <i class="fa-solid text-xs" :class="studio.optShowItems ? 'fa-eye' : 'fa-eye-slash'" aria-hidden="true"></i>
                      <span>{{ studio.optShowItems ? 'Đang hiện đạo cụ' : 'Đang ẩn tất cả' }}</span>
                    </button>
                  </div>

                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div
                      v-for="def in BAG_ITEM_DEFS"
                      :key="def.key"
                      class="pk-box"
                      :class="{ 'item-muted': !isBagItemShown(def.key) }"
                    >
                      <img :src="def.image" :alt="def.shortLabel" />
                      <div class="pk-info">
                        <div class="truncate">{{ def.label }}</div>
                        <button
                          type="button"
                          class="pk-eye-btn"
                          :class="{ active: isBagItemShown(def.key) }"
                          @click="toggleBagItemEye(def.key)"
                        >
                          <i class="fa-solid" :class="isBagItemShown(def.key) ? 'fa-eye' : 'fa-eye-slash'" aria-hidden="true"></i>
                          <span>{{ isBagItemShown(def.key) ? 'Hiện' : 'Ẩn' }}</span>
                        </button>
                      </div>
                      <input
                        :value="studio[def.qtyProp] > 0 ? studio[def.qtyProp] : ''"
                        type="number"
                        min="0"
                        class="hub-input-qty"
                        placeholder="0"
                        :aria-label="def.label"
                        @input="onBagItemQtyInput(def, $event)"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <!-- Accordion 3: Processing Filters & Custom Assets -->
          <div>
            <h3>
              <button
                type="button"
                :aria-expanded="filtersOpen"
                class="group flex w-full items-center justify-between gap-3 px-4 sm:px-5 py-4 text-left text-sm font-medium text-foreground outline-none"
                @click="filtersOpen = !filtersOpen"
              >
                <span class="flex items-center gap-2.5 min-w-0">
                  <i class="fa-solid fa-sliders text-muted w-4 text-center shrink-0" aria-hidden="true"></i>
                  <span class="truncate">Bộ lọc nâng cao, VIP &amp; Ảnh hồ sơ tuỳ chỉnh</span>
                  <span
                    v-if="activeFilterBadgesCount > 0"
                    class="rounded-full bg-secondary text-foreground px-2 py-0.5 text-xs font-medium tabular-nums"
                  >
                    {{ activeFilterBadgesCount }} bật
                  </span>
                </span>
                <i
                  class="fa-solid fa-chevron-down text-xs text-muted shrink-0 transition-[rotate,color] duration-200 group-hover:text-foreground motion-reduce:transition-none"
                  :class="{ 'rotate-180': filtersOpen }"
                  aria-hidden="true"
                ></i>
              </button>
            </h3>

            <div
              :inert="!filtersOpen"
              class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
              :class="filtersOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
            >
              <div class="min-h-0 overflow-hidden">
                <div class="px-4 sm:px-5 pb-5 space-y-3">
                  <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <!-- 1. Keep Low EVO (Synced 2-way with SettingsView cfg.minEvoLevel!) -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-start gap-3 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          class="mt-0.5"
                          :disabled="hubMinEvoLevel <= 1"
                          :checked="hubMinEvoLevel <= 1 || studio.optKeepLowEvo"
                          @change="studio.optKeepLowEvo = $event.target.checked"
                        />
                        <span class="min-w-0">
                          <span class="block text-sm font-medium text-foreground">Giữ Tiến hoá bậc thấp</span>
                          <span class="block text-xs text-muted mt-0.5">
                            {{ hubLowEvoDesc }}
                          </span>
                        </span>
                      </label>
                      <div class="flex items-center gap-1 pt-0.5 flex-wrap">
                        <span class="text-[11px] text-muted mr-1">Mức lọc:</span>
                        <button
                          v-for="lvl in [1, 2, 3, 4, 5]"
                          :key="`hub_evo_${lvl}`"
                          type="button"
                          class="evo-mini-btn !px-2 !py-0.5"
                          :class="{ active: hubMinEvoLevel === lvl && (lvl === 1 || !studio.optKeepLowEvo) }"
                          @click="studio.setMinEvoLevel(lvl, { syncOpt: true })"
                        >
                          Bậc {{ EVO_ROMAN_LABELS[lvl] }}
                        </button>
                      </div>
                    </div>

                    <!-- 2. Keep Low Skin (Tier A) -->
                    <label class="flex items-start gap-3 p-3 rounded-xl border border-border bg-background cursor-pointer select-none">
                      <input v-model="studio.optKeepLowSkin" type="checkbox" class="mt-0.5" />
                      <span class="min-w-0">
                        <span class="block text-sm font-medium text-foreground">Giữ trang phục Bậc A</span>
                        <span class="block text-xs text-muted mt-0.5">
                          Hiện cả các thẻ trang phục bậc A trên lưới ảnh
                        </span>
                      </span>
                    </label>

                    <!-- 3. Auto TLT Filter -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input v-model="studio.optAutoTLT" type="checkbox" />
                        <span>Lọc Tỉ lệ thắng theo %</span>
                      </label>
                      <div v-if="studio.optAutoTLT" class="pt-1">
                        <label for="hub-min-tlt" class="lbl-xs">Ẩn các tướng có tỉ lệ thắng dưới (%)</label>
                        <input
                          id="hub-min-tlt"
                          v-model.number="studio.minTLTPct"
                          type="number"
                          min="0"
                          max="100"
                          class="hub-input-sm tabular-nums"
                        />
                      </div>
                    </div>

                    <!-- 4. VIP Card -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input
                          v-model="studio.optVipCard"
                          type="checkbox"
                          @change="studio.recalculateLayoutBaseN()"
                        />
                        <span>Hiển thị thẻ VIP Quân Huy</span>
                      </label>
                      <div v-if="studio.optVipCard" class="space-y-1 pt-1">
                        <input
                          v-model="studio.vipQh"
                          type="text"
                          class="hub-input-sm"
                          placeholder="Số QH đã nạp (VD: 25000 hoặc 52k)"
                        />
                        <span v-if="vipPreviewLabel" class="block text-xs font-medium text-[var(--warning)]">
                          Mức nhận diện: {{ vipPreviewLabel }}
                        </span>
                        <span v-else-if="vipBelowMinNotice" class="block text-xs font-medium text-muted">Dưới 10.000 QH — sẽ không ghép thẻ VIP vào ảnh</span>
                      </div>
                    </div>

                    <!-- 5. Auto Gold -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input
                          v-model="studio.optAutoGold"
                          type="checkbox"
                          @change="onCurrencyOrMemoToggle"
                        />
                        <span>In số Vàng lên Hồ sơ</span>
                      </label>
                      <input
                        v-if="studio.optAutoGold"
                        v-model="studio.goldManual"
                        type="text"
                        class="hub-input-sm"
                        placeholder="Tự đọc hoặc nhập (VD: 381K)"
                      />
                      <span
                        v-if="
                          studio.optAutoGold &&
                          studio.optPrintMemo &&
                          !(studio.optAutoQH && String(studio.qhManual || studio.profile.qh_text || '').trim())
                        "
                        class="block text-[11px] text-amber-400"
                      >
                        Đang ưu tiên ô In tên / mã ghi nhớ dưới Avatar (bỏ tick In tên hoặc bật kèm Quân Huy để hiện số Vàng).
                      </span>
                    </div>

                    <!-- 6. Auto QH -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input
                          v-model="studio.optAutoQH"
                          type="checkbox"
                          @change="onCurrencyOrMemoToggle"
                        />
                        <span>In số Quân Huy lên Hồ sơ</span>
                      </label>
                      <input
                        v-if="studio.optAutoQH"
                        v-model="studio.qhManual"
                        type="text"
                        class="hub-input-sm"
                        placeholder="Tự đọc hoặc nhập (VD: 259)"
                      />
                      <span
                        v-if="studio.optAutoQH && studio.optPrintMemo"
                        class="block text-[11px] text-primary"
                      >
                        <template v-if="String(studio.qhManual || studio.profile.qh_text || '').trim()">
                          Tên / mã ghi nhớ sẽ tự chuyển lên góc trên bên trái Avatar để hiển thị đủ Quân Huy{{ studio.optAutoGold ? ' & Vàng' : '' }}.
                        </template>
                        <template v-else>
                          Nhập số Quân Huy để tự đẩy tên / mã ghi nhớ lên góc trên bên trái Avatar.
                        </template>
                      </span>
                    </div>

                    <!-- 7. Top Profile Banner -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input
                          v-model="studio.optTopBannerProfile"
                          type="checkbox"
                          @change="studio.recalculateLayoutBaseN()"
                        />
                        <span>Đính ảnh tổng "Thông tin kiện tướng"</span>
                      </label>
                      <label
                        v-if="studio.optTopBannerProfile"
                        class="block rounded-lg border border-border-strong bg-surface p-2.5 text-center text-xs font-medium text-primary hover:bg-button-hover transition-colors cursor-pointer truncate"
                      >
                        <input
                          type="file"
                          accept="image/*"
                          hidden
                          @change="handleCustomBannerFile"
                        />
                        <span v-if="customBannerFileName">Đã chọn: {{ customBannerFileName }}</span>
                        <span v-else-if="studio.profile.full_screen_url">Đã tự nhận từ ảnh quét · Bấm để đổi</span>
                        <span v-else>Chọn ảnh Thông tin kiện tướng</span>
                      </label>
                    </div>

                    <!-- 8. Custom Avatar -->
                    <div class="p-3 rounded-xl border border-border bg-background space-y-2">
                      <label class="flex items-center gap-3 text-sm font-medium text-foreground cursor-pointer select-none">
                        <input
                          v-model="studio.optCustomAvatar"
                          type="checkbox"
                          @change="studio.onCustomAvatarToggle()"
                        />
                        <span>Thay ảnh đại diện riêng</span>
                      </label>
                      <div v-if="studio.optCustomAvatar" class="flex items-center gap-2.5">
                        <img
                          v-if="studio.profile.custom_avatar_url"
                          :src="studio.profile.custom_avatar_url"
                          alt="Ảnh đại diện riêng"
                          class="w-10 h-11 rounded-lg object-cover border border-border-strong shrink-0 bg-surface"
                        />
                        <label
                          class="flex-1 min-w-0 block rounded-lg border border-border-strong bg-surface p-2.5 text-center text-xs font-medium text-primary hover:bg-button-hover transition-colors cursor-pointer truncate"
                        >
                          <input
                            type="file"
                            accept="image/*"
                            hidden
                            @change="handleCustomAvatarFile"
                          />
                          <span v-if="customAvatarFileName">Đã chọn: {{ customAvatarFileName }}</span>
                          <span v-else-if="studio.profile.custom_avatar_url">Đã có ảnh đại diện riêng · Bấm để đổi</span>
                          <span v-else>Chọn 1 ảnh đại diện</span>
                        </label>
                      </div>
                    </div>

                    <!-- 9. Big SSS Logo -->
                    <label class="sm:col-span-2 flex items-center gap-3 p-3 rounded-xl border border-border bg-background cursor-pointer select-none">
                      <input
                        v-model="studio.cfg.bigSSSLogo"
                        type="checkbox"
                        @change="studio.saveSettings()"
                      />
                      <span class="text-sm font-medium text-foreground">
                        Phóng to nhãn huy hiệu SSS trên các trang phục từ bậc SSS trở lên
                      </span>
                    </label>

                    <!-- 10. Mác Rank -->
                    <div class="sm:col-span-2 p-3 rounded-xl border border-border bg-background space-y-2">
                      <label for="hub-rank-tag-select" class="block text-sm font-medium text-foreground">
                        Mác Rank
                        <span class="text-xs text-muted">
                          Chèn mác Chiến Thần / Chiến Tướng / Thách Đấu cạnh Avatar (mặc định: VIP → Mác Rank → Top Tướng → Túi đồ)
                        </span>
                      </label>
                      <div class="flex items-center gap-2">
                        <select
                          id="hub-rank-tag-select"
                          v-model="studio.rankTag"
                          class="hub-input-sm flex-1 min-w-0"
                          @change="studio.recalculateLayoutBaseN()"
                        >
                          <option value="">-- Chọn mác --</option>
                          <option v-for="rt in RANK_TAG_OPTIONS" :key="rt.id" :value="rt.id">{{ rt.label }}</option>
                        </select>
                        <template v-if="studio.activeRankTagPayload">
                          <img
                            :src="studio.activeRankTagPayload.image"
                            :alt="studio.activeRankTagPayload.label"
                            class="h-12 w-auto object-contain rounded bg-[#535386] p-0.5 border border-border shrink-0"
                          />
                          <button
                            type="button"
                            class="h-8 w-8 rounded-full border border-border bg-background text-muted hover:text-foreground flex items-center justify-center shrink-0"
                            @click="studio.rankTag = ''; studio.recalculateLayoutBaseN()"
                          >
                            ×
                          </button>
                        </template>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- RIGHT STICKY COLUMN (5/12): PROFILE STATS + GRID LAYOUT + MERGE CTA -->
      <div class="lg:col-span-5 lg:sticky lg:top-20 space-y-4 min-w-0">
        <div class="studio-card p-4 sm:p-5 space-y-5">
          <!-- Group 1: Account Title & Profile Box Stats -->
          <div class="space-y-3.5">
            <div>
              <h2 class="text-base font-semibold text-foreground">Thông tin Hồ sơ &amp; Bố cục</h2>
              <p class="text-xs text-muted mt-0.5">
                Thông số bên dưới dùng để in lên khung Hồ sơ góc trên ảnh
              </p>
            </div>

            <div>
              <label for="hub-acc-name" class="lbl-sm">Tên tài khoản / Mã ghi nhớ</label>
              <input
                id="hub-acc-name"
                v-model="studio.accountName"
                type="text"
                class="hub-input"
                placeholder="Để trống tự đặt theo số skin"
              />
            </div>

            <!-- 3 Profile Box Counters surfaced clearly so users never confuse Total Skins with Card Limit! -->
            <div class="grid grid-cols-3 gap-2.5">
              <div>
                <label for="hub-stat-heroes" class="lbl-xs">Số Tướng</label>
                <input
                  id="hub-stat-heroes"
                  v-model="studio.profile.heroes_count"
                  type="number"
                  min="0"
                  class="hub-input-sm tabular-nums"
                  placeholder="0"
                />
              </div>
              <div>
                <label for="hub-stat-skins" class="lbl-xs">Tổng Skin acc</label>
                <input
                  id="hub-stat-skins"
                  v-model="studio.profile.skins_count"
                  type="number"
                  min="0"
                  class="hub-input-sm tabular-nums"
                  placeholder="229"
                />
              </div>
              <div>
                <label for="hub-stat-stars" class="lbl-xs">Sao Rank</label>
                <input
                  id="hub-stat-stars"
                  v-model="studio.profile.rank_stars"
                  type="number"
                  min="0"
                  class="hub-input-sm tabular-nums"
                  placeholder="33"
                />
              </div>
            </div>

            <label class="inline-flex items-center gap-2.5 min-h-8 py-1.5 text-sm cursor-pointer select-none">
              <input
                v-model="studio.optPrintMemo"
                type="checkbox"
                @change="onCurrencyOrMemoToggle"
              />
              <span>In tên / mã ghi nhớ trực tiếp lên khung Hồ sơ</span>
            </label>
          </div>

          <!-- Group 2: Frame Shape (Chữ nhật / Vuông) + 100%-Exact-Fit Grid Density -->
          <div class="pt-4 border-t border-border space-y-3">
            <!-- Khung hình bạn muốn * (Ảnh 3) -->
            <div class="space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-medium text-foreground">
                  Khung hình bạn muốn <span class="text-rose-500">*</span>
                </span>
                <span
                  v-if="studio.activeSkins.length > 0"
                  class="text-[11px] font-medium text-primary tabular-nums"
                >
                  {{ studio.activeSkins.length }} tấm · {{ studio.currentLayoutRowsCount }} hàng
                </span>
              </div>

              <div class="grid grid-cols-2 gap-2.5" role="radiogroup" aria-label="Khung hình ảnh">
                <button
                  type="button"
                  role="radio"
                  :aria-checked="studio.frameShape === 'chu_nhat'"
                  class="min-h-12 px-3 rounded-xl border-2 text-sm font-semibold transition-all flex items-center justify-center gap-2"
                  :class="
                    studio.frameShape === 'chu_nhat'
                      ? 'border-amber-500 bg-amber-500/10 text-amber-500 shadow-sm'
                      : 'border-border bg-background text-foreground hover:border-border-strong'
                  "
                  @click="selectHubFrameShape('chu_nhat')"
                >
                  <i class="fa-solid fa-arrows-left-right text-xs" aria-hidden="true"></i>
                  <span title="Ảnh dàn dài theo chiều ngang">Dài</span>
                </button>

                <button
                  type="button"
                  role="radio"
                  :aria-checked="studio.frameShape === 'vuong'"
                  class="min-h-12 px-3 rounded-xl border-2 text-sm font-semibold transition-all flex items-center justify-center gap-2"
                  :class="
                    studio.frameShape === 'vuong'
                      ? 'border-amber-500 bg-amber-500/10 text-amber-500 shadow-sm'
                      : 'border-border bg-background text-foreground hover:border-border-strong'
                  "
                  @click="selectHubFrameShape('vuong')"
                >
                  <i class="fa-solid fa-arrows-up-down text-xs" aria-hidden="true"></i>
                  <span title="Ảnh dàn cao theo chiều dọc, ít skin mỗi hàng và nhiều hàng hơn">Cao</span>
                </button>
              </div>
            </div>

            <div class="row-between pt-1">
              <span class="text-sm font-medium text-foreground">Cách chia lưới thẻ Skin</span>
            </div>

            <div role="tablist" aria-label="Cách chia lưới thẻ" class="seg-track">
              <button
                type="button"
                role="tab"
                :aria-selected="studio.layoutMode === 'limit'"
                class="mode-tab-btn"
                :class="{ active: studio.layoutMode === 'limit' }"
                @click="studio.layoutMode = 'limit'"
              >
                Giới hạn thẻ hiển thị
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="studio.layoutMode === 'formula'"
                class="mode-tab-btn"
                :class="{ active: studio.layoutMode === 'formula' }"
                @click="studio.layoutMode = 'formula'"
              >
                Form cột cố định
              </button>
            </div>

            <!-- Mode 1: Max Cards Limit (Dynamic exact-fit chips per Chữ nhật / Vuông!) -->
            <div v-if="studio.layoutMode === 'limit'" class="space-y-2.5">
              <HorizontalScroller>
                <button
                  v-for="chip in studio.quickChipsForCurrentShape"
                  :key="`${studio.frameShape}_${chip.label}`"
                  type="button"
                  :disabled="isChipExceedingPool(chip)"
                  :title="
                    isChipExceedingPool(chip)
                      ? `Acc hiện chỉ có tối đa ${maxAvailableSkins} skin hợp lệ`
                      : ''
                  "
                  :aria-pressed="String(studio.targetLimit ?? '') === chip.value"
                  class="q-chip"
                  :class="{
                    active: String(studio.targetLimit ?? '') === chip.value,
                    'opacity-35 !cursor-not-allowed line-through': isChipExceedingPool(chip),
                  }"
                  @click="handleSelectLimitChip(chip)"
                >
                  {{ chip.label }}
                </button>
              </HorizontalScroller>

              <div class="flex items-center gap-2">
                <input
                  v-model="studio.targetLimit"
                  type="number"
                  min="1"
                  :max="maxAvailableSkins > 0 ? maxAvailableSkins : 600"
                  aria-label="Giới hạn tối đa số thẻ ghép lên ảnh"
                  class="hub-input-sm flex-1 tabular-nums"
                  :placeholder="
                    maxAvailableSkins > 0
                      ? `Để trống = Lấy tối đa (acc có ${maxAvailableSkins} skin hợp lệ)`
                      : 'Để trống = Lấy tối đa theo form khít hàng'
                  "
                  @input="onTargetLimitInput"
                  @blur="onTargetLimitInput"
                />
                <button
                  v-if="String(studio.targetLimit ?? '').trim()"
                  type="button"
                  class="btn-outline-sm shrink-0"
                  @click="resetTargetLimitToAll"
                >
                  Lấy tất cả
                </button>
              </div>
            </div>

            <!-- Mode 2: Fixed Column Formula -->
            <div v-else class="space-y-2.5">
              <div class="flex items-center gap-2">
                <select
                  v-model="studio.formulaPreset"
                  aria-label="Chọn công thức cột"
                  class="hub-select flex-1"
                >
                  <option
                    v-for="preset in FORMULA_PRESETS"
                    :key="preset.value"
                    :value="preset.value"
                  >
                    {{ preset.label }}
                  </option>
                </select>
                <input
                  v-if="studio.formulaPreset === 'custom'"
                  v-model.number="studio.customBaseN"
                  type="number"
                  min="5"
                  max="32"
                  aria-label="Số cột cơ sở N"
                  class="hub-input-qty !h-11 md:!h-10 !w-16"
                />
              </div>
            </div>

            <!-- Form Selection Tip -->
            <p class="text-xs text-muted pt-1 leading-relaxed text-pretty">
              💡 Hệ thống tự động căn <b>khít hàng</b> theo dáng <b>{{ studio.currentShapeLabel }}</b>.
            </p>
          </div>

          <!-- Balanced Price Preview + Primary Merge CTA Bar -->
          <div class="rounded-2xl border border-border-strong bg-background px-4 py-3">
            <div class="flex items-center justify-between gap-3.5">
              <div class="min-w-0 flex-1">
                <div class="text-xs text-muted truncate tabular-nums">
                  {{ hubPriceSummary.caption }}
                </div>
                <div class="flex items-baseline gap-2 flex-wrap mt-0.5">
                  <span class="text-lg sm:text-xl font-extrabold tracking-tight tabular-nums text-amber-500 leading-none">
                    {{ formatVnd(hubPriceSummary.displayVnd).replace(/đ$/, ' đ') }}
                  </span>
                  <span
                    v-if="hubPriceSummary.crossedVnd > 0"
                    class="text-xs text-muted line-through tabular-nums"
                  >
                    {{ formatVnd(hubPriceSummary.crossedVnd) }}
                  </span>
                  <span
                    v-if="hubPriceSummary.badge"
                    class="px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap"
                    :class="
                      hubPriceSummary.badgeTone === 'green'
                        ? 'bg-emerald-500/15 text-emerald-500'
                        : 'bg-primary-light text-primary'
                    "
                  >
                    {{ hubPriceSummary.badge }}
                  </span>
                </div>
              </div>

              <button
                type="button"
                class="btn-merge-gold shrink-0 min-h-11 px-5 sm:px-6 !rounded-xl text-xs sm:text-sm font-bold tracking-wide uppercase whitespace-nowrap"
                :aria-busy="studio.renderBusy || undefined"
                :disabled="studio.renderBusy"
                @click="handleProceedMerge"
              >
                <i
                  class="fa-solid text-xs"
                  :class="studio.renderBusy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"
                  aria-hidden="true"
                ></i>
                <span>Tiến hành ghép</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Mobile Thumb-Zone Sticky Quick Merge Bar (< lg, sits right above MobileBottomNav) -->
    <Transition name="toast-slide">
      <div
        v-if="hasAnyDetectedData"
        class="lg:hidden fixed inset-x-3 bottom-[4.5rem] z-40 rounded-2xl border border-border-strong bg-surface-overlay px-3.5 py-2.5 shadow-popover flex items-center justify-between gap-3"
      >
        <div class="min-w-0">
          <div class="text-xs font-semibold text-foreground truncate tabular-nums">
            {{ studio.activeSkins.length }} thẻ skin · Form {{ studio.formulaLabel }}
          </div>
          <div class="text-[11px] text-muted truncate">
            {{ studio.accountName || 'Tự đặt tên khi xuất ảnh' }}
          </div>
        </div>
        <button
          type="button"
          class="btn-merge-gold !min-h-9 !px-4 !text-xs shrink-0"
          :disabled="studio.renderBusy"
          @click="handleProceedMerge"
        >
          <i
            class="fa-solid text-xs"
            :class="studio.renderBusy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'"
            aria-hidden="true"
          ></i>
          <span>Ghép ngay</span>
        </button>
      </div>
    </Transition>
    <!-- Confirmation Dialog for Hub Merge (Lượt ghép / Ví VNĐ chooser) -->
    <RenderConfirmModal
      :open="mergeConfirmOpen"
      mode="hub"
      :busy="studio.renderBusy"
      @close="mergeConfirmOpen = false"
      @confirm="handleConfirmHubMerge"
    />
    </template>
  </section>
</template>
