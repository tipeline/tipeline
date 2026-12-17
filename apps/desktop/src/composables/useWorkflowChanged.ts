import { onUnmounted, unref, type Ref } from 'vue';

export interface WorkflowChange {
  identifier: string;
  /** What changed it: edit, restore, reload, hub, uninstall… */
  origin: string;
}

/**
 * Calls `onChange` when Core says this workflow changed (`task:changed`, from Core's
 * `onTaskChanged`), wherever the change came from: this window, another one, the CLI, a hub
 * update or the Assistant. Other workflows' changes are ignored.
 */
export function useWorkflowChanged(
  identifier: Ref<string | null | undefined> | string,
  onChange: (change: WorkflowChange) => void
) {
  const listener = (_event: unknown, change: WorkflowChange) => {
    const current = unref(identifier);
    if (current && change?.identifier === current) onChange(change);
  };
  window.ipcRenderer.on('task:changed', listener);
  onUnmounted(() => window.ipcRenderer.off('task:changed', listener));
}
