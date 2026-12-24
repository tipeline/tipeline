import { ref, type InjectionKey, type Ref } from 'vue';
import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';
import type { AppPlan } from '@/composables/useAppPluginPlan';

/**
 * What an installed app needs that isn't ready (Core's appDependencies): plugins that are
 * off or not installed, workflows that are gone. The app shows it on top, with the fixes,
 * and a run that fails because of it says so there instead of showing Core's error.
 */
export interface AppNeeds {
  needs: Ref<AppPlan | null>;
  /** Asks Core again; resolves with the plan. */
  refresh: () => Promise<AppPlan | null>;
  /**
   * After a run failed: true when something the app needs explains it (the message on top
   * says what and how to fix it), so the run's error isn't shown as is.
   */
  explains: (message: string) => Promise<boolean>;
  /** Bumped after a fix, so the app's pages run their load runnables again. */
  fixedAt: Ref<number>;
}

/** Core's words for a run stopped by a plugin or workflow it can't find (Core.exec, resolveAppRunnable). */
const DEPENDENCY_ERROR = /needs plugins that are|plugin groups are disabled or missing|needs the workflow|Workflow not found|Unknown action/i;

export const appNeedsKey: InjectionKey<AppNeeds> = Symbol('appNeeds');

/** Something the app can't run without: a plugin to install, turn on or fix, or a workflow. */
export function hasNeeds(plan: AppPlan | null): boolean {
  return !!plan && (plan.plugins.length > 0 || plan.workflows.length > 0);
}

export function useAppNeeds(appIdentifier: Ref<string>): AppNeeds {
  const needs = ref<AppPlan | null>(null);
  const fixedAt = ref(0);
  let request = 0;

  async function refresh() {
    const mine = ++request;
    if (!appIdentifier.value) {
      needs.value = null;
      return null;
    }
    try {
      const plan = await invokeCore<AppPlan>(SEND.APP_DEPENDENCIES, { appIdentifier: appIdentifier.value });
      if (mine === request) needs.value = plan;
      return plan;
    } catch {
      // An app that can't be checked shows its runs' own errors.
      if (mine === request) needs.value = null;
      return null;
    }
  }

  async function explains(message: string) {
    // Only a failure that's about plugins or a missing workflow: another error is the run's own.
    if (!DEPENDENCY_ERROR.test(message)) return false;
    return hasNeeds(await refresh());
  }

  return { needs, refresh, explains, fixedAt };
}
