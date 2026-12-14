<script setup>
import { computed } from 'vue';

const props = defineProps({
  visible: { type: Boolean, default: true },
  line1: { type: String, default: 'VTGA.CLICK' },
  line2: { type: String, default: 'CHƯA THANH TOÁN' },
  compact: { type: Boolean, default: false },
});

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const patternStyle = computed(() => {
  const l1 = escapeXml((props.line1 || '').trim() || 'VTGA.CLICK');
  const l2 = escapeXml((props.line2 || '').trim());

  const tileW = props.compact ? 170 : 230;
  const tileH = props.compact ? 115 : 155;
  const fontSize1 = props.compact ? 12 : 16;
  const fontSize2 = props.compact ? 10.5 : 14.5;
  const angle = -32;

  const makeBlock = (cx, cy) => {
    if (!l2) {
      return `
        <g transform="translate(${cx} ${cy}) rotate(${angle})">
          <text x="0" y="0" text-anchor="middle" dominant-baseline="central"
                font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="${fontSize1}"
                letter-spacing="0.6" fill="rgba(255,255,255,0.88)"
                stroke="rgba(0,0,0,0.52)" stroke-width="2.6" paint-order="stroke fill">${l1}</text>
        </g>`;
    }
    return `
      <g transform="translate(${cx} ${cy}) rotate(${angle})">
        <text x="0" y="${-fontSize1 * 0.56}" text-anchor="middle" dominant-baseline="central"
              font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="${fontSize1}"
              letter-spacing="0.6" fill="rgba(255,255,255,0.9)"
              stroke="rgba(0,0,0,0.56)" stroke-width="2.6" paint-order="stroke fill">${l1}</text>
        <text x="0" y="${fontSize2 * 0.62}" text-anchor="middle" dominant-baseline="central"
              font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="${fontSize2}"
              letter-spacing="0.4" fill="rgba(255,255,255,0.88)"
              stroke="rgba(0,0,0,0.56)" stroke-width="2.4" paint-order="stroke fill">${l2}</text>
      </g>`;
  };

  // Staggered brick layout (2 diagonal blocks per tile) so there are zero bare gaps
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="${tileH}" viewBox="0 0 ${tileW} ${tileH}">
    ${makeBlock(tileW * 0.25, tileH * 0.26)}
    ${makeBlock(tileW * 0.75, tileH * 0.76)}
  </svg>`;

  return {
    backgroundImage: `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`,
    backgroundRepeat: 'repeat',
    backgroundSize: `${tileW}px ${tileH}px`,
  };
});
</script>

<template>
  <div
    v-if="visible"
    class="pointer-events-none select-none absolute inset-0 z-20 overflow-hidden"
    :style="patternStyle"
    aria-hidden="true"
  ></div>
</template>
