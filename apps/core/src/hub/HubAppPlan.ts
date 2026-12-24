import { isPluginKey, plainGroup, type PluginPermissions } from '@tipeline/utils';
import { TaskService } from '@database/services/TaskService';
import { PluginService } from '@database/services/PluginService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { HubWorkflowCatalog, type HubPluginOffer, type MissingPlugin, type PluginUse } from '@/hub/HubWorkflowCatalog';
import { appRunRunnables, findLinkableCopy, hubRefOf } from '@/hub/HubSubworkflows';
import { runnableContract, subworkflowSteps } from '@engine/SubworkflowContract';
import { actionGroups } from '@engine/WorkflowCatalog';
import { hubUpdateState } from '@/hub/HubUpdatePolicy';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';
import { readPluginManifest } from '@/plugin/PluginManifest';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';

/**
 * Everything an app needs before it can run: the workflows it uses (and the ones those
 * call), and every plugin all of them use, worked out together before anything is
 * installed. Used by the Hub's drawer and install, by app updates, and when an installed
 * app opens (what's off or missing, with the fixes).
 */

export interface AppPlanWorkflow {
  /** The app's name for it; absent for a workflow another one calls. */
  alias?: string;
  /** Its id on the app's hub, for a hub workflow. */
  hubIdentifier?: string;
  name: string;
  /**
   * installed: used as it is. update: installed, but the app needs the hub's newer version.
   * link: an identical copy installed from a file is linked to the hub. install: installed
   * with the app. notOnHub: the hub doesn't list it (the app can't be installed). missing:
   * an installed app's workflow is gone and no hub has it.
   */
  state: 'installed' | 'update' | 'link' | 'install' | 'notOnHub' | 'missing';
  /** The installed workflow it is or links to. */
  identifier?: string;
  /** For a workflow another one calls: the caller's name. */
  calledBy?: string;
}

export interface AppDependencyPlan {
  hubId?: string;
  hubName?: string;
  workflows: AppPlanWorkflow[];
  /** The plugins that aren't ready: to install, turn on, or pick (MissingPlugin, plus usedBy etc.). */
  plugins: MissingPlugin[];
  /** The installed, ready plugins its workflows will use. */
  usesPlugins: PluginUse[];
  /** Why the app can't be installed as it is (nothing is installed then). */
  problems: string[];
}

/** What the person agreed to, sent with the install. */
export interface AppPluginDecisions {
  /** Plugins to install, each from the hub picked for it. */
  install?: { hubId: string; identifier: string }[];
  /** Plugins to turn on, by key (`acme/gmail`): installed ones, or ones installed now. */
  enable?: string[];
}

/** The workflows read for the plan, for a capability report. */
export interface PlannedSource {
  identifier: string;
  name: string;
  source: unknown;
}

function parse(source: unknown): any {
  if (typeof source !== 'string') return source ?? null;
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
}

const groupsOf = (source: unknown): string[] => actionGroups(parse(source)?.pipeline?.actions ?? []);

/** `alias: { hub, identifier? }`, `alias: { identifier }` or `alias: identifier`. */
function refParts(ref: any): { hub?: string; identifier?: string } {
  if (typeof ref === 'string') return { identifier: ref };
  if (!ref || typeof ref !== 'object') return {};
  return {
    ...(typeof ref.hub === 'string' && ref.hub ? { hub: ref.hub } : {}),
    ...(typeof ref.identifier === 'string' && ref.identifier ? { identifier: ref.identifier } : {}),
  };
}

/**
 * Plans an app's dependencies. `mode: 'install'` is a hub install or update (the hub's
 * versions are read, and checked against what the app's runnables need); `mode: 'installed'`
 * is an installed app as it is now (the workflows it has, and the ones that are gone).
 */
