import fs from 'fs';
import path from 'path';
import { extractArchive } from '@utils/safeArchive';
import semver from 'semver';
import { Parser } from '@utils/Parser';
import { addActionsIdentifiers } from '@utils/ActionIdentifiers';
import { TaskValidator } from '@validation/TaskValidation';
import { HubService } from '@database/services/HubService';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import { PluginService } from '@database/services/PluginService';
import { PluginLoader, PLUGINS_DIR, PLUGIN_STAGING_DIR } from '@/plugin/PluginLoader';
import { hubPluginPath } from '@/plugin/hubPluginPath';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { removeHubDownload } from '@/hub/RemoteHubProvider';
import { installPluginDependencies } from '@/hub/pluginDependencies';
import { AssetService, type AssetKind } from '@/asset/AssetService';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem, HubCatalogItemType, HubProvider } from '@/hub/HubProvider';
import { splitAppDocument } from '@utils/appDocument';
import { forEachStep, namespaceOfHub, pinActions, type PinContext } from '@/plugin/PluginKeys';
import { readPluginManifest, type PluginManifest } from '@/plugin/PluginManifest';
import {
  isPluginKey,
  parsePluginPermissions,
  permissionItemText,
  plainGroup,
  pluginKey,
  samePluginPermissions,
  widerPluginPermissions,
  type PluginPermissions,
} from '@tipeline/utils';
import { HubUpdateEventService, type HubAttention, type HubEventItem } from '@database/services/HubUpdateEventService';
import { checkHubFileVersion, hubUpdateState, HubUpdateHeldError, type HubUpdateState } from '@/hub/HubUpdatePolicy';
import { appUpdateChanges, workflowUpdateChanges } from '@/hub/HubUpdatePreview';
import { capabilityReport } from '@engine/WorkflowCapabilities';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';
import { requiresSignature } from '@/hub/HubSignature';
import {
  assertHubCallsUseHubRefs,
  appRunRunnables,
  callerProblems,
  describeCallerProblems,
  findLinkableCopy,
  planHubSubworkflows,
} from '@/hub/HubSubworkflows';
import { runnableContract } from '@engine/SubworkflowContract';
import {
  describeProblems,
  pluginUpdateProblems,
  pluginUsage,
  type PluginDefinition,
  type PluginStepProblem,
} from '@/hub/PluginUpdateCheck';

async function getHubAndItem(hubId: string, itemIdentifier: string, type: HubCatalogItemType) {
  const hub = await HubService.getById(hubId);
  if (!hub) throw new Error(`Hub "${hubId}" not found`);
  OrganizationPolicy.assertHubAllowed(hub, requiresSignature(hub));

  const provider = HubProviderFactory.getProvider(hub);
  const catalog = await provider.fetchCatalog(hub);
  const item = catalog.find((i) => i.type === type && i.identifier === itemIdentifier);
  if (!item) throw new Error(`${type} "${itemIdentifier}" not found on hub "${hub.name}"`);

  return { hub, provider, item, catalog };
}

function packageJsonVersion(dir: string): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

/**
 * Where a hub's plugin lives: `plugins/hubs/<hub id>/<catalog identifier>`. Both parts end
 * up in a path, so anything that isn't a plain folder name (`..`, slashes) is refused.
 */
function hubPluginDir(hub: Hub, item: HubCatalogItem): string {
  try {
    return hubPluginPath(PLUGINS_DIR, hub.id, item.identifier);
  } catch (err: any) {
    throw new Error(`${err.message} (hub "${hub.name}")`);
  }
}

/**
 * A plugin is installed under its key, `<hub namespace>/<group>` (see PluginKeys), so
 * plugins with the same group from different hubs live side by side. Refuses when another
 * plugin, one whose folder still exists, already has the key: two items on the same hub
 * with the same group. `ownDir` is the folder being replaced, which may keep it.
 */
async function checkGroupFree(hub: Hub, item: HubCatalogItem, group: string, ownDir: string | undefined) {
  const key = pluginKey(namespaceOfHub(hub), group);
  const owner = await PluginService.getByGroup(key);
  if (!owner || owner.path === ownDir || !fs.existsSync(owner.path)) return;
  throw new Error(
    `Can't install "${item.name ?? item.identifier}" from hub "${hub.name}": its actions are named "${key}.…", ` +
      `and the plugin "${owner.name ?? key}", already installed from this hub, uses that name. ` +
      `A hub can have only one plugin per group.`
  );
}

/**
 * What the hub catalog showed people before install must be what the package declares: a
 * package that says otherwise isn't installed. A catalog that lists none checks nothing.
 */
function checkDeclaredPermissions(hub: Hub, item: HubCatalogItem, manifest: PluginManifest | null) {
  if (item.permissions === undefined) return;
  let listed: PluginPermissions | null = null;
  try {
    listed = item.permissions === null ? null : parsePluginPermissions(item.permissions);
  } catch (err: any) {
    throw new Error(`Hub "${hub.name}" lists permissions for "${item.identifier}" that Tipeline can't read: ${err.message}`);
  }
  if (!samePluginPermissions(listed, manifest?.permissions ?? null)) {
    throw new Error(
      `Plugin "${item.identifier}" declares other permissions than hub "${hub.name}" shows for it, so it wasn't installed. ` +
        `Ask the hub's owner to publish it again.`
    );
  }
}

