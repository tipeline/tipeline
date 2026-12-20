import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue';
import { coreValidations } from '@tipeline/schemas';
import { GRID_MARGIN } from './gridGeometry';

const ROW = coreValidations.appObject.APP_GRID_ROW_HEIGHT;

/**
 * Rows a cell needs to show its content whole: the height of the widget's
 * `[data-app-fit]` block (alert, text), plus the padding and borders between it and the
 * card, plus the gap the grid leaves around each card. Null: nothing to measure.
 */
export function rowsToFit(content: HTMLElement): number | null {
  const fit = content.querySelector<HTMLElement>('[data-app-fit]');
  if (!fit) return null;
  let height = fit.getBoundingClientRect().height;
  for (let el = fit.parentElement; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    height +=
      parseFloat(s.paddingTop) +
      parseFloat(s.paddingBottom) +
      parseFloat(s.borderTopWidth) +
      parseFloat(s.borderBottomWidth);
    if (el === content) break;
  }
  // Half a pixel of slack, so rounding never adds a row.
  return Math.max(1, Math.ceil((height + 2 * GRID_MARGIN - 0.5) / ROW));
}

/**
 * Rows each `fitHeight` cell of a running grid needs, kept up to date as the content
 * reflows (a narrower window wraps text onto more lines). The grid marks each card with
 * `data-app-item="<id>"`; `ids()` are the cells to fit (empty in the builder).
 */
export function useFitRows(root: Ref<HTMLElement | null>, ids: () => string[]) {
  const fitRows = shallowRef<Record<string, number>>({});
  let resize: ResizeObserver | null = null;
  let mutations: MutationObserver | null = null;
  let watched = new Map<string, HTMLElement>();

  const contentOf = (id: string) =>
    root.value?.querySelector<HTMLElement>(`[data-app-item="${CSS.escape(id)}"]`) ?? null;

  function measure() {
    const next: Record<string, number> = {};
    for (const id of ids()) {
      const content = contentOf(id);
      const rows = content && rowsToFit(content);
      if (rows) next[id] = rows;
    }
    const prev = fitRows.value;
    const keys = Object.keys(next);
    if (keys.length !== Object.keys(prev).length || keys.some((k) => prev[k] !== next[k]))
      fitRows.value = next;
  }

  // Watch each cell's fit block; widgets re-render, so look again after DOM changes.
  function rescan() {
    const found = new Map<string, HTMLElement>();
    for (const id of ids()) {
      const el = contentOf(id)?.querySelector<HTMLElement>('[data-app-fit]');
      if (el) found.set(id, el);
    }
    const same =
      found.size === watched.size && [...found].every(([id, el]) => watched.get(id) === el);
    if (!same) {
      resize?.disconnect();
      watched = found;
      if (found.size) {
        resize ??= new ResizeObserver(measure);
        for (const el of found.values()) resize.observe(el);
      }
    }
    measure();
  }

  watch(
    [root, () => ids().join('\n')],
    ([el, list]) => {
      mutations?.disconnect();
      mutations = null;
      if (!el || !list) {
        resize?.disconnect();
        watched = new Map();
        if (Object.keys(fitRows.value).length) fitRows.value = {};
        return;
      }
      mutations = new MutationObserver(rescan);
      mutations.observe(el, { childList: true, subtree: true });
      rescan();
    },
    { flush: 'post', immediate: true }
  );

  onBeforeUnmount(() => {
    resize?.disconnect();
    mutations?.disconnect();
  });

  return fitRows;
}
