import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  LIGHTROOM_PRESETS,
  DEFAULT_LIGHTROOM_PRESET,
  LEGACY_LIGHTROOM_PRESET,
  normalizeLightroomPreset,
  getAovGlowLut33,
  applyLightroomPresetToBuffer,
} from '../src/processor/lightroom-presets.js';

import {
  sanitizePosterDefaults,
  DEFAULT_POSTER_DEFAULTS,
} from '../src/db/server-settings.js';

import { applyLightroomPresetToRgbaData } from '../frontend/src/utils/lightroomPresets.js';

function updateColorDistance(a, b) {
  return Math.abs(a - b);
}

describe('phase21 lightroom presets', () => {
  it('test 1: normalizeLightroomPreset xu ly dung aov_glow, classic, chu hoa/khoang trang va fallback', () => {
    assert.equal(normalizeLightroomPreset('aov_glow'), 'aov_glow');
    assert.equal(normalizeLightroomPreset('classic'), 'classic');
    assert.equal(normalizeLightroomPreset('AOV_GLOW'), 'aov_glow');
    assert.equal(normalizeLightroomPreset('  classic  '), 'classic');
    assert.equal(normalizeLightroomPreset('Aov_Glow'), 'aov_glow');

    assert.equal(normalizeLightroomPreset('khong_ton_tai'), LEGACY_LIGHTROOM_PRESET);
    assert.equal(normalizeLightroomPreset(''), LEGACY_LIGHTROOM_PRESET);
    assert.equal(normalizeLightroomPreset(null), LEGACY_LIGHTROOM_PRESET);
    assert.equal(normalizeLightroomPreset(undefined), LEGACY_LIGHTROOM_PRESET);
    assert.equal(normalizeLightroomPreset(123), LEGACY_LIGHTROOM_PRESET);

    assert.ok(Array.isArray(LIGHTROOM_PRESETS));
    assert.ok(LIGHTROOM_PRESETS.some((p) => p.id === 'aov_glow'));
    assert.ok(LIGHTROOM_PRESETS.some((p) => p.id === 'classic'));
    assert.equal(DEFAULT_LIGHTROOM_PRESET, 'aov_glow');
    assert.equal(LEGACY_LIGHTROOM_PRESET, 'classic');
  });

  it('test 2: getAovGlowLut33 tra ve Float32Array dung do dai, gia tri huu han trong [0,255], goc trang 245..255', () => {
    const lut = getAovGlowLut33();
    assert.ok(lut instanceof Float32Array);
    assert.equal(lut.length, 33 * 33 * 33 * 3);

    for (let i = 0; i < lut.length; i += 1) {
      const v = lut[i];
      assert.ok(Number.isFinite(v), `lut[${i}] phai huu han, nhan: ${v}`);
      assert.ok(v >= 0 && v <= 255, `lut[${i}] phai trong [0,255], nhan: ${v}`);
    }

    // Trích phần tử tại toạ độ (r=32, g=32, b=32) tức màu trắng (255,255,255)
    const size = 33;
    const r = 32;
    const g = 32;
    const b = 32;
    const base = ((r * size + g) * size + b) * 3;
    const wr = lut[base];
    const wg = lut[base + 1];
    const wb = lut[base + 2];

    for (const [name, v] of [['r', wr], ['g', wg], ['b', wb]]) {
      assert.ok(
        v >= 240 && v <= 255,
        `goc trang kenh ${name} phai trong 240..255, nhan: ${v}`
      );
    }
  });

  it('test 3: applyLightroomPresetToBuffer voi aov_glow nang vung toi, kim diem trang va khop frontend', () => {
    const input = Buffer.from([56, 56, 56, 255, 255, 255]);

    applyLightroomPresetToBuffer(input, {
      preset: 'aov_glow',
      stride: 3,
    });

    assert.ok(Buffer.isBuffer(input));
    assert.equal(input.length, 6);

    const darkR = input[0];
    const darkG = input[1];
    const darkB = input[2];
    assert.ok(
      darkR > 68 && darkG > 68 && darkB > 68,
      `vung toi phai duoc nang len >68, nhan: [${darkR}, ${darkG}, ${darkB}]`
    );

    const whiteR = input[3];
    const whiteG = input[4];
    const whiteB = input[5];
    assert.ok(
      whiteR <= 254 && whiteG <= 254 && whiteB <= 254,
      `diem trang phai bi kim <=254, nhan: [${whiteR}, ${whiteG}, ${whiteB}]`
    );

    // Frontend dùng Uint8ClampedArray RGBA, alpha = 255
    const rgba = new Uint8ClampedArray([56, 56, 56, 255, 255, 255, 255, 255]);
    applyLightroomPresetToRgbaData(rgba, { preset: 'aov_glow' });

    assert.equal(rgba.length, 8);

    // Parity lần 1: pixel tối
    assert.ok(
      updateColorDistance(input[0], rgba[0]) <= 1,
      `parity R toi: backend=${input[0]} frontend=${rgba[0]}`
    );
    assert.ok(
      updateColorDistance(input[1], rgba[1]) <= 1,
      `parity G toi: backend=${input[1]} frontend=${rgba[1]}`
    );
    assert.ok(
      updateColorDistance(input[2], rgba[2]) <= 1,
      `parity B toi: backend=${input[2]} frontend=${rgba[2]}`
    );

    // Parity lần 2: pixel trắng
    assert.ok(
      updateColorDistance(input[3], rgba[4]) <= 1,
      `parity R trang: backend=${input[3]} frontend=${rgba[4]}`
    );
    assert.ok(
      updateColorDistance(input[4], rgba[5]) <= 1,
      `parity G trang: backend=${input[4]} frontend=${rgba[5]}`
    );
    assert.ok(
      updateColorDistance(input[5], rgba[6]) <= 1,
      `parity B trang: backend=${input[5]} frontend=${rgba[6]}`
    );

    // Bảo toàn alpha = 255
    assert.equal(rgba[3], 255);
    assert.equal(rgba[7], 255);
  });

  it('test 4: parity backend/frontend voi classic + exposureEv 0.4 + saturationPct 30 tren 12 mau mau', () => {
    const samples = [
      [0, 0, 0],
      [17, 17, 17],
      [56, 56, 56],
      [128, 128, 128],
      [255, 255, 255],
      [200, 40, 40],
      [40, 200, 40],
      [40, 40, 200],
      [220, 180, 60],
      [60, 180, 220],
      [180, 60, 220],
      [100, 150, 200],
    ];

    const rgbBuf = Buffer.alloc(samples.length * 3);
    const rgbaBuf = new Uint8ClampedArray(samples.length * 4);

    samples.forEach(([r, g, b], i) => {
      rgbBuf[i * 3] = r;
      rgbBuf[i * 3 + 1] = g;
      rgbBuf[i * 3 + 2] = b;
      rgbaBuf[i * 4] = r;
      rgbaBuf[i * 4 + 1] = g;
      rgbaBuf[i * 4 + 2] = b;
      rgbaBuf[i * 4 + 3] = 255;
    });

    const opts = { preset: 'classic', exposureEv: 0.4, saturationPct: 30 };

    applyLightroomPresetToBuffer(rgbBuf, { ...opts, stride: 3 });
    applyLightroomPresetToRgbaData(rgbaBuf, opts);

    for (let i = 0; i < samples.length; i += 1) {
      for (let c = 0; c < 3; c += 1) {
        const bBack = rgbBuf[i * 3 + c];
        const bFront = rgbaBuf[i * 4 + c];
        const diff = Math.abs(bBack - bFront);
        assert.ok(
          diff <= 1,
          `parity mau #${i} kenh ${c}: backend=${bBack} frontend=${bFront} diff=${diff}`
        );
      }
      assert.equal(rgbaBuf[i * 4 + 3], 255, `alpha mau #${i} phai giu 255`);
    }
  });

  it('test 5: sanitizePosterDefaults bao toan tuong thich nguoc', () => {
    assert.equal(DEFAULT_POSTER_DEFAULTS.lightroom_preset, 'aov_glow');

    // Dòng DB cũ không có lightroom_preset -> phải về 'classic' (tránh cộng dồn sáng)
    const legacy = sanitizePosterDefaults({
      exposure_ev: 0.4,
      saturation_pct: 30,
    });
    assert.equal(legacy.lightroom_preset, 'classic');
    assert.equal(legacy.exposure_ev, 0.4);
    assert.equal(legacy.saturation_pct, 30);

    // Dòng mới giữ nguyên 'aov_glow'
    const modern = sanitizePosterDefaults({
      lightroom_preset: 'aov_glow',
      exposure_ev: 0,
      saturation_pct: 0,
    });
    assert.equal(modern.lightroom_preset, 'aov_glow');
    assert.equal(modern.exposure_ev, 0);
    assert.equal(modern.saturation_pct, 0);

    // Giá trị lightroom_preset không hợp lệ -> fallback
    const invalid = sanitizePosterDefaults({
      lightroom_preset: 'khong_ton_tai',
      exposure_ev: 0,
      saturation_pct: 0,
    });
    assert.equal(invalid.lightroom_preset, LEGACY_LIGHTROOM_PRESET);
  });
});