export interface HubInstallOptions {
  /**
   * Which plugin a plain group means, by group (`{ gmail: 'acme/gmail' }`), when the person
   * picked one in the install dialog. Otherwise the resolution rules decide (PluginKeys).
   */
  pluginChoices?: Record<string, string>;
  /**
   * Install the hub's own copy of a workflow another one calls (or an app uses) even when
   * the same workflow, unedited, is installed from a file. Otherwise that copy is linked to
   * the hub instead (see HubSubworkflows.findLinkableCopy).
   */
  separateCopies?: boolean;
}

/**
 * The plugins an installed workflow is pinned to, by plain group, so an update keeps using
 * the same ones even if a hub later offers another plugin with that group.
 */
function pinnedChoices(source: unknown): Record<string, string> {
  const choices: Record<string, string> = {};
  try {
    const parsed = typeof source === 'string' ? JSON.parse(source) : source;
    forEachStep((parsed as any)?.pipeline?.actions, (step) => {
      if (isPluginKey(step.group)) choices[plainGroup(step.group)] = step.group;
    });
  } catch {
    // Nothing pinned to keep.
  }
  return choices;
}

function eventItem(type: HubCatalogItemType, record: any): HubEventItem {
  return {
    type,
    identifier: record.identifier,
    name: record.name,
    hubName: record.hub_name,
    fromVersion: record.version,
  };
}

function attentionFor(state: HubUpdateState, version: string): HubAttention | null {
  if (state === 'major') return { kind: 'major_waiting', toVersion: version };
  if (state === 'older') return { kind: 'older_listed', toVersion: version };
  if (state === 'available') return { kind: 'update_available', toVersion: version };
  return null;
}

interface HubUpdateOptions {
  /** Started by the hourly check rather than by the user: a major version has to wait. */
  automatic?: boolean;
}

export type HubCheckResult = { id: string; name: string; ok: boolean; items?: number; error?: string };

/**
 * A workflow version that can do more than the installed one (runs programs, writes files,
 * connects to servers… that it didn't before) never installs by itself: like a plugin that
 * asks for more, it waits for the user's review. What its steps already did can change within
 * a capability without a review; a new capability can't.
 */
async function holdIfItCanDoMore(
  record: { name: string; source: unknown },
  next: unknown,
  version: string,
  loadWorkflow?: (identifier: string) => Promise<any>
) {
  // `loadWorkflow` also reads the sub-workflows the update would install or update.
  const [before, after] = await Promise.all([capabilityReport(record.source), capabilityReport(next, loadWorkflow)]);
  const had = new Set(before.capabilities.map((c) => c.capability));
  const added = after.capabilities.filter((c) => !had.has(c.capability));
  if (!added.length) return;
  throw new HubUpdateHeldError(
    'permissions',
    version,
    `Version ${version} of "${record.name}" can do more than the installed one, so it waits for your review:\n` +
      added.map((c) => `  ${c.capability}: ${c.steps.map((step) => step.label).join(', ')}`).join('\n'),
    [],
    added.map((c) => ({ kind: 'capability' as const, capability: c.capability }))
  );
}

export class HubSyncService {
  /**
   * Copies a catalog item's image into the installed entity's own asset
   * storage, so the thumbnail persists locally after install instead of
   * depending on the hub still being reachable. A local-folder hub's image
   * arrives already inlined as base64 (see LocalFolderHubProvider.fetchCatalog);
   * a remote hub's image is a URL that still needs downloading.
   */
  private static async copyItemImage(
    kind: AssetKind,
    identifier: string,
    hub: Hub,
    provider: HubProvider,
    item: HubCatalogItem
  ): Promise<string | undefined> {
    if (!item.image) return undefined;
    try {
      if (item.image.startsWith('data:')) {
        return AssetService.saveImage(kind, identifier, item.image);
      }
      const filePath = await provider.fetchImageFile(hub, item);
      return filePath ? AssetService.saveImageFromFile(kind, identifier, filePath) : undefined;
    } catch (err: any) {
      console.error(`[HubSyncService] Failed to copy image for "${item.identifier}":`, err.message ?? err);
      return undefined;
    }
  }

  // ---------------------------------------------------------------------
  // Task
  // ---------------------------------------------------------------------

  /**
   * Reads and checks a hub workflow. Its plain plugin groups are pinned to installed plugins
   * first (PluginKeys: the hub's own, else Tipeline Hub's, else the only one, or `pin.choices`),
   * so the steps are checked against, and stored with, the exact plugin they'll run with.
   */
  private static async fetchAndValidateTask(hub: Hub, item: HubCatalogItem, pin: PinContext = {}) {
    const filePath = await HubProviderFactory.getProvider(hub).fetchFile(hub, item);
    let rawTask: unknown;
    try {
      rawTask = Parser.importFromFile(filePath);
    } finally {
      removeHubDownload(hub, filePath);
    }
    const validatedTask = TaskValidator.validateFormat(rawTask) as any;
    assertHubCallsUseHubRefs(validatedTask, hub, validatedTask.name ?? item.identifier);

    // Every action needs a unique identifier within its block before it's ever
    // persisted — pipeline_action rows are keyed on (block_id, identifier), and
    // hub-sourced actions don't carry one. Same step Core.taskInstall performs
    // for local file installs.
    if (validatedTask.pipeline?.actions) {
      validatedTask.pipeline.actions = addActionsIdentifiers(validatedTask.pipeline.actions);
    }

    const { unresolved } = await pinActions(validatedTask.pipeline?.actions, { hubNamespace: namespaceOfHub(hub), ...pin });
    if (unresolved.length) {
      throw new Error(
        `Can't install workflow "${validatedTask.name ?? item.identifier}" from hub "${hub.name}": it needs ` +
          unresolved.map((group) => `the "${group}" plugin`).join(', ') +
          `, which ${unresolved.length > 1 ? "aren't" : "isn't"} installed. Install ${unresolved.length > 1 ? 'them' : 'it'} first ` +
          `(the Hub page offers it from the hubs that have it, or: tipeline hub install plugin <hub> <plugin>).`
      );
    }

    const actionTypeErrors = await TaskValidator.validateActionTypes(validatedTask.pipeline?.actions ?? [], undefined, {
      params: true,
    });
    if (actionTypeErrors.length > 0) {
      throw new Error(`Cannot install task "${item.identifier}" from hub "${hub.name}": ${actionTypeErrors.join('; ')}`);
    }

    // A workflow that can do what the organization's policy doesn't allow isn't installed or updated.
    if (OrganizationPolicy.deniedCapabilities().length) {
      const report = await capabilityReport(validatedTask);
      OrganizationPolicy.assertCapabilitiesAllowed(
        `Workflow "${validatedTask.name ?? item.identifier}"`,
        report.capabilities.map((c) => c.capability)
      );
    }

    return validatedTask;
  }

