<script setup lang="ts">
import { computed, ref } from 'vue';
import { coreValidations } from '@tipeline/schemas';
import { GRID_MARGIN, fitLayouts } from './gridGeometry';
import { useFitRows } from './useFitRows';

// The same 12-column grid as AppGrid, laid out with plain CSS — no gridstack, so it is
// cheap to repeat (a list view draws one per item). Read-only: nothing moves.
interface Layout {
  x: number;
  y: number;
  w: number;
  h: number;
}
const props = defineProps<{
  items: Array<{ id: string; layout: Layout }>;
  /** Items drawn without the card (no background, no border). */
  frameless?: (item: { id: string; layout: Layout }) => boolean;
  /** Items whose height follows their content (`fitHeight`, see fitLayouts). */
  fits?: (item: { id: string; layout: Layout }) => boolean;
}>();

const root = ref<HTMLElement | null>(null);
const fitRows = useFitRows(root, () =>
  props.fits ? props.items.filter(props.fits).map((i) => i.id) : []
);
const placed = computed(() => fitLayouts(props.items, (i) => fitRows.value[i.id]));

const ROW = coreValidations.appObject.APP_GRID_ROW_HEIGHT;
const rows = computed(() => placed.value.reduce((max, i) => Math.max(max, i.layout.y + i.layout.h), 0));

const cell = (l: Layout) => ({
  left: `${(l.x / 12) * 100}%`,
  width: `${(l.w / 12) * 100}%`,
  top: `${l.y * ROW}px`,
  height: `${l.h * ROW}px`,
  padding: `${GRID_MARGIN}px`,
});
</script>

<template>
  <div ref="root" class="static-grid" :style="{ height: `${rows * ROW}px` }">
    <div v-for="item in placed" :key="item.id" class="static-grid-cell" :style="cell(item.layout)">
      <div
        class="static-grid-content"
        :data-app-item="item.id"
        :class="{ 'is-frameless': frameless?.(item) }"
      >
        <slot :item="item" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.static-grid {
  position: relative;
}
.static-grid-cell {
  position: absolute;
  box-sizing: border-box;
}
/* Same card as AppGrid's .grid-stack-item-content. */
.static-grid-content {
  --app-pad: 1.25rem;
  --app-pad-tight: 0.625rem;
  height: 100%;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.static-grid-content:has(> .app-widget-hidden),
.static-grid-content.is-frameless {
  background: transparent;
  border-color: transparent;
}
</style>
