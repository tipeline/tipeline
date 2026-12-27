import { nextTick, onScopeDispose, ref } from 'vue';
import { compareWorkflows } from '@tipeline/agent/workflow-change';

/** How long the steps stay marked: as long as the canvas's `step-changed` animation. */
const SHOWN_MS = 4000;

/** Marks the steps a change just added, edited or moved on the canvas, and scrolls to the first. */
export function useChangedSteps() {
  const changedSteps = ref<ReadonlySet<string>>(new Set());
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function showChanges(before: any, after: any) {
    const steps = compareWorkflows(before, after).steps.filter((step) => step.kind !== 'removed');
    clearTimeout(timer);
    changedSteps.value = new Set(steps.map((step) => step.identifier));
    if (!steps.length) return;
    timer = setTimeout(() => (changedSteps.value = new Set()), SHOWN_MS);
    await nextTick();
    // The row itself: a loop's list item is as tall as all the steps inside it.
    document
      .querySelector(`[data-id="${CSS.escape(steps[0].identifier)}"] > .relative`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  onScopeDispose(() => clearTimeout(timer));
  return { changedSteps, showChanges };
}
