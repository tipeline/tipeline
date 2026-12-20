import fs from 'fs';
import path from 'path';
import { CAPABILITIES, REVIEW_CAPABILITIES, type Capability } from '@tipeline/schemas';
import type { PluginFileAccess, PluginPermissions } from '@tipeline/utils';

/**
 * Organization policy (apps/docs/internals/organization-trust.md, decision 3): rules an
 * administrator sets once for every Desktop, CLI and Server install on a machine, in a file
 * only an administrator can write. Missing keys mean "no rule". Core applies them when hubs
 * are added, items installed, plugins turned on, steps run and updates checked; Desktop and
 * the CLI show them as "Set by your organization".
 *
 *   {
 *     "hubs": { "allow": ["https://hub.tipeline.com"], "requireSigned": true },
 *     "plugins": { "allow": ["tipeline/*"], "deny": [], "allowUndeclared": false,
 *                  "allowPrograms": false, "maxFiles": "workflow", "allowAnyNetwork": true },
 *     "workflows": { "deny": ["programs"] },
 *     "updates": { "automatic": false },
 *     "assistant": { "enabled": false }
 *   }
 *
 * A file that exists but can't be used (not valid, or writable by others than an
 * administrator) isn't ignored: Core applies the strict policy below and says why, so a
 * broken deployment closes things instead of opening them.
 */

export interface PolicyRules {
  hubs?: { allow?: string[]; requireSigned?: boolean };
  plugins?: {
    allow?: string[];
    deny?: string[];
    allowUndeclared?: boolean;
    allowPrograms?: boolean;
    maxFiles?: PluginFileAccess;
    allowAnyNetwork?: boolean;
  };
  workflows?: { deny?: Capability[] };
  updates?: { automatic?: boolean };
  assistant?: { enabled?: boolean };
}

export interface PolicyStatus {
  /** `none`: no file. `active`: its rules apply. `invalid`: the strict rules apply, `problem` says why. */
  state: 'none' | 'active' | 'invalid';
  path: string;
  problem?: string;
  rules: PolicyRules;
}

/** What applies when the policy file is there but can't be used. */
export const STRICT_RULES: PolicyRules = {
  hubs: { allow: [], requireSigned: true },
  plugins: { allow: [], allowUndeclared: false, allowPrograms: false, maxFiles: false },
  workflows: { deny: [...REVIEW_CAPABILITIES] },
  updates: { automatic: false },
  assistant: { enabled: false },
};

/** Where administrators put the file, by operating system. */
export function policyPath(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/Tipeline/policy.json';
  if (platform === 'win32') return path.join(process.env.ProgramData ?? 'C:\\ProgramData', 'Tipeline', 'policy.json');
  return '/etc/tipeline/policy.json';
}

const FILE_LEVELS: PluginFileAccess[] = [false, 'workflow', 'read', 'write'];

function checkKeys(where: string, value: unknown, allowed: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`"${where}" must be an object.`);
  const unknown = Object.keys(value).filter((k) => !allowed.includes(k));
  if (unknown.length) {
    throw new Error(`Unknown setting ${unknown.map((k) => `"${where}.${k}"`).join(', ')}. "${where}" takes ${allowed.join(', ')}.`);
  }
  return value as Record<string, unknown>;
}

function stringList(where: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim())) {
    throw new Error(`"${where}" must be a list of text values.`);
  }
  return value.map((v: string) => v.trim());
}

function bool(where: string, value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error(`"${where}" must be true or false.`);
  return value;
}

