<script setup lang="ts">
// A Desktop screenshot in a light and a dark version; CSS shows the one that matches the
// site's theme. Files live in assets/screenshots/ as <name>.webp and <name>@2x.webp
// (1440×900 window captures), plus the same with -dark.
import { withBase } from 'vitepress';

const props = withDefaults(
  defineProps<{
    name: string;
    alt: string;
    /** Load right away: only for a screenshot that's visible when the page opens. */
    eager?: boolean;
  }>(),
  { eager: false }
);

const file = (dark: boolean, x2 = false) =>
  withBase(`/screenshots/${props.name}${dark ? '-dark' : ''}${x2 ? '@2x' : ''}.webp`);
const srcset = (dark: boolean) => `${file(dark)} 1x, ${file(dark, true)} 2x`;
</script>

<template>
  <figure class="tl-doc-shot">
    <img
      v-for="dark in [false, true]"
      :key="String(dark)"
      class="tl-shot"
      :class="dark ? 'tl-shot-dark' : 'tl-shot-light'"
      :src="file(dark)"
      :srcset="srcset(dark)"
      width="1440"
      height="900"
      :loading="props.eager ? 'eager' : 'lazy'"
      :alt="alt"
    />
  </figure>
</template>