export async function planAppDependencies(
  hub: Hub | null,
  rawApp: any,
  { mode }: { mode: 'install' | 'installed' }
): Promise<{ plan: AppDependencyPlan; read: PlannedSource[] }> {
  const declared: Record<string, any> = rawApp?.workflows && typeof rawApp.workflows === 'object' ? rawApp.workflows : {};
  const catalog: HubCatalogItem[] = hub ? await HubProviderFactory.getProvider(hub).fetchCatalog(hub) : [];
  const onHub = (ref: string) => catalog.some((i) => i.type === 'task' && i.identifier === ref);
  const runnables = appRunRunnables(rawApp);
  const appName = rawApp?.name ?? 'the app';

  const workflows: AppPlanWorkflow[] = [];
  const problems: string[] = [];
  const read: PlannedSource[] = [];
  const usedBy = new Map<string, Set<string>>(); // plugin group → workflow names
  const use = (groups: string[], name: string) => {
    for (const group of groups) {
      if (!usedBy.has(group)) usedBy.set(group, new Set());
      usedBy.get(group)!.add(name);
    }
  };
  const walked = new Set<string>(); // installed identifiers and catalog ids already counted

  // An installed workflow: its plugins, and the ones of the workflows it calls.
  const walkInstalled = async (identifier: string, calledBy?: string): Promise<void> => {
    if (walked.has(`id:${identifier}`)) return;
    walked.add(`id:${identifier}`);
    const record: any = await TaskService.getByIdentifier(identifier);
    if (!record?.source) return;
    if (calledBy) workflows.push({ name: record.name, state: 'installed', identifier, calledBy });
    use(groupsOf(record.source), record.name);
    read.push({ identifier, name: record.name, source: record.source });
    for (const { action } of subworkflowSteps(record.source)) {
      const ref = hubRefOf(action);
      const child = typeof action?.params?.identifier === 'string' ? action.params.identifier : null;
      if (child && (await TaskService.getByIdentifier(child))) {
        await walkInstalled(child, record.name);
      } else if (ref && hub) {
        const copy: any = await TaskService.getByHubRef(hub.id, ref);
        if (copy) await walkInstalled(copy.identifier, record.name);
        else await walkHub(ref, record.name);
      }
    }
  };

  // A hub workflow that isn't installed: installed with the app (or a copy linked).
  const walkHub = async (ref: string, calledBy?: string, alias?: string): Promise<void> => {
    if (!hub) return;
    if (walked.has(`hub:${ref}`)) {
      if (alias) {
        const known = workflows.find((w) => w.hubIdentifier === ref);
        if (known) workflows.push({ ...known, alias, calledBy: undefined });
      }
      return;
    }
    walked.add(`hub:${ref}`);
    if (!onHub(ref)) {
      workflows.push({ ...(alias ? { alias } : {}), hubIdentifier: ref, name: ref, state: 'notOnHub', ...(calledBy ? { calledBy } : {}) });
      problems.push(`Workflow "${ref}"${alias ? ` (used by "${alias}")` : calledBy ? ` (called by "${calledBy}")` : ''} is not on hub "${hub.name}".`);
      return;
    }
    const file = await HubWorkflowCatalog.workflowFile(hub.id, ref);
    const copy = mode === 'install' ? await findLinkableCopy(file.source) : null;
    workflows.push({
      ...(alias ? { alias } : {}),
      hubIdentifier: ref,
      name: file.name,
      state: copy ? 'link' : 'install',
      ...(copy ? { identifier: copy.identifier } : {}),
      ...(calledBy ? { calledBy } : {}),
    });
    use(file.groups, file.name);
    read.push({ identifier: `planned:${ref}`, name: file.name, source: file.source });
    for (const { action } of subworkflowSteps(file.source)) {
      const child = hubRefOf(action);
      if (!child) continue;
      const installed: any = await TaskService.getByHubRef(hub.id, child);
      if (installed) await walkInstalled(installed.identifier, file.name);
      else await walkHub(child, file.name);
    }
  };

  // What the app's runnables that use `alias` would miss in `source`.
  const contract = (alias: string, source: unknown, name: string) =>
    runnables
      .filter((r) => r.runnable.workflow === alias)
      .flatMap(({ page, name: runnable, runnable: r }) =>
        runnableContract(r, source, `"${name}"`).map(
          (issue) => `page "${page.name ?? page.id}", runnable "${runnable}": ${issue.message}`
        )
      );

  for (const [alias, rawRef] of Object.entries(declared)) {
    const ref = refParts(rawRef);

    if (ref.hub && hub) {
      const existing: any =
        (await TaskService.getByHubRef(hub.id, ref.hub)) ??
        (mode === 'installed' && ref.identifier ? await TaskService.getByIdentifier(ref.identifier) : null);
      if (existing) {
        let state: AppPlanWorkflow['state'] = 'installed';
        if (mode === 'install' && contract(alias, existing.source, existing.name).length && onHub(ref.hub)) {
          const file = await HubWorkflowCatalog.workflowFile(hub.id, ref.hub);
          const still = contract(alias, file.source, existing.name);
          const newer = hubUpdateState(existing.version, file.source?.version ?? file.version) !== 'current';
          if (still.length || !newer) {
            problems.push(
              `Can't install "${appName}" from hub "${hub.name}": it doesn't fit "${existing.name}":\n` +
                (still.length ? still : contract(alias, existing.source, existing.name)).map((line) => `  ${line}`).join('\n')
            );
          } else {
            state = 'update';
            use(file.groups, existing.name);
          }
        }
        workflows.push({ alias, hubIdentifier: ref.hub, name: existing.name, state, identifier: existing.identifier });
        await walkInstalled(existing.identifier);
        continue;
      }
      // Not installed: an install brings it; an installed app offers to install it again.
      await walkHub(ref.hub, undefined, alias);
      if (mode === 'install' && onHub(ref.hub)) {
        const file = await HubWorkflowCatalog.workflowFile(hub.id, ref.hub);
        const issues = contract(alias, file.source, file.name);
        if (issues.length) {
          problems.push(
            `Can't install "${appName}" from hub "${hub.name}": it doesn't fit "${file.name}":\n${issues.map((l) => `  ${l}`).join('\n')}`
          );
        }
      }
      continue;
    }

    // A workflow the app expects to be installed already (or a hub app whose hub is gone).
    const identifier = ref.identifier;
    const record: any = identifier ? await TaskService.getByIdentifier(identifier) : null;
    const copy = !record && ref.hub ? await TaskService.findHubCopy(ref.hub, null) : null;
    const found = record ?? (copy ? await TaskService.getByIdentifier(copy.identifier) : null);
    if (found) {
      workflows.push({ alias, ...(ref.hub ? { hubIdentifier: ref.hub } : {}), name: found.name, state: 'installed', identifier: found.identifier });
      await walkInstalled(found.identifier);
    } else {
      workflows.push({ alias, ...(ref.hub ? { hubIdentifier: ref.hub } : {}), name: ref.hub ?? identifier ?? alias, state: 'missing' });
    }
  }

  const { missingPlugins, usesPlugins } = await HubWorkflowCatalog.pluginStatus([...usedBy.keys()], hub?.id ?? '');
  const plugins = await Promise.all(
    mergeSamePlugin(missingPlugins.map((plugin) => ({ ...plugin, usedBy: [...(usedBy.get(plugin.group) ?? [])] }))).map(
      async (plugin) => ({ ...(await withPolicy(plugin)), usedBy: plugin.usedBy })
    )
  );
  return {
    plan: {
      ...(hub ? { hubId: hub.id, hubName: hub.name } : {}),
      workflows,
      plugins,
      usesPlugins: usesPlugins.filter((use, index) => usesPlugins.findIndex((u) => u.key === use.key) === index),
      problems,
    },
    read,
  };
}

