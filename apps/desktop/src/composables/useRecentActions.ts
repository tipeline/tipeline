import { useLocalStorage } from '@vueuse/core';

export interface RecentAction {
  group: string;
  name: string;
}

export const RECENT_ACTIONS_LIMIT = 8;

// One list for the whole app, newest first, kept on this computer only.
const recent = useLocalStorage<RecentAction[]>('tipeline:builder:recentActions', []);

/**
 * The actions most recently added to a workflow from the actions library (by +, Enter,
 * double-click or a drop on the canvas), shown as the library's Recent group.
 */
export function useRecentActions() {
  function recordRecentAction(step: { group?: string; name?: string } | null | undefined) {
    if (!step?.group || !step?.name) return;
    const { group, name } = step;
    const rest = (Array.isArray(recent.value) ? recent.value : []).filter(
      (item) => !(item.group === group && item.name === name)
    );
    recent.value = [{ group, name }, ...rest].slice(0, RECENT_ACTIONS_LIMIT);
  }

  return { recentActions: recent, recordRecentAction };
}
