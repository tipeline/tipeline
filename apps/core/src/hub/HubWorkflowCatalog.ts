import { Parser } from '@utils/Parser';
import { HubService } from '@database/services/HubService';
import { TaskService } from '@database/services/TaskService';
import { PluginService } from '@database/services/PluginService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { removeHubDownload } from '@/hub/RemoteHubProvider';
import { ActionRegistry } from '@action/ActionRegistry';
import { PluginActionRegistry } from '@/plugin/PluginActionRegistry';
import { parsePluginPermissions, type PluginPermissions, descriptionSummary, isPluginKey, plainGroup, pluginKey, resolvePluginGroup, splitPluginKey } from '@tipeline/utils';
import {
  actionGroups,
  hubWorkflowId,
  workflowInputs,
  workflowOutputs,
  type WorkflowInput,
  type WorkflowOutput,
  type WorkflowSummary,
} from '@engine/WorkflowCatalog';
import { capabilityReport, type CapabilityReport } from '@engine/WorkflowCapabilities';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';
import { requiresSignature } from '@/hub/HubSignature';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';
import { OFFICIAL_HUB } from '@/hub/officialHub';
import { findLinkableCopy, hubRefOf, withHubIdentifiers } from '@/hub/HubSubworkflows';
import { subworkflowSteps } from '@engine/SubworkflowContract';
import { LOCAL_NAMESPACE, isCoreGroup, namespaceOfHub } from '@/plugin/PluginKeys';

/** The permissions a catalog item lists, when it lists readable ones. */
function offerPermissions(raw: unknown): { permissions?: PluginPermissions | null } {
  if (raw === undefined) return {};
  if (raw === null) return { permissions: null };
  try {
    return { permissions: parsePluginPermissions(raw) };
  } catch {
    return {};
  }
}

/** A hub that offers a plugin someone needs, as the install dialog lists it. */
export interface HubPluginOffer {
  hubId: string;
  hubName: string;
  identifier: string;
  name: string;
  /** What it's installed as: `<hub namespace>/<group>`. */
  key: string;
  version?: string;
  author?: string;
  /** The hub's items must be signed (Tipeline Hub, or a hub given signing keys). */
  signed: boolean;
  /** Offered by the workflow's own hub. */
  sameHub: boolean;
  /** What the plugin declares it needs, as the hub lists it: null when it declares nothing. */
  permissions?: PluginPermissions | null;
  /** Why the organization's policy doesn't allow it (an app install plan fills this in). */
  blockedByPolicy?: string;
}

/** An installed plugin a workflow's steps will use, and where it came from. */
export interface PluginUse {
  /** As the workflow names it: plain (`gmail`) or a key. */
  group: string;
  key: string;
  pluginName: string;
  pluginIdentifier: string;
  /** The hub it came from; absent when it was added by hand. */
  sourceHubName?: string;
  /** It came from the workflow's own hub. */
  sameHub: boolean;
}

/** A plugin a hub workflow needs that this Core can't run yet. */
export interface MissingPlugin {
  /** As the workflow names it: plain (`gmail`) or a key. */
  group: string;
  /** The installed plugin it resolves to (every state but notInstalled and ambiguous). */
  key?: string;
  /**
   * notInstalled; disabled (turned off); missing (its folder is gone); notLoaded
   * (installed and on, but Core hasn't loaded it: a restart picks it up); ambiguous
   * (several plugins with this group are installed, none from the workflow's hub or
   * Tipeline Hub: pick one, from `installed`); choice (one is installed, `key`, but a hub
   * that comes before it offers its own, `hubPlugin`: install that or use `installed`).
   */
  state: 'notInstalled' | 'disabled' | 'missing' | 'notLoaded' | 'ambiguous' | 'choice';
  pluginName?: string;
  /** The installed plugin's identifier (disabled, missing, notLoaded), e.g. to turn it on. */
  pluginIdentifier?: string;
  /** notInstalled: the preselected offer, i.e. hubPlugins[0]. */
  hubPlugin?: HubPluginOffer;
  /**
   * notInstalled: every enabled hub that offers it, so people pick which one they install.
   * The workflow's own hub first, then Tipeline Hub, then signed hubs, then the rest.
   */
  hubPlugins?: HubPluginOffer[];
  /** ambiguous: the installed plugins with this group. */
  installed?: PluginUse[];
  /**
   * Filled in by an app's plan (HubAppPlan): the installed plugin's declared permissions
   * (null: declares none, full access), why the organization's policy doesn't allow it, and
   * the workflows that use it.
   */
  permissions?: PluginPermissions | null;
  blockedByPolicy?: string;
  usedBy?: string[];
}