/**
 * One row per plugin: an installed workflow names it by key (`localhub/drush`), the hub's
 * copy of one to install by its plain group (`drush`), and both mean the same plugin. Rows
 * that resolve to the same installed plugin are one; two rows for a plugin that isn't
 * installed keep the key's (what the pinned workflows need), with both rows' workflows.
 */
function mergeSamePlugin(rows: MissingPlugin[]): MissingPlugin[] {
  const out: MissingPlugin[] = [];
  for (const row of rows) {
    const index = out.findIndex(
      (other) =>
        (row.key && other.key === row.key) ||
        (!row.key && !other.key && row.state === 'notInstalled' && other.state === 'notInstalled' && plainGroup(other.group) === plainGroup(row.group))
    );
    if (index < 0) {
      out.push(row);
      continue;
    }
    const other = out[index];
    const keep = isPluginKey(row.group) && !isPluginKey(other.group) ? row : other;
    out[index] = { ...keep, usedBy: [...new Set([...(other.usedBy ?? []), ...(row.usedBy ?? [])])] };
  }
  return out;
}

/**
 * Adds what the person needs to decide about a plugin: an installed one's declared
 * permissions, and, for it and each hub offer, why the organization doesn't allow it.
 */
async function withPolicy(plugin: MissingPlugin): Promise<MissingPlugin> {
  const offers = plugin.hubPlugins?.map(offerWithPolicy);
  const next: MissingPlugin = {
    ...plugin,
    ...(offers ? { hubPlugins: offers, hubPlugin: offers[0] } : {}),
  };
  if (plugin.pluginIdentifier && plugin.key) {
    const record: any = await PluginService.getByIdentifier(plugin.pluginIdentifier);
    const permissions: PluginPermissions | null = record?.path ? (readPluginManifest(record.path)?.permissions ?? null) : null;
    next.permissions = permissions;
    const problem = OrganizationPolicy.pluginProblem(plugin.key, permissions);
    if (problem) next.blockedByPolicy = problem;
  }
  return next;
}

