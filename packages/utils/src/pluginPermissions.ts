/**
 * Plugin permissions (apps/docs/internals/plugin-permissions.md): what a plugin declares it
 * needs, in its package.json, read as data so Core never has to run a plugin's code to know.
 *
 *   "tipeline": {
 *     "group": "gmail",
 *     "name": "Gmail",
 *     "permissions": { "network": ["gmail.googleapis.com"], "files": "workflow", "programs": false }
 *   }
 *
 * - network: the hosts it connects to (`*.googleapis.com` matches any subdomain); "workflow"
 *   (the addresses the workflow gives it, like a site URL param); or "any".
 * - files: false (none), "workflow" (files the workflow names, and its own folder), "read"
 *   (read anywhere), "write" (read and write anywhere).
 * - programs: whether it runs programs on this computer.
 *
 * Browser-safe: Desktop, the CLI and tipeline-catalog's check use it too.
 */

export type PluginFileAccess = false | 'workflow' | 'read' | 'write';

export interface PluginPermissions {
  network: string[] | 'workflow' | 'any';
  files: PluginFileAccess;
  programs: boolean;
}

/** One thing a plugin can do, for showing: `{ kind: 'network', hosts: [...] }` etc. */
export type PluginPermissionItem =
  | { kind: 'network'; hosts: string[] }
  | { kind: 'networkWorkflow' }
  | { kind: 'networkAny' }
  | { kind: 'files'; access: Exclude<PluginFileAccess, false> }
  | { kind: 'programs' }
  | { kind: 'nothing' };

const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/;
const FILE_LEVELS: PluginFileAccess[] = [false, 'workflow', 'read', 'write'];

/**
 * A declaration as written, checked and normalized (hosts lower-cased, sorted, unique).
 * Throws saying what's wrong. Missing keys mean "none".
 */
export function parsePluginPermissions(raw: unknown): PluginPermissions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('"permissions" must be an object: { "network": [...], "files": ..., "programs": ... }');
  }
  const { network = [], files = false, programs = false, ...rest } = raw as Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length) throw new Error(`Unknown permission ${unknown.map((k) => `"${k}"`).join(', ')}. Use network, files and programs.`);

  let hosts: string[] | 'workflow' | 'any';
  if (network === 'any' || network === 'workflow') hosts = network;
  else if (Array.isArray(network)) {
    hosts = [...new Set(network.map((host) => String(host).trim().toLowerCase()))].sort();
    const bad = hosts.filter((host) => !HOST.test(host));
    if (bad.length) throw new Error(`"network" lists hosts it can't use: ${bad.join(', ')}. Write hosts like "api.example.com" or "*.example.com".`);
  } else throw new Error('"network" must be a list of hosts, "workflow" or "any".');

  if (!FILE_LEVELS.includes(files as PluginFileAccess)) {
    throw new Error('"files" must be false, "workflow", "read" or "write".');
  }
  if (typeof programs !== 'boolean') throw new Error('"programs" must be true or false.');
  return { network: hosts, files: files as PluginFileAccess, programs };
}

/** What a declaration allows, item by item, for showing (an empty one says it needs nothing). */
export function describePluginPermissions(permissions: PluginPermissions): PluginPermissionItem[] {
  const items: PluginPermissionItem[] = [];
  if (permissions.network === 'any') items.push({ kind: 'networkAny' });
  else if (permissions.network === 'workflow') items.push({ kind: 'networkWorkflow' });
  else if (permissions.network.length) items.push({ kind: 'network', hosts: permissions.network });
  if (permissions.files) items.push({ kind: 'files', access: permissions.files });
  if (permissions.programs) items.push({ kind: 'programs' });
  return items.length ? items : [{ kind: 'nothing' }];
}

/** Whether `host` is covered by `pattern` (`*.example.com` covers `a.example.com`, not `example.com`). */
export function hostMatches(pattern: string, host: string): boolean {
  if (pattern === host) return true;
  return pattern.startsWith('*.') && host.endsWith(pattern.slice(1));
}

/**
 * What `after` allows that `before` didn't, as items to show. `null` means not declared, i.e.
 * full access: going from declared to undeclared is wider (`{ kind: 'undeclared' }`), and
 * from undeclared to anything isn't.
 */
export function widerPluginPermissions(
  before: PluginPermissions | null,
  after: PluginPermissions | null
): Array<PluginPermissionItem | { kind: 'undeclared' }> {
  if (!before) return [];
  if (!after) return [{ kind: 'undeclared' }];
  const added: Array<PluginPermissionItem | { kind: 'undeclared' }> = [];
  // Hosts < "workflow" (any address the workflow gives it) < "any".
  const reach = (network: PluginPermissions['network']) => (network === 'any' ? 2 : network === 'workflow' ? 1 : 0);
  if (reach(after.network) > reach(before.network)) {
    added.push(after.network === 'any' ? { kind: 'networkAny' } : { kind: 'networkWorkflow' });
  } else if (Array.isArray(after.network) && Array.isArray(before.network)) {
    const before_ = before.network;
    const hosts = after.network.filter((host) => !before_.some((pattern) => hostMatches(pattern, host)));
    if (hosts.length) added.push({ kind: 'network', hosts });
  }
  if (FILE_LEVELS.indexOf(after.files) > FILE_LEVELS.indexOf(before.files) && after.files) {
    added.push({ kind: 'files', access: after.files });
  }
  if (after.programs && !before.programs) added.push({ kind: 'programs' });
  return added;
}

/** Whether two declarations say the same (after normalizing). */
export function samePluginPermissions(a: PluginPermissions | null, b: PluginPermissions | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Plain English, for the CLI and error messages (Desktop translates the items itself). */
export function permissionItemText(item: PluginPermissionItem | { kind: 'undeclared' }): string {
  switch (item.kind) {
    case 'network':
      return `Connects to ${item.hosts.join(', ')}`;
    case 'networkWorkflow':
      return 'Connects to the addresses your workflows give it';
    case 'networkAny':
      return 'Connects to any address';
    case 'files':
      return item.access === 'workflow'
        ? 'Reads and writes files your workflows point it to'
        : item.access === 'read'
          ? 'Reads files anywhere on this computer'
          : 'Reads and writes files anywhere on this computer';
    case 'programs':
      // Node's permissions don't reach a program a plugin starts.
      return 'Runs programs on this computer (full access)';
    case 'nothing':
      return 'Needs no network, files or programs';
    case 'undeclared':
      return 'Not declared: full access';
  }
}
