import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openCachedLocalAsset } from '../src/renderer/asset-cache.js';
import { renderRankTagTile, BG_COLOR } from '../src/renderer/components.js';
import {
  DEFAULT_TOP_ZONE_ORDER,
  normalizeTopZoneOrder,
  collectTopItems,
  planTopPlacement,
} from '../src/renderer/render.js';
import { RANK_TAG_OPTIONS, resolveRankTagInfo } from '../frontend/src/utils/skinRules.js';
import { computeInlineTopCols } from '../frontend/src/utils/posterLayout.js';

function isBackgroundPixel(rgb, offset) {
  return (
    rgb[offset] === BG_COLOR[0] &&
    rgb[offset + 1] === BG_COLOR[1] &&
    rgb[offset + 2] === BG_COLOR[2]
  );
}

function countNonBackgroundPixels(rgb) {
  let nonBg = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (
      rgb[i] !== BG_COLOR[0] ||
      rgb[i + 1] !== BG_COLOR[1] ||
      rgb[i + 2] !== BG_COLOR[2]
    ) {
      nonBg++;
    }
  }
  return nonBg;
}

describe('phase23 rank tag', () => {
  it('exposes rank tag options with id/label/shortLabel/image and resolves info', () => {
    assert.ok(Array.isArray(RANK_TAG_OPTIONS), 'RANK_TAG_OPTIONS should be an array');
    assert.ok(RANK_TAG_OPTIONS.length > 0, 'RANK_TAG_OPTIONS should not be empty');

    for (const opt of RANK_TAG_OPTIONS) {
      assert.equal(typeof opt.id, 'string', 'option.id should be a string');
      assert.equal(typeof opt.label, 'string', 'option.label should be a string');
      assert.equal(typeof opt.shortLabel, 'string', 'option.shortLabel should be a string');
      assert.equal(typeof opt.image, 'string', 'option.image should be a string');
      assert.ok(opt.image.length > 0, 'option.image should not be empty');
    }

    for (const id of ['chien_tuong', 'chien_than', 'thach_dau']) {
      const info = resolveRankTagInfo(id);
      assert.ok(info, `resolveRankTagInfo('${id}') should return an object`);
      assert.equal(info.id, id);
      assert.equal(typeof info.image, 'string');
      assert.ok(info.image.length > 0, `image for '${id}' should not be empty`);
    }

    assert.equal(resolveRankTagInfo('khong_ton_tai'), null, 'unknown id should resolve to null');
  });

  it('loads rank tag assets from cache and blocks path traversal', async () => {
    for (const file of ['chien_tuong.png', 'chien_than.png', 'thach_dau.png']) {
      const im = await openCachedLocalAsset(`/rank_tags/${file}`);
      assert.ok(im, `openCachedLocalAsset('/rank_tags/${file}') should return an image`);
      assert.ok(im.width > 0, `${file} width should be > 0`);
      assert.ok(im.height > 0, `${file} height should be > 0`);
      assert.equal(im.data.length, im.width * im.height * (im.mode === 'RGBA' ? 4 : 3), `${file} data length mismatch`);
    }

    const blocked = await openCachedLocalAsset('/rank_tags/../index.html');
    assert.equal(blocked, null, 'path traversal should return null');
  });

  it('renders rank tag tile with expected dimensions, BG_COLOR and visible pixels', async () => {
    assert.deepEqual(BG_COLOR, [83, 83, 134]);

    const im = await openCachedLocalAsset('/rank_tags/chien_tuong.png');
    assert.ok(im, 'chien_tuong.png should load');

    const targetW = 225;
    const targetH = 318;
    const tile = await renderRankTagTile(im, targetW, targetH);

    assert.ok(tile, 'tile should exist');
    assert.equal(tile.width, targetW);
    assert.equal(tile.height, targetH);
    assert.equal(tile.data.length, targetW * targetH * 3, 'data should be RGB buffer');

    assert.ok(isBackgroundPixel(tile.data, 0), 'corner pixel should be BG_COLOR');

    const nonBg = countNonBackgroundPixels(tile.data);
    assert.ok(nonBg > 5000, `should have many non-background pixels (>5000), got ${nonBg}`);
  });

  it('collectTopItems orders rank_tag between vip_card and bag_items by topZoneOrder', async () => {
    const topTinhList = [];
    const effectsList = [];
    const evoWheelsList = [];
    const vipCard = { image: '/data/vip/vip_8.png', text: '25000/50000' };
    const bagItemsList = [{ image: '/data/items/da_quy.png', qty: 10 }];
    const rankTag = { id: 'chien_tuong', image: '/rank_tags/chien_tuong.png' };

    const defaultItems = await collectTopItems(
      topTinhList,
      effectsList,
      evoWheelsList,
      vipCard,
      bagItemsList,
      undefined,
      rankTag,
    );
    assert.deepEqual(
      defaultItems.map((x) => x.zone),
      ['vip_card', 'rank_tag', 'bag_items'],
    );

    const customOrder = ['bag_items', 'rank_tag', 'vip_card'];
    const customItems = await collectTopItems(
      topTinhList,
      effectsList,
      evoWheelsList,
      vipCard,
      bagItemsList,
      customOrder,
      rankTag,
    );
    assert.deepEqual(
      customItems.map((x) => x.zone),
      ['bag_items', 'rank_tag', 'vip_card'],
    );

    assert.deepEqual(
      normalizeTopZoneOrder(['rank_tag', 'vip_card']),
      ['rank_tag', 'vip_card', 'top_tinh', 'bag_items', 'effect', 'evo_wheel'],
    );
    assert.deepEqual(DEFAULT_TOP_ZONE_ORDER, [
      'vip_card',
      'rank_tag',
      'top_tinh',
      'bag_items',
      'effect',
      'evo_wheel',
    ]);
  });

  it('planTopPlacement keeps rank_tag inline when room, overflows to topBars when full', () => {
    const fitsCombined = [
      { zone: 'vip_card', aspect: 0.82 },
      { zone: 'rank_tag', aspect: 225 / 318 },
      { zone: 'bag_items', aspect: 0.71 },
    ];
    const [isInline, , inlineItems, topBars] = planTopPlacement(
      fitsCombined, [], 4500, 225, 318, 21, 19, true,
    );
    assert.equal(isInline, true);
    assert.deepEqual(
      inlineItems.map(([it]) => it.zone),
      ['vip_card', 'rank_tag', 'bag_items'],
    );
    assert.equal(topBars.length, 0, 'topBars should be empty when all fit inline');

    const overflowing = [
      { zone: 'vip_card', aspect: 0.82 },
      { zone: 'rank_tag', aspect: 225 / 318 },
      { zone: 'bag_items', aspect: 0.71 },
      ...Array.from({ length: 5 }, () => ({ zone: 'top_tinh', aspect: 0.72 })),
      ...Array.from({ length: 5 }, () => ({ zone: 'effect', aspect: 1.68 })),
    ];
    const [ovIsInline, , ovInlineItems, ovTopBars] = planTopPlacement(
      overflowing, [], 2700, 225, 318, 21, 11, true,
    );
    assert.equal(ovIsInline, true);
    assert.deepEqual(
      ovInlineItems.map(([it]) => it.zone),
      ['vip_card', 'bag_items'],
    );

    const barZones = ovTopBars.flatMap(([, rowPairs]) =>
      rowPairs.map(([it]) => it.zone),
    );
    assert.ok(barZones.includes('rank_tag'), 'topBars should contain rank_tag');
    assert.ok(barZones.includes('top_tinh'), 'topBars should contain top_tinh');
    assert.ok(barZones.includes('effect'), 'topBars should contain effect');
  });

  it('computeInlineTopCols accounts for rank tag and stays positive on overflow', () => {
    const rankTag = { id: 'chien_tuong', image: '/rank_tags/chien_tuong.png' };

    const colsWithRankTag = computeInlineTopCols(16, {
      activeVip: { level: 8 },
      activeRankTag: rankTag,
      activeBagItemsCount: 2,
      activeTop: [],
      activeEffCount: 0,
      activeWheelsCount: 0,
      optShowProfile: true,
    });
    const colsWithoutRankTag = computeInlineTopCols(16, {
      activeVip: { level: 8 },
      activeRankTag: null,
      activeBagItemsCount: 2,
      activeTop: [],
      activeEffCount: 0,
      activeWheelsCount: 0,
      optShowProfile: true,
    });
    assert.ok(colsWithRankTag > 0, 'inline cols should be > 0');
    assert.ok(
      colsWithRankTag >= colsWithoutRankTag,
      'cols with rank tag should be >= cols without rank tag',
    );

    const overflowCols = computeInlineTopCols(8, {
      activeVip: { level: 8 },
      activeRankTag: rankTag,
      activeBagItemsCount: 2,
      activeTop: Array.from({ length: 6 }, (_, i) => i),
      activeEffCount: 5,
      activeWheelsCount: 0,
      optShowProfile: true,
    });
    assert.ok(overflowCols > 0, 'inline cols should remain > 0 when row 1 overflows');
  });
});