/** What installing a hub workflow would bring, read from its file before anything is installed. */
export interface HubTaskPreview {
  hubId: string;
  hubName: string;
  itemIdentifier: string;
  name: string;
  description?: string;
  version: string;
  inputs: WorkflowInput[];
  outputs?: WorkflowOutput[];
  /** Run by other workflows for its data; the assistant never proposes it as a run. */
  helper?: true;
  missingPlugins: MissingPlugin[];
  /** The installed plugins its steps will use, each with where it came from. */
  usesPlugins: PluginUse[];
  /** What the workflow can do once installed, for the confirm-before-install dialog. */
  capabilities: CapabilityReport;
  /**
   * The workflows of the same hub it calls (`hub:` steps), at any depth, and what installing
   * it does with each: uses the one installed from the hub, links an identical copy installed
   * from a file, or installs it too. `notOnHub`: the hub doesn't list it (install fails).
   */
  subworkflows?: HubSubworkflowPreview[];
}

export interface HubSubworkflowPreview {
  hubIdentifier: string;
  name: string;
  state: 'installed' | 'link' | 'install' | 'notOnHub';
  /** The installed workflow it uses or links. */
  identifier?: string;
}

// Catalogs change rarely; the agent searches on every request.
const CATALOG_TTL_MS = 5 * 60_000;
// Previews read the workflow's file, which for a remote hub is a download.
const PREVIEWS_PER_SEARCH = 3;

/**
 * Workflows on the enabled hubs that aren't installed yet, for the agent's search,
 * and the install preview its proposal card shows. Hub catalogs are cached for a
 * few minutes and previews by item version; a hub that can't be reached is skipped.
 */
export class HubWorkflowCatalog {
  private static catalogs = new Map<string, { at: number; items: HubCatalogItem[] }>();
  private static previews = new Map<
    string,
    Omit<HubTaskPreview, 'missingPlugins' | 'usesPlugins' | 'capabilities'> & { groups: string[]; actions: any[]; source: any }
  >();