  static async installTask(hubId: string, itemIdentifier: string, options: HubInstallOptions = {}) {
    const { hub, provider, item, catalog } = await getHubAndItem(hubId, itemIdentifier, 'task');
    const existing = await TaskService.getByHubRef(hub.id, item.identifier);
    if (existing) throw new Error(`Workflow "${item.identifier}" is already installed from hub "${hub.name}"`);

    const validatedTask = await this.fetchAndValidateTask(hub, item, { choices: options.pluginChoices });
    // The workflows it calls: checked (all of them) before any is written, then written first.
    const plan = await planHubSubworkflows({
      hub,
      catalog,
      root: { ref: item.identifier, name: validatedTask.name ?? item.identifier, task: validatedTask },
      verb: 'install',
      fetch: (child) => this.fetchAndValidateTask(hub, child, { choices: options.pluginChoices }),
      install: (child, task) => this.saveHubTask(hub, provider, child, task),
      update: (identifier) => this.updateTask(identifier, { acceptBreaking: true }),
      separateCopies: options.separateCopies,
    });
    return await this.saveHubTask(hub, provider, item, await plan.apply());
  }

  /** Saves a checked hub workflow (its hub steps resolved already) as a new installed workflow. */
  private static async saveHubTask(hub: Hub, provider: HubProvider, item: HubCatalogItem, validatedTask: any) {
    const installed = await TaskService.installFromHub({
      name: validatedTask.name,
      description: validatedTask.description,
      author: validatedTask.author,
      version: validatedTask.version ?? item.version,
      platform: validatedTask.platform,
      tags: validatedTask.tags,
      source: JSON.stringify(validatedTask),
      hub_id: hub.id,
      hub_task_identifier: item.identifier,
      hub_version: item.version,
    });

    const image = await this.copyItemImage('tasks', installed.identifier, hub, provider, item);
    return image ? await TaskService.updateImage(installed.identifier, image) : installed;
  }

  /**
   * Installed workflows and apps that call this one and that the new version would no longer
   * fit hold the update back, whoever started it, until the user installs it anyway
   * (`acceptBreaking`), as plugin updates do.
   */
  static async updateTask(
    taskIdentifier: string,
    { automatic = false, acceptBreaking = false }: HubUpdateOptions & { acceptBreaking?: boolean } = {}
  ) {
    const record = await TaskService.getByIdentifier(taskIdentifier);
    if (!record || record.source_type !== 'hub' || !record.hub_id || !record.hub_task_identifier) {
      throw new Error(`Workflow "${taskIdentifier}" is not installed from a hub`);
    }

    try {
      const { hub, item, catalog } = await getHubAndItem(record.hub_id, record.hub_task_identifier, 'task');
      if (hubUpdateState(record.version, item.version) === 'current') return record;
      // Keeps the plugins it was pinned to; a plugin it starts using is resolved as on install.
      const choices = pinnedChoices(record.source);
      const validatedTask = await this.fetchAndValidateTask(hub, item, { choices });
      const version = validatedTask.version ?? item.version;
      checkHubFileVersion(record.name, record.version, validatedTask.version, automatic);

      // Its hub references, resolved again: an unchanged one finds the same installed workflow.
      const plan = await planHubSubworkflows({
        hub,
        catalog,
        root: { ref: item.identifier, name: record.name, task: validatedTask, identifier: taskIdentifier },
        verb: 'update',
        fetch: (child) => this.fetchAndValidateTask(hub, child, { choices }),
        install: (child, task) => this.saveHubTask(hub, HubProviderFactory.getProvider(hub), child, task),
        update: (identifier) => this.updateTask(identifier, { automatic, acceptBreaking: true }),
      });
      if (automatic) await holdIfItCanDoMore(record, plan.preview, version, plan.loadWorkflow);

      if (!acceptBreaking) {
        const problems = await callerProblems(taskIdentifier, record.name, validatedTask);
        if (problems.length) {
          const workflows = new Set(problems.filter((p) => p.caller.type === 'task').map((p) => p.caller.identifier)).size;
          const apps = new Set(problems.filter((p) => p.caller.type === 'app').map((p) => p.caller.identifier)).size;
          const what = [workflows && `${workflows} workflow(s)`, apps && `${apps} app(s)`].filter(Boolean).join(' and ');
          throw new HubUpdateHeldError(
            'breaks',
            version,
            `Version ${version} of "${record.name}" would break ${what}, so it wasn't installed:\n${describeCallerProblems(problems)}`,
            problems
          );
        }
      }

      const resolved = await plan.apply();
      const updated = await TaskService.markSynced(taskIdentifier, item.version, JSON.stringify(resolved));
      await HubUpdateEventService.recordUpdated(eventItem('task', record), updated?.version, !automatic);
      return updated;
    } catch (err) {
      // Applies whether this came from the manual "Update now" button or the
      // background poll — either way, a failed fetch/apply means the hub side
      // of this task is unhealthy right now, not just "no update available."
      await this.noteUpdateProblem(eventItem('task', record), TaskService, err);
      throw err;
    }
  }

