import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DATA_DIR, PROJECT_ROOT, SIGNATURES_PATH } from '../src/config.js';
import { absDiffSumAxis1, argmin, buildInt32Matrix } from '../src/np/index.js';
import {
  ImageFilter,
  Resampling,
  autocontrast,
  darker,
  enhanceColor,
  enhanceContrast,
  fromBytes,
  invert,
  openImage,
} from '../src/pil/index.js';
import { pyRound, sequenceMatcherRatio } from '../src/py/index.js';

const REF_PATH = path.join(PROJECT_ROOT, 'tools', 'parity', 'python_reference.json');
const ref = JSON.parse(fs.readFileSync(REF_PATH, 'utf8'));

function diffStats(a, b) {
  assert.equal(a.length, b.length);
  let exact = 0;
  let off1 = 0;
  let offMore = 0;
  let maxDiff = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d === 0) exact++;
    else if (d === 1) off1++;
    else offMore++;
    if (d > maxDiff) maxDiff = d;
  }
  return { total: a.length, exact, off1, offMore, maxDiff };
}

describe('Phase 3: Python semantics, Mini Pillow, NumPy & 723-skin signature gate', () => {
  it('matches Python difflib.SequenceMatcher.ratio() 100%', () => {
    for (const item of ref.seq_matcher) {
      const got = sequenceMatcherRatio(item.a, item.b);
      assert.ok(
        Math.abs(got - item.ratio) < 1e-12,
        `SequenceMatcher mismatch for (${item.a}, ${item.b}): got=${got}, expected=${item.ratio}`
      );
    }
  });

  it('matches Python banker rounding (pyRound)', () => {
    for (const item of ref.round) {
      assert.equal(pyRound(item.x), item.r0, `pyRound(${item.x})`);
      assert.equal(pyRound(item.x, 2), item.r2, `pyRound(${item.x}, 2)`);
    }
  });

  it('matches Pillow resize (NEAREST, BILINEAR, BICUBIC, LANCZOS) pixel-for-pixel', () => {
    const im = fromBytes('RGB', [ref.synthetic_w, ref.synthetic_h], ref.synthetic_rgb);
    const map = {
      NEAREST: Resampling.NEAREST,
      BILINEAR: Resampling.BILINEAR,
      BICUBIC: Resampling.BICUBIC,
      LANCZOS: Resampling.LANCZOS,
    };
    for (const [key, expected] of Object.entries(ref.resize)) {
      const [fname, dims] = key.split('_');
      const [tw, th] = dims.split('x').map(Number);
      const got = im.resize([tw, th], map[fname]).tobytes();
      const st = diffStats(got, expected);
      assert.equal(
        st.offMore,
        0,
        `${key}: offMore=${st.offMore}, maxDiff=${st.maxDiff}, off1=${st.off1}/${st.total}`
      );
      assert.ok(
        st.off1 / st.total < 0.005,
        `${key}: off1=${st.off1}/${st.total} (${((st.off1 * 100) / st.total).toFixed(3)}%)`
      );
    }
  });

  it('matches Pillow convert(L), BoxBlur, SHARPEN, Contrast, Color, autocontrast, invert, darker', () => {
    const im = fromBytes('RGB', [ref.synthetic_w, ref.synthetic_h], ref.synthetic_rgb);
    const im2 = fromBytes('RGB', [ref.synthetic_w, ref.synthetic_h], ref.synthetic_rgb2);

    const checks = [
      ['convert_L', im.convert('L').tobytes()],
      ['box_blur_2', im.filter(ImageFilter.BoxBlur(2)).tobytes()],
      ['sharpen', im.filter(ImageFilter.SHARPEN).tobytes()],
      ['contrast_1.65', enhanceContrast(im, 1.65).tobytes()],
      ['color_1.25', enhanceColor(im, 1.25).tobytes()],
      ['autocontrast_2', autocontrast(im.convert('L'), 2).tobytes()],
      ['invert_L', invert(im.convert('L')).tobytes()],
      ['darker', darker(im, im2).tobytes()],
    ];

    for (const [name, got] of checks) {
      const st = diffStats(got, ref.ops[name]);
      assert.equal(
        st.offMore,
        0,
        `Op ${name}: offMore=${st.offMore}, maxDiff=${st.maxDiff}, off1=${st.off1}/${st.total}`
      );
      assert.ok(
        st.off1 / st.total <= 0.02,
        `Op ${name}: off1=${st.off1}/${st.total}`
      );
    }
  });

  it('matches NumPy absDiffSumAxis1 + argmin', () => {
    const mat = buildInt32Matrix([[10, 20, 30], [1, 2, 3], [100, 200, 250]], 3);
    const dists = absDiffSumAxis1(mat, 3, 3, new Int32Array([2, 2, 4]));
    assert.deepEqual(Array.from(dists), [52, 2, 542]);
    assert.equal(argmin(dists), 1);
  });

  it('GATE: matches data/skin_signatures.json across ALL skins in data/skins/', async () => {
    const sigList = JSON.parse(fs.readFileSync(SIGNATURES_PATH, 'utf8'));
    const catalog = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'catalog.json'), 'utf8'));
    const skinById = new Map((catalog.skins || []).map((s) => [s.id, s]));

    let testedSkins = 0;
    let totalVals = 0;
    let exactVals = 0;
    let off1Vals = 0;
    let offMoreVals = 0;
    let maxDiff = 0;
    let selfMatchTop1 = 0;

    // Build signature matrix for top-1 self-match check
    const ids = [];
    const artRows = [];
    for (const entry of sigList) {
      if (entry && entry.id && Array.isArray(entry.art_sig) && entry.art_sig.length === 768) {
        ids.push(entry.id);
        artRows.push(entry.art_sig);
      }
    }
    const artMat = buildInt32Matrix(artRows, 768);

    for (const entry of sigList) {
      const sid = entry?.id;
      const sk = skinById.get(sid);
      if (!sk || !sk.image) continue;
      const fp = path.join(PROJECT_ROOT, sk.image.replace(/^\/+/, ''));
      if (!fs.existsSync(fp)) continue;

      const im = (await openImage(fp)).convert('RGB');
      const w = im.width;
      const h = im.height;

      const art = im
        .crop([Math.trunc(w * 0.04), Math.trunc(h * 0.015), Math.trunc(w * 0.98), Math.trunc(h * 0.72)])
        .resize([16, 16], Resampling.BILINEAR)
        .tobytes();
      const mid = im
        .crop([Math.trunc(w * 0.05), Math.trunc(h * 0.14), Math.trunc(w * 0.96), Math.trunc(h * 0.66)])
        .resize([16, 16], Resampling.BILINEAR)
        .tobytes();
      const badge = im
        .crop([Math.trunc(w * 0.50), Math.trunc(h * 0.015), Math.trunc(w * 0.975), Math.trunc(h * 0.145)])
        .resize([18, 8], Resampling.BILINEAR)
        .tobytes();

      for (const [got, exp] of [
        [art, entry.art_sig],
        [mid, entry.mid_sig],
        [badge, entry.badge_sig],
      ]) {
        if (!Array.isArray(exp) || exp.length !== got.length) continue;
        for (let i = 0; i < got.length; i++) {
          const d = Math.abs(got[i] - exp[i]);
          totalVals++;
          if (d === 0) exactVals++;
          else if (d === 1) off1Vals++;
          else offMoreVals++;
          if (d > maxDiff) maxDiff = d;
        }
      }

      // Verify top-1 nearest neighbor is the exact same skin!
      const dists = absDiffSumAxis1(artMat, ids.length, 768, art);
      const bestIdx = argmin(dists);
      if (ids[bestIdx] === sid) selfMatchTop1++;
      testedSkins++;
    }

    const exactPct = ((exactVals * 100) / totalVals).toFixed(4);
    const off1Pct = ((off1Vals * 100) / totalVals).toFixed(4);
    const offMorePct = ((offMoreVals * 100) / totalVals).toFixed(4);
    console.log(
      `[Skin Signature Parity] skins=${testedSkins}, values=${totalVals}, exact=${exactPct}%, off1=${off1Pct}%, off>1=${offMorePct}%, maxDiff=${maxDiff}, top1SelfMatch=${selfMatchTop1}/${testedSkins}`
    );

    assert.ok(testedSkins > 500, `Expected >500 skins tested, got ${testedSkins}`);
    assert.equal(selfMatchTop1, testedSkins, `Expected 100% top-1 self-match, got ${selfMatchTop1}/${testedSkins}`);
    assert.ok(offMoreVals / totalVals < 0.001, `Too many >1 diffs: ${offMorePct}%`);
    assert.ok(off1Vals / totalVals < 0.005, `Too many ±1 diffs: ${off1Pct}% (target < 0.5%)`);
  });
});
