<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import { apiFetch } from '../../api/client.js';
import { useAdminStore } from '../../stores/admin.js';
import { useAuthStore } from '../../stores/auth.js';
import { useStudioStore } from '../../stores/studio.js';
import { useUiStore } from '../../stores/ui.js';
import GarenaSlideCaptchaModal from './GarenaSlideCaptchaModal.vue';

const props = defineProps({
  embedded: { type: Boolean, default: false },
});

const DEFAULT_AUTHORIZE_URL =
  'https://100054.connect.garena.com/universal/oauth?client_id=100054&redirect_uri=gop100054%3A%2F%2F&response_type=code&display=embedded&locale=vi_VN&platform=1';
const USER_GENERIC_ERR = 'Lỗi vui lòng thử lại sau';

const adminStore = useAdminStore();
const authStore = useAuthStore();
const studio = useStudioStore();
const ui = useUiStore();

const expanded = ref(false);
const isOpen = computed(() => props.embedded || expanded.value);

const username = ref('');
const password = ref('');
const showPass = ref(false);
const busy = ref(false);
const activeJobId = ref('');
const cancelling = ref(false);
let activeRunToken = 0;

const fallbackOpen = ref(false);
const datadomeCookie = ref('');
const pendingDatadome = ref('');
const oauthUrl = ref('');
const authorizeUrl = ref(DEFAULT_AUTHORIZE_URL);
const captchaUrl = ref('');

const statusMsg = ref('');
const statusKind = ref('info'); // 'info' | 'ok' | 'warn' | 'err'

const slideModalOpen = ref(false);
const activeSlidePayload = ref(null);

// Local RAM-only result state (password never persisted or sent back from server)
const resultData = ref(null);
const lastPipeNoPass = ref('');
const lastUsername = ref('');
const lastPasswordLocal = ref('');
const lastRoleName = ref('');
const unmaskExportPass = ref(false);

const quotaBadgeText = computed(() => {
  const pq = authStore.quota;
  if (pq?.limit_enabled && !authStore.isAdmin && pq.garena_quota_daily > 0) {
    return `Còn ${pq.garena_remaining_daily}/${pq.garena_quota_daily} lượt login hôm nay`;
  }
  const q = resultData.value?.quota || adminStore.garenaStatus.quota;
  if (!q) return '';
  if (q.bypass) return 'Admin: Không giới hạn';
  if (q.user_hourly_limit != null && q.user_daily_limit != null) {
    const remHour = Math.max(0, Number(q.user_hourly_limit) - Number(q.user_hourly_used || 0));
    const remDay = Math.max(0, Number(q.user_daily_limit) - Number(q.user_daily_used || 0));
    return `Còn ${remHour}/${q.user_hourly_limit} lượt/giờ · ${remDay}/${q.user_daily_limit} lượt/ngày`;
  }
  return '';
});

const effectiveDatadome = computed(() =>
  String(datadomeCookie.value || pendingDatadome.value || '').trim()
);

const pipeOutputText = computed(() => {
  const base = lastPipeNoPass.value || '';
  if (!base) return '';
  if (!unmaskExportPass.value || !lastPasswordLocal.value) return base;
  const parts = base.split('|');
  if (parts.length >= 2) {
    parts[1] = lastPasswordLocal.value.replace(/[\r\n]+/g, '');
    return parts.join('|');
  }
  return base;
});

function formatErr(detail) {
  return String(detail || '').trim() || USER_GENERIC_ERR;
}

function setBanner(msg, kind = 'info') {
  statusMsg.value = String(msg || '');
  statusKind.value = kind;
}

function trySplitCombo(raw) {
  const s = String(raw || '').trim();
  if (!s || !s.includes('|')) return false;
  const idx = s.indexOf('|');
  const u = s.slice(0, idx).trim();
  const rest = s.slice(idx + 1);
  const p = rest.includes('|') ? rest.split('|')[0].trim() : rest.trim();
  if (u && p) {
    username.value = u;
    password.value = p;
    return true;
  }
  return false;
}

function onUsernamePaste(ev) {
  const txt = ev.clipboardData?.getData('text') || '';
  if (txt.includes('|')) {
    ev.preventDefault();
    trySplitCombo(txt);
  }
}

