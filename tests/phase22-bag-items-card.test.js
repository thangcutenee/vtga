import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderBagItemsTile, BG_COLOR } from '../src/renderer/components.js';
import { DEFAULT_TOP_ZONE_ORDER, normalizeTopZoneOrder, planTopPlacement } from '../src/renderer/render.js';
import { computeInlineTopCols } from '../frontend/src/utils/posterLayout.js';

const ITEM_IMAGES = [
  '/data/items/the_doi_ten.png',
  '/data/items/da_quy.png',
  '/data/items/gts_xanh.png',
  '/data/items/gts_hong.png',
];

function makeBagItems(count) {
  return ITEM_IMAGES.slice(0, count).map((image) => ({ image, qty: 50 }));
}

function isBackgroundPixel(rgb, offset) {
  return rgb[offset] === BG_COLOR[0] && rgb[offset + 1] === BG_COLOR[1] && rgb[offset + 2] === BG_COLOR[2];
}

function countNonBackgroundPixels(rgb) {
  let nonBg = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (!isBackgroundPixel(rgb, i)) nonBg++;
  }
  return nonBg;
}

describe('phase22 bag items tile', () => {
  it('defaults top zone order and normalizes partial orders', () => {
    assert.deepEqual(DEFAULT_TOP_ZONE_ORDER, ['vip_card', 'rank_tag', 'top_tinh', 'bag_items', 'effect', 'evo_wheel']);

    const normalized = normalizeTopZoneOrder(['bag_items', 'vip_card']);
    assert.deepEqual(normalized, ['bag_items', 'vip_card', 'rank_tag', 'top_tinh', 'effect', 'evo_wheel']);
  });

  it('renders bag items tile for 1..4 items with background color and visible pixels', async () => {
    for (let count = 1; count <= 4; count++) {
      const items = makeBagItems(count);
      const targetH = 318;
      const targetW = count <= 2 ? 225 : 337;

      const tile = await renderBagItemsTile(items, targetW, targetH);
      assert.ok(tile, `tile should exist for ${count} items`);
      assert.equal(tile.width, targetW);
      assert.equal(tile.height, targetH);
      assert.equal(tile.data.length, targetW * targetH * 3, 'data should be RGB buffer');

      assert.ok(isBackgroundPixel(tile.data, 0), `corner pixel should be BG_COLOR for ${count} items`);

      const nonBg = countNonBackgroundPixels(tile.data);
      assert.ok(nonBg > 500, `should have many non-background pixels for ${count} items`);
    }
  });

  it('planTopPlacement keeps inline order when row has room and separates overflow bars', () => {
    const fitsCombined = [
      { zone: 'vip_card', aspect: 0.82 },
      { zone: 'top_tinh', aspect: 0.72 },
      { zone: 'bag_items', aspect: 0.71 },
      { zone: 'effect', aspect: 1.68 },
    ];
    const [isInline, , inlineItems] = planTopPlacement(
      fitsCombined, [], 4500, 225, 318, 21, 19, true
    );
    assert.equal(isInline, true);
    assert.deepEqual(
      inlineItems.map(([it]) => it.zone),
      ['vip_card', 'top_tinh', 'bag_items', 'effect'],
    );

    const overflowing = [
      { zone: 'vip_card', aspect: 0.82 },
      { zone: 'bag_items', aspect: 0.71 },
      ...Array.from({ length: 6 }, () => ({ zone: 'top_tinh', aspect: 0.72 })),
      ...Array.from({ length: 5 }, () => ({ zone: 'effect', aspect: 1.68 })),
    ];
    const overflowingRes = planTopPlacement(
      overflowing, [], 2700, 225, 318, 21, 11, true
    );
    const [ovIsInline, , ovInlineItems, topBars] = overflowingRes;
    assert.equal(ovIsInline, true);
    assert.deepEqual(
      ovInlineItems.map(([it]) => it.zone),
      ['vip_card', 'bag_items'],
    );
    assert.ok(topBars.length >= 1, 'topBars should contain overflow zones');
  });

  it('computeInlineTopCols returns positive column count with active VIP and bag items', () => {
    const cols = computeInlineTopCols(16, {
      activeTop: [],
      activeVip: { level: 8 },
      activeBagItemsCount: 4,
      activeEffCount: 0,
      activeWheelsCount: 0,
      optShowProfile: true,
    });
    assert.ok(cols > 0, 'inline cols should be > 0');

    const overflowCols = computeInlineTopCols(8, {
      activeTop: Array.from({ length: 6 }, (_, i) => i),
      activeVip: { level: 8 },
      activeBagItemsCount: 4,
      activeEffCount: 5,
      activeWheelsCount: 0,
      optShowProfile: true,
    });
    assert.ok(overflowCols > 0, 'inline cols should remain > 0 when row 1 overflows');
  });
});
