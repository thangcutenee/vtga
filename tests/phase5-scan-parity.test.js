import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { DATA_DIR, PROJECT_ROOT } from '../src/config.js';
import { defaultOcrPool } from '../src/ocr/win-ocr.js';
import { openImage } from '../src/pil/index.js';
import { SkinMatcher } from '../src/processor/matcher.js';
import { scanScreenshotOne } from '../src/processor/scan.js';

const FIXTURES_DIR = path.join(PROJECT_ROOT, 'tests', 'fixtures', 'screens');

function normalizeForDiff(res) {
  const out = { type: res.type };
  if (res.profile) {
    out.profile = {
      heroes_count: res.profile.heroes_count ?? null,
      skins_count: res.profile.skins_count ?? null,
    };
  }
  if (Array.isArray(res.skins)) {
    out.skins = res.skins.map((s) => ({
      matched: Boolean(s.matched),
      library_id: s.library_id || null,
      name: s.matched ? s.name : '(unmatched)',
      tier: s.tier || '',
      evo_level: s.evo_level || 0,
      ignored: Boolean(s.ignored),
    }));
  }
  if (res.bag_items) out.bag_items = res.bag_items;
  if (res.vip) out.vip = res.vip;
  if (res.rank_stars) out.rank_stars = res.rank_stars;
  if (res.effect_scan) {
    out.effect_scan = {
      matched: Boolean(res.effect_scan.matched),
      unlocked: Boolean(res.effect_scan.unlocked),
      kind: res.effect_scan.kind,
      effect_id: res.effect_scan.effect_id || '',
    };
  }
  if (res.wave_accessory) {
    out.wave_accessory = {
      key: res.wave_accessory.key,
      unlocked: Boolean(res.wave_accessory.unlocked),
    };
  }
  if (Array.isArray(res.ua_thich)) {
    out.ua_thich = res.ua_thich.map((u) => ({ win_rate: u.win_rate ?? null }));
  }
  if (Array.isArray(res.top_tinh)) {
    out.top_tinh = res.top_tinh.map((t) => ({ badge_type: t.badge_type }));
  }
  return out;
}

describe('Phase 5: Real-screenshot scan parity (Python vs Node)', () => {
  after(() => {
    defaultOcrPool.close();
  });

  it('matches Python scan_screenshot_one across all fixture screens', async () => {
    const files = fs
      .readdirSync(FIXTURES_DIR)
      .filter((f) => /\.(jpg|jpeg|png)$/i.test(f))
      .sort();
    assert.ok(files.length >= 8, `Expected >=8 fixture screens, found ${files.length}`);

    // Run Python reference (or v1 baseline if e:\aov-poster-studio is unmounted) on all fixtures
    let pyResults;
    if (fs.existsSync('e:\\aov-poster-studio\\image_processor.py')) {
      const pyScript = `
import json, sys
from pathlib import Path
from PIL import Image
sys.path.insert(0, r'e:\\aov-poster-studio')
import image_processor as ip
matcher = ip.SkinMatcher()
fdir = Path(r'${FIXTURES_DIR}')
out = {}
for fp in sorted(fdir.iterdir()):
    if fp.suffix.lower() not in ('.jpg', '.jpeg', '.png'):
        continue
    with Image.open(fp) as im:
        im.load()
        out[fp.name] = ip.scan_screenshot_one(im, matcher, mode='auto', read_curr=False)
ip._OCR_WORKER.close()
print(json.dumps(out, ensure_ascii=False))
`;
      const pyRaw = execFileSync('python', ['-X', 'utf8', '-c', pyScript], {
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
      });
      pyResults = JSON.parse(pyRaw);
    } else {
      const v1Root = path.resolve(PROJECT_ROOT, '..');
      const v1ConfigHref = path.join(v1Root, 'src', 'config.js').replaceAll('\\', '/').toLowerCase();
      const v2ConfigUrl = new URL('../src/config.js', import.meta.url).href;
      const v1Script = `
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const v1Root = ${JSON.stringify(v1Root)};
const webV2Base = pathToFileURL(path.join(${JSON.stringify(PROJECT_ROOT)}, 'package.json')).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('file:') && !specifier.startsWith('node:')) {
      return nextResolve(specifier, { ...context, parentURL: webV2Base });
    }
    const res = nextResolve(specifier, context);
    if (res.url.toLowerCase().endsWith(${JSON.stringify(v1ConfigHref)})) {
      return { ...res, url: ${JSON.stringify(v2ConfigUrl)} };
    }
    return res;
  },
});
const fixturesDir = ${JSON.stringify(FIXTURES_DIR)};
const { openImage } = await import(pathToFileURL(path.join(v1Root, 'src/pil/index.js')).href);
const { SkinMatcher } = await import(pathToFileURL(path.join(v1Root, 'src/processor/matcher.js')).href);
const { scanScreenshotOne } = await import(pathToFileURL(path.join(v1Root, 'src/processor/scan.js')).href);
const { defaultOcrPool } = await import(pathToFileURL(path.join(v1Root, 'src/ocr/win-ocr.js')).href);
const matcher = new SkinMatcher();
const out = {};
for (const fn of fs.readdirSync(fixturesDir).filter((f) => /\\.(jpg|jpeg|png)$/i.test(f)).sort()) {
  const im = await openImage(path.join(fixturesDir, fn));
  out[fn] = await scanScreenshotOne(im, matcher, 'auto', false, defaultOcrPool);
}
defaultOcrPool.close();
process.stdout.write(JSON.stringify(out));
`;
      const v1Raw = execFileSync(process.execPath, ['--input-type=module', '-e', v1Script], {
        cwd: PROJECT_ROOT,
        env: { ...process.env, DATA_DIR },
        encoding: 'utf8',
        maxBuffer: 20 * 1024 * 1024,
      });
      pyResults = JSON.parse(v1Raw);
    }

    const matcher = new SkinMatcher();
    const mismatches = [];

    for (const fname of files) {
      const fp = path.join(FIXTURES_DIR, fname);
      const im = await openImage(fp);
      const nodeRes = await scanScreenshotOne(im, matcher, 'auto', false, defaultOcrPool);
      const pyNorm = normalizeForDiff(pyResults[fname]);
      const nodeNorm = normalizeForDiff(nodeRes);
      const same = JSON.stringify(pyNorm) === JSON.stringify(nodeNorm);
      console.log(`[Parity ${same ? 'OK' : 'DIFF'}] ${fname}: type=${nodeNorm.type}`);
      if (!same) {
        console.log('  PY  :', JSON.stringify(pyNorm));
        console.log('  NODE:', JSON.stringify(nodeNorm));
        mismatches.push({ fname, pyNorm, nodeNorm });
      }
    }

    assert.equal(
      mismatches.length,
      0,
      `Found ${mismatches.length} parity mismatches:\n${JSON.stringify(mismatches, null, 2)}`
    );
  });
});
