import type { InjectionKey } from 'vue';

/** Given by a run's page to its step details: asks the Assistant to fix the step that failed. */
export interface AssistantFix {
  /** Whether this step is the one to fix: it failed itself, in this run's own workflow. */
  canFix: (action: any) => boolean;
  /** The Assistant is busy with another question. */
  busy: () => boolean;
  fix: () => void;
}

export const ASSISTANT_FIX: InjectionKey<AssistantFix> = Symbol('assistantFix');

/** The failed step itself, not the loop or branch around it, nor a sub-workflow's own step. */
export function isStepToFix(action: any, ownSteps: any[]): boolean {
  const failed = (step: any) => step?.status === 'failed' || (!step?.status && !!step?.error);
  const failedInside = (step: any): boolean =>
    (step?.params?.actions ?? []).some((child: any) => failed(child) || failedInside(child));
  const isOwn = (steps: any[]): boolean =>
    (steps ?? []).some((step) => step === action || isOwn(step?.params?.actions));
  return failed(action) && !failedInside(action) && isOwn(ownSteps);
}