  // ---------------------------------------------------------------------
  // App
  // ---------------------------------------------------------------------

  /**
   * Replaces an app's `workflows: { alias: { hub: <item> } }` entries with installed
   * workflows from the same hub, kept as `{ hub, identifier }`: one already installed from it
   * is reused, an identical unedited copy installed from a file is linked to the hub, any
   * other is installed now. Each workflow must take the inputs and return the outputs the
   * app's runnables use: an installed one that doesn't is updated from the hub first, and the
   * app is refused when even the hub's version doesn't. Everything is checked before
   * anything is written, so a broken app or a missing workflow installs nothing.
   */
  private static async resolveHubWorkflows(hub: Hub, rawApp: any, options: HubInstallOptions = {}): Promise<any> {
    const declared: Record<string, any> = rawApp?.workflows && typeof rawApp.workflows === 'object' ? rawApp.workflows : {};
    const refs = Object.entries(declared).filter(([, ref]) => ref && typeof ref === 'object' && typeof ref.hub === 'string');
    if (!refs.length) return rawApp;

    const withIdentifiers = (resolved: Record<string, string>) => ({
      ...rawApp,
      workflows: Object.fromEntries(
        Object.entries(declared).map(([alias, ref]) =>
          alias in resolved ? [alias, { hub: ref.hub, identifier: resolved[alias] }] : [alias, ref]
        )
      ),
    });
    splitAppDocument(withIdentifiers(Object.fromEntries(refs.map(([alias]) => [alias, 'pending']))));

    const catalog = await HubProviderFactory.getProvider(hub).fetchCatalog(hub);
    for (const [alias, ref] of refs) {
      if (!catalog.some((i) => i.type === 'task' && i.identifier === ref.hub)) {
        throw new Error(`Workflow "${ref.hub}" (used by "${alias}") is not on hub "${hub.name}"`);
      }
    }

    // What each alias will be: reused, updated, linked or installed. Checked first, written after.
    const runnables = appRunRunnables(rawApp);
    const appName = rawApp?.name ?? 'the app';
    const plans: Record<string, { kind: 'reuse' | 'update' | 'link' | 'install'; identifier?: string; ref: string }> = {};
    for (const [alias, ref] of refs) {
      const item = catalog.find((i) => i.type === 'task' && i.identifier === ref.hub)!;
      const uses = runnables.filter((r) => r.runnable.workflow === alias);
      const problems = (source: unknown, name: string) =>
        uses.flatMap(({ page, name: runnable, runnable: r }) =>
          runnableContract(r, source, `"${name}"`).map(
            (issue) => `  page "${page.name ?? page.id}", runnable "${runnable}": ${issue.message}`
          )
        );

      const existing: any = await TaskService.getByHubRef(hub.id, ref.hub);
      if (existing) {
        const now = problems(existing.source, existing.name);
        if (!now.length) {
          plans[alias] = { kind: 'reuse', identifier: existing.identifier, ref: ref.hub };
          continue;
        }
        const latest = await this.fetchAndValidateTask(hub, item, { choices: options.pluginChoices });
        const still = problems(latest, existing.name);
        if (still.length || hubUpdateState(existing.version, latest.version ?? item.version) === 'current') {
          throw new Error(
            `Can't install "${appName}" from hub "${hub.name}": it doesn't fit "${existing.name}"` +
              `${still.length ? `, even in the hub's version ${latest.version ?? item.version}` : TaskService.hubEdited(existing) ? ' (your installed copy was changed)' : ''}:\n` +
              (still.length ? still : now).join('\n')
          );
        }
        const broken = await callerProblems(existing.identifier, existing.name, latest);
        if (broken.length) {
          throw new Error(
            `Can't install "${appName}" from hub "${hub.name}": it needs a newer version of "${existing.name}", ` +
              `which would break other workflows or apps:\n${describeCallerProblems(broken)}`
          );
        }
        plans[alias] = { kind: 'update', identifier: existing.identifier, ref: ref.hub };
        continue;
      }

      const fetched = await this.fetchAndValidateTask(hub, item, { choices: options.pluginChoices });
      const issues = problems(fetched, fetched.name ?? ref.hub);
      if (issues.length) {
        throw new Error(`Can't install "${appName}" from hub "${hub.name}": it doesn't fit "${fetched.name ?? ref.hub}":\n${issues.join('\n')}`);
      }
      const copy = options.separateCopies ? null : await findLinkableCopy(fetched);
      plans[alias] = copy ? { kind: 'link', identifier: copy.identifier, ref: ref.hub } : { kind: 'install', ref: ref.hub };
    }

    const resolved: Record<string, string> = {};
    const done = new Map<string, string>(); // catalog id → identifier, for two aliases of one workflow
    for (const [alias, plan] of Object.entries(plans)) {
      const item = catalog.find((i) => i.type === 'task' && i.identifier === plan.ref)!;
      if (done.has(plan.ref)) {
        resolved[alias] = done.get(plan.ref)!;
        continue;
      }
      // An earlier alias may have brought it in already: a workflow it calls is installed
      // (or linked) with it.
      const arrived: any = plan.kind === 'install' || plan.kind === 'link' ? await TaskService.getByHubRef(hub.id, plan.ref) : null;
      if (arrived) {
        resolved[alias] = arrived.identifier;
        done.set(plan.ref, arrived.identifier);
        continue;
      }
      if (plan.kind === 'update') await this.updateTask(plan.identifier!, { acceptBreaking: true });
      if (plan.kind === 'link') {
        await TaskService.linkToHub(plan.identifier!, { hub_id: hub.id, hub_task_identifier: plan.ref, hub_version: item.version });
      }
      resolved[alias] = plan.identifier ?? (await this.installTask(hub.id, plan.ref, options)).identifier;
      done.set(plan.ref, resolved[alias]);
    }
    return withIdentifiers(resolved);
  }

