<script setup lang="ts">
// Tree lines beside a nested step (loop and branch bodies, a sub-workflow's steps): a line
// down from under the parent's name, a short tick into each child, ending at the last
// child (└). Drawn inside a `relative` box; `part` picks what this box carries when a row
// is split in two (the Steps list: the header line, and the whole row with its details).
import type { TreeGuide } from '@/utils/runSteps';

const props = withDefaults(
  defineProps<{
    guide: TreeGuide;
    depth: number;
    /** x of the level-0 line, and how far each level moves right (px). */
    start: number;
    indent: number;
    /** Length of the tick into the step (px). */
    tick: number;
    /** How far below the box's middle the line for its children starts (px). */
    stubGap?: number;
    /** 'row': everything (one-line rows); 'outer': the lines through the whole row;
     *  'header': the tick, a last child's half line and the start of its children's line. */
    part?: 'row' | 'outer' | 'header';
  }>(),
  { stubGap: 9, part: 'row' }
);

const x = (level: number) => `${props.start + level * props.indent}px`;
const outer = () => props.part !== 'header';
const header = () => props.part !== 'outer';
</script>

<template>
  <template v-if="outer()">
    <i v-for="level in guide.through" :key="`t${level}`" class="tree-line inset-y-0 w-px" :style="{ left: x(level) }" />
    <i v-if="guide.elbow === 'mid'" class="tree-line inset-y-0 w-px" :style="{ left: x(depth - 1) }" />
  </template>
  <template v-if="header()">
    <i v-if="guide.elbow === 'last'" class="tree-line top-0 h-1/2 w-px" :style="{ left: x(depth - 1) }" />
    <i
      v-if="guide.elbow"
      class="tree-line top-1/2 h-px"
      :style="{ left: x(depth - 1), width: `${tick}px` }"
    />
    <i
      v-if="guide.stub"
      class="tree-line bottom-0 w-px"
      :style="{ left: x(depth), top: `calc(50% + ${stubGap}px)` }"
    />
  </template>
</template>

<style scoped>
.tree-line {
  position: absolute;
  pointer-events: none;
  background: color-mix(in oklab, var(--color-muted-foreground) 35%, transparent);
}
</style>