  /**
   * A hub's catalog, cached for the assistant's searches. `fresh` reads it again: an install
   * preview must match what the Hub page shows, not a list from a few minutes ago.
   */
  private static async catalog(hub: Hub, fresh = false): Promise<HubCatalogItem[]> {
    OrganizationPolicy.assertHubAllowed(hub, requiresSignature(hub));
    const cached = this.catalogs.get(hub.id);
    if (!fresh && cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.items;
    const items = await HubProviderFactory.getProvider(hub).fetchCatalog(hub);
    this.catalogs.set(hub.id, { at: Date.now(), items });
    return items;
  }

  /** Hub workflows not installed from that hub yet. Their inputs are filled in by `withInputs`. */
  static async uninstalledWorkflows(): Promise<{ workflows: WorkflowSummary[]; unreachableHubs: string[] }> {
    // Hubs the organization doesn't allow aren't searched (nor reported as unreachable).
    const hubs = (await HubService.listEnabled()).filter((hub) => !OrganizationPolicy.hubProblem(hub, requiresSignature(hub)));
    if (hubs.length === 0) return { workflows: [], unreachableHubs: [] };

    const installed = new Set(
      ((await TaskService.getAll()) as any[])
        .filter((task) => task.hub_id && task.hub_task_identifier)
        .map((task) => `${task.hub_id}:${task.hub_task_identifier}`)
    );

    const workflows: WorkflowSummary[] = [];
    const unreachableHubs: string[] = [];
    const results = await Promise.allSettled(hubs.map((hub) => this.catalog(hub)));
    results.forEach((result, index) => {
      const hub = hubs[index];
      if (result.status === 'rejected') {
        unreachableHubs.push(hub.name);
        return;
      }
      for (const item of result.value) {
        if (item.type !== 'task' || installed.has(`${hub.id}:${item.identifier}`)) continue;
        const description = descriptionSummary(item.description ?? '');
        workflows.push({
          identifier: hubWorkflowId(hub.id, item.identifier),
          name: item.name,
          ...(description ? { description } : {}),
          inputs: [],
          hub: { id: hub.id, name: hub.name, itemIdentifier: item.identifier, version: item.version },
        });
      }
    });
    return { workflows, unreachableHubs };
  }

  /**
   * Fills in the inputs of the first few hub workflows in a search result, so the
   * model can read values for them as it does for installed ones. A workflow
   * whose file can't be read keeps an empty list.
   */
  static async withInputs(workflows: WorkflowSummary[]): Promise<WorkflowSummary[]> {
    let budget = PREVIEWS_PER_SEARCH;
    return await Promise.all(
      workflows.map(async (workflow) => {
        if (!workflow.hub || budget <= 0) return workflow;
        budget--;
        try {
          const preview = await this.readItem(workflow.hub.id, workflow.hub.itemIdentifier);
          return {
            ...workflow,
            inputs: preview.inputs,
            ...(preview.outputs?.length ? { outputs: preview.outputs } : {}),
            ...(preview.helper ? { helper: preview.helper } : {}),
          };
        } catch {
          return workflow;
        }
      })
    );
  }

  private static async readItem(hubId: string, itemIdentifier: string, fresh = false) {
    const hub = await HubService.getById(hubId);
    if (!hub) throw new Error(`Hub "${hubId}" not found`);
    const item = (await this.catalog(hub, fresh)).find((i) => i.type === 'task' && i.identifier === itemIdentifier);
    if (!item) throw new Error(`Workflow "${itemIdentifier}" not found on hub "${hub.name}"`);

    const key = `${hub.id}:${item.identifier}:${item.version}`;
    const cached = this.previews.get(key);
    if (cached) return cached;

    const filePath = await HubProviderFactory.getProvider(hub).fetchFile(hub, item);
    let source: any;
    try {
      source = Parser.importFromFile(filePath);
    } finally {
      removeHubDownload(hub, filePath);
    }
    const description = descriptionSummary(source?.description ?? item.description ?? '');
    const preview = {
      hubId: hub.id,
      hubName: hub.name,
      itemIdentifier: item.identifier,
      name: source?.name ?? item.name,
      ...(description ? { description } : {}),
      version: item.version,
      inputs: workflowInputs(source),
      outputs: workflowOutputs(source),
      ...(source?.helper === true ? { helper: true as const } : {}),
      groups: actionGroups(source?.pipeline?.actions ?? []),
      actions: source?.pipeline?.actions ?? [],
      source,
    };
    this.previews.set(key, preview);
    return preview;
  }

  /** The workflow's inputs, what it can do, and which of its plugins this Core is missing and where to get them. */
  static async preview(hubId: string, itemIdentifier: string): Promise<HubTaskPreview> {
    const { groups, actions, source, ...preview } = await this.readItem(hubId, itemIdentifier, true);
    // Worked out on each preview, not cached: its sub-workflows may be installed since.
    const subworkflows = await this.subworkflows(hubId, itemIdentifier, source);
    const { missingPlugins, usesPlugins } = await this.pluginStatus([...groups, ...subworkflows.groups], hubId);
    const capabilities = await capabilityReport(subworkflows.resolved, subworkflows.loadWorkflow);
    return {
      ...preview,
      missingPlugins,
      usesPlugins,
      capabilities,
      ...(subworkflows.list.length ? { subworkflows: subworkflows.list } : {}),
    };
  }

  /**
   * What installing a hub workflow would do with the workflows it calls by `hub:` reference,
   * the plugin groups of the ones it would install, and its source with those steps resolved
   * (one to install reads as `planned:<id>`, which `loadWorkflow` knows) for its capabilities.
   */
  private static async subworkflows(hubId: string, rootRef: string, rootSource: any) {
    const list: HubSubworkflowPreview[] = [];
    const groups: string[] = [];
    const planned = new Map<string, any>();
    const identifiers = new Map<string, string>();

    const walk = async (source: any, seen: string[]) => {
      for (const { action } of subworkflowSteps(source)) {
        const ref = hubRefOf(action);
        if (!ref || seen.includes(ref) || list.some((s) => s.hubIdentifier === ref)) continue;
        const installed: any = await TaskService.getByHubRef(hubId, ref);
        if (installed) {
          list.push({ hubIdentifier: ref, name: installed.name, state: 'installed', identifier: installed.identifier });
          identifiers.set(ref, installed.identifier);
          continue;
        }
        let child: Awaited<ReturnType<typeof HubWorkflowCatalog.readItem>>;
        try {
          child = await this.readItem(hubId, ref);
        } catch {
          list.push({ hubIdentifier: ref, name: ref, state: 'notOnHub' });
          continue;
        }
        const copy = await findLinkableCopy(child.source);
        if (copy) {
          list.push({ hubIdentifier: ref, name: child.name, state: 'link', identifier: copy.identifier });
          identifiers.set(ref, copy.identifier);
          continue;
        }
        list.push({ hubIdentifier: ref, name: child.name, state: 'install' });
        groups.push(...child.groups);
        planned.set(ref, child.source);
        await walk(child.source, [...seen, ref]);
      }
    };
    await walk(rootSource, [rootRef]);

    const resolve = (source: any) => withHubIdentifiers(source ?? {}, (ref) => identifiers.get(ref) ?? `planned:${ref}`);
    const loadWorkflow = async (identifier: string) => {
      if (identifier.startsWith('planned:')) {
        const source = planned.get(identifier.slice('planned:'.length));
        return source ? resolve(source) : null;
      }
      const record: any = await TaskService.getByIdentifier(identifier);
      if (!record?.source) return null;
      try {
        const source = JSON.parse(record.source);
        return { ...source, name: source.name ?? record.name };
      } catch {
        return null;
      }
    };
    return { list, groups, resolved: resolve(rootSource), loadWorkflow };
  }

  /** A hub workflow's file as read for its preview: name, steps and the action groups they use. */
  static async workflowFile(hubId: string, itemIdentifier: string) {
    const { name, actions, groups, source, version } = await this.readItem(hubId, itemIdentifier);
    return { name, actions, groups, source, version };
  }

  /**
   * For each plugin group the workflow uses, the installed plugin it resolves to (PluginKeys:
   * the workflow's hub's own, else Tipeline Hub's, else the only one), and what's missing:
   * not installed (with the hubs that offer it), off, gone, not loaded yet, or ambiguous.
   */
  static async pluginStatus(groups: string[], fromHubId: string): Promise<{ missingPlugins: MissingPlugin[]; usesPlugins: PluginUse[] }> {
    const hub = await HubService.getById(fromHubId);
    const hubNamespace = hub ? namespaceOfHub(hub) : null;
    const installed = ((await PluginService.getAll()) as any[]).filter((plugin) => isPluginKey(plugin.group));
    const keys = installed.map((plugin) => plugin.group);
    const use = (group: string, plugin: any): PluginUse => ({
      group,
      key: plugin.group,
      pluginName: plugin.name ?? plainGroup(plugin.group),
      pluginIdentifier: plugin.identifier,
      ...(plugin.hub_name ? { sourceHubName: plugin.hub_name } : {}),
      sameHub: !!hubNamespace && splitPluginKey(plugin.group).namespace === hubNamespace,
    });

    // How early a plugin comes for this workflow: its hub's own, Tipeline Hub's, then the rest.
    const rank = (key: string) => {
      const namespace = splitPluginKey(key).namespace;
      return namespace === hubNamespace ? 0 : namespace === 'tipeline' ? 1 : 2;
    };
    const missingPlugins: MissingPlugin[] = [];
    const usesPlugins: PluginUse[] = [];
    for (const group of [...new Set(groups)]) {
      if (!isPluginKey(group) && isCoreGroup(group)) continue;
      const key = resolvePluginGroup(group, keys, { hubNamespace });
      const record = key ? installed.find((plugin) => plugin.group === key) : undefined;
      if (!key || !record) {
        const same = installed.filter((plugin) => plainGroup(plugin.group) === plainGroup(group));
        if (!isPluginKey(group) && same.length > 1) {
          const offers = (await this.findHubPlugins(group, fromHubId)).filter((offer) => !keys.includes(offer.key));
          missingPlugins.push({
            group,
            state: 'ambiguous',
            installed: same.map((plugin) => use(group, plugin)),
            ...(offers.length ? { hubPlugin: offers[0], hubPlugins: offers } : {}),
          });
          continue;
        }
        const offers = await this.findHubPlugins(group, fromHubId);
        missingPlugins.push({ group, state: 'notInstalled', ...(offers.length ? { hubPlugin: offers[0], hubPlugins: offers } : {}) });
        continue;
      }
      // A hub that comes before the installed plugin (the workflow's own, then Tipeline Hub)
      // offers its own: the person chooses, instead of the installed one being used silently.
      if (!isPluginKey(group)) {
        const better = (await this.findHubPlugins(group, fromHubId)).filter(
          (offer) => !keys.includes(offer.key) && rank(offer.key) < rank(key)
        );
        if (better.length) {
          const same = installed.filter((plugin) => plainGroup(plugin.group) === plainGroup(group));
          missingPlugins.push({
            group,
            key,
            state: 'choice',
            pluginName: record.name ?? plainGroup(key),
            hubPlugin: better[0],
            hubPlugins: better,
            installed: same.map((plugin) => use(group, plugin)),
          });
          continue;
        }
      }
      usesPlugins.push(use(group, record));
      if (PluginActionRegistry[key]) continue;
      missingPlugins.push({
        group,
        key,
        state: record.status === 'missing' ? 'missing' : !record.enabled ? 'disabled' : 'notLoaded',
        pluginName: record.name ?? plainGroup(key),
        pluginIdentifier: record.identifier,
      });
    }
    return { missingPlugins, usesPlugins };
  }

  /** The plugins a workflow needs that this Core can't run yet (see pluginStatus). */
  static async missingPlugins(groups: string[], fromHubId: string): Promise<MissingPlugin[]> {
    return (await this.pluginStatus(groups, fromHubId)).missingPlugins;
  }

  /** Orders hubs for offering a plugin: the workflow's own, Tipeline Hub, signed hubs, the rest. */
  static offerOrder(hubs: Hub[], fromHubId: string): Hub[] {
    const rank = (hub: Hub) => (hub.id === fromHubId ? 0 : hub.id === OFFICIAL_HUB.id ? 1 : requiresSignature(hub) ? 2 : 3);
    return hubs
      .map((hub, index) => ({ hub, index }))
      .sort((a, b) => rank(a.hub) - rank(b.hub) || a.index - b.index)
      .map(({ hub }) => hub);
  }

  /**
   * The enabled hubs that offer a plugin for `group`. A key (`acme/gmail`) is only offered by
   * the hub with that namespace; `local/…` by none.
   */
  private static async findHubPlugins(group: string, fromHubId: string): Promise<HubPluginOffer[]> {
    const { namespace: wanted, group: plain } = splitPluginKey(group);
    if (wanted === LOCAL_NAMESPACE) return [];
    const hubs = this.offerOrder(await HubService.listEnabled(), fromHubId).filter(
      (hub) => !wanted || namespaceOfHub(hub) === wanted
    );
    const found = await Promise.all(
      hubs.map(async (hub): Promise<HubPluginOffer | null> => {
        try {
          // Fresh, like the preview: the list must match what the Hub page shows.
          const item = (await this.catalog(hub, true)).find((i) => i.type === 'plugin' && i.group === plain);
          if (!item) return null;
          return {
            hubId: hub.id,
            hubName: hub.name,
            identifier: item.identifier,
            name: item.name,
            key: pluginKey(namespaceOfHub(hub), plain),
            ...(item.version ? { version: item.version } : {}),
            ...(item.author ? { author: item.author } : {}),
            signed: requiresSignature(hub),
            sameHub: hub.id === fromHubId,
            ...offerPermissions(item.permissions),
          };
        } catch {
          return null; // An unreachable hub can't offer the plugin.
        }
      })
    );
    return found.filter((offer): offer is HubPluginOffer => offer !== null);
  }

  /** Drops cached catalogs, e.g. after a hub's settings change. */
  static clear() {
    this.catalogs.clear();
    this.previews.clear();
  }
}