  private static async fetchApp(hub: Hub, item: HubCatalogItem) {
    const filePath = await HubProviderFactory.getProvider(hub).fetchFile(hub, item);
    let rawApp: any;
    try {
      rawApp = Parser.importFromFile(filePath);
    } finally {
      removeHubDownload(hub, filePath);
    }
    if (!rawApp?.name) throw new Error(`App "${item.identifier}" from hub "${hub.name}" must include a name field`);
    return rawApp;
  }

  static async installApp(hubId: string, itemIdentifier: string, options: HubInstallOptions = {}) {
    const { hub, provider, item } = await getHubAndItem(hubId, itemIdentifier, 'app');
    const existing = await AppService.getByHubRef(hub.id, item.identifier);
    if (existing) throw new Error(`App "${item.identifier}" is already installed from hub "${hub.name}"`);

    const rawApp = await this.resolveHubWorkflows(hub, await this.fetchApp(hub, item), options);
    const { name, version, description, author, source } = splitAppDocument(rawApp, item.version);

    const installed = await AppService.installFromHub({
      name,
      description,
      author,
      version,
      source,
      hub_id: hub.id,
      hub_app_identifier: item.identifier,
      hub_version: item.version,
    });

    const image = await this.copyItemImage('apps', installed.identifier, hub, provider, item);
    return image ? await AppService.updateImage(installed.identifier, image) : installed;
  }

  static async updateApp(appIdentifier: string, { automatic = false }: HubUpdateOptions = {}) {
    const record = await AppService.getByIdentifier(appIdentifier);
    if (!record || record.source_type !== 'hub' || !record.hub_id || !record.hub_app_identifier) {
      throw new Error(`App "${appIdentifier}" is not installed from a hub`);
    }

    try {
      const { hub, item } = await getHubAndItem(record.hub_id, record.hub_app_identifier, 'app');
      if (hubUpdateState(record.version, item.version) === 'current') return record;
      const fetched = await this.fetchApp(hub, item);
      // Before the app's hub workflows are resolved: that installs any new ones.
      checkHubFileVersion(record.name, record.version, fetched.version, automatic);
      const rawApp = await this.resolveHubWorkflows(hub, fetched);
      const { name, version, description, author, source } = splitAppDocument(rawApp, item.version);

      const updated = await AppService.markSynced(appIdentifier, { name, description, author, version, source, hubVersion: item.version });
      await HubUpdateEventService.recordUpdated(eventItem('app', record), updated?.version, !automatic);
      return updated;
    } catch (err) {
      await this.noteUpdateProblem(eventItem('app', record), AppService, err);
      throw err;
    }
  }

  // ---------------------------------------------------------------------
  // Plugin
  // ---------------------------------------------------------------------

