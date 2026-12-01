import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import HomeHero from './HomeHero.vue';
import Shot from './Shot.vue';
import './style.css';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('HomeHero', HomeHero);
    app.component('Shot', Shot);
  },
} satisfies Theme;
