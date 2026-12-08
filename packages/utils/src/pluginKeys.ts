/**
 * Plugin keys: a plugin's identity is where it came from plus its group, written
 * `<namespace>/<group>` (`tipeline/gmail`). Two hubs can each publish a `gmail` plugin;
 * both can be installed, and each workflow step names exactly one of them.
 *
 * - `tipeline`: Tipeline Hub. Reserved.
 * - `local`: plugins added by hand (a folder copied into ~/.tipeline/plugins). Reserved.
 * - any other: the namespace a hub declares in its hub.json (`"namespace": "acme"`), or
 *   one made from the hub's name when it doesn't.
 *
 * Core's own action groups (system, http, file…) have no namespace. A plugin's own export
 * keeps its plain group; Core adds the namespace. Browser-safe: Desktop uses it too.
 */

export const OFFICIAL_NAMESPACE = 'tipeline';
export const LOCAL_NAMESPACE = 'local';
export const RESERVED_NAMESPACES: readonly string[] = [OFFICIAL_NAMESPACE, LOCAL_NAMESPACE];

/** Lowercase letters and digits, 2 to 32 characters. */
export const NAMESPACE_FORMAT = /^[a-z0-9]{2,32}$/;

export function isPluginKey(group: unknown): group is string {
  return typeof group === 'string' && group.includes('/');
}

export function pluginKey(namespace: string, group: string): string {
  return `${namespace}/${group}`;
}

/** `tipeline/gmail` → { namespace: 'tipeline', group: 'gmail' }; a plain group has no namespace. */
export function splitPluginKey(key: string): { namespace: string | null; group: string } {
  const slash = key.indexOf('/');
  return slash === -1 ? { namespace: null, group: key } : { namespace: key.slice(0, slash), group: key.slice(slash + 1) };
}

/** The group without its namespace: what a plugin exports, and what workflow files may say. */
export function plainGroup(group: string): string {
  return splitPluginKey(group).group;
}

/** A namespace made from a hub's name, for hubs that don't declare one: "Local Hub #1" → "localhub1". */
export function namespaceFromName(name: string): string {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 32);
  return slug.length >= 2 ? slug : `hub${slug}`;
}

/**
 * Which installed plugin a plain group in a workflow means, given the keys installed.
 * In order: the workflow's own hub's plugin (or, for a workflow not from a hub, the one
 * added by hand), Tipeline Hub's, then the only one installed with that group. Null when
 * none is installed or it's still ambiguous. A key (with a namespace) is returned as is.
 */
export function resolvePluginGroup(
  group: string,
  installedKeys: Iterable<string>,
  { hubNamespace }: { hubNamespace?: string | null } = {}
): string | null {
  if (isPluginKey(group)) return group;
  const keys = new Set(installedKeys);
  const own = pluginKey(hubNamespace || LOCAL_NAMESPACE, group);
  if (keys.has(own)) return own;
  const official = pluginKey(OFFICIAL_NAMESPACE, group);
  if (keys.has(official)) return official;
  const matches = [...keys].filter((key) => isPluginKey(key) && plainGroup(key) === group);
  return matches.length === 1 ? matches[0] : null;
}
