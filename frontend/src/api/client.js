/**
 * Centralized API Client for AoV Poster Studio v2.
 * - Preserves same-origin session cookies
 * - Handles global 401 session expiry, 403 error display, and 429 rate-limit messages
 * - Supports JSON requests and raw binary ArrayBuffer uploads (never FormData, matching strict server policy)
 */

let onUnauthorizedHandler = null;
let onToastHandler = null;

export function configureApiClient({ onUnauthorized, onToast }) {
  onUnauthorizedHandler = onUnauthorized;
  onToastHandler = onToast;
}

export async function apiFetch(url, options = {}) {
  const {
    method = 'GET',
    json,
    rawBytes,
    headers = {},
    skipAuthRedirect = false,
    silentErrorToast = false,
    cache = 'no-store',
    signal,
  } = options;

  const finalHeaders = { ...headers };
  let body;

  if (rawBytes !== undefined) {
    finalHeaders['Content-Type'] = finalHeaders['Content-Type'] || 'application/octet-stream';
    body = rawBytes;
  } else if (json !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  } else if (method !== 'GET' && method !== 'HEAD' && options.body === undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    body = '{}';
  } else {
    body = options.body;
  }

  const response = await fetch(url, {
    method,
    headers: finalHeaders,
    body,
    credentials: 'same-origin',
    cache,
    ...(signal ? { signal } : {}),
  });

  let data = null;
  const ct = response.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    try {
      data = await response.json();
    } catch {
      data = { ok: false, error: 'Phản hồi JSON không hợp lệ từ máy chủ.' };
    }
  } else {
    const txt = await response.text().catch(() => '');
    data = { ok: response.ok, rawText: txt };
  }

  if (response.status === 401 && !skipAuthRedirect) {
    if (onToastHandler && !silentErrorToast) {
      onToastHandler('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.');
    }
    if (onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }
    return { status: 401, ok: false, ...(data || {}) };
  }

  if (response.status === 403 && !data?.need_reauth && !silentErrorToast && onToastHandler) {
    onToastHandler(data?.error || 'Bạn không có quyền thực hiện thao tác này.');
  }

  if (response.status === 429 && !silentErrorToast && onToastHandler) {
    const sec = data?.retry_after_sec ? ` (thử lại sau ${data.retry_after_sec}s)` : '';
    onToastHandler((data?.error || 'Thao tác quá nhanh.') + sec);
  }

  return {
    status: response.status,
    httpOk: response.ok,
    ...(data || {}),
  };
}
