import os from 'node:os';

function readCpuTotals() {
  const cpus = os.cpus() || [];
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times || {};
    const cpuTotal = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    idle += t.idle || 0;
    total += cpuTotal;
  }
  return { idle, total, cores: cpus.length || 1, model: cpus[0]?.model || 'CPU' };
}

/**
 * Lightweight real-time system load monitor (CPU %, sustained high-CPU duration,
 * RAM usage, and rolling moving average of poster render duration).
 */
export class SystemLoadMonitor {
  constructor({ sampleIntervalMs = 1000, windowSize = 5, autoStart = true } = {}) {
    this.sampleIntervalMs = Math.max(250, Number(sampleIntervalMs || 1000));
    this.windowSize = Math.max(1, Number(windowSize || 5));
    this._prevCpu = readCpuTotals();
    this._cpuSamples = [];
    this._renderDurations = [];
    this._sustainedHighSec = 0;
    this._cpuThrottledLatched = false;
    this._lastCpuThreshold = 85;
    this._timer = null;
    this._override = null;

    if (autoStart) {
      this.start();
    }
  }

  start() {
    if (this._timer) return;
    this._prevCpu = readCpuTotals();
    this._timer = setInterval(() => {
      this._tick();
    }, this.sampleIntervalMs);
    this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _tick() {
    const cur = readCpuTotals();
    const idleDelta = Math.max(0, cur.idle - this._prevCpu.idle);
    const totalDelta = Math.max(0, cur.total - this._prevCpu.total);
    this._prevCpu = cur;

    if (totalDelta > 0) {
      const pct = Math.max(0, Math.min(100, Math.round((1 - idleDelta / totalDelta) * 1000) / 10));
      this._cpuSamples.push(pct);
      while (this._cpuSamples.length > this.windowSize) {
        this._cpuSamples.shift();
      }
    }

    const avgPct = this.getCpuAvgPct();
    const highThreshold = this._lastCpuThreshold;
    const releaseThreshold = Math.max(30, highThreshold - 15);
    const stepSec = this.sampleIntervalMs / 1000;

    if (avgPct >= highThreshold) {
      this._sustainedHighSec += stepSec;
    } else if (avgPct < releaseThreshold) {
      this._sustainedHighSec = 0;
      this._cpuThrottledLatched = false;
    } else {
      // Hysteresis band: decay gradually without snapping off immediately
      this._sustainedHighSec = Math.max(0, this._sustainedHighSec - stepSec * 0.5);
    }
  }

  /**
   * Test hook for deterministic load simulation without burning host CPU.
   */
  setTestOverride(override = null) {
    this._override = override ? { ...override } : null;
  }

  recordRenderDuration(durationMs) {
    const ms = Math.max(0, Math.round(Number(durationMs || 0)));
    this._renderDurations.push(ms);
    while (this._renderDurations.length > 5) {
      this._renderDurations.shift();
    }
  }

  getCpuAvgPct() {
    if (this._override && typeof this._override.cpuPct === 'number') {
      return this._override.cpuPct;
    }
    if (!this._cpuSamples.length) return 0;
    const sum = this._cpuSamples.reduce((a, b) => a + b, 0);
    return Math.round((sum / this._cpuSamples.length) * 10) / 10;
  }

  getSustainedHighSec() {
    if (this._override && typeof this._override.sustainedHighSec === 'number') {
      return this._override.sustainedHighSec;
    }
    return Math.round(this._sustainedHighSec * 10) / 10;
  }

  getAvgRenderMs() {
    if (this._override && typeof this._override.avgRenderMs === 'number') {
      return this._override.avgRenderMs;
    }
    if (!this._renderDurations.length) return 0;
    const sum = this._renderDurations.reduce((a, b) => a + b, 0);
    return Math.round(sum / this._renderDurations.length);
  }

  isCpuHighNow(settings = {}) {
    const highPct = Number(settings.cpu_high_pct || 85);
    return this.getCpuAvgPct() >= highPct;
  }

  evaluateThrottle(settings = {}) {
    const highPct = Number(settings.cpu_high_pct || 85);
    const sustainSec = Number(settings.cpu_sustain_sec || 5);
    const slowMs = Number(settings.slow_render_sec || 6) * 1000;
    this._lastCpuThreshold = highPct;

    const cpuPct = this.getCpuAvgPct();
    const sustainedHighSec = this.getSustainedHighSec();
    const avgRenderMs = this.getAvgRenderMs();
    const reasons = [];

    if (sustainedHighSec >= sustainSec) {
      this._cpuThrottledLatched = true;
    } else if (cpuPct < Math.max(30, highPct - 15)) {
      this._cpuThrottledLatched = false;
    }

    if (this._cpuThrottledLatched || sustainedHighSec >= sustainSec) {
      reasons.push(`CPU cao (${cpuPct}% ≥ ${highPct}% trong ${sustainedHighSec}s)`);
    }

    const hasEnoughRenderSamples =
      (this._override && typeof this._override.avgRenderMs === 'number') || this._renderDurations.length >= 2;
    if (hasEnoughRenderSamples && avgRenderMs > slowMs) {
      reasons.push(`Thời gian ghép chậm (${(avgRenderMs / 1000).toFixed(1)}s > ${settings.slow_render_sec || 6}s)`);
    }

    return {
      throttled: reasons.length > 0,
      reasons,
      cpu_pct: cpuPct,
      sustained_high_sec: sustainedHighSec,
      avg_render_ms: avgRenderMs,
    };
  }

  getSnapshot(settings = {}) {
    const evalRes = this.evaluateThrottle(settings);
    const totalMem = os.totalmem() || 1;
    const freeMem = os.freemem() || 0;
    const usedMem = Math.max(0, totalMem - freeMem);
    const rss = process.memoryUsage?.().rss || 0;
    const cpuMeta = readCpuTotals();

    return {
      cpu_pct: evalRes.cpu_pct,
      cpu_cores: cpuMeta.cores,
      cpu_model: String(cpuMeta.model || '').trim(),
      sustained_high_sec: evalRes.sustained_high_sec,
      avg_render_ms: evalRes.avg_render_ms,
      render_sample_count: this._renderDurations.length,
      ram_used_mb: Math.round(usedMem / (1024 * 1024)),
      ram_total_mb: Math.round(totalMem / (1024 * 1024)),
      ram_pct: Math.round((usedMem / totalMem) * 1000) / 10,
      process_rss_mb: Math.round(rss / (1024 * 1024)),
      throttled: evalRes.throttled,
      throttle_reasons: evalRes.reasons,
    };
  }
}
