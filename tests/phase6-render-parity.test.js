import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { CATALOG_PATH, DATA_DIR, PROJECT_ROOT } from '../src/config.js';
import { openImage } from '../src/pil/index.js';
import { renderPoster } from '../src/renderer/render.js';

describe('Phase 6: Poster Renderer Parity (Python vs Node)', () => {
  it('renders identical layout dimensions and low pixel MAE compared to Python poster_renderer', async () => {
    const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    const skins = (catalog.skins || []).slice(0, 22);
    const effects = (catalog.effects || []).slice(0, 2);
    assert.ok(skins.length >= 16);

    const payload = {
      skins,
      effects,
      items: [
        { image: '/data/items/da_quy.png', qty: '3' },
        { image: '/data/items/the_doi_ten.png', qty: '12' },
      ],
      profile: {
        heroes_count: '118',
        skins_count: '420',
        gold_text: '184k',
        qh_text: '2500',
      },
      evo_badges_by_id: Object.fromEntries((catalog.evo_badges || []).map((b) => [b.id, b.image])),
      top_badges_by_id: Object.fromEntries((catalog.top_badges || []).map((b) => [b.id, b.image])),
      show_profile: true,
      base_n: 8,
      card_width: 180,
      lightroom_enabled: true,
      print_memo: true,
      memo_text: 'ACC VIP #01',
      format: 'png',
    };

    // Render with Node
    const nodeRes = await renderPoster(payload);
    const nodeImgPath = path.join(PROJECT_ROOT, nodeRes.export_url.replace(/^\/+/, ''));
    assert.ok(fs.existsSync(nodeImgPath));

    // Render with Python (or v1 baseline with DATA_DIR redirected into web-v2/data if e:\aov-poster-studio is unmounted)
    let pyRes;
    let pyImgPath;
    if (fs.existsSync('e:\\aov-poster-studio\\poster_renderer.py')) {
      const pyScript = `
import json, sys
sys.path.insert(0, r'e:\\aov-poster-studio')
import poster_renderer as pr
payload = json.loads(sys.stdin.read())
res = pr.render_poster(payload)
print(json.dumps(res))
`;
      const pyRaw = execFileSync('python', ['-X', 'utf8', '-c', pyScript], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
      pyRes = JSON.parse(pyRaw);
      pyImgPath = path.join('e:\\aov-poster-studio', pyRes.export_url.replace(/^\/+/, ''));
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
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const { renderPoster } = await import(pathToFileURL(path.join(v1Root, 'src/renderer/render.js')).href);
const res = await renderPoster(payload);
process.stdout.write(JSON.stringify(res));
`;
      const v1Raw = execFileSync(process.execPath, ['--input-type=module', '-e', v1Script], {
        cwd: PROJECT_ROOT,
        env: { ...process.env, DATA_DIR },
        input: JSON.stringify(payload),
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
      pyRes = JSON.parse(v1Raw);
      pyImgPath = path.join(PROJECT_ROOT, pyRes.export_url.replace(/^\/+/, ''));
    }

    try {
      assert.equal(nodeRes.width, pyRes.width, 'width mismatch');
      assert.equal(nodeRes.height, pyRes.height, 'height mismatch');
      assert.equal(nodeRes.formula, pyRes.formula, 'formula mismatch');
      assert.equal(nodeRes.base_n, pyRes.base_n);
      assert.equal(nodeRes.row1_cap, pyRes.row1_cap);
      assert.equal(nodeRes.full_cols, pyRes.full_cols);

      const nodeIm = (await openImage(nodeImgPath)).convert('RGB');
      const pyIm = (await openImage(pyImgPath)).convert('RGB');
      assert.equal(nodeIm.data.length, pyIm.data.length);

      let absSum = 0;
      for (let i = 0; i < nodeIm.data.length; i++) {
        absSum += Math.abs(nodeIm.data[i] - pyIm.data[i]);
      }
      const mae = absSum / nodeIm.data.length;
      console.log(
        `[Poster Render Parity] size=${nodeRes.width}x${nodeRes.height}, formula=${nodeRes.formula}, pixel MAE=${mae.toFixed(3)} / 255`
      );
      assert.ok(mae < 2.5, `Expected low visual pixel MAE (<2.5/255), got ${mae.toFixed(3)}`);
    } finally {
      fs.rmSync(nodeImgPath, { force: true });
      fs.rmSync(pyImgPath, { force: true });
    }
  });
});