  /**
   * Builds the new package in a staging folder and only swaps it in once it loads, so a
   * bad download, a failed npm install or a broken package leaves the installed plugin
   * as it was. `checkVersion` and then `checkStaged` run on the staged package and can
   * refuse it by throwing.
   *
   * The package always lands in the hub's own folder (see hubPluginDir). `currentDir` is
   * where the installed copy is now, if there is one. Core moves copies from before hub
   * folders into their hub's folder as it starts; one it couldn't move moves here. The
   * plugin row follows the folder explicitly, both ways, so the loader never has to guess
   * whether a folder is the same plugin.
   */
  private static async applyPluginPackage(
    hub: Hub,
    item: HubCatalogItem,
    currentDir: string | undefined,
    checkVersion?: (version: string | undefined) => void,
    checkStaged?: (stagedDir: string, manifest: PluginManifest | null) => Promise<void>
  ): Promise<string> {
    const destDir = hubPluginDir(hub, item);
    const oldDir = currentDir && fs.existsSync(currentDir) ? currentDir : undefined;
    if (oldDir !== destDir && fs.existsSync(destDir)) {
      throw new Error(`Can't install plugin "${item.identifier}": the folder ${destDir} is already there`);
    }
    // The catalog may say which group the plugin has: refuse before downloading anything.
    if (item.group) await checkGroupFree(hub, item, item.group, oldDir);

    console.log(`[HubSyncService] Installing plugin "${item.identifier}" from hub "${hub.name}"...`);
    const archivePath = await HubProviderFactory.getProvider(hub).fetchFile(hub, item);
    const stagedDir = path.join(PLUGINS_DIR, PLUGIN_STAGING_DIR, `${item.identifier}-${Date.now()}`);
    const previousDir = `${stagedDir}-previous`;

    fs.mkdirSync(stagedDir, { recursive: true });

    let swapped = false;
    try {
      console.log(`[HubSyncService] Extracting ${archivePath} to ${stagedDir}...`);
      try {
        await extractArchive(archivePath, stagedDir);
      } finally {
        removeHubDownload(hub, archivePath);
      }
      // Refuse from package.json when it can: nothing from the package has run yet.
      checkVersion?.(packageJsonVersion(stagedDir));
      await installPluginDependencies(stagedDir);

      // Read as data: its manifest says its group, version and permissions without running its
      // code. Only a package without one (older ones) has its code read, in a restricted
      // process (PluginLoader.inspect), to learn its group.
      const manifest = readPluginManifest(stagedDir);
      if (manifest?.permissionsError) {
        throw new Error(`Plugin "${item.identifier}" from hub "${hub.name}" declares permissions Tipeline can't read: ${manifest.permissionsError}`);
      }
      checkDeclaredPermissions(hub, item, manifest);
      const inspected = manifest?.group ? null : await PluginLoader.inspect(stagedDir);
      const group = manifest?.group ?? inspected?.group;
      if (!group) {
        throw new Error(`Plugin at "${item.identifier}" did not export a valid { group, actions }`);
      }
      // package.json's version, and, for an older package whose code had to be read, what the
      // code says too (a package can claim one and contain another).
      checkVersion?.(manifest?.version ?? packageJsonVersion(stagedDir));
      if (inspected?.version) checkVersion?.(inspected.version);
      await checkGroupFree(hub, item, group, oldDir);
      OrganizationPolicy.assertPluginAllowed(`${namespaceOfHub(hub)}/${group}`, manifest?.permissions ?? null);
      await checkStaged?.(stagedDir, manifest);

      if (oldDir) fs.renameSync(oldDir, previousDir);
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      fs.renameSync(stagedDir, destDir);
      swapped = true;
      if (oldDir && oldDir !== destDir) await PluginService.movePath(oldDir, destDir);

      const key = await PluginLoader.reloadSingle(destDir, { group });
      if (!key) {
        throw new Error(`Plugin at "${item.identifier}" did not export a valid { group, actions }`);
      }
      fs.rmSync(previousDir, { recursive: true, force: true });
      return key;
    } catch (err) {
      if (swapped) fs.rmSync(destDir, { recursive: true, force: true });
      if (oldDir && fs.existsSync(previousDir)) {
        fs.rmSync(destDir, { recursive: true, force: true });
        fs.renameSync(previousDir, oldDir);
        if (oldDir !== destDir) await PluginService.movePath(destDir, oldDir);
        await PluginLoader.reloadSingle(oldDir);
      }
      fs.rmSync(stagedDir, { recursive: true, force: true });
      throw err;
    }
  }

  static async installPlugin(hubId: string, itemIdentifier: string) {
    const { hub, provider, item } = await getHubAndItem(hubId, itemIdentifier, 'plugin');
    const existing = await PluginService.getByHubRef(hub.id, item.identifier);
    if (existing) throw new Error(`Plugin "${item.identifier}" is already installed from hub "${hub.name}"`);
    // Before its first plugin, a hub takes the namespace its hub.json declares, if it can.
    try {
      await HubService.adoptDeclaredNamespace(hub, await provider.fetchDeclaredNamespace(hub));
    } catch {
      // Keeps the one it has.
    }

    // A folder already there without a link (a leftover) is reinstalled over.
    const group = await this.applyPluginPackage(hub, item, hubPluginDir(hub, item));
    const installed = await PluginService.markHubInstalled(group, {
      hub_id: hub.id,
      hub_plugin_identifier: item.identifier,
      hub_version: item.version,
    });

    // Only backfill from the catalog if the plugin's own code (loaded by
    // applyPluginPackage, above) didn't already declare its own image.
    if (installed && !installed.image) {
      const image = await this.copyItemImage('plugins', installed.identifier, hub, provider, item);
      if (image) await PluginService.setImageIfMissing(installed.identifier, image);
    }

    return installed;
  }

  /**
   * Saved workflow steps that the new version would break hold the update back, whoever
   * started it, until the user installs it anyway (`acceptBreaking`).
   */
  static async updatePlugin(
    pluginIdentifier: string,
    { automatic = false, acceptBreaking = false }: HubUpdateOptions & { acceptBreaking?: boolean } = {}
  ) {
    const record = await PluginService.getByIdentifier(pluginIdentifier);
    if (!record || record.source_type !== 'hub' || !record.hub_id || !record.hub_plugin_identifier) {
      throw new Error(`Plugin "${pluginIdentifier}" is not installed from a hub`);
    }

    try {
      const { hub, item } = await getHubAndItem(record.hub_id, record.hub_plugin_identifier, 'plugin');
      if (hubUpdateState(record.version, item.version) === 'current') return record;
      await this.applyPluginPackage(
        hub,
        item,
        record.path,
        (version) => checkHubFileVersion(record.name ?? pluginIdentifier, record.version, version, automatic),
        async (stagedDir, manifest) => {
          const version = manifest?.version ?? item.version;
          // Asks for more than the installed version: never installed by itself.
          const added = widerPluginPermissions(readPluginManifest(record.path)?.permissions ?? null, manifest?.permissions ?? null);
          if (added.length && automatic) {
            throw new HubUpdateHeldError(
              'permissions',
              version,
              `Version ${version} of "${record.name ?? pluginIdentifier}" asks for more than the installed one, so it waits for your review:\n` +
                added.map((a) => `  ${permissionItemText(a)}`).join('\n'),
              [],
              added
            );
          }
          // Checking saved steps against the new version means reading its code (in a
          // restricted process): only for a plugin that's turned on, whose steps can run.
          if (acceptBreaking || !record.enabled) return;
          const staged = await PluginLoader.inspect(stagedDir);
          if (!staged) throw new Error(`Plugin at "${item.identifier}" did not export a valid { group, actions }`);
          const problems = await pluginUpdateProblems(record.group, staged);
          if (!problems.length) return;
          const workflows = new Set(problems.map((p) => p.workflow.identifier)).size;
          throw new HubUpdateHeldError(
            'breaks',
            version,
            `Version ${version} of "${record.name ?? pluginIdentifier}" would break ${problems.length} step(s) in ${workflows} workflow(s), so it wasn't installed:\n${describeProblems(problems)}`,
            problems
          );
        }
      );
      const updated = await PluginService.markSynced(pluginIdentifier, item.version);
      await HubUpdateEventService.recordUpdated(eventItem('plugin', record), updated?.version, !automatic);
      return updated;
    } catch (err) {
      await this.noteUpdateProblem(eventItem('plugin', record), PluginService, err);
      throw err;
    }
  }