function offerWithPolicy(offer: HubPluginOffer): HubPluginOffer {
  const problem =
    offer.permissions === undefined
      ? OrganizationPolicy.pluginKeyProblem(offer.key)
      : OrganizationPolicy.pluginProblem(offer.key, offer.permissions);
  return problem ? { ...offer, blockedByPolicy: problem } : offer;
}

export interface CheckedDecisions {
  /** Plugins the install would still need: not installed and not picked, or ambiguous. */
  unresolved: MissingPlugin[];
  /** The offers to install, in order, each with the group it's for. */
  installs: (HubPluginOffer & { group: string })[];
  /** Keys to turn on. */
  enables: string[];
  /** Why the decisions can't be carried out (policy, an offer the plan doesn't have…). */
  problems: string[];
}

/**
 * Checks what the person agreed to against the plan, before anything is installed: every
 * plugin the workflows need must end up installed (or be picked from installed ones), only
 * offers the plan lists are installed, and nothing the organization forbids is installed or
 * turned on. A plugin that's off, or that the person doesn't turn on, doesn't stop the
 * install: the app says so when it opens.
 */
export function checkPluginDecisions(
  plan: Pick<AppDependencyPlan, 'plugins'>,
  decisions: AppPluginDecisions = {},
  pluginChoices: Record<string, string> = {}
): CheckedDecisions {
  const unresolved: MissingPlugin[] = [];
  const installs: CheckedDecisions['installs'] = [];
  const problems: string[] = [];
  const asked = decisions.install ?? [];
  const label = (plugin: MissingPlugin) => plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;

  for (const wanted of asked) {
    const plugin = plan.plugins.find((p) =>
      p.hubPlugins?.some((o) => o.hubId === wanted.hubId && o.identifier === wanted.identifier)
    );
    const offer = plugin?.hubPlugins?.find((o) => o.hubId === wanted.hubId && o.identifier === wanted.identifier);
    if (!plugin || !offer) {
      problems.push(`The plugin "${wanted.identifier}" from hub "${wanted.hubId}" isn't one this app needs.`);
      continue;
    }
    if (installs.some((i) => plainGroup(i.key) === plainGroup(offer.key))) {
      problems.push(`Pick one hub for the "${plainGroup(offer.key)}" plugin, not two.`);
      continue;
    }
    if (offer.blockedByPolicy) problems.push(offer.blockedByPolicy);
    installs.push({ ...offer, group: plugin.group });
  }

  for (const plugin of plan.plugins) {
    const installing = installs.some((i) => i.group === plugin.group);
    if (installing) continue;
    if (plugin.state === 'notInstalled') unresolved.push(plugin);
    else if (plugin.state === 'ambiguous' && !pluginChoices[plugin.group]) unresolved.push(plugin);
  }

  const enables = [...new Set(decisions.enable ?? [])];
  for (const key of enables) {
    const installed = plan.plugins.find((p) => p.key === key);
    const fresh = installs.find((i) => i.key === key);
    if (!installed && !fresh) {
      problems.push(`The plugin "${key}" isn't one this app needs, or it's already on.`);
      continue;
    }
    if (installed?.blockedByPolicy) problems.push(installed.blockedByPolicy);
    if (installed && installed.state !== 'disabled') {
      problems.push(`${label(installed)} can't be turned on here (${installed.state}).`);
    }
  }
  return { unresolved, installs, enables, problems };
}

/** The plugins still needed, in words, with where each can come from. */
export function describeUnresolved(plugins: MissingPlugin[]): string {
  return plugins
    .map((plugin) => {
      const name = plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;
      if (plugin.state === 'ambiguous') {
        return `  ${name}: several are installed (${(plugin.installed ?? []).map((u) => u.key).join(', ')}); pick one.`;
      }
      const offers = plugin.hubPlugins ?? [];
      return offers.length
        ? `  ${name}: install it from ${offers.map((o) => `${o.hubName} (${o.key})`).join(' or ')}.`
        : `  ${name} (${plugin.group}): no hub you use has it.`;
    })
    .join('\n');
}
