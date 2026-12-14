import { onBeforeUnmount, reactive, ref } from 'vue';

/**
 * High-performance 60fps marquee drag-selection composable for Skin Grids (Editor & Library).
 * Uses requestAnimationFrame throttling + viewport auto-scroll.
 */
export function useMarqueeSelect({
  containerRef,
  cardSelector = '[data-selectable-id]',
  idAttr = 'data-selectable-id',
  allowStartOnCard = false,
  onSelectionCommit,
}) {
  const isDragging = ref(false);
  const justDragged = ref(false);
  const hitIds = ref(new Set());
  const box = reactive({ left: 0, top: 0, width: 0, height: 0 });

  let startX = 0;
  let startY = 0;
  let curX = 0;
  let curY = 0;
  let additiveMode = false;
  let activePointer = false;
  let rafId = 0;
  let scrollTimer = 0;

  function rectsIntersect(a, b) {
    return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
  }

  function computeHits() {
    rafId = 0;
    if (!isDragging.value || !containerRef.value) return;

    const left = Math.min(startX, curX);
    const top = Math.min(startY, curY);
    const width = Math.abs(curX - startX);
    const height = Math.abs(curY - startY);

    box.left = left;
    box.top = top;
    box.width = width;
    box.height = height;

    const selRect = { left, top, right: left + width, bottom: top + height };
    const nextHits = new Set();
    const nodes = containerRef.value.querySelectorAll(cardSelector);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const id = el.getAttribute(idAttr);
      if (!id) continue;
      const r = el.getBoundingClientRect();
      if (rectsIntersect(selRect, r)) {
        nextHits.add(id);
      }
    }
    hitIds.value = nextHits;
  }

  function scheduleUpdate() {
    if (!rafId) {
      rafId = requestAnimationFrame(computeHits);
    }
  }

  function handleMouseMove(e) {
    if (!activePointer) return;
    curX = e.clientX;
    curY = e.clientY;
    const dist = Math.hypot(curX - startX, curY - startY);
    if (!isDragging.value && dist >= 7) {
      isDragging.value = true;
    }
    if (isDragging.value) {
      scheduleUpdate();
    }
  }

  function handleMouseUp() {
    if (!activePointer) return;
    activePointer = false;
    clearInterval(scrollTimer);
    scrollTimer = 0;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', handleMouseUp);

    if (isDragging.value) {
      computeHits();
      const committed = Array.from(hitIds.value);
      isDragging.value = false;
      hitIds.value = new Set();
      justDragged.value = true;
      setTimeout(() => {
        justDragged.value = false;
      }, 120);
      if (onSelectionCommit) {
        onSelectionCommit(committed, additiveMode);
      }
    }
  }

  function onContainerMouseDown(e) {
    if (e.button !== 0) return;
    const target = e.target;
    if (target.closest('input, select, textarea, button, a, label')) return;
    const onCard = target.closest(cardSelector);
    if (!allowStartOnCard && onCard && !e.shiftKey && !e.ctrlKey && !e.metaKey) return;

    e.preventDefault();
    activePointer = true;
    additiveMode = Boolean(e.shiftKey || e.ctrlKey || e.metaKey);
    startX = e.clientX;
    startY = e.clientY;
    curX = e.clientX;
    curY = e.clientY;
    box.left = startX;
    box.top = startY;
    box.width = 0;
    box.height = 0;

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    window.addEventListener('mouseup', handleMouseUp);

    scrollTimer = window.setInterval(() => {
      if (!isDragging.value) return;
      const edge = 64;
      if (curY < edge) {
        window.scrollBy(0, -14);
        scheduleUpdate();
      } else if (curY > window.innerHeight - edge) {
        window.scrollBy(0, 14);
        scheduleUpdate();
      }
      if (containerRef.value && containerRef.value.scrollHeight > containerRef.value.clientHeight) {
        const rect = containerRef.value.getBoundingClientRect();
        if (curY < rect.top + 48 && containerRef.value.scrollTop > 0) {
          const actualDelta = Math.min(14, containerRef.value.scrollTop);
          containerRef.value.scrollTop -= actualDelta;
          startY += actualDelta;
          scheduleUpdate();
        } else if (
          curY > rect.bottom - 48 &&
          containerRef.value.scrollTop + containerRef.value.clientHeight < containerRef.value.scrollHeight
        ) {
          const remaining =
            containerRef.value.scrollHeight -
            (containerRef.value.scrollTop + containerRef.value.clientHeight);
          const actualDelta = Math.min(14, remaining);
          containerRef.value.scrollTop += actualDelta;
          startY -= actualDelta;
          scheduleUpdate();
        }
      }
    }, 24);
  }

  onBeforeUnmount(() => {
    activePointer = false;
    clearInterval(scrollTimer);
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', handleMouseUp);
  });

  return {
    isDragging,
    justDragged,
    hitIds,
    box,
    onContainerMouseDown,
  };
}
