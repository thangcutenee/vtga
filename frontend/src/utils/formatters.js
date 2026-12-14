/**
 * Pure formatting, Vietnamese text normalization, UA parsing, and password strength utilities.
 */

export function normalizeVi(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .trim();
}

export function emailInitial(email) {
  const s = String(email || '').trim();
  return s ? s[0].toUpperCase() : 'U';
}

export function sanitizeDownloadName(name, fallback = 'AoV_Anh') {
  const cleaned = String(name || '')
    .trim()
    .replace(/[<>:"/\\|?*#%&+;\x00-\x1f]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\s+/g, '_');
  return cleaned || fallback;
}

export function encodeDataUrlPath(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const qIdx = s.indexOf('?');
  const pathPart = qIdx === -1 ? s : s.slice(0, qIdx);
  const queryPart = qIdx === -1 ? '' : s.slice(qIdx);
  const encodedPath = pathPart
    .split('/')
    .map((seg) => {
      if (!seg) return '';
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
  return `${encodedPath}${queryPart}`;
}

export function makeDefaultAccountName(skinCount) {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mi = String(now.getMinutes()).padStart(2, '0');
  return `Acc_${skinCount}Skin_${dd}${mm}_${hh}${mi}`;
}

export function parseLocalTimestamp(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(str || '').trim());
  if (!m) return 0;
  return new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6] || 0)
  ).getTime();
}

export function formatRelativeVi(dateStr) {
  if (!dateStr) return 'Chưa ghi nhận';
  const ts = parseLocalTimestamp(dateStr);
  if (!ts) return String(dateStr);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Vừa xong';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} phút trước`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} giờ trước`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} ngày trước`;
  return String(dateStr).slice(0, 16);
}

export function parseUserAgentLabel(uaRaw) {
  const ua = String(uaRaw || '');
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

  let browser = 'Trình duyệt';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/CocCoc/i.test(ua)) browser = 'Cốc Cốc';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let os = 'Thiết bị';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return {
    isMobile,
    label: `${browser} trên ${os}`,
  };
}

export function evaluatePasswordStrength(pwRaw, curPwRaw = '', emailRaw = '') {
  const pw = String(pwRaw || '');
  const curPw = String(curPwRaw || '');
  const email = String(emailRaw || '').trim().toLowerCase();

  const hasLen = pw.length >= 8;
  const hasAlphaNum = /[a-zA-Z]/.test(pw) && /\d/.test(pw);
  const diffCur = pw.length > 0 && (!curPw || pw !== curPw);
  const diffEmail = pw.length > 0 && (!email || pw.trim().toLowerCase() !== email);

  let score = 0;
  if (pw.length > 0) {
    if (hasLen) score++;
    if (hasAlphaNum) score++;
    const hasUpperAndSym = /[A-Z]/.test(pw) && /[^a-zA-Z0-9]/.test(pw);
    const hasSym = /[^a-zA-Z0-9]/.test(pw);
    if (pw.length >= 12 || hasUpperAndSym) score++;
    if (hasLen && hasAlphaNum && diffCur && diffEmail && (pw.length >= 12 || hasSym)) {
      score = 4;
    }
    if (score < 1) score = 1;
  }

  const labels = ['Chưa nhập', 'Yếu', 'Trung bình', 'Khá', 'Mạnh'];
  return {
    score,
    label: labels[score] || 'Chưa nhập',
    checks: {
      hasLen,
      hasAlphaNum,
      diffCur,
      diffEmail,
    },
  };
}