/** Checks a policy as written and returns its rules. Throws saying what's wrong. */
export function parsePolicy(raw: unknown): PolicyRules {
  const top = checkKeys('policy', raw, ['hubs', 'plugins', 'workflows', 'updates', 'assistant']);
  const rules: PolicyRules = {};
  if (top.hubs !== undefined) {
    const hubs = checkKeys('hubs', top.hubs, ['allow', 'requireSigned']);
    rules.hubs = {};
    if (hubs.allow !== undefined) rules.hubs.allow = stringList('hubs.allow', hubs.allow).map(normalizeHubTarget);
    if (hubs.requireSigned !== undefined) rules.hubs.requireSigned = bool('hubs.requireSigned', hubs.requireSigned);
  }
  if (top.plugins !== undefined) {
    const plugins = checkKeys('plugins', top.plugins, ['allow', 'deny', 'allowUndeclared', 'allowPrograms', 'maxFiles', 'allowAnyNetwork']);
    rules.plugins = {};
    if (plugins.allow !== undefined) rules.plugins.allow = stringList('plugins.allow', plugins.allow);
    if (plugins.deny !== undefined) rules.plugins.deny = stringList('plugins.deny', plugins.deny);
    for (const key of ['allowUndeclared', 'allowPrograms', 'allowAnyNetwork'] as const) {
      if (plugins[key] !== undefined) rules.plugins[key] = bool(`plugins.${key}`, plugins[key]);
    }
    if (plugins.maxFiles !== undefined) {
      if (!FILE_LEVELS.includes(plugins.maxFiles as PluginFileAccess)) {
        throw new Error('"plugins.maxFiles" must be false, "workflow", "read" or "write".');
      }
      rules.plugins.maxFiles = plugins.maxFiles as PluginFileAccess;
    }
  }
  if (top.workflows !== undefined) {
    const workflows = checkKeys('workflows', top.workflows, ['deny']);
    if (workflows.deny !== undefined) {
      const deny = stringList('workflows.deny', workflows.deny);
      const bad = deny.filter((c) => !(CAPABILITIES as readonly string[]).includes(c));
      if (bad.length) throw new Error(`"workflows.deny" has ${bad.join(', ')}; use ${CAPABILITIES.join(', ')}.`);
      rules.workflows = { deny: deny as Capability[] };
    } else rules.workflows = {};
  }
  if (top.updates !== undefined) {
    const updates = checkKeys('updates', top.updates, ['automatic']);
    rules.updates = updates.automatic !== undefined ? { automatic: bool('updates.automatic', updates.automatic) } : {};
  }
  if (top.assistant !== undefined) {
    const assistant = checkKeys('assistant', top.assistant, ['enabled']);
    rules.assistant = assistant.enabled !== undefined ? { enabled: bool('assistant.enabled', assistant.enabled) } : {};
  }
  return rules;
}

/** A hub address as compared: URLs without a trailing slash and lower-case host, paths resolved. */
export function normalizeHubTarget(target: string): string {
  const value = target.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`;
    } catch {
      return value.replace(/\/+$/, '');
    }
  }
  return path.resolve(value);
}

/** `tipeline/*` matches every plugin from that namespace; otherwise the key exactly. */
export function pluginKeyMatches(pattern: string, key: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('/*')) return key.startsWith(pattern.slice(0, -1));
  return pattern === key;
}

/**
 * Why a file only an administrator should write can't be trusted, or null when it can:
 * owned by root and not writable by group or others, in a folder that's the same. Windows
 * keeps access in ACLs this doesn't read, so it's trusted there as is.
 */
function ownershipProblem(file: string): string | null {
  if (process.platform === 'win32') return null;
  for (const target of [file, path.dirname(file)]) {
    const stat = fs.statSync(target);
    if (stat.uid !== 0) return `${target} must belong to root (an administrator), so users can't change it`;
    if (stat.mode & 0o022) return `${target} can be changed by users other than an administrator`;
  }
  return null;
}

const RECHECK_MS = 2_000;

export class OrganizationPolicy {
  private static file = policyPath();
  private static trustOwner = false;
  private static cached: { status: PolicyStatus; checkedAt: number; mtime: number | null } | null = null;

  /** Tests: read the policy from `file`, skipping the ownership check. */
  static useFile(file: string, { trustOwner = true }: { trustOwner?: boolean } = {}) {
    this.file = file;
    this.trustOwner = trustOwner;
    this.cached = null;
  }

  /** Tests: back to the real location. */
  static reset() {
    this.file = policyPath();
    this.trustOwner = false;
    this.cached = null;
  }

  /** The policy in force, read again when the file changes (checked every couple of seconds). */
  static status(): PolicyStatus {
    const now = Date.now();
    if (this.cached && now - this.cached.checkedAt < RECHECK_MS) return this.cached.status;
    let mtime: number | null = null;
    try {
      mtime = fs.statSync(this.file).mtimeMs;
    } catch {
      mtime = null;
    }
    if (this.cached && this.cached.mtime === mtime) {
      this.cached.checkedAt = now;
      return this.cached.status;
    }
    const status = this.read(mtime !== null);
    if (status.state === 'invalid') console.error(`[Policy] ${status.problem} The strict policy applies until it's fixed.`);
    this.cached = { status, checkedAt: now, mtime };
    return status;
  }

