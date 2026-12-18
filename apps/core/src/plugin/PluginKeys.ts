import { ActionRegistry } from '@action/ActionRegistry';
import { PluginService } from '@database/services/PluginService';
import { OFFICIAL_HUB } from '@/hub/officialHub';
import type { Hub } from '@database/models/Hub';
import {
  LOCAL_NAMESPACE,
  OFFICIAL_NAMESPACE,
  isPluginKey,
  namespaceFromName,
  pluginKey,
  resolvePluginGroup,
} from '@tipeline/utils';

/**
 * Plugin keys in Core (the format is in @tipeline/utils/pluginKeys). A plugin is stored and
 * registered under its key (`tipeline/gmail`), and installed workflows name it by that key,
 * so every lookup by `action.group` finds exactly one plugin. Workflow files may say plain
 * `gmail`: those are resolved here when a workflow is installed or saved ("pinned"), and
 * when a file runs without being installed.
 */

export { LOCAL_NAMESPACE, OFFICIAL_NAMESPACE, isPluginKey };

/** The namespace of a hub's plugins. */
export function namespaceOfHub(hub: Pick<Hub, 'id' | 'name'> & { namespace?: string | null }): string {
  if (hub.id === OFFICIAL_HUB.id) return OFFICIAL_NAMESPACE;
  return hub.namespace || namespaceFromName(hub.name);
}

export function isCoreGroup(group: string): boolean {
  return !!ActionRegistry[group as keyof typeof ActionRegistry];
}

/** Every step in a workflow's actions, nested ones (loops, conditions) included. */
export function forEachStep(actions: unknown, visit: (step: any) => void) {
  if (!Array.isArray(actions)) return;
  for (const step of actions) {
    if (!step || typeof step !== 'object') continue;
    visit(step);
    forEachStep(step.params?.actions, visit);
    if (Array.isArray(step.params?.statements)) {
      for (const statement of step.params.statements) forEachStep(statement?.actions, visit);
    }
  }
}

export async function installedPluginKeys(): Promise<string[]> {
  return ((await PluginService.getAll()) ?? []).map((plugin: any) => plugin.group).filter(isPluginKey);
}

/** The installed plugin keys, and which of them are turned on. */
async function installedAndEnabledKeys(): Promise<{ keys: string[]; enabledKeys: string[] }> {
  const plugins = ((await PluginService.getAll()) ?? []).filter((plugin: any) => isPluginKey(plugin.group));
  return {
    keys: plugins.map((plugin: any) => plugin.group),
    enabledKeys: plugins.filter((plugin: any) => !!plugin.enabled).map((plugin: any) => plugin.group),
  };
}

/**
 * The key a plain group is pinned to: the workflow's own hub's plugin (or, for a workflow not
 * from a hub, the one added by hand) whether it's on or not, since that's the one it was made
 * with; otherwise the plugin resolvePluginGroup picks among those turned on, and only when none
 * is on, among all installed. So a file installed while `localhub/drush` is on and
 * `tipeline/drush` is off gets `localhub/drush`, not the plugin that's off.
 */
function choosePluginKey(group: string, keys: string[], enabledKeys: string[] | undefined, context: PinContext): string | null {
  const own = pluginKey(context.hubNamespace || LOCAL_NAMESPACE, group);
  if (keys.includes(own)) return own;
  const onAndInstalled = enabledKeys?.filter((key) => keys.includes(key));
  return (onAndInstalled && resolvePluginGroup(group, onAndInstalled, context)) ?? resolvePluginGroup(group, keys, context);
}

export interface PinContext {
  /** The namespace of the hub the workflow comes from; none for a file, the builder or the Assistant. */
  hubNamespace?: string | null;
  /** Explicit picks by plain group (`{ gmail: 'acme/gmail' }`), e.g. from the install dialog. */
  choices?: Record<string, string>;
  /** Keys to resolve against instead of the installed ones (tests, or what was just installed). */
  keys?: string[];
  /** Which of `keys` are turned on (read from the installed plugins when `keys` isn't given). */
  enabledKeys?: string[];
}

/**
 * Rewrites every plain plugin group in the steps to the key it resolves to. Returns the
 * plain groups nothing resolved (not installed, or ambiguous); those steps stay plain.
 * Mutates `actions`.
 */
export async function pinActions(actions: unknown, context: PinContext = {}): Promise<{ unresolved: string[] }> {
  // Steps naming a plugin plainly; a workflow with none needs no lookup.
  const plain: any[] = [];
  forEachStep(actions, (step) => {
    const group = step.group;
    if (typeof group !== 'string' || !group || isPluginKey(group)) return;
    if (step.source !== 'plugin' && isCoreGroup(group)) return;
    plain.push(step);
  });
  if (!plain.length) return { unresolved: [] };

  const installed = context.keys ? { keys: context.keys, enabledKeys: context.enabledKeys } : await installedAndEnabledKeys();
  const keys = installed.keys;
  const unresolved = new Set<string>();
  for (const step of plain) {
    const group = step.group;
    const chosen = context.choices?.[group];
    const key = chosen && keys.includes(chosen) ? chosen : choosePluginKey(group, keys, installed.enabledKeys, context);
    // A key can't be a core group (those have no "/"), so no `source: plugin` is needed.
    if (key) step.group = key;
    else unresolved.add(group);
  }
  return { unresolved: [...unresolved] };
}

/** pinActions on a stored source (JSON text or object), returned in the same form. */
export async function pinSource<T extends string | Record<string, any>>(source: T, context: PinContext = {}): Promise<T> {
  if (typeof source === 'string') {
    let parsed: any;
    try {
      parsed = JSON.parse(source);
    } catch {
      return source;
    }
    await pinActions(parsed?.pipeline?.actions, context);
    return JSON.stringify(parsed) as T;
  }
  if (source && typeof source === 'object') await pinActions((source as any).pipeline?.actions, context);
  return source;
}

/**
 * The key a plain group means among the plugins loaded right now, for a file run without
 * being installed: the plugin added by hand first, then Tipeline Hub's, then the only one.
 */
export function resolveLoadedGroup(group: string, loadedKeys: string[]): string | null {
  if (isPluginKey(group) || isCoreGroup(group)) return null;
  return resolvePluginGroup(group, loadedKeys);
}