function onUsernameInput() {
  if (username.value.includes('|') && !password.value) {
    trySplitCombo(username.value);
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cancelActiveJob({ silent = false } = {}) {
  const jid = activeJobId.value;
  activeRunToken += 1;
  activeJobId.value = '';
  if (!jid) return;
  cancelling.value = true;
  try {
    await apiFetch('/api/garena/check-jobs/cancel', {
      method: 'POST',
      json: { job_id: jid },
      silentErrorToast: true,
    });
  } catch {
    // non-fatal
  } finally {
    cancelling.value = false;
    busy.value = false;
    if (!silent) {
      setBanner('Đã hủy yêu cầu kiểm tra Garena.', 'warn');
    }
    adminStore.fetchGarenaStatus();
  }
}

onUnmounted(() => {
  if (activeJobId.value) {
    cancelActiveJob({ silent: true });
  }
});

async function runCheckSkins(captchaToken = '') {
  if (busy.value) return;

  if (username.value.includes('|') && !password.value) {
    trySplitCombo(username.value);
  }

  const u = username.value.trim();
  const p = password.value;
  const oa = oauthUrl.value.trim();
  const dd = effectiveDatadome.value;

  if (!oa && (!u || !p)) {
    setBanner(
      'Vui lòng nhập đầy đủ Tài khoản và Mật khẩu Garena (hoặc dán dạng tk|mk).',
      'warn'
    );
    return;
  }

  const runToken = ++activeRunToken;
  busy.value = true;
  activeJobId.value = '';
  setBanner('Đang gửi yêu cầu vào hàng đợi kiểm tra Garena...', 'info');

  try {
    const enq = await apiFetch('/api/garena/check-jobs/enqueue', {
      method: 'POST',
      json: {
        username: u,
        password: p,
        oauth_url: oa,
        datadome_cookie: dd,
        captcha_token: captchaToken,
      },
      silentErrorToast: true,
    });

    if (runToken !== activeRunToken) return;

    if (enq.quota) {
      adminStore.garenaStatus.quota = enq.quota;
    }
    if (enq.plan_quota) {
      authStore.setQuota(enq.plan_quota);
    }

    let data = enq;
    if (enq.ok && enq.job?.job_id) {
      const jobId = String(enq.job.job_id);
      activeJobId.value = jobId;
      let job = enq.job;

      const updateJobBanner = (j) => {
        if (j?.queue) {
          adminStore.garenaStatus.queue = j.queue;
        }
        if (j?.status === 'queued') {
          const pos = Number(j.queue_position || 0);
          setBanner(
            pos > 0
              ? `Đang xếp hàng xử lý (vị trí #${pos})... Hệ thống sẽ tự lấy dữ liệu khi đến lượt.`
              : 'Đang xếp hàng xử lý... Hệ thống sẽ tự lấy dữ liệu khi đến lượt.',
            'info'
          );
        } else if (j?.status === 'running') {
          setBanner(
            'Đang kết nối Garena và đồng bộ danh sách trang phục Liên Quân...',
            'info'
          );
        }
      };

      updateJobBanner(job);

      const pollDeadline = Date.now() + 95_000;
      while (job && (job.status === 'queued' || job.status === 'running')) {
        if (runToken !== activeRunToken) return;
        if (Date.now() >= pollDeadline) {
          await cancelActiveJob({ silent: true });
          setBanner(
            formatErr('Phiên kiểm tra Garena quá thời gian chờ. Vui lòng thử lại.'),
            'err'
          );
          return;
        }
        await sleepMs(700);
        if (runToken !== activeRunToken) return;
        const poll = await apiFetch(`/api/garena/check-jobs/get?id=${encodeURIComponent(jobId)}`, {
          method: 'GET',
          silentErrorToast: true,
        });
        if (runToken !== activeRunToken) return;
        if (!poll.ok || !poll.job) {
          setBanner(
            formatErr(poll.error || 'Không thể theo dõi tiến độ kiểm tra Garena.'),
            'err'
          );
          return;
        }
        job = poll.job;
        updateJobBanner(job);
      }

      activeJobId.value = '';
      if (job?.status === 'cancelled') {
        setBanner('Đã hủy yêu cầu kiểm tra Garena.', 'warn');
        return;
      }
      if (job?.status === 'failed') {
        setBanner(
          formatErr(job.error || 'Phiên kiểm tra Garena gặp lỗi. Vui lòng thử lại.'),
          'err'
        );
        return;
      }
      data = job?.result || { ok: false, error: 'Không nhận được kết quả kiểm tra.' };
    }

    if (data.quota) {
      adminStore.garenaStatus.quota = data.quota;
    }
    if (data.plan_quota) {
      authStore.setQuota(data.plan_quota);
    }

    if (!data.ok) {
      if (data.quota_blocked || data.status === 'quota_blocked') {
        setBanner(
          data.error || 'Tài khoản chưa được cấp quyền hoặc đã hết lượt quét Garena hôm nay.',
          'warn'
        );
        return;
      }
      if (data.datadome_cookie) {
        pendingDatadome.value = data.datadome_cookie;
      }
      if (data.status === 'slide_captcha_required' && data.slide_captcha) {
        setBanner(
          'Garena yêu cầu kéo mảnh ghép SlideCaptcha để xác thực đăng nhập.',
          'warn'
        );
        activeSlidePayload.value = data.slide_captcha;
        slideModalOpen.value = true;
        return;
      }
      if (data.status === 'challenge_required') {
        fallbackOpen.value = true;
        if (data.authorize_url && /^https:\/\//i.test(String(data.authorize_url))) {
          authorizeUrl.value = String(data.authorize_url);
        }
        captchaUrl.value =
          data.captcha_url && /^https:\/\//i.test(String(data.captcha_url))
            ? String(data.captcha_url)
            : '';
        setBanner(
          data.error ||
            'Garena yêu cầu xác thực bảo mật (403). Hãy mở trang xác thực / Captcha bên dưới để tự xác nhận rồi dán link gop100054://?code=... vào.',
          'warn'
        );
        return;
      }
      setBanner(
        formatErr(data.error || 'Không thể lấy thông tin từ tài khoản Garena.'),
        'err'
      );
      return;
    }

    pendingDatadome.value = '';
    oauthUrl.value = '';

    lastPipeNoPass.value = String(data.pipe_line_no_pass || '');
    lastUsername.value = u || String(data.account?.garena_username || '');
    lastPasswordLocal.value = p;
    lastRoleName.value = String(data.account?.role_name || '');
    unmaskExportPass.value = false;
    resultData.value = data;

    const normalizedForStudio = {
      ...data,
      counts: {
        ...(data.counts || {}),
        skins: data.counts?.skins ?? data.counts?.permanent_skins ?? '',
      },
      currency: {
        ...(data.currency || {}),
        qh_text:
          data.currency?.qh_text !== undefined && data.currency?.qh_text !== ''
            ? String(data.currency.qh_text)
            : data.currency?.coupons_synced || Number(data.currency?.coupons) > 0
              ? String(Number(data.currency?.coupons || 0))
              : '',
      },
      vip: data.vip || null,
    };

    studio.importGarenaSkinsToSession(normalizedForStudio, lastUsername.value);
    adminStore.fetchGarenaStatus();

    const acc = data.account || {};
    const permCnt = Number(data.counts?.permanent_skins || data.counts?.skins || 0);
    const matchedCnt = Number(data.total_matched || data.matched_skins?.length || 0);
    const hasAv = Boolean(acc.avatar_url || studio.profile.avatar_url);
    const qhCnt = Number(data.currency?.coupons || 0);
    const totalQh = Number(data.currency?.total_save_coupons || 0);
    const vipLv = Number(data.vip?.vip_level || 0);
    const vipScore = Number(data.vip?.vip_score || 0);
    const rechargedQh = vipScore > 0 ? vipScore : totalQh;
    const extraParts = [];
    if (data.currency?.coupons_synced || qhCnt > 0) extraParts.push(`QH hiện tại: ${qhCnt.toLocaleString('vi-VN')} QH`);
    if (rechargedQh > 0) extraParts.push(`đã nạp: ${rechargedQh.toLocaleString('vi-VN')} QH`);
    if (vipLv > 0 || vipScore > 0) extraParts.push(`VIP ${vipLv}`);
    const extraTxt = extraParts.length ? `, ${extraParts.join(' · ')}` : '';

    setBanner(
      `Đã lấy xong "${acc.role_name || lastUsername.value}" (Lv.${acc.level || 30} · UID: ${acc.uid || '-'}): ${data.counts?.heroes || 0} tướng, ${permCnt} trang phục (khớp ${matchedCnt} skin đẹp)${extraTxt}, Vàng & Đạo cụ${hasAv ? ' kèm Avatar' : ''}.`,
      'ok'
    );
  } catch (err) {
    if (runToken === activeRunToken) {
      setBanner(formatErr(`Lỗi kết nối máy chủ: ${err?.message || 'Không xác định'}`), 'err');
    }
  } finally {
    if (runToken === activeRunToken) {
      activeJobId.value = '';
      busy.value = false;
    }
  }
}

function onCaptchaVerified(token) {
  setBanner('Xác thực SlideCaptcha thành công, đang đăng nhập lại...', 'info');
  runCheckSkins(token);
}

async function copyPipeLine() {
  const txt = pipeOutputText.value;
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    ui.showToast('Đã sao chép chuỗi thông tin tài khoản vào clipboard.');
  } catch {
    ui.showToast('Không thể truy cập clipboard trên trình duyệt này.');
  }
}

function downloadPipeTxt() {
  const txt = pipeOutputText.value;
  if (!txt) return;
  const rawName = String(lastUsername.value || lastRoleName.value || 'account').trim();
  const safeName = rawName.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_') || 'account';
  const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

watch(
  () => [studio.skins.length, studio.accountName],
  ([len, accName]) => {
    if (len === 0 && !accName && resultData.value) {
      resultData.value = null;
      lastPipeNoPass.value = '';
      lastPasswordLocal.value = '';
      lastRoleName.value = '';
      unmaskExportPass.value = false;
      statusMsg.value = '';
    }
  }
);
</script>

<template>
  <div
    v-if="adminStore.garenaStatus.can_use"
    :class="
      embedded
        ? 'space-y-3'
        : 'rounded-xl border border-border bg-background overflow-hidden'
    "
  >
    <button
      v-if="!embedded"
      type="button"
      :aria-expanded="expanded"
      class="group w-full flex items-center justify-between gap-2 px-4 py-3 text-sm font-medium text-foreground text-left outline-none"
      @click="expanded = !expanded"
    >
      <span class="inline-flex items-center gap-2 min-w-0">
        <i class="fa-solid fa-key text-muted shrink-0" aria-hidden="true"></i>
        <span class="truncate">Đăng nhập Garena lấy danh sách skin</span>
      </span>
      <span class="inline-flex items-center gap-2 shrink-0">
        <span v-if="quotaBadgeText" class="garena-quota-badge hidden sm:inline-flex">
          {{ quotaBadgeText }}
        </span>
        <i
          class="fa-solid fa-chevron-down text-xs text-muted transition-[rotate,color] duration-200 group-hover:text-foreground"
          :class="{ 'rotate-180': expanded }"
          aria-hidden="true"
        ></i>
      </span>
    </button>

    <div
      :inert="!isOpen"
      class="grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none"
      :class="isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
    >
      <div class="min-h-0 overflow-hidden">
        <div
          class="space-y-3"
          :class="embedded ? '' : 'px-4 pb-4 pt-1 border-t border-border bg-surface'"
        >
          <div v-if="quotaBadgeText" class="flex items-center justify-between gap-2 flex-wrap">
            <span class="hint-xs">
              Dán nhanh định dạng <code class="px-1 py-0.5 rounded bg-background border border-border">tk|mk</code> vào ô tài khoản để tự động tách.
            </span>
            <span class="garena-quota-badge">{{ quotaBadgeText }}</span>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label for="gar-hub-user" class="lbl-sm">Tài khoản Garena</label>
              <input
                id="gar-hub-user"
                v-model="username"
                type="text"
                class="hub-input"
                placeholder="Tên tài khoản hoặc tk|mk"
                autocomplete="off"
                @paste="onUsernamePaste"
                @input="onUsernameInput"
                @keydown.enter.prevent="runCheckSkins()"
              />
            </div>
            <div>
              <label for="gar-hub-pass" class="lbl-sm">Mật khẩu Garena</label>
              <div class="relative">
                <input
                  id="gar-hub-pass"
                  v-model="password"
                  :type="showPass ? 'text' : 'password'"
                  class="hub-input pr-10"
                  placeholder="Mật khẩu đăng nhập Garena"
                  autocomplete="off"
                  @keydown.enter.prevent="runCheckSkins()"
                />
                <button
                  type="button"
                  class="pw-eye-btn"
                  aria-label="Hiện hoặc ẩn mật khẩu Garena"
                  title="Hiện hoặc ẩn mật khẩu"
                  @click="showPass = !showPass"
                >
                  <i class="fa-solid text-xs" :class="showPass ? 'fa-eye-slash' : 'fa-eye'" aria-hidden="true"></i>
                </button>
              </div>
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="hint-xs inline-flex items-center gap-1.5">
              <i class="fa-solid fa-shield-halved text-[var(--success)]" aria-hidden="true"></i>
              <span>Không lưu mật khẩu Garena trên máy chủ</span>
            </span>

            <div class="flex flex-wrap items-center gap-2">
              <button
                type="button"
                class="btn-outline-sm"
                @click="fallbackOpen = !fallbackOpen"
              >
                <i class="fa-solid fa-sliders text-muted text-xs" aria-hidden="true"></i>
                <span>Dự phòng OAuth</span>
              </button>
              <button
                v-if="busy && activeJobId"
                type="button"
                class="btn-outline-sm min-h-10 px-3 text-sm"
                :disabled="cancelling"
                @click="cancelActiveJob()"
              >
                <i class="fa-solid fa-xmark text-xs" aria-hidden="true"></i>
                <span>Hủy</span>
              </button>
              <button
                type="button"
                class="btn-merge-gold min-h-10 px-4 text-sm"
                :aria-busy="busy || undefined"
                :disabled="busy"
                @click="runCheckSkins()"
              >
                <i
                  class="fa-solid text-xs"
                  :class="busy ? 'fa-spinner fa-spin' : 'fa-bolt'"
                  aria-hidden="true"
                ></i>
                <span>Lấy Skin &amp; Khớp ngay</span>
              </button>
            </div>
          </div>

          <div
            v-if="statusMsg"
            class="garena-status-banner flex items-start gap-2"
            :class="{
              ok: statusKind === 'ok',
              warn: statusKind === 'warn',
              err: statusKind === 'err',
            }"
          >
            <i
              class="fa-solid mt-0.5 shrink-0"
              :class="{
                'fa-circle-check': statusKind === 'ok',
                'fa-triangle-exclamation': statusKind === 'warn',
                'fa-circle-xmark': statusKind === 'err',
                'fa-spinner fa-spin': statusKind === 'info' && busy,
                'fa-circle-info': statusKind === 'info' && !busy,
              }"
              aria-hidden="true"
            ></i>
            <span class="text-pretty">{{ statusMsg }}</span>
          </div>

          <!-- DataDome / Captcha / OAuth Fallback Panel (user self-verification) -->
          <div v-if="fallbackOpen" class="gg-sub-form space-y-2.5">
            <div class="hint-xs leading-relaxed">
              Nếu Garena tạm chặn IP hoặc yêu cầu xác thực (403), hãy mở
              <a
                class="text-primary font-medium underline whitespace-nowrap"
                :href="authorizeUrl"
                target="_blank"
                rel="noopener noreferrer"
              >
                trang đăng nhập OAuth Garena
              </a>
              <template v-if="captchaUrl">
                hoặc
                <a
                  class="text-primary font-medium underline whitespace-nowrap"
                  :href="captchaUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  trang Captcha Garena
                </a>
              </template>
              trên trình duyệt để tự xác thực, sau đó dán link
              <code>gop100054://?code=...</code>
              (hoặc cookie <code>datadome</code>) vào bên dưới:
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label for="gar-dd-cookie" class="lbl-xs">Cookie datadome</label>
                <input
                  id="gar-dd-cookie"
                  v-model="datadomeCookie"
                  type="text"
                  class="hub-input-sm"
                  placeholder="datadome=..."
                  autocomplete="off"
                />
              </div>
              <div>
                <label for="gar-oauth-link" class="lbl-xs">Link OAuth gop100054</label>
                <input
                  id="gar-oauth-link"
                  v-model="oauthUrl"
                  type="text"
                  class="hub-input-sm"
                  placeholder="gop100054://?code=..."
                  autocomplete="off"
                />
              </div>
            </div>
          </div>

          <!-- Account Summary + Pipe-line Output -->
          <div v-if="resultData" class="space-y-2.5 pt-2.5 border-t border-border">
            <div class="p-3 rounded-xl bg-background border border-border text-xs space-y-2">
              <div class="flex items-center gap-3">
                <img
                  v-if="resultData.account?.avatar_url"
                  :src="resultData.account.avatar_url"
                  alt="Avatar Garena"
                  class="w-11 h-11 rounded-xl object-cover border border-border-strong shrink-0"
                />
                <div class="min-w-0 space-y-1 flex-1">
                  <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-foreground">
                    <span class="font-semibold">
                      {{ resultData.account?.role_name || '-' }}
                    </span>
                    <span v-if="resultData.account?.level" class="det-chip !py-0 !px-2 !text-[11px]">
                      Lv.{{ resultData.account.level }}
                    </span>
                    <span class="text-muted">
                      UID: <code class="px-1 py-0.5 rounded bg-secondary text-foreground font-mono">{{ resultData.account?.uid || '-' }}</code>
                    </span>
                  </div>
                  <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-foreground tabular-nums">
                    <span>Tướng: <b>{{ resultData.counts?.heroes ?? 0 }}</b></span>
                    <span>· Tổng Skin: <b>{{ resultData.counts?.permanent_skins ?? resultData.counts?.skins ?? 0 }}</b></span>
                    <span>· Khớp Kho: <b class="text-[var(--success)]">{{ resultData.total_matched ?? resultData.matched_skins?.length ?? 0 }}</b></span>
                    <span>· SS: <b>{{ resultData.buckets?.ss?.length ?? 0 }}</b></span>
                    <span>· SSS: <b>{{ resultData.buckets?.sss?.length ?? 0 }}</b></span>
                    <span v-if="resultData.stats?.total_matches > 0">
                      · Trận: <b>{{ resultData.stats.total_matches }}</b> ({{ resultData.stats.win_rate_pct }}%)
                    </span>
                  </div>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted tabular-nums">
                <span>Vàng: <b class="text-foreground">{{ resultData.currency?.gold_text || resultData.currency?.gold || 0 }}</b></span>
                <span>
                  Quân Huy hiện tại: <b class="text-foreground">{{ Number(resultData.currency?.coupons || 0).toLocaleString('vi-VN') }}</b>
                </span>
                <span>
                  Quân Huy đã nạp: <b class="text-foreground">{{ Number(Number(resultData.vip?.vip_score) > 0 ? resultData.vip.vip_score : (resultData.currency?.total_save_coupons || 0)).toLocaleString('vi-VN') }}</b>
                </span>
                <span v-if="Number(resultData.vip?.vip_level) > 0">
                  VIP: <b class="text-[var(--warning)]">VIP {{ resultData.vip?.vip_level ?? 0 }}</b>
                  <span v-if="Number(resultData.vip?.vip_score) > 0"> ({{ Number(resultData.vip.vip_score).toLocaleString('vi-VN') }} điểm)</span>
                </span>
                <span>Đá quý: <b class="text-foreground">{{ resultData.bag_items?.da_quy ?? 0 }}</b></span>
                <span>Thẻ đổi tên: <b class="text-foreground">{{ resultData.bag_items?.the_doi_ten ?? 0 }}</b></span>
                <span>GTS xanh: <b class="text-foreground">{{ resultData.bag_items?.gts_xanh ?? 0 }}</b></span>
                <span>GTS hồng: <b class="text-foreground">{{ resultData.bag_items?.gts_hong ?? 0 }}</b></span>
              </div>
            </div>

            <div class="space-y-2">
              <textarea
                :value="pipeOutputText"
                class="gg-textarea text-xs font-mono"
                rows="3"
                readonly
                aria-label="Chuỗi xuất thông tin tài khoản"
              ></textarea>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label
                  v-if="lastPasswordLocal"
                  class="inline-flex items-center gap-2 text-xs font-medium text-muted cursor-pointer select-none"
                >
                  <input
                    v-model="unmaskExportPass"
                    type="checkbox"
                  />
                  <span>Hiện mật khẩu thật (chỉ từ RAM trình duyệt)</span>
                </label>
                <div class="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    class="btn-outline-sm"
                    @click="copyPipeLine"
                  >
                    <i class="fa-solid fa-copy text-xs text-muted" aria-hidden="true"></i>
                    <span>Sao chép</span>
                  </button>
                  <button
                    type="button"
                    class="btn-outline-sm"
                    @click="downloadPipeTxt"
                  >
                    <i class="fa-solid fa-download text-xs text-muted" aria-hidden="true"></i>
                    <span>Tải .txt</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <GarenaSlideCaptchaModal
      v-model:open="slideModalOpen"
      :slide="activeSlidePayload"
      :datadome-cookie="effectiveDatadome"
      :is-admin="authStore.isAdmin"
      @verified="onCaptchaVerified"
      @reload-slide="(s) => (activeSlidePayload = s)"
    />
  </div>
</template>
