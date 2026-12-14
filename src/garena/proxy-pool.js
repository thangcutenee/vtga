import { parseProxyUrl } from './http-client.js';

/**
 * Modular round-robin proxy pool with per-proxy DataDome 403 / failure cooldown tracking.
 * Designed so paid rotating proxy providers can be plugged in easily later.
 */
export class ProxyPool {
  constructor() {
    this._proxies = [];
    this._cursor = 0;
    this._state = new Map(); // rawUrl -> { blockedUntil, okCount, failCount, datadomeCount, lastError }
  }

  configure(proxyList = []) {
    const valid = [];
    for (const raw of proxyList) {
      try {
        const parsed = parseProxyUrl(raw);
        if (parsed) {
          valid.push(parsed.raw);
          if (!this._state.has(parsed.raw)) {
            this._state.set(parsed.raw, {
              blockedUntil: 0,
              okCount: 0,
              failCount: 0,
              datadomeCount: 0,
              lastError: '',
            });
          }
        }
      } catch {
        // Ignore malformed proxy entry
      }
    }
    this._proxies = valid;
    if (this._cursor >= this._proxies.length) this._cursor = 0;
    for (const k of [...this._state.keys()]) {
      if (!valid.includes(k)) this._state.delete(k);
    }
  }

  size() {
    return this._proxies.length;
  }

  /**
   * Pick next healthy proxy (skipping excluded proxies or ones in DataDome cooldown).
   */
  pick({ exclude = new Set() } = {}) {
    if (this._proxies.length === 0) return null;
    const now = Date.now();
    const n = this._proxies.length;
    for (let i = 0; i < n; i++) {
      const idx = (this._cursor + i) % n;
      const url = this._proxies[idx];
      if (exclude.has(url)) continue;
      const st = this._state.get(url);
      if (st && st.blockedUntil > now) continue;
      this._cursor = (idx + 1) % n;
      return url;
    }
    return null;
  }

  /**
   * Build ordered attempt plan according to proxyMode:
   * - 'direct_only': [null]
   * - 'proxy_only': [proxy1, proxy2, ...] (up to 1 + maxRetries)
   * - 'proxy_first': [proxy1, ..., null]
   * - 'direct_fallback': [null, proxy1, proxy2, ...] (direct first, then rotate proxies on DataDome/network fail)
   */
  buildAttemptPlan({ mode = 'direct_fallback', maxRetries = 2 } = {}) {
    const plan = [];
    const excluded = new Set();
    const maxAttempts = 1 + Math.max(0, maxRetries);

    if (mode === 'direct_only') {
      return [null];
    }

    if (mode === 'direct_fallback') {
      plan.push(null);
      while (plan.length < maxAttempts) {
        const p = this.pick({ exclude: excluded });
        if (!p) break;
        excluded.add(p);
        plan.push(p);
      }
      return plan;
    }

    if (mode === 'proxy_only') {
      while (plan.length < maxAttempts) {
        const p = this.pick({ exclude: excluded });
        if (!p) break;
        excluded.add(p);
        plan.push(p);
      }
      return plan;
    }

    // proxy_first
    while (plan.length < maxAttempts - 1) {
      const p = this.pick({ exclude: excluded });
      if (!p) break;
      excluded.add(p);
      plan.push(p);
    }
    if (plan.length < maxAttempts) {
      const p = this.pick({ exclude: excluded });
      if (p) {
        excluded.add(p);
        plan.push(p);
      } else {
        plan.push(null);
      }
    }
    if (plan.length === 0) plan.push(null);
    return plan;
  }

  reportSuccess(proxyUrl) {
    if (!proxyUrl) return;
    const st = this._state.get(proxyUrl);
    if (st) {
      st.okCount++;
      st.blockedUntil = 0;
      st.lastError = '';
    }
  }

  reportDataDome(proxyUrl, cooldownSec = 300) {
    if (!proxyUrl) return;
    const st = this._state.get(proxyUrl);
    if (st) {
      st.datadomeCount++;
      st.blockedUntil = Date.now() + Math.max(10, cooldownSec) * 1000;
      st.lastError = 'DataDome 403';
    }
  }

  reportFailure(proxyUrl, errMsg = '', cooldownSec = 60) {
    if (!proxyUrl) return;
    const st = this._state.get(proxyUrl);
    if (st) {
      st.failCount++;
      st.blockedUntil = Date.now() + Math.max(10, cooldownSec) * 1000;
      st.lastError = String(errMsg || 'Network error').slice(0, 120);
    }
  }

  getSummary() {
    const now = Date.now();
    let healthy = 0;
    let cooling = 0;
    for (const url of this._proxies) {
      const st = this._state.get(url);
      if (st && st.blockedUntil > now) cooling++;
      else healthy++;
    }
    return { total: this._proxies.length, healthy, cooling };
  }
}