  private static read(exists: boolean): PolicyStatus {
    const base = { path: this.file };
    if (!exists) return { ...base, state: 'none', rules: {} };
    try {
      const problem = this.trustOwner ? null : ownershipProblem(this.file);
      if (problem) return { ...base, state: 'invalid', problem: `The organization policy can't be trusted: ${problem}.`, rules: STRICT_RULES };
      const rules = parsePolicy(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      return { ...base, state: 'active', rules };
    } catch (err: any) {
      return { ...base, state: 'invalid', problem: `The organization policy at ${this.file} isn't valid: ${err?.message ?? err}`, rules: STRICT_RULES };
    }
  }

  private static rules(): PolicyRules {
    return this.status().rules;
  }

  /** The sentence every refusal ends with: where the rule comes from. */
  private static because(): string {
    const status = this.status();
    return status.state === 'invalid'
      ? `${status.problem} Until then, the strict policy applies.`
      : `Set by your organization in ${status.path}.`;
  }

  /** Why the policy doesn't let Tipeline use this hub (with where the rule is set), or null. */
  static hubProblem(hub: { name?: string; target: string }, signed: boolean): string | null {
    const rules = this.rules().hubs;
    if (!rules) return null;
    if (rules.allow && !rules.allow.includes(normalizeHubTarget(hub.target))) {
      return `The hub ${hub.name ? `"${hub.name}" ` : ''}at ${hub.target} isn't on your organization's list of allowed hubs. ${this.because()}`;
    }
    if (rules.requireSigned && !signed) {
      return `Your organization only allows signed hubs, and ${hub.name ? `"${hub.name}"` : hub.target} has no signing key. Add it with its public key (--key). ${this.because()}`;
    }
    return null;
  }

  /** Throws when the policy doesn't let Tipeline use this hub. */
  static assertHubAllowed(hub: { name?: string; target: string }, signed: boolean) {
    const problem = this.hubProblem(hub, signed);
    if (problem) throw new Error(problem);
  }

  /** Why the policy doesn't allow this plugin (by key and declared permissions), or null. */
  static pluginProblem(key: string, permissions: PluginPermissions | null): string | null {
    const rules = this.rules().plugins;
    if (!rules) return null;
    if (rules.deny?.some((pattern) => pluginKeyMatches(pattern, key))) return `${key} is blocked by your organization.`;
    if (rules.allow && !rules.allow.some((pattern) => pluginKeyMatches(pattern, key))) {
      return `${key} isn't on your organization's list of allowed plugins.`;
    }
    if (!permissions) {
      return rules.allowUndeclared === false ? `${key} doesn't declare its permissions, and your organization requires it.` : null;
    }
    if (rules.allowPrograms === false && permissions.programs) {
      return `${key} runs programs on this computer, which your organization doesn't allow for plugins.`;
    }
    if (rules.maxFiles !== undefined && FILE_LEVELS.indexOf(permissions.files) > FILE_LEVELS.indexOf(rules.maxFiles)) {
      return `${key} asks for more file access ("${permissions.files}") than your organization allows (${JSON.stringify(rules.maxFiles)}).`;
    }
    if (rules.allowAnyNetwork === false && permissions.network === 'any') {
      return `${key} connects to any address, which your organization doesn't allow for plugins.`;
    }
    return null;
  }

  /**
   * Why the policy doesn't allow a plugin by its key alone, or null: for a hub offer whose
   * permissions the hub doesn't list (they're checked against the package on install).
   */
  static pluginKeyProblem(key: string): string | null {
    const rules = this.rules().plugins;
    if (!rules) return null;
    if (rules.deny?.some((pattern) => pluginKeyMatches(pattern, key))) return `${key} is blocked by your organization.`;
    if (rules.allow && !rules.allow.some((pattern) => pluginKeyMatches(pattern, key))) {
      return `${key} isn't on your organization's list of allowed plugins.`;
    }
    return null;
  }

  static assertPluginAllowed(key: string, permissions: PluginPermissions | null) {
    const problem = this.pluginProblem(key, permissions);
    if (problem) throw new Error(`${problem} ${this.because()}`);
  }

  /** The capabilities the policy doesn't allow in workflows. */
  static deniedCapabilities(): Capability[] {
    return this.rules().workflows?.deny ?? [];
  }

  /** Throws when a workflow can do something the policy doesn't allow (`found`: its capabilities). */
  static assertCapabilitiesAllowed(what: string, found: Capability[]) {
    const denied = this.deniedCapabilities().filter((c) => found.includes(c));
    if (denied.length) {
      throw new Error(`${what} can ${denied.map(describeCapability).join(' and ')}, which your organization doesn't allow. ${this.because()}`);
    }
  }

  static automaticUpdatesAllowed(): boolean {
    return this.rules().updates?.automatic !== false;
  }

  static assistantAllowed(): boolean {
    return this.rules().assistant?.enabled !== false;
  }

  static assertAssistantAllowed() {
    if (!this.assistantAllowed()) throw new Error(`The Assistant is turned off by your organization. ${this.because()}`);
  }
}

/** Plain words for refusals (Desktop shows the same capabilities with its own labels). */
export function describeCapability(capability: Capability): string {
  switch (capability) {
    case 'programs':
      return 'run programs on this computer';
    case 'remote':
      return 'connect to servers and databases';
    case 'files.write':
      return 'change or delete files';
    case 'addon':
      return 'run add-on code from a plugin';
    case 'network.send':
      return 'send data over the internet';
    case 'files.read':
      return 'read files';
    case 'script':
      return 'run scripts';
  }
}