export const AUDIT_ACTION_LABELS = {
  first_admin_register: 'Tạo Admin đầu tiên',
  user_register: 'Đăng ký tài khoản',
  login_lockout: 'Tạm khoá đăng nhập sai',
  login_blocked_locked: 'Chặn tài khoản bị khoá',
  change_password: 'Đổi mật khẩu',
  change_password_failed: 'Đổi mật khẩu thất bại',
  logout_other_sessions: 'Đăng xuất thiết bị khác',
  password_reset_requested: 'Yêu cầu mã khôi phục',
  password_reset_blocked_admin: 'Chặn khôi phục Admin',
  password_reset_code_invalidated: 'Huỷ mã khôi phục sai quá lần',
  password_reset_success: 'Đặt lại mật khẩu thành công',
  admin_toggle_register: 'Đổi trạng thái mở đăng ký',
  admin_set_max_users: 'Đặt giới hạn tổng user',
  admin_lock_user: 'Admin khoá tài khoản',
  admin_unlock_user: 'Admin mở khoá tài khoản',
  admin_set_role: 'Admin đổi vai trò',
  admin_revoke_sessions: 'Admin thu hồi phiên',
  admin_reset_password: 'Admin đặt lại mật khẩu',
  admin_delete_user: 'Admin xoá tài khoản',
  admin_reauth_failed: 'Xác thực lại Admin thất bại',
  admin_backup_download: 'Tải bản sao lưu',
  admin_backup_restore: 'Khôi phục hệ thống từ ZIP',
  admin_update_limit_settings: 'Cập nhật quy tắc giới hạn & giá ghép',
  admin_update_queue_settings: 'Cập nhật ngưỡng hàng chờ & tải server',
  admin_update_poster_defaults: 'Cập nhật mặc định khoảng cách & huy hiệu Top',
  admin_update_storage_settings: 'Cập nhật chính sách tự xóa ảnh & dọn lưu trữ',
  admin_run_storage_cleanup: 'Chạy dọn dẹp bộ nhớ server thủ công',
  admin_set_user_quota: 'Admin chỉnh hạn mức ngày user',
  admin_adjust_wallet: 'Admin điều chỉnh ví VNĐ & lượt ghép',
  admin_create_codes: 'Admin tạo Giftcode / Mã giảm giá',
  admin_delete_code: 'Admin xoá mã',
  user_redeem_code: 'Người dùng nhập Giftcode / Mã giảm giá',
  cli_create_admin: 'CLI tạo Admin',
  cli_upgrade_admin: 'CLI nâng quyền Admin',
  login_google_success: 'Đăng nhập bằng Google',
  register_google_success: 'Đăng ký mới bằng Google',
  google_login_blocked_admin: 'Chặn Admin đăng nhập Google',
  update_recovery_email: 'Cập nhật email khôi phục',
  admin_smtp_test: 'Admin gửi email test SMTP',
};

export function formatAuditAction(action) {
  return AUDIT_ACTION_LABELS[action] || action || 'Sự kiện';
}

export function formatVnd(amount) {
  const n = Math.round(Number(amount || 0));
  return `${n.toLocaleString('vi-VN')}đ`;
}

export function formatDiscountLabel(discount) {
  if (!discount || !discount.code) return '';
  const valTxt =
    discount.type === 'fixed'
      ? `Giảm ${formatVnd(discount.value)}`
      : `Giảm ${discount.value}%`;
  const scopeTxt =
    discount.mode === 'uses'
      ? `còn ${discount.uses_left} lượt`
      : discount.expires_at
        ? `đến ${String(discount.expires_at).slice(0, 10)}`
        : '';
  return scopeTxt ? `${discount.code} · ${valTxt} (${scopeTxt})` : `${discount.code} · ${valTxt}`;
}

export function formatDailyLimitShort(val) {
  const n = Number(val ?? 0);
  if (n === -1) return '∞';
  return String(Math.max(0, n));
}

export function formatPlanBadgeInfo(quota, role = 'user') {
  if (role === 'admin' || quota?.is_admin) {
    return { label: 'Quản trị', detail: '∞ Garena/ngày', tone: 'admin' };
  }
  if (!quota) {
    return { label: '0 lượt ghép', detail: '0 Garena/ngày', tone: 'neutral' };
  }
  if (quota.is_expired) {
    return {
      label: 'Hết hạn',
      detail: '0 Garena/ngày',
      tone: 'warn',
    };
  }
  const credits = Math.max(0, Number(quota.poster_credits || 0));
  const garenaTxt = `${formatDailyLimitShort(quota.garena_quota_daily)} Garena/ngày`;
  const active = credits > 0 || quota.garena_quota_daily !== 0;
  return {
    label: `${credits} lượt ghép`,
    detail: garenaTxt,
    tone: active ? 'active' : 'neutral',
  };
}