  // ---------------------------------------------------------------------
  // Background sync
  // ---------------------------------------------------------------------

  /** Records why an update didn't go in. A major version waiting for approval isn't a fault. */
  private static async noteUpdateProblem(
    item: HubEventItem,
    service: {
      setHubStatus: (identifier: string, status: 'ok' | 'missing' | 'error') => Promise<any>;
      setHubVersion: (identifier: string, hubVersion: string) => Promise<any>;
    },
    err: unknown
  ) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof HubUpdateHeldError && err.kind === 'major') {
      await service.setHubStatus(item.identifier, 'ok');
      // The file's version, not the catalog's: this is what the review offers and installs.
      await service.setHubVersion(item.identifier, err.fileVersion);
      await HubUpdateEventService.setAttention(item, { kind: 'major_waiting', toVersion: err.fileVersion });
      return;
    }
    if (err instanceof HubUpdateHeldError && err.kind === 'permissions') {
      // Like a major: the installed copy is fine, and the user reviews what it asks for.
      await service.setHubStatus(item.identifier, 'ok');
      await service.setHubVersion(item.identifier, err.fileVersion);
      await HubUpdateEventService.setAttention(item, {
        kind: 'permissions_waiting',
        toVersion: err.fileVersion,
        message: JSON.stringify(err.added),
      });
      return;
    }
    if (err instanceof HubUpdateHeldError && err.kind === 'breaks') {
      // Like a major: the installed copy is fine, and the user decides.
      await service.setHubStatus(item.identifier, 'ok');
      await service.setHubVersion(item.identifier, err.fileVersion);
      await HubUpdateEventService.setAttention(item, {
        kind: 'breaks_workflows',
        toVersion: err.fileVersion,
        message: JSON.stringify(err.problems),
      });
      return;
    }
    await service.setHubStatus(item.identifier, 'error');
    await HubUpdateEventService.setAttention(
      item,
      err instanceof HubUpdateHeldError
        ? { kind: err.kind === 'unchanged' ? 'not_bumped' : 'blocked', toVersion: err.fileVersion, message }
        : { kind: 'failed', message }
    );
  }

  /**
   * Walks every locally-installed item *from this hub* (not the catalog) so a
   * catalog entry that disappeared is detectable — the old approach of only
   * iterating the catalog could never notice an item going missing, since a
   * missing item simply isn't there to iterate over.
   */
  private static async syncInstalledForType(
    hub: Hub,
    type: HubCatalogItemType,
    catalogMap: Map<string, HubCatalogItem>,
    service: {
      getInstalledForHub: (hubId: string) => Promise<any[]>;
      setHubVersion: (identifier: string, hubVersion: string) => Promise<any>;
      setHubStatus: (identifier: string, status: 'ok' | 'missing' | 'error') => Promise<any>;
    },
    hubIdentifierField: 'hub_task_identifier' | 'hub_app_identifier' | 'hub_plugin_identifier',
    applyUpdate: (identifier: string) => Promise<any>
  ) {
    const installed = await service.getInstalledForHub(hub.id);

    for (const record of installed) {
      const hubItemId = record[hubIdentifierField];
      const item = catalogMap.get(hubItemId);
      const eventTarget = eventItem(type, { ...record, hub_name: hub.name });

      if (!item) {
        // Removed from the hub's catalog — keep running exactly as installed,
        // just stop pretending it can still be checked for updates.
        if (record.hub_status !== 'missing') {
          await service.setHubStatus(record.identifier, 'missing');
        }
        await HubUpdateEventService.setAttention(eventTarget, null);
        continue;
      }

      try {
        if (semver.valid(item.version) && item.version !== record.hub_version) {
          await service.setHubVersion(record.identifier, item.version);
        }

        const state = hubUpdateState(record.version, item.version);
        // The hub's own switch wins: an organization can hold every update from a hub for review.
        // So does the organization's policy, for every hub.
        if (state === 'available' && record.auto_update && hub.auto_update !== false && OrganizationPolicy.automaticUpdatesAllowed()) {
          await applyUpdate(record.identifier);
        } else {
          await HubUpdateEventService.setAttention(eventTarget, attentionFor(state, item.version));
        }
        if (record.hub_status !== 'ok') {
          await service.setHubStatus(record.identifier, 'ok');
        }
      } catch (err: any) {
        // applyUpdate has recorded the reason and the item's status.
        if (!(err instanceof HubUpdateHeldError)) {
          console.error(
            `[HubSyncService] Failed to sync "${hubItemId}" from hub "${hub.name}":`,
            err.message ?? err
          );
        }
      }
    }
  }

  /**
   * What installing the hub's current version would change, for reviewing it first.
   * Nothing is installed. A plugin's package isn't opened, since loading it runs its code.
   */
  static async previewUpdate(type: HubCatalogItemType, identifier: string) {
    const service = { task: TaskService, app: AppService, plugin: PluginService }[type];
    const record: any = await service.getByIdentifier(identifier);
    const hubItemId = record?.hub_task_identifier ?? record?.hub_app_identifier ?? record?.hub_plugin_identifier;
    if (!record || record.source_type !== 'hub' || !record.hub_id || !hubItemId) {
      throw new Error(`"${identifier}" is not installed from a hub`);
    }

    const { hub, item } = await getHubAndItem(record.hub_id, hubItemId, type);
    const summary = { type, identifier, name: record.name, fromVersion: record.version ?? null, hubName: hub.name };

    if (type === 'task') {
      const file = await this.fetchAndValidateTask(hub, item);
      const toVersion = file.version ?? item.version;
      checkHubFileVersion(record.name, record.version, toVersion, false);
      return {
        ...summary,
        toVersion,
        state: hubUpdateState(record.version, toVersion),
        workflow: {
          ...(await workflowUpdateChanges(identifier, record.source, file)),
          // The installed workflows and apps it would no longer fit, which hold it back.
          breaks: await callerProblems(identifier, record.name, file),
        },
      };
    }
    if (type === 'app') {
      const file = await this.fetchApp(hub, item);
      const toVersion = file.version ?? item.version;
      checkHubFileVersion(record.name, record.version, toVersion, false);
      return {
        ...summary,
        toVersion,
        state: hubUpdateState(record.version, toVersion),
        app: appUpdateChanges(record.source, file),
      };
    }
    // A package held back as major records its own version, which can differ from the catalog's.
    const toVersion = record.hub_version ?? item.version;
    // The package isn't opened here (that runs its code), so broken steps are only known
    // once an install of this version has been tried and held back.
    const held = await HubUpdateEventService.attentionFor('plugin', identifier);
    let problems: PluginStepProblem[] = [];
    if (held?.kind === 'breaks_workflows' && held.to_version === toVersion && held.message) {
      try {
        problems = JSON.parse(held.message);
      } catch {
        problems = [];
      }
    }
    // What it asks for beyond the installed version: from the permissions the catalog lists
    // (checked against the package on install), else from an automatic update held for it.
    let addedPermissions: ReturnType<typeof widerPluginPermissions> = [];
    const installed = readPluginManifest(record.path)?.permissions ?? null;
    if (item.permissions !== undefined) {
      try {
        addedPermissions = widerPluginPermissions(installed, item.permissions === null ? null : parsePluginPermissions(item.permissions));
      } catch {
        addedPermissions = [];
      }
    } else if (held?.kind === 'permissions_waiting' && held.to_version === toVersion && held.message) {
      try {
        addedPermissions = JSON.parse(held.message);
      } catch {
        addedPermissions = [];
      }
    }
    return {
      ...summary,
      toVersion,
      state: hubUpdateState(record.version, toVersion),
      plugin: { usage: await pluginUsage(record.group), problems, addedPermissions },
    };
  }

  /** Checks in progress, by hub: a second request joins the first instead of installing twice. */
  private static checking = new Map<string, Promise<HubCheckResult>>();

  /**
   * Says what happened; an unreachable hub is an answer, not an exception (the poller keeps
   * going). The poller, Check now and opening a plugin page can all ask at once, so a check
   * already running for the hub is shared rather than started again.
   */
  static checkHub(hubId: string): Promise<HubCheckResult> {
    const running = this.checking.get(hubId);
    if (running) return running;
    const check = this.runHubCheck(hubId).finally(() => this.checking.delete(hubId));
    this.checking.set(hubId, check);
    return check;
  }

  private static async runHubCheck(hubId: string): Promise<HubCheckResult> {
    const hub = await HubService.getById(hubId);
    if (!hub) throw new Error(`Hub "${hubId}" not found`);
    try {
      OrganizationPolicy.assertHubAllowed(hub, requiresSignature(hub));
    } catch (err: any) {
      return { id: hub.id, name: hub.name, ok: false, error: err.message };
    }

    let catalog: HubCatalogItem[];
    try {
      catalog = await HubProviderFactory.getProvider(hub).fetchCatalog(hub);
    } catch (err: any) {
      // Whole hub unreachable — leave every installed item's status alone. A
      // failed catalog fetch says nothing about whether any given item still
      // exists, so it must never be treated as "this item went missing."
      console.error(`[HubSyncService] Failed to fetch catalog for hub "${hub.name}":`, err.message ?? err);
      return { id: hub.id, name: hub.name, ok: false, error: err.message ?? String(err) };
    }

    const byType: Record<HubCatalogItemType, Map<string, HubCatalogItem>> = {
      task: new Map(),
      app: new Map(),
      plugin: new Map(),
    };
    for (const item of catalog) {
      byType[item.type]?.set(item.identifier, item);
    }

    await this.syncInstalledForType(hub, 'task', byType.task, TaskService, 'hub_task_identifier', (id) =>
      this.updateTask(id, { automatic: true })
    );
    await this.syncInstalledForType(hub, 'app', byType.app, AppService, 'hub_app_identifier', (id) =>
      this.updateApp(id, { automatic: true })
    );
    await this.syncInstalledForType(hub, 'plugin', byType.plugin, PluginService, 'hub_plugin_identifier', (id) =>
      this.updatePlugin(id, { automatic: true })
    );

    await HubService.markChecked(hub.id);
    return { id: hub.id, name: hub.name, ok: true, items: catalog.length };
  }

  static async checkAllHubs(): Promise<HubCheckResult[]> {
    const hubs = await HubService.listEnabled();
    const results: HubCheckResult[] = [];
    for (const hub of hubs) {
      results.push(await this.checkHub(hub.id));
    }
    return results;
  }
}
