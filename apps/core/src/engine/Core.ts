import { HUB_CHECK_INTERVAL_SETTING, HUB_CHECK_INTERVALS, HubPoller, isHubCheckInterval } from '@engine/HubPoller';
import { RUN_KEEP_DAYS_SETTING, RunHistoryPurger } from '@engine/RunHistoryPurger';
import { assertNoLocalFiles } from '@utils/localFileReferences';
import { isHiddenStored, redactSecretValues } from '@utils/secretBox';
import { assertRunVariables } from '@utils/assertPropsVisibility';
import os from 'node:os';
import nodePath from 'path';
import fs from 'fs';
import { createHash } from 'crypto';
import { ZipArchive } from 'archiver';
import { TaskService } from '@database/services/TaskService';
import { contentFingerprint, sourceHash, workflowFingerprint } from '@utils/workflowFingerprint';
import { comparableFingerprint } from '@utils/comparableWorkflow';
import { actionGroups, findabilityIssues } from '@engine/WorkflowCatalog';
import { HubWorkflowCatalog } from '@/hub/HubWorkflowCatalog';
import { hubItemDetail } from '@/hub/HubItemDetail';
import { planAppDependencies } from '@/hub/HubAppPlan';
import type { HubCatalogItemType } from '@/hub/HubProvider';
import { assertNotDraft, readDraftSchedule, repeatsOnATimer, type DraftSchedule } from '@task/Draft';
import { resolveScheduleTiming, type ScheduleTimingInput } from '@engine/runner/scheduleTiming';
import { checkWorkflowYaml, setWorkflowAuthor } from '@engine/WorkflowAuthoring';
import { GlobalVariableService } from '@database/services/GlobalVariableService';
import { TagService } from '@database/services/TagService';
import { TaskRevisionService } from '@database/services/TaskRevisionService';
import { AppRevisionService } from '@database/services/AppRevisionService';
import { TrashService } from '@database/services/TrashService';
import { AppService } from '@database/services/AppService';
import { ProjectService, type ProjectDeleteContents } from '@database/services/ProjectService';
import { WorkflowUsageService } from '@database/services/WorkflowUsageService';
import { ProjectMapService } from '@database/services/ProjectMapService';
import { AgentRunService } from '@database/services/AgentRunService';
import { PluginService } from '@database/services/PluginService';
import { ActionRegistry } from '@action/ActionRegistry';
import { PluginActionRegistry } from '@/plugin/PluginActionRegistry';
import { PluginParamsRegistry } from '@/plugin/PluginParamsRegistry';
import { PluginDocsRegistry } from '@/plugin/PluginDocsRegistry';
import { PluginRulesRegistry } from '@/plugin/PluginRulesRegistry';
import { PluginSchemaRegistry } from '@/plugin/PluginSchemaRegistry';
import { PluginReturnsRegistry } from '@/plugin/PluginReturnsRegistry';
import { PluginCacheableRegistry } from '@/plugin/PluginCacheableRegistry';
import { capabilityIndex, capabilityReport, combinedCapabilityReport } from '@engine/WorkflowCapabilities';
import { WorkflowCache } from '@/cache/WorkflowCache';
import { toCacheMode } from '@/cache/cacheMode';
import { CacheService, CACHE_MAX_SIZE_SETTING, type CacheHit } from '@database/services/CacheService';
import type { CacheMode, WorkflowCacheConfig } from '@tipeline/schemas';
import { PRIVATE_SETTINGS, SettingsService } from '@database/services/SettingsService';
import { DatabaseManager } from '@database/DatabaseManager';
import { Parser } from '@utils/Parser';
import { TaskValidator } from '@validation/TaskValidation';
import { PipelineService } from '@database/services/PipelineService';
import { PipelineActionService } from '@database/services/PipelineActionService';
import { PipelineVariableService } from '@database/services/PipelineVariableService';
import { PipelineRunnerService } from '@database/services/PipelineRunnerService';
import { coreEvents } from '@engine/CoreEvents';
import { fileSlug, generateIdentifier, readableFileNames, sourceReferencesVariable } from '@tipeline/utils';
import { TaskStreamListener } from '@engine/TaskStreamListener';
import IPCMessage from '@engine/IPCMessage';
import { addActionsIdentifiers as sharedAddActionsIdentifiers } from '@utils/ActionIdentifiers';
import { coreValidations } from '@tipeline/schemas';
import { getJobRunner } from '@engine/runner/JobRunnerFactory';
import type { RunTrigger } from '@engine/runner/IJobRunner';
import { readPluginManifest } from '@/plugin/PluginManifest';
import { PluginLoader } from '@/plugin/PluginLoader';
import { AppSettings } from '@engine/AppSettings';
import { HubService, isBuiltInHub } from '@database/services/HubService';
import { requiresSignature } from '@/hub/HubSignature';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';
import { pluginIsolation } from '@/plugin/PluginSandbox';
import { keyIdOf } from '@tipeline/utils/hubSigning';
import type { Hub } from '@database/models/Hub';
import { HubUpdateEventService } from '@database/services/HubUpdateEventService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { HubSyncService, type HubInstallOptions } from '@/hub/HubSyncService';
import { reconcileHubSteps, withoutHubIdentifiers } from '@/hub/HubSubworkflows';
import { notesForSource, workflowNoteCounts } from '@engine/WorkflowNotes';
import { AssetService } from '@/asset/AssetService';
import { BackupService, type RestoreMode, type RestoreResult } from '@/backup/BackupService';
import { splitAppDocument } from '@utils/appDocument';
import { runScriptPreview, type ScriptPreviewParams } from '@action/actions/script/preview';
import { CORE_VERSION } from '@utils/coreVersion';
import { toStartedBy, type StartedBy } from '@utils/runInfo';
import { accountDisplayName } from '@tipeline/utils/accountName';
import { AlertService, type AlertListQuery } from '@database/services/AlertService';

/** The answers to Core.appInstallCheck, per app and per bundled workflow alias. */
export type AppInstallChoices = {
  app?: 'copy' | { replace: string };
  workflows?: Record<string, 'copy' | { use: string } | { replace: string }>;
};

/** What installing an app file would duplicate (see Core.appInstallCheck). */
export type AppInstallCheck = {
  app: {
    name: string;
    matches: { identifier: string; name: string; version: string | null; createdAt: string | null }[];
  };
  workflows: {
    alias: string;
    file: string;
    name: string;
    version: string | null;
    /** The installed workflow that is the same; it is reused without asking. */
    reuse: string | null;
    matches: Awaited<ReturnType<typeof TaskService.getInstallMatches>>;
  }[];
};

export default class Core {
  /**
   * Sends an event to every connected client (set by Server). Used for runs Core starts
   * on its own — a run resuming after an approval decision — whose progress no request
   * is listening to.
   */
  private static broadcast: ((event: string, data: any) => void) | null = null;

  static setBroadcast(fn: ((event: string, data: any) => void) | null) {
    Core.broadcast = fn;
  }

  static async init() {
    await PipelineRunnerService.recoverStaleRunningPipelines();
    await HubService.ensureOfficialHub().catch((err) => console.error('Could not add the official hub:', err));
  }

  static async status() {
    return {
      status: 'running',
      pid: process.pid,
      uptime: process.uptime(),
      version: CORE_VERSION,
      // Which install this Core runs from, since CLI and Desktop each carry their own.
      entry: process.argv[1],
      // Left out if it can't be counted: this call is also the health check.
      activeRuns: await Core.countActiveRuns().catch(() => undefined),
      // Set by the auto-start service, which restarts Core after a crash.
      supervised: process.env.TIPELINE_SUPERVISED === '1',
    };
  }

  private static async countActiveRuns(): Promise<number> {
    return getJobRunner().activeJobs?.() ?? PipelineService.countActive();
  }

  static async stop() {
    await DatabaseManager.getKnex().destroy();
  }

  static async run(payload: any, correlationId: string = '') {
    const cacheMode = toCacheMode(payload?.cache);
    await getJobRunner().submit({
      type: 'run',
      correlationId,
      payload,
      ...(cacheMode !== 'use' ? { cacheMode } : {}),
    });
  }

  static async exec(
    identifier: string,
    correlationId: string = '',
    variables: Record<string, any> = {},
    stepMode = false,
    debugMode = false,
    options: {
      ephemeral?: boolean;
      outputs?: string[];
      trigger?: RunTrigger;
      cacheMode?: CacheMode;
      /** Only for a run someone started directly; see task/Draft.ts. */
      allowDraft?: boolean;
      /** Debugger runs: the steps to pause before. */
      breakpoints?: string[];
      /** What started it, for `_run.trigger` / `_run.user` (see utils/runInfo). */
      startedBy?: StartedBy;
    } = {}
  ) {
    const task = await TaskService.getByIdentifier(identifier);
    if (!task?.source) throw new Error(`Workflow not found: ${identifier}`);
    assertNotDraft(task, options.allowDraft);

    const source = JSON.parse(task.source);
    const groups = Core.extractActionGroups(source.pipeline?.actions ?? []);
    const missing = groups.filter((g: string) => !ActionRegistry[g] && !PluginActionRegistry[g]);
    if (missing.length > 0) throw new Error(await Core.unavailablePluginsMessage(task.name, missing));

    // The workflow cache is checked here, before a worker thread is started, so a hit
    // costs a database read instead of a whole run. Debugging always runs for real.
    const cache =
      stepMode || debugMode
        ? null
        : await WorkflowCache.prepare({
            identifier,
            name: task.name,
            source,
            inputs: variables,
            outputs: options.outputs,
            mode: options.cacheMode,
          });
    if (cache) {
      const hit = await WorkflowCache.lookup(cache);
      if (hit) {
        await Core.replayCachedRun(identifier, task.name, correlationId, hit, options);
        return;
      }
    }

    // On a miss, the top-level run's outputs arrive on its taskEnd (a sub-workflow's
    // taskEnd carries none) and are stored once the run has finished without error.
    let finished: { outputs: Record<string, unknown>; pipelineIdentifier: string } | null = null;
    const onTaskEnd = (data: any) => {
      if (!finished && data?.outputs !== undefined && !data.status) {
        finished = { outputs: data.outputs, pipelineIdentifier: data.pipelineIdentifier ?? '' };
      }
    };
    if (cache) coreEvents.on(`taskEnd:${correlationId}`, onTaskEnd);

    try {
      await getJobRunner().submit({
        type: 'exec',
        correlationId,
        identifier,
        variables,
        stepMode,
        debugMode,
        ...(options.ephemeral ? { ephemeral: true } : {}),
        ...(options.outputs ? { outputs: options.outputs } : {}),
        ...(options.trigger ? { trigger: options.trigger } : {}),
        ...(options.startedBy ? { startedBy: options.startedBy } : {}),
        ...(options.cacheMode && options.cacheMode !== 'use' ? { cacheMode: options.cacheMode } : {}),
        ...(options.allowDraft ? { allowDraft: true } : {}),
        ...(debugMode && options.breakpoints?.length ? { breakpoints: options.breakpoints } : {}),
      });
      const result = finished as { outputs: Record<string, unknown>; pipelineIdentifier: string } | null;
      if (cache && result) await WorkflowCache.store(cache, result.outputs, result.pipelineIdentifier);
    } finally {
      if (cache) coreEvents.off(`taskEnd:${correlationId}`, onTaskEnd);
    }
  }

  /**
   * Answers a run from the workflow cache: the same taskStart/taskEnd a real run sends
   * (so apps, the CLI and the Desktop stream work unchanged), marked `cached`, with the
   * stored outputs. A run that would have been saved is recorded as a completed run
   * pointing at the one that produced the outputs.
   */
  private static async replayCachedRun(
    identifier: string,
    name: string,
    correlationId: string,
    hit: CacheHit,
    options: { ephemeral?: boolean; trigger?: RunTrigger }
  ) {
    const outputs = (hit.value ?? {}) as Record<string, unknown>;
    let pipelineIdentifier = '';
    if (!options.ephemeral) {
      const record = await PipelineRunnerService.recordCachedRun(identifier, outputs, {
        cachedFrom: hit.sourcePipeline,
        cachedAt: hit.createdAt,
        trigger: options.trigger,
      });
      pipelineIdentifier = record.identifier;
    }
    const cached = { cached: true, cachedAt: hit.createdAt, cachedFrom: hit.sourcePipeline };
    coreEvents.emit(`taskStart:${correlationId}`, {
      name,
      description: '',
      pipelineIdentifier,
      taskIdentifier: identifier,
      ...cached,
    });
    coreEvents.emit(`taskEnd:${correlationId}`, {
      name,
      pipelineIdentifier,
      taskIdentifier: identifier,
      outputs,
      ...cached,
    });
  }

  static async taskList() {
    const [tasks, notes] = await Promise.all([TaskService.getAll(), workflowNoteCounts().catch(() => ({}) as Record<string, number>)]);
    // `notes`: how many sub-workflow notes it has (see WorkflowNotes), for the list's badge.
    return (tasks as any[]).map((task) => (notes[task.identifier] ? { ...task, notes: notes[task.identifier] } : task));
  }

  static async appList() {
    return await AppService.getAll();
  }

  static async projectList() {
    return await ProjectService.getAll();
  }

  static async projectNew(data: { name: string; description?: string; color?: string; instructions?: string }) {
    return await ProjectService.create(data);
  }

  /** The project, plus the workflows its apps use that live outside it (`shared_tasks`). */
  static async projectDetail(identifier: string) {
    const project = await ProjectService.getByIdentifier(identifier);
    if (!project) return project;
    return { ...project, shared_tasks: await WorkflowUsageService.sharedIntoProject(identifier) };
  }

  static async projectUpdate(
    identifier: string,
    data: { name?: string; description?: string; color?: string; instructions?: string | null }
  ) {
    return await ProjectService.update(identifier, data);
  }

  /** What deleting the project could take with it, and what uses each workflow. */
  static async projectDeletePreview(identifier: string) {
    return await ProjectService.deletePreview(identifier);
  }

  /** Deletes the project; the workflows and apps named in `contents` go to the Trash with it. */
  static async projectDelete(identifier: string, contents?: ProjectDeleteContents) {
    return await ProjectService.delete(identifier, contents);
  }

  static async projectAssignTask(projectIdentifier: string, taskIdentifier: string) {
    return await ProjectService.assignTask(projectIdentifier, taskIdentifier);
  }

  /** Takes the workflow out of this project; it stays in any others. */
  static async projectUnassignTask(projectIdentifier: string, taskIdentifier: string) {
    return await ProjectService.unassignTask(projectIdentifier, taskIdentifier);
  }

  static async projectAssignApp(projectIdentifier: string, appIdentifier: string) {
    return await ProjectService.assignApp(projectIdentifier, appIdentifier);
  }

  /** Takes the app out of this project; it stays in any others. */
  static async projectUnassignApp(projectIdentifier: string, appIdentifier: string) {
    return await ProjectService.unassignApp(projectIdentifier, appIdentifier);
  }

  /**
   * A project's map: the live part read from the definitions, and the stored plan. With
   * no identifier, every project's live map and plans (the map of all projects).
   */
  static async projectMap(identifier?: string | null) {
    if (!identifier) {
      return { live: await ProjectMapService.live(null), plans: await ProjectMapService.allPlans() };
    }
    const plan = await ProjectMapService.getPlan(identifier);
    const linked = plan.nodes.map((n) => n.link).filter((k): k is string => !!k);
    const [live, candidates] = await Promise.all([
      ProjectMapService.live(identifier, linked),
      ProjectMapService.linkCandidates(),
    ]);
    return { live, plan, candidates };
  }

  static async projectMapSave(identifier: string, plan: unknown) {
    return await ProjectMapService.savePlan(identifier, plan);
  }

  /** Links a planned node to the workflow, app, global or schedule it became. */
  static async projectMapLink(identifier: string, nodeId: string, key: string) {
    return await ProjectMapService.link(identifier, nodeId, key);
  }

  static async variableList() {
    return await GlobalVariableService.getAll();
  }

  /** Every workflow's capabilities, by identifier — for the Workflows list filter. Local only. */
  static async taskCapabilityIndex() {
    return await capabilityIndex();
  }

  /** With `withCapabilities`, also what it can do (for the CLI's `workflow info`). */
  static async taskDetail(identifier: string, withCapabilities = false) {
    const task: any = await TaskService.getByIdentifier(identifier);
    if (!task) return task;
    // What to know about its sub-workflow steps (a modified or missing workflow it calls...).
    const notes = await notesForSource(task.source, task.hub_id ?? null);
    const withNotes = notes.length ? { ...task, notes } : task;
    if (!withCapabilities) return withNotes;
    return { ...withNotes, capabilities: await capabilityReport(task.source) };
  }

  /** What uses a workflow: apps and workflows (with their projects), and its schedules. */
  static async taskUsage(identifier: string) {
    return await WorkflowUsageService.usage(identifier);
  }

  /** What a workflow can do outside the run (files, programs, servers, the network), and which steps do it. */
  static async taskCapabilities(identifier: string) {
    const task: any = await TaskService.getByIdentifier(identifier);
    if (!task) throw new Error(`Workflow "${identifier}" not found`);
    return await capabilityReport(task.source);
  }

  /**
   * Returns the app with its source normalized to the current schema version, so a
   * stored v1 source is migrated on read (and persisted as v2 on its next save).
   * A source that can't be migrated/validated is returned untouched with
   * `source_error` set, so the desktop can show the problem instead of crashing.
   */
  static async appDetail(identifier: string) {
    const app = await AppService.getByIdentifier(identifier);
    if (!app) return app;
    try {
      const source = coreValidations.appObject.parseAppSource(app.source ?? '');
      return { ...app, source: JSON.stringify(source), source_error: null };
    } catch (error: any) {
      return { ...app, source_error: error?.message ?? String(error) };
    }
  }

  static async taskUpdateSource(identifier: any, source: any) {
    const rawTask = typeof source === 'string' ? JSON.parse(source) : source;
    const validatedTask = TaskValidator.validateFormat(rawTask);

    const actionTypeErrors = await TaskValidator.validateActionTypes(validatedTask.pipeline?.actions ?? []);
    if (actionTypeErrors.length > 0) {
      throw new Error(`task.validationFailed\n${actionTypeErrors.join('\n')}`);
    }

    // Steps typed or pasted in the code view come without identifiers; the ones they have are kept.
    if (validatedTask.pipeline?.actions) {
      validatedTask.pipeline.actions = this.addActionsIdentifiersIfMissing(validatedTask.pipeline.actions);
    }

    // A step from a hub (`hub` + `identifier`) whose workflow was changed here drops `hub`.
    const current: any = await TaskService.getByIdentifier(identifier);
    if (current) await reconcileHubSteps(current.source, validatedTask, current.hub_id ?? null);

    return await TaskService.updateSource(identifier, JSON.stringify(validatedTask));
  }

  /** Saved versions of a workflow, newest first, without their sources. */
  static async taskRevisionList(identifier: string) {
    const task = await TaskService.getByIdentifier(identifier);
    if (!task) throw new Error(`Workflow not found: ${identifier}`);
    return await TaskRevisionService.list(task.id);
  }

  /** One saved version, with its source, for the Versions tab preview. */
  static async taskRevisionDetail(identifier: string, revisionId: number) {
    const task = await TaskService.getByIdentifier(identifier);
    if (!task) throw new Error(`Workflow not found: ${identifier}`);
    const revision = await TaskRevisionService.get(task.id, Number(revisionId));
    if (!revision) throw new Error(`Version not found: ${revisionId}`);
    return { id: revision.id, origin: revision.origin, createdAt: revision.created_at, source: revision.source };
  }

  /**
   * Puts a saved version back. It's saved as a new version ('restore'), so the one it
   * replaces stays in the list. Checked like a builder save: an old version can use a
   * plugin that's no longer installed.
   */
  static async taskRevisionRestore(identifier: string, revisionId: number) {
    const task = await TaskService.getByIdentifier(identifier);
    if (!task) throw new Error(`Workflow not found: ${identifier}`);
    const revision = await TaskRevisionService.get(task.id, Number(revisionId));
    if (!revision) throw new Error(`Version not found: ${revisionId}`);

    const validatedTask = TaskValidator.validateFormat(JSON.parse(revision.source));
    const actionTypeErrors = await TaskValidator.validateActionTypes(validatedTask.pipeline?.actions ?? []);
    if (actionTypeErrors.length > 0) {
      throw new Error(`task.validationFailed\n${actionTypeErrors.join('\n')}`);
    }
    return await TaskService.updateSource(identifier, JSON.stringify(validatedTask), 'restore', {
      restoredFrom: revision.id,
    });
  }

  static async taskUpdateMeta(
    identifier: string,
    data: {
      name?: string;
      description?: string;
      author?: string;
      version?: string;
      // null clears it: the workflow runs on any platform.
      platform?: 'windows' | 'linux' | 'macos' | null;
      tags?: string[];
      // The workflow cache setting (lives in its source); null turns it off.
      cache?: WorkflowCacheConfig | null;
      // Whether it's a helper (lives in its source); false removes the key.
      helper?: boolean;
    }
  ) {
    const { cache, helper, ...meta } = data;
    // The settings that live in the source, applied together so a save is one version.
    const withSettings = (source: any) => {
      const next = { ...source };
      if (cache !== undefined) {
        if (cache) next.cache = cache;
        else delete next.cache;
      }
      if (helper !== undefined) {
        if (helper) next.helper = true;
        else delete next.helper;
      }
      return next;
    };
    // Checked before anything is written: a workflow with a step that can't be
    // skipped can't be cached.
    if (cache !== undefined) {
      const record = await TaskService.getByIdentifier(identifier);
      if (!record?.source) throw new Error(`Workflow not found: ${identifier}`);
      TaskValidator.validateFormat(withSettings(JSON.parse(record.source)));
    }
    let updated = await TaskService.updateMeta(identifier, meta);
    if ((cache !== undefined || helper !== undefined) && updated?.source) {
      const before = JSON.parse(updated.source);
      const next = withSettings(before);
      if (JSON.stringify(next) !== JSON.stringify(before)) {
        updated = await TaskService.updateSource(identifier, JSON.stringify(next));
      }
    }
    return updated;
  }

  static async taskUploadImage(identifier: string, dataUrl: string) {
    const relativePath = AssetService.saveImage('tasks', identifier, dataUrl);
    await TaskService.updateImage(identifier, relativePath);
    return { image: relativePath };
  }

  static async appUpdateSource(identifier: string, source: unknown) {
    const parsed = coreValidations.appObject.parseAppSource(source);
    return await AppService.updateSource(identifier, JSON.stringify(parsed));
  }

  /** Saved versions of an app, newest first, without their sources. */
  static async appRevisionList(identifier: string) {
    const app = await AppService.getByIdentifier(identifier);
    if (!app) throw new Error(`App not found: ${identifier}`);
    return await AppRevisionService.list(app.id);
  }

  /**
   * One saved version, with its source, for the Versions tab preview. `missingWorkflows`
   * lists the workflows it uses that are no longer installed: restoring an app version
   * puts back its pages, not the workflows they run.
   */
  static async appRevisionDetail(identifier: string, revisionId: number) {
    const app = await AppService.getByIdentifier(identifier);
    if (!app) throw new Error(`App not found: ${identifier}`);
    const revision = await AppRevisionService.get(app.id, Number(revisionId));
    if (!revision) throw new Error(`Version not found: ${revisionId}`);

    const declared: Record<string, { identifier?: string }> = JSON.parse(revision.source)?.workflows ?? {};
    const missingWorkflows: string[] = [];
    for (const [alias, ref] of Object.entries(declared)) {
      if (!ref?.identifier || !(await TaskService.getByIdentifier(ref.identifier))) missingWorkflows.push(alias);
    }
    return {
      id: revision.id,
      origin: revision.origin,
      createdAt: revision.created_at,
      source: revision.source,
      missingWorkflows,
    };
  }

  /**
   * Puts a saved version back, as a new version ('restore'), so the one it replaces
   * stays in the list. Checked like a builder save.
   */
  static async appRevisionRestore(identifier: string, revisionId: number) {
    const app = await AppService.getByIdentifier(identifier);
    if (!app) throw new Error(`App not found: ${identifier}`);
    const revision = await AppRevisionService.get(app.id, Number(revisionId));
    if (!revision) throw new Error(`Version not found: ${revisionId}`);

    const parsed = coreValidations.appObject.parseAppSource(revision.source);
    return await AppService.updateSource(identifier, JSON.stringify(parsed), 'restore', {
      restoredFrom: revision.id,
    });
  }

  static async appUpdateMeta(identifier: string, data: { name?: string; description?: string; author?: string; version?: string; platform?: string }) {
    return await AppService.updateMeta(identifier, data);
  }

  static async appUploadImage(identifier: string, dataUrl: string) {
    const relativePath = AssetService.saveImage('apps', identifier, dataUrl);
    await AppService.updateImage(identifier, relativePath);
    return { image: relativePath };
  }

  static async appNew(data: { name: string; description?: string; author?: string; source?: unknown; metadata?: any }) {
    const source = data.source
      ? coreValidations.appObject.parseAppSource(data.source)
      : coreValidations.appObject.createEmptyAppSource();
    source.version = '1.0.0';

    return await AppService.install({
      name: data.name,
      description: data.description,
      author: data.author,
      version: '1.0.0',
      metadata: data.metadata,
      source: JSON.stringify(source),
    });
  }

  /** Moves the app to the Trash (see TrashService). */
  static async appUninstall(identifier: string) {
    const trashId = await TrashService.trash('app', identifier);
    return { identifier, trashId };
  }

  /**
   * Installs an app from a YAML/JSON file. A `workflows` entry may point at a workflow
   * file instead of an installed workflow — `{ file: ./workflows/x.yml }`, relative to
   * the app file — so an app can ship with the workflows it needs: those workflows are
   * installed first and the entry is stored as `{ identifier }`.
   *
   * Everything is validated before anything is installed (the app with placeholder
   * identifiers, then every referenced workflow file), so a broken app or workflow
   * doesn't leave half an install behind. A bundled workflow that is already installed
   * (same name and steps, or the same file not edited since) is reused rather than
   * installed again.
   *
   * `choices` are the answers to appInstallCheck: replace an app with the same name, and
   * for each workflow alias use or replace an existing workflow, or install a copy.
   * Without them the app is a new app and a workflow that isn't the same is a new one.
   */
  static async appInstall(path: string, choices: AppInstallChoices = {}) {
    const { fileRefs, withIdentifiers } = Core.readAppFile(path);

    // Every choice is checked before anything is written.
    const appChoice = choices.app;
    if (appChoice && appChoice !== 'copy' && !(await AppService.getByIdentifier(appChoice.replace))) {
      throw new Error(`App to replace not found: ${appChoice.replace}`);
    }
    for (const [alias, choice] of Object.entries(choices.workflows ?? {})) {
      if (choice === 'copy') continue;
      const identifier = 'use' in choice ? choice.use : choice.replace;
      if (!(await TaskService.getByIdentifier(identifier))) {
        throw new Error(`Workflow chosen for "${alias}" not found: ${identifier}`);
      }
    }

    const installed: Record<string, string> = {};
    const sameInstall = new Map<string, string>();
    for (const [alias, file] of fileRefs) {
      const choice = choices.workflows?.[alias];
      if (choice && choice !== 'copy' && 'use' in choice) {
        installed[alias] = choice.use;
      } else if (choice && choice !== 'copy') {
        await Core.reloadFrom(choice.replace, Parser.importFromFile(file), nodePath.dirname(file));
        installed[alias] = choice.replace;
      } else if (choice === 'copy') {
        const validatedTask = TaskValidator.validateFormat(Parser.importFromFile(file));
        installed[alias] = (await Core.installValidated(validatedTask, nodePath.dirname(file), undefined, sameInstall)).identifier;
      } else {
        installed[alias] = (await Core.installOrReuseFile(file, sameInstall)).identifier;
      }
    }

    const { name, description, author, version, source } = splitAppDocument(withIdentifiers(installed));
    if (appChoice && appChoice !== 'copy') {
      await AppService.updateMeta(appChoice.replace, { name, description, author, version });
      await AppService.updateSource(appChoice.replace, source as string, 'reload');
      return await AppService.getByIdentifier(appChoice.replace);
    }
    return await AppService.install({ name, description, author, version, source });
  }

  /**
   * What installing this app file would duplicate, so Desktop can ask first: apps with the
   * same name, and for each bundled workflow either the one that will be reused (the same
   * workflow) or the workflows it may duplicate (same name or same file, but changed).
   * Nothing is installed; the file is checked like an install.
   */
  static async appInstallCheck(path: string): Promise<AppInstallCheck> {
    const { doc, fileRefs } = Core.readAppFile(path);
    const appName = typeof doc?.name === 'string' ? doc.name.trim() : '';
    const apps = appName
      ? (await AppService.getAll()).filter(
          (a: any) => !a.hub_id && (a.name ?? '').trim().toLowerCase() === appName.toLowerCase()
        )
      : [];

    const workflows: AppInstallCheck['workflows'] = [];
    const seen = new Set<string>();
    for (const [alias, file] of fileRefs) {
      const validatedTask = TaskValidator.validateFormat(Parser.importFromFile(file));
      const reuse = await Core.findSameWorkflow(validatedTask);
      const matches = reuse
        ? []
        : await TaskService.getInstallMatches(workflowFingerprint(validatedTask), validatedTask.name);
      workflows.push({
        alias,
        file: nodePath.basename(file),
        name: validatedTask.name,
        version: validatedTask.version ?? null,
        reuse: reuse?.identifier ?? null,
        matches: seen.has(file) ? [] : matches,
      });
      seen.add(file);
    }

    return {
      app: {
        name: appName,
        matches: apps.map((a: any) => ({
          identifier: a.identifier,
          name: a.name,
          version: a.version ?? null,
          createdAt: a.created_at ?? null,
        })),
      },
      workflows,
    };
  }

  /** Reads and checks an app file and every workflow file it names; writes nothing. */
  private static readAppFile(path: string) {
    const doc = Parser.importFromFile(path) as any;
    const baseDir = nodePath.dirname(path);
    const declared: Record<string, any> = doc?.workflows && typeof doc.workflows === 'object' ? doc.workflows : {};
    const fileRefs = Object.entries(declared)
      .filter(([, ref]) => ref && typeof ref === 'object' && typeof ref.file === 'string')
      .map(([alias, ref]) => [alias, nodePath.resolve(baseDir, ref.file)] as const);

    const withIdentifiers = (resolved: Record<string, string>) => ({
      ...doc,
      workflows: Object.fromEntries(
        Object.entries(declared).map(([alias, ref]) =>
          alias in resolved ? [alias, { identifier: resolved[alias] }] : [alias, ref]
        )
      ),
    });

    const hubRef = Object.entries(declared).find(([, ref]) => ref && typeof ref === 'object' && 'hub' in ref);
    if (hubRef) {
      throw new Error(`Workflow "${hubRef[0]}" comes from a hub. Install this app from the hub instead.`);
    }
    splitAppDocument(withIdentifiers(Object.fromEntries(fileRefs.map(([alias]) => [alias, 'pending']))));
    for (const [alias, file] of fileRefs) {
      if (!fs.existsSync(file)) throw new Error(`Workflow file for "${alias}" not found: ${file}`);
      TaskValidator.validateFormat(Parser.importFromFile(file));
    }
    return { doc, fileRefs, withIdentifiers };
  }

  /**
   * An installed workflow that is the same as this checked file: installed from these
   * exact contents and not edited since, or (wherever it came from) with the same name
   * and steps. Both sides go through an export first, so left-out secret values and step
   * identifiers don't count as a difference.
   */
  private static async findSameWorkflow(validatedTask: any): Promise<{ identifier: string } | null> {
    const unchanged = await TaskService.getUnchangedFileInstall(workflowFingerprint(validatedTask));
    if (unchanged) return { identifier: unchanged.identifier };
    const comparable = comparableFingerprint;
    const wanted = comparable(validatedTask);
    if (!wanted) return null;
    for (const candidate of await TaskService.getSameNameWithSource(validatedTask.name ?? '')) {
      let source: unknown;
      try {
        source = JSON.parse(candidate.source);
      } catch {
        continue;
      }
      if (comparable(source) === wanted) return { identifier: candidate.identifier };
    }
    return null;
  }

  /**
   * Validates a full global-variable payload (name/type/value/etc.) against the same
   * Zod schema the desktop create/edit form uses, so IPC callers that bypass that form
   * can't persist a name outside the `[a-zA-Z0-9_]+` format or a mistyped value.
   * Only call this with a complete payload — it doesn't fit the partial
   * `{ identifier, value }` updates issued by the "Set Variable" action at runtime.
   * On failure it throws the raw Zod issue messages (translation keys), one per line,
   * matching the convention `useErrorT`/`FormMessage` on the desktop already expect.
   */
  private static validateGlobalVariable(data: any) {
    const { createGlobalSchema, globalTypeOptions } = coreValidations.varObject;
    if (!globalTypeOptions.includes(data?.type)) {
      throw new Error(`Invalid variable type: ${data?.type}`);
    }
    const result = createGlobalSchema(data.type).safeParse(data);
    if (!result.success) {
      throw new Error(result.error.issues.map((issue) => issue.message).join('\n'));
    }
  }

  static async variableNew(data: any) {
    this.validateGlobalVariable(data);

    // Saves in the database
    const record = await GlobalVariableService.create(data);

    // Returns the record saved in the database
    return record;
  }

  static async variableEdit(data: any) {
    this.validateGlobalVariable(data);

    // Saves in the database
    const record = await GlobalVariableService.update(data);

    // Returns the record saved in the database
    return record;
  }

  static async variableDuplicate(identifier: string, name: string) {
    const existing = await GlobalVariableService.getByIdentifier(identifier);
    if (!existing) throw new Error(`Variable "${identifier}" not found`);

    const duplicateData = {
      name,
      // `description` is optional (undefined) in the schema but SQLite stores an
      // empty description as NULL, which Zod's `.optional()` rejects — coerce it.
      description: existing.description ?? undefined,
      type: existing.type,
      value: existing.value,
      // SQLite has no native boolean type — better-sqlite3 returns these as 0/1,
      // which Objection's jsonSchema validator rejects as not strictly boolean.
      secret: !!existing.secret,
      readonly: !!existing.readonly,
    };

    this.validateGlobalVariable(duplicateData);

    return await GlobalVariableService.create(duplicateData);
  }

  /**
   * Strips the DB identifier (not portable across installs) and, unless
   * includeSecrets is set, blanks the value of variables flagged `secret`
   * so they aren't written to disk in plaintext.
   */
  private static prepareVariablesForExport(variables: any[], includeSecrets: boolean) {
    let secretsRedacted = 0;
    const exportable = variables.map(({ identifier, ...rest }) => {
      if (rest.secret && !includeSecrets) {
        secretsRedacted++;
        return { ...rest, value: null };
      }
      return rest;
    });
    return { exportable, secretsRedacted };
  }

  static async variableExportAll(
    targetPath: string,
    includeSecrets: boolean = false
  ): Promise<{ count: number; secretsRedacted: number }> {
    const variables = await GlobalVariableService.getAll();
    if (variables.length === 0) throw new Error('No global variables found to export');

    const { exportable, secretsRedacted } = this.prepareVariablesForExport(variables, includeSecrets);

    Parser.exportToFile(targetPath, { variables: exportable });

    return { count: exportable.length, secretsRedacted };
  }

  static async taskNew(data: any) {
    // Adds the version
    data.version = '1.0.0';
    const parsedSource = JSON.parse(data.source);
    parsedSource.version = '1.0.0';
    data.source = JSON.stringify(parsedSource);

    // Saves in the database
    const record = await TaskService.install(data);

    // Returns the record saved in the database
    return record;
  }

  static async taskDuplicate(identifier: string, name: string) {
    const existing = await TaskService.getByIdentifier(identifier);
    if (!existing) throw new Error(`Workflow "${identifier}" not found`);
    if (!existing.source) throw new Error(`Workflow "${identifier}" has no source to duplicate`);

    const parsedSource = JSON.parse(existing.source);
    parsedSource.name = name;
    if (parsedSource.pipeline?.actions) {
      parsedSource.pipeline.actions = this.addActionsIdentifiers(parsedSource.pipeline.actions);
    }

    const record = await TaskService.install({
      name,
      description: existing.description,
      author: existing.author,
      version: existing.version,
      metadata: existing.metadata,
      tags: existing.tags,
      source: JSON.stringify(parsedSource),
    });

    // The copy goes in every project the original is in.
    if (existing.projects?.length) {
      for (const project of existing.projects) await ProjectService.assignTask(project.identifier, record.identifier);
      return await TaskService.getByIdentifier(record.identifier);
    }

    return record;
  }

  /** Writes a workflow's YAML to `targetPath`; a folder gets `<workflow-name>.yml` inside it. */
  /** Secret values stay out of the file unless `includeSecrets`. */
  static async taskExport(
    identifier: string,
    targetPath: string,
    includeSecrets: boolean = false
  ): Promise<{ path: string; secretsRedacted: number }> {
    const record = await TaskService.getByIdentifier(identifier);
    if (!record) throw new Error(`Workflow "${identifier}" not found`);
    if (!record.source) throw new Error(`Workflow "${identifier}" has no source to export`);

    const parsedSource = withoutHubIdentifiers(JSON.parse(record.source));
    const path =
      fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()
        ? nodePath.join(targetPath, `${fileSlug(record.name, 'workflow')}.yml`)
        : targetPath;

    // Exports to the yml file
    const exported = includeSecrets ? { source: parsedSource, count: 0 } : redactSecretValues(parsedSource);
    Parser.exportToFile(path, exported.source);
    return { path, secretsRedacted: exported.count };
  }

  /** For a client on another machine: the file itself, since a path here would mean nothing there. */
  static async taskExportContent(identifier: string, includeSecrets: boolean = false) {
    const record = await TaskService.getByIdentifier(identifier);
    if (!record) throw new Error(`Workflow "${identifier}" not found`);
    if (!record.source) throw new Error(`Workflow "${identifier}" has no source to export`);
    const source = withoutHubIdentifiers(JSON.parse(record.source));
    const exported = includeSecrets ? { source, count: 0 } : redactSecretValues(source);
    return {
      content: Parser.exportToString(exported.source),
      fileName: `${fileSlug(record.name, 'workflow')}.yml`,
      secretsRedacted: exported.count,
    };
  }

  /** Same for every workflow: the zip itself, base64 encoded. */
  static async taskExportAllContent(includeSecrets: boolean = false) {
    const folder = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'tipeline-export-'));
    try {
      const zip = nodePath.join(folder, 'workflows.zip');
      const { count, secretsRedacted } = await Core.taskExportAll(zip, includeSecrets);
      return { zipBase64: fs.readFileSync(zip).toString('base64'), count, secretsRedacted };
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  static async taskExportAll(
    targetPath: string,
    includeSecrets: boolean = false
  ): Promise<{ count: number; secretsRedacted: number }> {
    const tasks = await TaskService.getAllWithSource();
    const exportable = tasks.filter((t) => t.source);
    if (exportable.length === 0) throw new Error('No workflows with exportable source found');
    const fileNames = readableFileNames(exportable, 'workflow');
    let secretsRedacted = 0;

    fs.mkdirSync(nodePath.dirname(targetPath), { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const outStream = fs.createWriteStream(targetPath);
      const archive = new ZipArchive({ zlib: { level: 9 } });
      outStream.on('close', () => resolve());
      outStream.on('error', reject);
      archive.on('warning', reject);
      archive.on('error', reject);
      archive.pipe(outStream);

      for (const task of exportable) {
        const source = withoutHubIdentifiers(JSON.parse(task.source!));
        const exported = includeSecrets ? { source, count: 0 } : redactSecretValues(source);
        secretsRedacted += exported.count;
        archive.append(Parser.exportToString(exported.source), { name: `${fileNames.get(task.identifier)}.yml` });
      }

      archive.finalize();
    });

    return { count: exportable.length, secretsRedacted };
  }

  /**
   * Exports apps to a zip that "Install App" can read once unzipped: each app as
   * `<app-name>.yml`, with its workflows under `workflows/` and referenced as
   * `{ file: ./workflows/<workflow-name>.yml }` — the same layout as examples/apps.
   * Names that would clash get the start of their identifier added.
   * A workflow two apps share is written once. A workflow that's no longer
   * installed keeps its `{ identifier }` reference. No identifiers = every app.
   */
  static async appExport(targetPath: string, identifiers?: string[]): Promise<{ count: number; workflowCount: number }> {
    const all = await AppService.getAll();
    const selected = identifiers?.length ? all.filter((a: any) => identifiers.includes(a.identifier)) : all;
    if (identifiers?.length && selected.length !== identifiers.length) {
      const missing = identifiers.filter((id) => !selected.some((a: any) => a.identifier === id));
      throw new Error(`App not found: ${missing.join(', ')}`);
    }

    const apps: {
      identifier: string;
      name: string;
      doc: Record<string, unknown>;
      refs: Record<string, { identifier: string }>;
      source: Record<string, unknown>;
    }[] = [];
    const workflows = new Map<string, { name: string; yaml: string }>();
    for (const { identifier } of selected) {
      const record = await AppService.getByIdentifier(identifier);
      if (!record?.source) continue;
      const { version: _sourceVersion, workflows: refs = {}, ...source } = coreValidations.appObject.parseAppSource(record.source) as any;

      for (const ref of Object.values<{ identifier: string }>(refs)) {
        if (workflows.has(ref.identifier)) continue;
        const task = await TaskService.getByIdentifier(ref.identifier);
        if (task?.source) workflows.set(ref.identifier, { name: task.name, yaml: Parser.exportToString(redactSecretValues(JSON.parse(task.source)).source) });
      }

      const meta = { name: record.name, description: record.description, author: record.author, version: record.version };
      const doc = Object.fromEntries(Object.entries(meta).filter(([, v]) => v != null && v !== ''));
      apps.push({ identifier, name: record.name, doc, refs, source });
    }
    if (apps.length === 0) throw new Error('No apps with exportable source found');

    // File names are picked once every workflow is known, so clashing names get told apart.
    const appFiles = readableFileNames(apps, 'app');
    const workflowFiles = readableFileNames(
      [...workflows].map(([identifier, { name }]) => ({ identifier, name })),
      'workflow'
    );
    const appDoc = (app: (typeof apps)[number]) => {
      const fileRefs = Object.fromEntries(
        Object.entries(app.refs).map(([alias, ref]) => [
          alias,
          workflows.has(ref.identifier) ? { file: `./workflows/${workflowFiles.get(ref.identifier)}.yml` } : ref,
        ])
      );
      return { ...app.doc, workflows: fileRefs, ...app.source };
    };

    fs.mkdirSync(nodePath.dirname(targetPath), { recursive: true });

    await new Promise<void>((resolve, reject) => {
      const outStream = fs.createWriteStream(targetPath);
      const archive = new ZipArchive({ zlib: { level: 9 } });
      outStream.on('close', () => resolve());
      outStream.on('error', reject);
      archive.on('warning', reject);
      archive.on('error', reject);
      archive.pipe(outStream);

      for (const app of apps) {
        archive.append(Parser.exportToString(appDoc(app)), { name: `${appFiles.get(app.identifier)}.yml` });
      }
      for (const [identifier, { yaml }] of workflows) {
        archive.append(yaml, { name: `workflows/${workflowFiles.get(identifier)}.yml` });
      }

      archive.finalize();
    });

    return { count: apps.length, workflowCount: workflows.size };
  }

  /** Everything a user builds, in one zip — see BackupService for the layout. */
  static async fullBackup(targetPath: string, includeSecrets: boolean = false) {
    return await BackupService.create(targetPath, includeSecrets);
  }

  /** One project's workflows, apps and the globals they use, in the backup format. */
  static async projectExport(identifier: string, targetPath: string, includeSecrets: boolean = false) {
    return await BackupService.create(targetPath, includeSecrets, { project: identifier });
  }

  /** What the workflows in a backup or project export can do, before restoring it. */
  static async backupCapabilities(archivePath: string, projectOnly = false) {
    return await combinedCapabilityReport(await BackupService.readWorkflows(archivePath, { projectOnly }));
  }

  /** Imports a project export (rejects full backups); matched by identifier like a restore. */
  static async projectImport(archivePath: string, mode: RestoreMode = 'skip'): Promise<RestoreResult> {
    const { result } = await BackupService.restore(archivePath, mode, { projectOnly: true });
    return result;
  }

  /**
   * Restores a full backup. Schedules come back through the job runner so their
   * timers start without a restart; one that fails to start is reported, not fatal.
   */
  static async fullRestore(archivePath: string, mode: RestoreMode = 'skip'): Promise<RestoreResult> {
    const { result, startSchedules, stopSchedules } = await BackupService.restore(archivePath, mode);
    const runner = getJobRunner();
    for (const identifier of stopSchedules) {
      await runner.toggleSchedule(identifier, false).catch(() => {});
    }
    for (const identifier of startSchedules) {
      try {
        await runner.toggleSchedule(identifier, true);
      } catch (e: any) {
        result.warnings.push(`Schedule ${identifier} was restored but could not be started: ${e.message}`);
      }
    }
    return result;
  }

  static async taskValidate(path: string): Promise<string> {
    return Core.validateParsed(Parser.importFromFile(path));
  }

  /** For a file on the sender's machine: `tipeline workflow validate` with a remote active. */
  static async taskValidateContent(content: string): Promise<string> {
    const parsedTask = Parser.importFromString(content);
    assertNoLocalFiles(parsedTask);
    return Core.validateParsed(parsedTask);
  }

  private static async validateParsed(parsedTask: unknown): Promise<string> {
    const validatedTask = TaskValidator.validateFormat(parsedTask);

    await Core.assertActionsInstallable(validatedTask.pipeline?.actions ?? []);

    return 'Workflow validated successfully';
  }

  /** What validating, installing and reloading all check: known steps with valid params. */
  private static async assertActionsInstallable(actions: any[]): Promise<void> {
    const errors = await TaskValidator.validateActionTypes(actions, undefined, { params: true });
    if (errors.length > 0) throw new Error(`task.validationFailed\n${errors.join('\n')}`);
  }

  static async taskInstallFromContent(
    content: string,
    baseDir?: string,
    metadata?: Record<string, unknown>,
    fromElsewhere = false
  ) {
    const rawTask = Parser.importFromString(content);
    if (fromElsewhere) assertNoLocalFiles(rawTask);
    return await Core.installValidated(TaskValidator.validateFormat(rawTask), baseDir ?? process.cwd(), metadata);
  }

  /**
   * Workflows the file in `content` may duplicate: installed from the same contents, or
   * with the same name. Desktop and the CLI ask before installing, to offer Replace.
   */
  static async taskInstallMatches(content: string) {
    const validatedTask = TaskValidator.validateFormat(Parser.importFromString(content));
    return await TaskService.getInstallMatches(workflowFingerprint(validatedTask), validatedTask.name);
  }

  /**
   * Saves a checked workflow file as a new workflow, installing (or reusing) the files its
   * sub-workflow steps name. Remembers which file contents it came from and what it saved,
   * so a later install can tell an identical, unedited copy apart (see TaskService.fileInstalls).
   */
  private static async installValidated(
    validatedTask: any,
    baseDir: string,
    metadata?: Record<string, unknown>,
    installed?: Map<string, string>
  ) {
    // A workflow that can do what the organization's policy doesn't allow isn't installed.
    if (OrganizationPolicy.deniedCapabilities().length) {
      const report = await capabilityReport(validatedTask);
      OrganizationPolicy.assertCapabilitiesAllowed(
        `Workflow "${validatedTask.name ?? 'without a name'}"`,
        report.capabilities.map((c) => c.capability)
      );
    }
    const fileFingerprint = workflowFingerprint(validatedTask);

    // Before sub-workflows are installed, so a refused workflow leaves nothing behind.
    await Core.assertActionsInstallable(validatedTask.pipeline?.actions ?? []);

    const { name, version, description, author, tags } = validatedTask;

    if (validatedTask.pipeline?.actions) {
      validatedTask.pipeline.actions = await this.resolveSubtaskPaths(
        validatedTask.pipeline.actions,
        baseDir,
        installed,
        validatedTask.name
      );
      validatedTask.pipeline.actions = this.addActionsIdentifiers(validatedTask.pipeline.actions);
    }

    const source = JSON.stringify(validatedTask);
    return await TaskService.install({
      name,
      version,
      description,
      author,
      tags: Array.isArray(tags) ? tags : [],
      metadata: { ...(metadata ?? {}), fileFingerprint, installedSourceHash: sourceHash(source) },
      source,
    });
  }

  /**
   * Saves workflow YAML the assistant wrote as a draft: checked first (nothing is
   * saved if it has errors), then installed with metadata.draft so it can't run
   * from the assistant, a schedule or an app until someone marks it ready.
   */
  static async draftCreate(yaml: string, schedule?: string | null) {
    const check = await checkWorkflowYaml(yaml);
    // A proposed schedule is checked like one typed in Desktop, so a mistake comes back to fix.
    let draftSchedule: DraftSchedule | null = null;
    if (schedule && schedule.trim()) {
      try {
        draftSchedule = { when: schedule.trim(), ...resolveScheduleTiming({ when: schedule }) };
      } catch (error: any) {
        check.valid = false;
        check.errors = [...check.errors, `schedule: ${error.message}`];
      }
      let parsed: unknown = null;
      try {
        parsed = Parser.importFromString(yaml);
      } catch {
        // checkWorkflowYaml already reported it
      }
      if (draftSchedule && repeatsOnATimer(parsed)) {
        check.valid = false;
        check.errors = [
          ...check.errors,
          `schedule: the schedule (${schedule.trim()}) already starts this workflow each time. Remove the loop and ` +
            'wait that repeat it: the workflow should do the work once.',
        ];
      }
    }
    if (!check.valid) return { created: false as const, ...check };
    // The person who asked owns the draft: their Settings → Defaults author, else this
    // computer's account name. That the assistant wrote it stays in metadata.draftedBy.
    const author = (await Core.draftAuthor()) ?? '';
    const content = author ? setWorkflowAuthor(yaml, author) : yaml;
    const task = await Core.taskInstallFromContent(content, undefined, {
      draft: true,
      draftedBy: 'assistant',
      ...(draftSchedule ? { draftSchedule } : {}),
    });
    return {
      created: true as const,
      identifier: task.identifier,
      name: task.name,
      warnings: check.warnings,
      ...(draftSchedule ? { schedule: draftSchedule } : {}),
    };
  }

  private static async draftAuthor(): Promise<string | null> {
    const configured = (await SettingsService.get('defaultAuthor'))?.trim();
    if (configured) return configured;
    // Same fallback as Desktop's New Workflow dialog: the account's full name, else its username.
    return (await accountDisplayName()) || null;
  }

  static async taskInstall(path: string, metadata?: Record<string, unknown>) {
    const validatedTask = TaskValidator.validateFormat(Parser.importFromFile(path));
    return await Core.installValidated(validatedTask, nodePath.dirname(path), metadata);
  }

  /**
   * For a file another workflow or an app ships: the same workflow when one is installed
   * (see findSameWorkflow), else a new install of it.
   */
  private static async installOrReuseFile(path: string, installed: Map<string, string>) {
    const validatedTask = TaskValidator.validateFormat(Parser.importFromFile(path));
    const existing = await Core.findSameWorkflow(validatedTask);
    if (existing) return existing;
    return await Core.installValidated(validatedTask, nodePath.dirname(path), undefined, installed);
  }

  /**
   * Recursively walks all actions. When a subtask.exec with a `path` param is found,
   * installs the subtask and replaces `path` with the resulting `identifier`. One with a
   * `hub` reference (a workflow published to a hub, installed from its file) gets the
   * identifier of the one copy installed from a hub under that catalog id, and is refused
   * when there is none (or several).
   */
  private static async resolveSubtaskPaths(
    actions: any[],
    baseDir: string,
    installed: Map<string, string> = new Map(),
    ownerName?: string
  ): Promise<any[]> {
    if (!Array.isArray(actions)) return actions;

    // One step at a time, and a file named by several steps is installed once: steps
    // installed side by side made one copy each and raced to create the same new tags.
    const resolved: any[] = [];
    for (let action of actions) {
      if (action.params?.actions && Array.isArray(action.params.actions)) {
        action = {
          ...action,
          params: {
            ...action.params,
            actions: await this.resolveSubtaskPaths(action.params.actions, baseDir, installed, ownerName),
          },
        };
      }

      if (Array.isArray(action.params?.statements)) {
        const statements = [];
        for (const stmt of action.params.statements) {
          statements.push(
            Array.isArray(stmt.actions)
              ? { ...stmt, actions: await this.resolveSubtaskPaths(stmt.actions, baseDir, installed, ownerName) }
              : stmt
          );
        }
        action = { ...action, params: { ...action.params, statements } };
      }

      const hubRef = typeof action.params?.hub === 'string' ? action.params.hub.trim() : '';
      if (action.group === 'subtask' && action.name === 'exec' && hubRef && !action.params?.path) {
        const copy = await TaskService.findHubCopy(hubRef);
        if (!copy) {
          const several = (await TaskService.getByCatalogIdentifier(hubRef)).length > 1;
          throw new Error(
            `"${ownerName ?? 'This workflow'}" calls "${hubRef}" from a hub. ` +
              (several
                ? `Several hubs have a workflow "${hubRef}" installed, so it can't tell which one: install it from its hub instead.`
                : `Install it from its hub first, then install this file again.`)
          );
        }
        action = { ...action, params: { ...action.params, hub: hubRef, identifier: copy.identifier } };
      }

      if (action.group === 'subtask' && action.name === 'exec' && action.params?.path) {
        const subtaskPath =
          action.params.path.startsWith('./') || action.params.path.startsWith('../')
            ? nodePath.resolve(baseDir, action.params.path)
            : action.params.path;

        let identifier = installed.get(subtaskPath);
        if (!identifier) {
          identifier = (await Core.installOrReuseFile(subtaskPath, installed)).identifier;
          installed.set(subtaskPath, identifier);
        }
        const { path: _path, ...restParams } = action.params;
        action = { ...action, params: { ...restParams, identifier } };
      }

      resolved.push(action);
    }
    return resolved;
  }

  /**
   * Recursively adds unique identifiers to all actions and nested actions
   * @param actions - Array of action objects
   * @returns Array of actions with identifiers added
   */
  private static addActionsIdentifiers(actions: any[]): any[] {
    return sharedAddActionsIdentifiers(actions);
  }

  /**
   * Like addActionsIdentifiers but preserves existing identifiers — only assigns new ones
   * to actions that don't already have one. Used by taskReload and saves to keep stable
   * action references (run history, breakpoints). An empty identifier counts as missing, and
   * so does one a step before it in the workflow already has (a pasted copy): a run keys its
   * steps by identifier, and two the same collide.
   */
  private static addActionsIdentifiersIfMissing(actions: any[], seen = new Set<string>()): any[] {
    if (!Array.isArray(actions)) return actions;

    return actions.map((action) => {
      const kept = typeof action?.identifier === 'string' && action.identifier !== '' && !seen.has(action.identifier);
      const actionWithId = {
        ...action,
        identifier: kept ? action.identifier : generateIdentifier(),
      };
      seen.add(actionWithId.identifier);

      if (actionWithId.params?.actions && Array.isArray(actionWithId.params.actions)) {
        actionWithId.params = {
          ...actionWithId.params,
          actions: this.addActionsIdentifiersIfMissing(actionWithId.params.actions, seen),
        };
      }

      return actionWithId;
    });
  }

  static async taskReload(identifier: string, path: string) {
    return Core.reloadFrom(identifier, Parser.importFromFile(path), nodePath.dirname(path));
  }

  /** For a file on the sender's machine: `tipeline workflow reload` with a remote active. */
  static async taskReloadContent(identifier: string, content: string, baseDir?: string) {
    const rawTask = Parser.importFromString(content);
    // Desktop's Replace sends the file's folder, like an install; from elsewhere there is none.
    if (!baseDir) assertNoLocalFiles(rawTask);
    return Core.reloadFrom(identifier, rawTask, baseDir ?? process.cwd());
  }

  private static async reloadFrom(identifier: string, rawTask: unknown, baseDir: string) {
    const existing = await TaskService.getByIdentifier(identifier);
    if (!existing) throw new Error(`Workflow "${identifier}" not found`);

    const validatedTask = TaskValidator.validateFormat(rawTask);
    const fileFingerprint = workflowFingerprint(validatedTask);

    const { name, version, description, author, platform, tags } = validatedTask as any;

    // Before sub-workflows are installed, so a refused workflow leaves nothing behind.
    await Core.assertActionsInstallable(validatedTask.pipeline?.actions ?? []);

    if (validatedTask.pipeline?.actions) {
      validatedTask.pipeline.actions = await this.resolveSubtaskPaths(
        validatedTask.pipeline.actions,
        baseDir,
        undefined,
        (validatedTask as any).name
      );
      validatedTask.pipeline.actions = this.addActionsIdentifiersIfMissing(
        validatedTask.pipeline.actions
      );
    }

    return await TaskService.reload(identifier, {
      name,
      version,
      description,
      author,
      platform,
      tags: Array.isArray(tags) ? tags : undefined,
      source: JSON.stringify(validatedTask),
      fileFingerprint,
    });
  }

  /** Moves the workflow to the Trash (see TrashService). */
  static async taskUninstall(identifier: string) {
    const trashId = await TrashService.trash('task', identifier);
    return { identifier, trashId };
  }

  static async trashList() {
    return await TrashService.list();
  }

  static async trashRestore(id: number) {
    return await TrashService.restore(Number(id));
  }

  static async trashDelete(ids: number[]) {
    return { removed: await TrashService.remove((ids ?? []).map(Number)) };
  }

  static async trashEmpty() {
    return { removed: await TrashService.empty() };
  }

  static async variableDelete(identifier: string) {
    return await GlobalVariableService.delete(identifier);
  }

  /**
   * Finds every task whose source references a variable by name, so the
   * Desktop UI can warn before deleting a global variable that's still in
   * use. Scans the whole stored source (stringified) rather than only known
   * template fields, since references can appear in nested action params
   * (props, context, etc) the caller shouldn't need to enumerate.
   */
  static async variableUsage(name: string): Promise<{ taskIdentifier: string; taskName: string }[]> {
    const tasks = await TaskService.getAllWithSource();
    const usages: { taskIdentifier: string; taskName: string }[] = [];
    for (const task of tasks) {
      if (task.source && sourceReferencesVariable(task.source, name)) {
        usages.push({ taskIdentifier: task.identifier, taskName: task.name });
      }
    }
    return usages;
  }

  static async tagList() {
    return await TagService.getAll();
  }

  static async tagNew(data: any) {
    return await TagService.create(data.label);
  }

  static async tagRename(data: any) {
    return await TagService.rename(data.id, data.label);
  }

  static async tagDelete(id: number) {
    return await TagService.delete(id);
  }

  /** `excludeTasks`: workflow identifiers whose runs are left out (a Server's private ones). */
  static async pipelineList(
    taskIdentifier: string | null,
    limit = 100,
    offset = 0,
    status?: string,
    excludeTasks: string[] = []
  ) {
    if (taskIdentifier) {
      if (excludeTasks.includes(taskIdentifier)) return [];
      return await PipelineService.getByTaskIdentifier(taskIdentifier, limit, offset, status);
    } else {
      return await PipelineService.getAllWithTaskName(limit, offset, status, excludeTasks);
    }
  }

  /** Runs started, and failed, per period: the dashboard's Today row. */
  static async pipelineStats(boundaries: unknown, excludeTasks: string[] = []) {
    if (!Array.isArray(boundaries) || !boundaries.every((b) => typeof b === 'string' && !Number.isNaN(Date.parse(b)))) {
      throw new Error('boundaries must be a list of ISO dates');
    }
    return await PipelineService.countsByPeriod(boundaries as string[], excludeTasks);
  }

  static async pipelineDetail(pipelineIdentifier: string) {
    const pipeline = await PipelineService.getByIdentifierWithActions(pipelineIdentifier);
    if (!pipeline) return pipeline;
    // Steps with `cache:` whose result held a secret, so it wasn't cached (see Block).
    const skipped = (pipeline as any).metadata?.cacheSkipped;
    if (Array.isArray(skipped) && Array.isArray((pipeline as any).actions)) {
      for (const action of (pipeline as any).actions) {
        if (skipped.includes(action.identifier)) action.cacheSkipped = 'secret';
      }
    }
    return Object.assign(pipeline, {
      variables: await Core.pipelineVariableValues(pipeline),
      // The runs its sub-workflow steps started, for the run page to nest and link them.
      children: await PipelineService.getChildRuns(pipeline.identifier),
    });
  }

  /**
   * The values a run's variables ended with (the current-value rows, not the per-iteration
   * snapshots). Secret variables, env-sourced ones and any value sealed because it held a
   * secret keep their name but never their value — viewers can read run details too.
   */
  private static async pipelineVariableValues(pipeline: { id: number; source?: string | null }) {
    const hidden = (await Core.sensitiveVariableNamesByPipeline([pipeline])).get(pipeline.id);
    const rows = await PipelineVariableService.getForDisplay(pipeline.id);
    return rows.map((row) => {
      // A value sealed because it held a secret, or erased after the run, is hidden too.
      const isHidden =
        row.scope === 'env' || !!hidden?.has(row.name) || isHiddenStored(row.value);
      let value: unknown = null;
      if (!isHidden) {
        try {
          value = JSON.parse(row.value);
        } catch {
          value = row.value;
        }
      }
      return { name: row.name, value, type: row.type ?? null, scope: row.scope, hidden: isHidden };
    });
  }

  static async pipelineClear(taskIdentifier: string) {
    const task = await TaskService.getByIdentifier(taskIdentifier);
    if (!task) throw new Error(`Workflow not found: ${taskIdentifier}`);
    const identifiers = await PipelineService.deleteAllForTask(task.id);
    return { deleted: identifiers.length, identifiers };
  }

  static async pipelineDelete(identifiers: string[]) {
    if (!Array.isArray(identifiers)) throw new Error('pipelineDelete needs a list of run identifiers');
    const deleted = await PipelineService.deleteByIdentifiers(identifiers);
    return { deleted: deleted.length, identifiers: deleted };
  }

  static async pipelineClearAll() {
    const identifiers = await PipelineService.deleteAll();
    return { deleted: identifiers.length, identifiers };
  }

  static async tableDataFetch(params: {
    taskIdentifier: string;
    sourceType: 'actionResults' | 'variables';
    filterMode: 'latest' | 'byId' | 'dateRange' | 'range';
    pipelineIdentifier?: string;
    dateFrom?: string;
    dateTo?: string;
    count?: number;
    actionIdentifier?: string;
    variableName?: string;
  }) {
    const { taskIdentifier, sourceType, filterMode, pipelineIdentifier, dateFrom, dateTo, count, actionIdentifier, variableName } = params;

    const task = await TaskService.getByIdentifier(taskIdentifier);
    if (!task) throw new Error(`Workflow not found: ${taskIdentifier}`);

    const pipelines = await PipelineService.getFilteredByTask(task.id, filterMode, {
      pipelineIdentifier,
      dateFrom,
      dateTo,
      count,
    });

    if (pipelines.length === 0) return [];
    const pipelineIds = pipelines.map((p) => p.id);

    if (sourceType === 'actionResults') {
      const actions = await PipelineActionService.getByPipelineIds(pipelineIds, actionIdentifier);
      return actions.map((a) => {
        const pipeline = pipelines.find((p) => p.id === a.pipeline_id);
        const result = typeof a.result === 'string' ? (() => { try { return JSON.parse(a.result as string); } catch { return a.result; } })() : a.result;
        const resultFields = typeof result === 'object' && result !== null ? result : { result };
        return {
          pipeline_identifier: pipeline?.identifier ?? '',
          pipeline_started_at: pipeline?.started_at ?? '',
          action_identifier: a.identifier,
          status: a.status,
          ...resultFields,
        };
      });
    } else {
      const hidden = await Core.sensitiveVariableNamesByPipeline(pipelines);
      const vars = (await PipelineVariableService.getByPipelineIds(pipelineIds, variableName)).filter(
        (v) => v.scope !== 'env' && !hidden.get(v.pipeline_id)?.has(v.name)
      );
      return vars.map((v) => {
        const pipeline = pipelines.find((p) => p.id === v.pipeline_id);
        // The real value: a list or object variable stays a list or object, so an app can
        // keep it in state or loop over it. Tables show such a cell as JSON text themselves.
        let value: any;
        try { value = JSON.parse(v.value); } catch { value = v.value; }
        return {
          pipeline_identifier: pipeline?.identifier ?? '',
          pipeline_started_at: pipeline?.started_at ?? '',
          name: v.name,
          value,
          type: v.type,
          scope: v.scope,
        };
      });
    }
  }

  /**
   * Finds a runnable in an app's stored source and resolves its workflow alias. Runs and
   * history reads always use the stored definition — the renderer only names which
   * runnable to call — so an app can't reach a workflow it doesn't declare.
   */
  private static async resolveAppRunnable(appIdentifier: string, pageId: string, runnableName: string) {
    const app = await AppService.getByIdentifier(appIdentifier);
    if (!app) throw new Error(`App not found: ${appIdentifier}`);
    const source = coreValidations.appObject.parseAppSource(app.source ?? '');
    const page = source.pages.find((p) => p.id === pageId);
    if (!page) throw new Error(`Page "${pageId}" not found in app`);
    const runnable = page.runnables[runnableName];
    if (!runnable) throw new Error(`Runnable "${runnableName}" not found on page "${pageId}"`);
    // Existence of the alias is guaranteed by parseAppSource's cross-reference checks.
    const ref = source.workflows[runnable.workflow];
    let taskIdentifier = ref.identifier;
    if (ref.hub && !(await TaskService.getByIdentifier(taskIdentifier))) {
      // Installed again from its hub since (a new identifier): found by its hub reference.
      const copy = await TaskService.findHubCopy(ref.hub, (app as any).hub_id ?? null);
      if (copy) taskIdentifier = copy.identifier;
      else throw new Error(`App "${app.name}" needs the workflow "${ref.hub}" from its hub. Install it again from the Hub.`);
    }
    return { runnable, taskIdentifier, appName: app.name as string };
  }

  /**
   * Runs an app runnable (`mode: run`). `inputs` holds the values the desktop resolved
   * for the runnable's declared inputs; each must target a non-private variable of the
   * workflow, and each requested output a non-private, non-secret one. Resolves when the
   * run finishes; the outputs reach the caller on the top-level `taskEnd` event.
   */
  static async appRun(
    params: {
      appIdentifier: string;
      pageId: string;
      runnable: string;
      inputs?: Record<string, unknown>;
      // 'refresh' runs the workflow even when its outputs are cached (an app's refresh button).
      cache?: unknown;
      /** Set by the Server: its signed-in user. */
      startedBy?: unknown;
    },
    correlationId: string
  ) {
    const { runnable, taskIdentifier, appName } = await Core.resolveAppRunnable(
      params.appIdentifier,
      params.pageId,
      params.runnable
    );
    if (runnable.mode !== 'run') {
      throw new Error(`Runnable "${params.runnable}" reads run history and can't be run`);
    }

    const task = await TaskService.getByIdentifier(taskIdentifier);
    if (!task?.source) throw new Error(`Workflow not found: ${taskIdentifier}`);
    const declared: any[] = JSON.parse(task.source)?.pipeline?.variables ?? [];
    const find = (name: string) => declared.find((v) => v?.name === name);

    const inputs: Record<string, unknown> = { ...(params.inputs ?? {}) };
    for (const key of Object.keys(inputs)) {
      if (!Object.prototype.hasOwnProperty.call(runnable.inputs, key)) {
        throw new Error(`Input "${key}" is not declared on runnable "${params.runnable}"`);
      }
      const variable = find(key);
      if (!variable) throw new Error(`Workflow has no variable "${key}"`);
      if ((variable.visibility ?? 'private') === 'private') {
        throw new Error(`Variable "${key}" is private and cannot be set by an app.`);
      }
      if (variable.output) {
        throw new Error(`Variable "${key}" is an output of the workflow and cannot be set by an app.`);
      }
      // An empty form field means "not provided" for anything but a string: the
      // workflow keeps its own default instead of failing to read "" as a number,
      // date, boolean, array or object.
      if (inputs[key] === '' && (variable.type ?? 'string') !== 'string') delete inputs[key];
    }
    for (const name of runnable.outputs) {
      const variable = find(name);
      if (!variable) throw new Error(`Workflow has no variable "${name}"`);
      if ((variable.visibility ?? 'private') === 'private') {
        throw new Error(`Variable "${name}" is private and cannot be read by an app.`);
      }
      if (variable.secret) throw new Error(`Variable "${name}" is secret and cannot be read by an app.`);
    }

    await Core.exec(taskIdentifier, correlationId, inputs, false, false, {
      ephemeral: !runnable.persist,
      outputs: runnable.outputs,
      // Recorded on the pipeline so run history shows which app, page and runnable ran it.
      trigger: { type: 'app', appIdentifier: params.appIdentifier, appName, pageId: params.pageId, runnable: params.runnable },
      // The signed-in Server user, when the Server sent it (the trigger stays 'app').
      startedBy: toStartedBy(params.startedBy),
      cacheMode: toCacheMode(params.cache),
    });
    return { taskIdentifier };
  }

  /**
   * Alerts raised by workflows (alert.raise), newest raise first: open ones only, or
   * with `includeClosed` also acknowledged and resolved ones. `taskIdentifier` narrows
   * it to one workflow, `ids` to some alerts.
   */
  static async alertList(params: AlertListQuery = {}) {
    return await AlertService.list({
      includeClosed: params.includeClosed === true,
      taskIdentifier: typeof params.taskIdentifier === 'string' ? params.taskIdentifier : undefined,
      ids: Array.isArray(params.ids) ? params.ids.map(String) : undefined,
    });
  }

  /**
   * Acknowledges alerts: `{ id }`, `{ ids }` or `{ all: true }`. They leave Needs you and
   * stay quiet while their workflow keeps raising the same key, until it resolves it.
   */
  static async alertDismiss(params: { id?: string; ids?: string[]; all?: boolean; dismissedBy?: string } = {}) {
    if (!params.all && !params.id && !params.ids?.length) throw new Error('Say which alert to dismiss: id, ids or all');
    const dismissed = await AlertService.dismiss(
      { id: params.id, ids: params.ids, all: params.all === true },
      params.dismissedBy ?? null
    );
    return { dismissed };
  }

  /**
   * Closes alerts by hand (`{ id }` or `{ ids }`): the person fixed the problem, so the next
   * raise with the same key is a new alert that notifies again. Open or dismissed ones.
   */
  static async alertResolve(params: { id?: string; ids?: string[]; resolvedBy?: string } = {}) {
    const ids = [...(params.ids ?? []), ...(params.id ? [params.id] : [])].map(String);
    if (!ids.length) throw new Error('Say which alert to resolve: id or ids');
    const resolved = await AlertService.resolveByIds(ids, params.resolvedBy ?? null);
    return { resolved };
  }

  /** Puts an acknowledged alert back in Needs you. */
  static async alertReopen(params: { id?: string } = {}) {
    if (!params.id) throw new Error('Say which alert to reopen');
    if (!(await AlertService.reopen(params.id))) throw new Error('No dismissed alert with this id');
    return { reopened: true };
  }

  /**
   * Decisions already made, newest first: who approved or rejected what, when, and why —
   * including automatic ones (`decidedBy: timeout`). Reads the most recent `limit` runs
   * that had an approval (optionally only these workflows).
   */
  static async approvalHistory(params: { taskIdentifiers?: string[]; limit?: number } = {}) {
    const rows = await PipelineService.getDecidedApprovals(params.taskIdentifiers, Math.min(params.limit ?? 200, 500));
    const decisions = rows.flatMap((r: any) => {
      const metadata = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata ?? {});
      return Object.entries((metadata.approvals ?? {}) as Record<string, any>).map(([key, d]) => ({
        key,
        pipelineIdentifier: r.identifier,
        taskIdentifier: r.task_identifier,
        workflowName: r.task_name,
        title: d.title ?? '',
        requestedAt: d.requestedAt ?? null,
        approved: d.approved === true,
        comment: d.comment ?? '',
        decidedBy: d.decidedBy ?? '',
        decidedAt: d.decidedAt ?? null,
        runStatus: r.status,
        trigger: metadata.trigger ?? null,
      }));
    });
    return decisions.sort((a, b) => String(b.decidedAt ?? '').localeCompare(String(a.decidedAt ?? '')));
  }

  /** Runs waiting at an approval.request, newest first (optionally only these workflows). */
  static async approvalList(taskIdentifiers?: string[]) {
    const rows = await PipelineService.getPendingApprovals(taskIdentifiers);
    return rows.map((r: any) => {
      const metadata = typeof r.metadata === 'string' ? JSON.parse(r.metadata) : (r.metadata ?? {});
      return {
        pipelineIdentifier: r.identifier,
        taskIdentifier: r.task_identifier,
        workflowName: r.task_name,
        title: metadata.approval?.title ?? '',
        details: metadata.approval?.details ?? null,
        requestedAt: metadata.approval?.requestedAt ?? r.started_at,
        expiresAt: metadata.approval?.expiresAt ?? null,
        onTimeout: metadata.approval?.expiresAt ? (metadata.approval?.onTimeout ?? 'reject') : null,
        timeout: metadata.approval?.timeout ?? null,
        approvers: metadata.approval?.approvers ?? null,
        allowSelfApproval: metadata.approval?.allowSelfApproval !== false,
        trigger: metadata.trigger ?? null,
      };
    });
  }

  /**
   * Records a decision for the approval a run is waiting at and resumes the run
   * (in the background — the caller doesn't wait for the rest of the workflow).
   * Only one decision wins: the run is claimed atomically.
   */
  static async approvalDecide(params: { pipelineIdentifier: string; approved: boolean; comment?: string; decidedBy?: string }) {
    const pipeline = await PipelineService.getByIdentifier(params.pipelineIdentifier);
    const pending = (pipeline?.metadata as any)?.approval;
    if (!pipeline || pipeline.status !== 'paused' || !pending) {
      throw new Error('Nothing is waiting for approval on this run');
    }
    if (!(await PipelineService.claimPaused(pipeline.id))) {
      throw new Error('This approval was already decided');
    }
    const approvals = { ...((pipeline.metadata as any)?.approvals ?? {}) };
    approvals[pending.key] = {
      approved: params.approved === true,
      comment: params.comment ?? '',
      decidedAt: new Date().toISOString(),
      decidedBy: params.decidedBy ?? 'desktop',
      // What was asked, kept for the decision history (Core.approvalHistory).
      title: pending.title ?? '',
      requestedAt: pending.requestedAt ?? null,
    };
    await PipelineService.mergeMetadata(pipeline.id, { approval: null, approvals });

    // Resumed in the background, its progress broadcast like any run's, so run lists,
    // Activity and the Approvals badge see it continue and finish.
    const correlationId = generateIdentifier();
    const broadcast = Core.broadcast;
    const listener = broadcast ? new TaskStreamListener(correlationId, broadcast) : null;
    listener?.bind();
    void getJobRunner()
      .submit({ type: 'resume', correlationId, pipelineIdentifier: pipeline.identifier })
      .then(() => broadcast?.('onTaskEndAll', IPCMessage.success({ pipelineIdentifier: pipeline.identifier }, correlationId)))
      .catch((error) => {
        console.error('[approval] resume failed:', error?.message ?? error);
        broadcast?.('onTaskError', IPCMessage.failure(error?.message ?? String(error), correlationId));
      })
      .finally(() => listener?.unbind());
    return { pipelineIdentifier: pipeline.identifier, approved: params.approved === true };
  }

  /** The workflow identifiers an app declares, by alias. */
  private static async appWorkflows(appIdentifier: string) {
    const app = await AppService.getByIdentifier(appIdentifier);
    if (!app) throw new Error(`App not found: ${appIdentifier}`);
    const source = coreValidations.appObject.parseAppSource(app.source ?? '');
    return { app, workflows: source.workflows };
  }

  /** Approvals waiting on the app's workflows (optionally only some of its aliases). */
  static async appApprovalList(params: { appIdentifier: string; workflows?: string[] }) {
    const { workflows } = await Core.appWorkflows(params.appIdentifier);
    const aliases = params.workflows?.length ? params.workflows : Object.keys(workflows);
    const identifiers = aliases.map((a) => workflows[a]?.identifier).filter(Boolean) as string[];
    return identifiers.length ? await Core.approvalList(identifiers) : [];
  }

  /**
   * Past and live runs of the app's workflows (optionally only some aliases and
   * statuses), newest first — for an app's Runs component. Only runs that keep
   * history: runnables with `persist: false` leave none. Each run says which alias
   * started it, how it was started and, when it failed or was canceled, why.
   * `workflows` omitted: all the app's workflows; an empty list: none (the server
   * gateway narrows it to the ones the signed-in user may see).
   */
  static async appRunsList(params: {
    appIdentifier: string;
    workflows?: string[];
    statuses?: string[];
    limit?: number;
  }) {
    const { workflows } = await Core.appWorkflows(params.appIdentifier);
    const aliases = Array.isArray(params.workflows) ? params.workflows : Object.keys(workflows);
    const aliasOf = new Map<string, string>();
    for (const alias of aliases) {
      const identifier = workflows[alias]?.identifier;
      if (identifier && !aliasOf.has(identifier)) aliasOf.set(identifier, alias);
    }
    const limit = Math.min(Math.max(Math.trunc(Number(params.limit)) || 20, 1), 200);
    const statuses = (params.statuses ?? []).filter((s) =>
      ['pending', 'running', 'failed', 'completed', 'canceled', 'paused'].includes(s)
    );
    const rows = await PipelineService.getByTaskIdentifiers([...aliasOf.keys()], { statuses, limit });
    return rows.map((row: any) => {
      let metadata: any = row.metadata ?? {};
      if (typeof metadata === 'string') {
        try {
          metadata = JSON.parse(metadata);
        } catch {
          metadata = {};
        }
      }
      const trigger = metadata.trigger ?? {};
      return {
        pipelineIdentifier: row.identifier,
        taskIdentifier: row.task_identifier,
        workflow: aliasOf.get(row.task_identifier) ?? null,
        workflowName: row.task_name,
        status: row.status,
        startedAt: row.started_at ?? null,
        finishedAt: row.finished_at ?? null,
        /** app, schedule, user… and who / what: the app's name, the person. */
        trigger: { type: trigger.type ?? null, name: trigger.appName ?? trigger.name ?? null },
        message: row.status === 'failed' || row.status === 'canceled' ? (metadata.message ?? null) : null,
      };
    });
  }

  /**
   * Decides an approval from an app — only for runs of workflows the app declares.
   * `actor` is the person deciding when known (set by the server gateway from the
   * signed-in user), recorded alongside the app.
   */
  static async appApprovalDecide(params: {
    appIdentifier: string;
    pipelineIdentifier: string;
    approved: boolean;
    comment?: string;
    actor?: string;
  }) {
    const { app, workflows } = await Core.appWorkflows(params.appIdentifier);
    const pending = await Core.approvalList(Object.values(workflows).map((w) => w.identifier));
    if (!pending.some((p) => p.pipelineIdentifier === params.pipelineIdentifier)) {
      throw new Error('Nothing is waiting for approval on this run');
    }
    const { actor, ...decision } = params;
    return await Core.approvalDecide({ ...decision, decidedBy: actor ? `${actor} (app:${app.name})` : `app:${app.name}` });
  }

  /**
   * Reads past-run results for an app runnable (`mode: history`). Its filter values
   * may be bindings (e.g. a date range component's dates): the app resolves them and
   * sends them as `filter`; they replace the saved ones. Only the filter can change —
   * the workflow and what is read stay as the app declares them.
   */
  static async appHistoryFetch(params: {
    appIdentifier: string;
    pageId: string;
    runnable: string;
    filter?: { dateFrom?: unknown; dateTo?: unknown; count?: unknown; pipelineIdentifier?: unknown };
  }) {
    const { runnable, taskIdentifier } = await Core.resolveAppRunnable(
      params.appIdentifier,
      params.pageId,
      params.runnable
    );
    if (runnable.mode !== 'history') {
      throw new Error(`Runnable "${params.runnable}" runs a workflow; it doesn't read history`);
    }
    const filter = Core.historyFilter(runnable.filter, params.filter);
    return await Core.tableDataFetch({
      taskIdentifier,
      sourceType: runnable.source,
      filterMode: runnable.filter.mode,
      pipelineIdentifier: filter.pipelineIdentifier,
      dateFrom: filter.dateFrom,
      dateTo: filter.dateTo,
      count: filter.count,
      actionIdentifier: runnable.actionIdentifier,
      variableName: runnable.variableName,
    });
  }

  /**
   * A history runnable's filter: the saved values, with the app's resolved ones on
   * top. A value that is still a binding (nothing resolved it — e.g. a direct call)
   * counts as unset, never as text to filter by. An empty value clears the filter.
   */
  static historyFilter(
    saved: { dateFrom?: string; dateTo?: string; count?: number | string; pipelineIdentifier?: string },
    sent: { dateFrom?: unknown; dateTo?: unknown; count?: unknown; pipelineIdentifier?: unknown } = {}
  ) {
    const text = (key: 'dateFrom' | 'dateTo' | 'pipelineIdentifier') => {
      const value = key in sent ? sent[key] : saved[key];
      return typeof value === 'string' && value.trim() && !/\{[{=%]/.test(value) ? value.trim() : undefined;
    };
    const rawCount = 'count' in sent ? sent.count : saved.count;
    const count = Number(rawCount);
    return {
      dateFrom: text('dateFrom'),
      dateTo: text('dateTo'),
      pipelineIdentifier: text('pipelineIdentifier'),
      count: Number.isInteger(count) && count > 0 ? count : undefined,
    };
  }

  /**
   * Names of the variables that must never be returned to an App, per pipeline:
   * those declared `secret` in the workflow source the pipeline ran, and those
   * sourced from a global variable that is itself secret. (Env-sourced variables
   * are excluded separately by their `env` scope.) Uses each pipeline's own source
   * snapshot, so a workflow edited since that run is judged as it was at the time.
   */
  private static async sensitiveVariableNamesByPipeline(
    pipelines: Array<{ id: number; source?: string | null }>
  ): Promise<Map<number, Set<string>>> {
    const secretGlobals = new Set(
      (await GlobalVariableService.getAll()).filter((g: any) => g.secret).map((g: any) => g.name)
    );
    const result = new Map<number, Set<string>>();
    for (const pipeline of pipelines) {
      const names = new Set<string>();
      let declared: any[] = [];
      try {
        declared = JSON.parse(pipeline.source ?? '{}')?.pipeline?.variables ?? [];
      } catch {
        declared = [];
      }
      for (const variable of Array.isArray(declared) ? declared : []) {
        if (!variable?.name) continue;
        if (variable.secret || variable.valueFromSecret || (variable.valueFromGlobal && secretGlobals.has(variable.valueFromGlobal))) {
          names.add(variable.name);
        }
      }
      result.set(pipeline.id, names);
    }
    return result;
  }

  /**
   * Cancels a run. A running one ends right away, its current step included, and ends
   * as canceled, along with the sync sub-workflows it waits
   * for (they run in the same job; canceling one of those stops its parent too). A run
   * waiting for an approval ends as canceled right away. Runs that don't persist (app
   * runnables with `persist: false`) have no pipelineIdentifier: they're named by the
   * correlationId of the request that started them.
   *
   * `canceling` — the job was asked to stop; `canceled` — done (with the run's workflow,
   * so the caller can announce its end); `not_running` — it had already ended.
   */
  static async pipelineCancel(params: {
    pipelineIdentifier?: string;
    correlationId?: string;
    canceledBy?: string;
  }): Promise<
    | { status: 'canceling' | 'not_running' }
    | { status: 'canceled'; pipelineIdentifier: string; taskIdentifier: string }
  > {
    const runner = getJobRunner();
    if (!runner.cancel) throw new Error('Canceling runs is not supported by this job runner yet');
    const canceledBy = params.canceledBy ?? '';

    const job =
      params.correlationId ||
      (params.pipelineIdentifier ? (runner.findJob?.(params.pipelineIdentifier) ?? null) : null);
    if (job && runner.cancel(job, canceledBy)) return { status: 'canceling' };
    if (!params.pipelineIdentifier) return { status: 'not_running' };

    const pipeline = await PipelineService.getByIdentifier(params.pipelineIdentifier);
    if (!pipeline) throw new Error('Run not found');
    // Waiting for an approval: no job runs it, so it ends here. A decision arriving at
    // the same moment loses (or wins) atomically — see PipelineService.cancelIdle.
    if (pipeline.status === 'paused') {
      const message = canceledBy ? `Canceled by ${canceledBy}` : 'Canceled';
      const canceled = await PipelineService.cancelIdle(pipeline.id, ['paused'], {
        reason: 'user_canceled',
        message,
        canceledBy,
      });
      if (canceled) {
        const task = await TaskService.getById(pipeline.task_id);
        return {
          status: 'canceled',
          pipelineIdentifier: pipeline.identifier,
          taskIdentifier: task?.identifier ?? '',
        };
      }
    }
    return { status: 'not_running' };
  }

  /**
   * For values someone typed (the CLI's --var): a name the workflow doesn't take is a
   * mistake to report, not something to ignore. Resuming may also correct private
   * variables, since it's repairing a run rather than calling a workflow.
   */
  static async checkRunVariables(
    target: { identifier?: string; source?: string; content?: string; pipelineIdentifier?: string },
    variables: Record<string, unknown> = {}
  ) {
    let declared: unknown;
    if (target.identifier) {
      const task = await TaskService.getByIdentifier(target.identifier);
      declared = JSON.parse(task?.source ?? '{}')?.pipeline?.variables;
    } else if (target.content) {
      declared = (Parser.importFromString(target.content) as any)?.pipeline?.variables;
    } else if (target.source) {
      declared = (Parser.importFromFile(target.source) as any)?.pipeline?.variables;
    } else if (target.pipelineIdentifier) {
      const pipeline = await PipelineService.getByIdentifier(target.pipelineIdentifier);
      declared = JSON.parse(pipeline?.source ?? '{}')?.pipeline?.variables;
    }
    assertRunVariables(Array.isArray(declared) ? declared : [], variables, {
      allowPrivate: !!target.pipelineIdentifier,
    });
  }

  static async pipelineResume(
    pipelineIdentifier: string,
    correlationId: string = '',
    variables: Record<string, any> = {}
  ) {
    await getJobRunner().submit({ type: 'resume', correlationId, pipelineIdentifier, variables });
  }

  /** Timing as plain words or a cron (`when`), a `cron`, or a `runAt` time to run once. */
  static async scheduleSet(
    taskIdentifier: string,
    options: ScheduleTimingInput & { variables?: Record<string, any> }
  ) {
    const timing = resolveScheduleTiming(options);
    assertNotDraft(await TaskService.getByIdentifier(taskIdentifier));
    return await getJobRunner().scheduleTask(taskIdentifier, { ...timing, variables: options.variables });
  }

  static async scheduleRemove(scheduleIdentifier: string) {
    await getJobRunner().removeSchedule(scheduleIdentifier);
  }

  static async scheduleToggle(scheduleIdentifier: string, enabled: boolean) {
    await getJobRunner().toggleSchedule(scheduleIdentifier, enabled);
  }

  /**
   * Every schedule, each with the time zone its cron runs in (Core's), so a client in
   * another zone can say "At 09:00 (UTC)" instead of a time that reads as its own.
   */
  static async scheduleList() {
    const timezone = AppSettings.timezone;
    return (await getJobRunner().listSchedules()).map((entry) => ({ ...entry, timezone }));
  }

  static async settingsList() {
    return await SettingsService.getAll();
  }

  static async settingsSet(key: string, value: string) {
    if (PRIVATE_SETTINGS.includes(key)) {
      throw new Error(`"${key}" can't be changed here.`);
    }
    if (key === CACHE_MAX_SIZE_SETTING && !(Number(value) > 0)) {
      throw new Error('The cache size limit must be a number of MB above 0.');
    }
    if (key === RUN_KEEP_DAYS_SETTING && !(Number.isInteger(Number(value)) && Number(value) >= 0)) {
      throw new Error('Keep runs for a whole number of days, or 0 to keep them forever.');
    }
    if (key === HUB_CHECK_INTERVAL_SETTING && !isHubCheckInterval(value)) {
      throw new Error(`Check hubs every ${Object.keys(HUB_CHECK_INTERVALS).join(', ')}.`);
    }
    await SettingsService.set(key, value);
    if (key === 'timezone') AppSettings.timezone = value;
    // A lower limit applies now, not at the next sweep.
    if (key === CACHE_MAX_SIZE_SETTING) await CacheService.sweep();
    if (key === RUN_KEEP_DAYS_SETTING) void RunHistoryPurger.purge();
    if (key === HUB_CHECK_INTERVAL_SETTING) await HubPoller.reschedule();
    return { key, value };
  }

  // ---------------------------------------------------------------------
  // Script preview
  // ---------------------------------------------------------------------

  /**
   * Runs a `script.runScript` step's code for the editor's Output tab, with its
   * `context` resolved against the given variable values and the current globals.
   */
  static async scriptPreview(params: ScriptPreviewParams) {
    if (typeof params?.code !== 'string') throw new Error('Script preview needs code.');
    const needsGlobals = JSON.stringify(params.context ?? {}).includes('_global.');
    const globals = needsGlobals ? await GlobalVariableService.getAll() : [];
    return runScriptPreview(params, globals as any[]);
  }

  // ---------------------------------------------------------------------
  // Result cache
  // ---------------------------------------------------------------------

  /** Stored results, newest first (optionally one workflow's), with the cache's size. */
  static async cacheList(params: { owner?: string } = {}) {
    const [entries, stats] = await Promise.all([CacheService.list(params), CacheService.stats()]);
    return { entries, ...stats };
  }

  /** Removes one entry (`key`), one workflow's entries (`owner`), or all of them. */
  static async cacheClear(params: { key?: string; owner?: string } = {}) {
    return { removed: await CacheService.clear(params) };
  }

  static async getApiToken() {
    return await SettingsService.getOrCreateToken();
  }

  static async agentRunCreate(correlationId: string, prompt: string) {
    return await AgentRunService.create(correlationId, prompt);
  }

  static async agentRunMarkProposed(
    correlationId: string,
    taskIdentifier: string | null,
    answer: string,
    taskName?: string | null,
    usage?: { inputTokens?: number; outputTokens?: number } | null
  ) {
    return await AgentRunService.markProposed(correlationId, taskIdentifier, answer, taskName, usage);
  }

  static async agentRunMarkTaskRunning(correlationId: string, taskIdentifier: string) {
    await AgentRunService.markTaskRunning(correlationId, taskIdentifier);
  }

  static async agentRunSetPipeline(correlationId: string, pipelineIdentifier: string) {
    await AgentRunService.setPipeline(correlationId, pipelineIdentifier);
  }

  static async agentRunComplete(correlationId: string, answer: string, usage?: { inputTokens?: number; outputTokens?: number } | null) {
    await AgentRunService.complete(correlationId, answer, usage);
  }

  static async agentRunFail(correlationId: string, error: string, usage?: { inputTokens?: number; outputTokens?: number } | null) {
    await AgentRunService.fail(correlationId, error, usage);
  }

  static async agentRunList() {
    return await AgentRunService.list();
  }

  // Merges the DB-persisted plugin record with the in-memory registries
  // populated by PluginLoader (actions/params/docs aren't persisted — they
  // only exist for the lifetime of the loaded module).
  private static enrichPlugin<T extends { group: string; status: string; path?: string }>(plugin: T) {
    // What it declares it needs, from its package.json (none of its code runs for this).
    const manifest = plugin.path ? readPluginManifest(plugin.path) : null;
    return {
      ...plugin,
      permissions: manifest?.permissions ?? null,
      // How its code is contained here: the macOS sandbox, Node's restrictions only, or nothing.
      isolation: pluginIsolation(manifest?.permissions ?? null),
      ...(manifest?.permissionsError ? { permissionsError: manifest.permissionsError } : {}),
      actions: plugin.status === 'ok' ? Object.keys(PluginActionRegistry[plugin.group] ?? {}) : [],
      params: plugin.status === 'ok' ? (PluginParamsRegistry[plugin.group] ?? {}) : {},
      docs: plugin.status === 'ok' ? (PluginDocsRegistry[plugin.group] ?? {}) : {},
      rules: plugin.status === 'ok' ? (PluginRulesRegistry[plugin.group] ?? {}) : {},
      returns: plugin.status === 'ok' ? (PluginReturnsRegistry[plugin.group] ?? {}) : {},
      cacheable: plugin.status === 'ok' ? (PluginCacheableRegistry[plugin.group]?.actions ?? []) : [],
    };
  }

  static async pluginList() {
    const plugins = await PluginService.getAll();
    return plugins.map((plugin) => Core.enrichPlugin(plugin));
  }

  static async pluginScan() {
    await PluginLoader.load();
    await TaskService.pinStoredPlugins();
    return Core.pluginList();
  }

  static async pluginDetail(identifier: string) {
    const plugin = await PluginService.getByIdentifier(identifier);
    return plugin ? Core.enrichPlugin(plugin) : plugin;
  }

  /**
   * Why a workflow can't run because of its plugins, naming each one and what's wrong
   * with it (turned off, or not installed), with how to fix it.
   */
  static async unavailablePluginsMessage(workflowName: string, groups: string[]): Promise<string> {
    const off: string[] = [];
    const notInstalled: string[] = [];
    for (const group of groups) {
      const record: any = await PluginService.getByGroup(group).catch(() => null);
      const name = record?.name ? `${record.name} (${group})` : group;
      if (record && !record.enabled) off.push(name);
      else notInstalled.push(name);
    }
    const parts = [
      off.length && `turned off: ${off.join(', ')}`,
      notInstalled.length && `not installed or not loaded: ${notInstalled.join(', ')}`,
    ].filter(Boolean);
    return (
      `"${workflowName}" can't run: it needs plugins that are ${parts.join('; ')}. ` +
      `Turn them on on the Plugins page (or: tipeline plugin enable <plugin>); install missing ones from the Hub.`
    );
  }

  /**
   * What an installed app needs that isn't ready: workflows that are gone (with the hub that
   * has them) and plugins that are off or missing, with their permissions and the hubs that
   * offer them (HubAppPlan), for the message the app shows when it opens.
   */
  static async appDependencies(appIdentifier: string) {
    const app: any = await AppService.getByIdentifier(appIdentifier);
    if (!app) throw new Error(`App not found: ${appIdentifier}`);
    let hub = app.hub_id ? await HubService.getById(app.hub_id) : null;
    if (hub && (!hub.enabled || OrganizationPolicy.hubProblem(hub, requiresSignature(hub)))) hub = null;
    const source = JSON.parse(app.source ?? '{}');
    const { plan } = await planAppDependencies(hub, { ...source, name: app.name }, { mode: 'installed' });
    return {
      ...plan,
      workflows: plan.workflows.filter((w) => w.state !== 'installed'),
      // Only what keeps it from running: a plugin that's on and loaded isn't listed.
      plugins: plan.plugins.filter((p) => p.state !== 'choice'),
    };
  }

  /** Installs what an installed hub app is missing (see HubSyncService.repairApp). */
  static async appRepair(appIdentifier: string, options: HubInstallOptions = {}) {
    return await HubSyncService.repairApp(appIdentifier, options);
  }

  /** What installing a hub app needs: its workflows and every plugin they use (HubAppPlan). */
  static async hubPlanApp(hubId: string, itemIdentifier: string) {
    return await HubSyncService.planApp(hubId, itemIdentifier);
  }

  static async pluginSetEnabled(identifier: string, enabled: boolean) {
    if (enabled) {
      const record = await PluginService.getByIdentifier(identifier);
      if (record?.group) OrganizationPolicy.assertPluginAllowed(record.group, record.path ? (readPluginManifest(record.path)?.permissions ?? null) : null);
    }
    const plugin = await PluginService.setEnabled(identifier, enabled);
    if (enabled && plugin?.path) {
      await PluginLoader.reloadSingle(plugin.path);
    } else if (!enabled && plugin?.group) {
      PluginLoader.unregister(plugin.group);
    }
    return plugin;
  }

  /**
   * Uninstalls a plugin for good: its folder moves to ~/.tipeline/removed-plugins, so it
   * doesn't come back on the next start. Workflows using it then report it as missing.
   */
  static async pluginRemove(identifier: string) {
    return await PluginLoader.uninstall(identifier);
  }

  static async pluginUsage(group: string): Promise<{ count: number; tasks: { name: string; identifier: string }[] }> {
    const allTasks = await TaskService.getAllWithSource();
    const affected = allTasks.filter((task: { source: string | null }) => {
      if (!task.source) return false;
      try {
        const source = JSON.parse(task.source);
        return Core.extractActionGroups(source.pipeline?.actions ?? []).includes(group);
      } catch {
        return false;
      }
    });
    return {
      count: affected.length,
      tasks: affected.map((t: { name: string; identifier: string }) => ({ name: t.name, identifier: t.identifier })),
    };
  }

  private static extractActionGroups(actions: any[]): string[] {
    return actionGroups(actions);
  }

  // ---------------------------------------------------------------------
  // Hub
  // ---------------------------------------------------------------------

  /**
   * A hub as clients see it: the token is swapped for `hasToken`, so it never leaves Core.
   * Signing keys are public, so they're shown, with their ids. `signed` says whether the
   * hub's items must be signed (always, for Tipeline Hub).
   */
  private static hubView(hub: Hub) {
    const { token, signing_keys, ...rest } = hub;
    const signingKeys = (signing_keys ?? []).map((publicKey) => ({ id: keyIdOf(publicKey), publicKey }));
    return {
      ...rest,
      auto_update: hub.auto_update !== false,
      // Why the organization's policy doesn't let Tipeline use it; absent when it does.
      ...(() => {
        const problem = OrganizationPolicy.hubProblem(hub, requiresSignature(hub));
        return problem ? { blockedByPolicy: problem } : {};
      })(),
      hasToken: !!token,
      builtIn: isBuiltInHub(hub.id),
      signingKeys,
      signed: requiresSignature(hub),
    };
  }

  /** The organization policy in force: Desktop and the CLI show it as "Set by your organization". */
  static policyStatus() {
    return OrganizationPolicy.status();
  }

  static async hubList() {
    return (await HubService.list()).map((hub) => Core.hubView(hub));
  }

  static async hubAdd(data: {
    name: string;
    type: 'remote' | 'local_folder';
    target: string;
    token?: string | null;
    signingKeys?: string | string[] | null;
    autoUpdate?: boolean;
    namespace?: string | null;
  }) {
    const keys = Array.isArray(data.signingKeys) ? data.signingKeys : data.signingKeys ? [data.signingKeys] : [];
    OrganizationPolicy.assertHubAllowed(data, keys.some((key) => String(key).trim()));
    // Without a namespace given, take the one the hub declares, if it can be read now.
    let namespace = data.namespace?.trim() || null;
    if (!namespace) {
      try {
        const probe = { id: '', name: data.name, type: data.type, target: data.target, token: data.token ?? null } as Hub;
        namespace = await HubProviderFactory.getProvider(probe).fetchDeclaredNamespace(probe);
      } catch {
        // Unreachable for now: one is made from its name, and the declared one is taken
        // later, before its first plugin is installed.
      }
    }
    return Core.hubView(await HubService.add({ ...data, namespace }));
  }

  static async hubUpdate(
    id: string,
    data: Partial<{
      name: string;
      type: 'remote' | 'local_folder';
      target: string;
      token: string | null;
      signingKeys: string | string[] | null;
      autoUpdate: boolean;
      namespace: string;
    }>
  ) {
    HubWorkflowCatalog.clear();
    return Core.hubView(await HubService.update(id, data));
  }

  static async hubRemove(id: string) {
    HubWorkflowCatalog.clear();
    return await HubService.remove(id);
  }

  static async hubSetAutoUpdate(id: string, autoUpdate: boolean) {
    return Core.hubView(await HubService.setAutoUpdate(id, autoUpdate));
  }

  static async hubSetEnabled(id: string, enabled: boolean) {
    HubWorkflowCatalog.clear();
    return Core.hubView(await HubService.setEnabled(id, enabled));
  }

  /** For each installed workflow, what makes it harder for the assistant to find or fill in. */
  static async assistantFindability() {
    const tasks = await TaskService.getAllWithSource();
    return tasks
      .map((task) => ({ identifier: task.identifier, name: task.name, issues: findabilityIssues(task) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Clears a workflow's draft flag: from now on the assistant, schedules and apps may run it.
   * With `withSchedule`, also turns on the schedule the assistant proposed. Being ready
   * doesn't depend on that: when the schedule can't start (its one-time slot has passed)
   * the reason comes back as `scheduleError`.
   */
  static async taskMarkReady(identifier: string, withSchedule = false) {
    const proposed = readDraftSchedule(await TaskService.getByIdentifier(identifier));
    const task = await TaskService.setDraft(identifier, false);
    if (!withSchedule || !proposed) return task;
    try {
      const scheduleIdentifier = await Core.scheduleSet(identifier, {
        cron: proposed.cron,
        runAt: proposed.runAt,
        everySeconds: proposed.everySeconds,
      });
      return { ...task, scheduleIdentifier };
    } catch (error: any) {
      return { ...task, scheduleError: error.message ?? String(error) };
    }
  }

  /** What installing a hub workflow would bring: its inputs, and plugins this Core is missing. */
  static async hubPreviewTask(hubId: string, itemIdentifier: string) {
    return await HubWorkflowCatalog.preview(hubId, itemIdentifier);
  }

  /** What a hub item holds, read from its file without installing it, for the Hub's detail drawer. */
  static async hubItemDetail(hubId: string, type: HubCatalogItemType, itemIdentifier: string) {
    return await hubItemDetail(hubId, type, itemIdentifier);
  }

  static async hubCatalog(hubId: string) {
    const hub = await HubService.getById(hubId);
    if (!hub) throw new Error(`Hub "${hubId}" not found`);
    OrganizationPolicy.assertHubAllowed(hub, requiresSignature(hub));
    return await HubProviderFactory.getProvider(hub).fetchCatalog(hub);
  }

  static async hubInstallTask(hubId: string, itemIdentifier: string, options: HubInstallOptions = {}) {
    return await HubSyncService.installTask(hubId, itemIdentifier, options);
  }

  static async hubInstallApp(hubId: string, itemIdentifier: string, options: HubInstallOptions = {}) {
    return await HubSyncService.installApp(hubId, itemIdentifier, options);
  }

  static async hubInstallPlugin(hubId: string, itemIdentifier: string) {
    const installed = await HubSyncService.installPlugin(hubId, itemIdentifier);
    await TaskService.pinStoredPlugins();
    return installed;
  }

  /** `acceptBreaking`: install it even though workflows or apps that call it would no longer fit. */
  static async hubUpdateTask(taskIdentifier: string, options: { acceptBreaking?: boolean } = {}) {
    return await HubSyncService.updateTask(taskIdentifier, { acceptBreaking: !!options.acceptBreaking });
  }

  static async hubUpdateApp(appIdentifier: string, options: HubInstallOptions = {}) {
    return await HubSyncService.updateApp(appIdentifier, options);
  }

  static async hubUpdatePlugin(pluginIdentifier: string, options: { acceptBreaking?: boolean } = {}) {
    return await HubSyncService.updatePlugin(pluginIdentifier, { acceptBreaking: !!options.acceptBreaking });
  }

  static async hubPreviewUpdate(type: 'task' | 'app' | 'plugin', identifier: string) {
    return await HubSyncService.previewUpdate(type, identifier);
  }

  static async hubUpdateEvents() {
    return await HubUpdateEventService.list();
  }

  static async hubUpdateEventsRead() {
    await HubUpdateEventService.markAllRead();
  }

  static async hubCheckAll() {
    return await HubSyncService.checkAllHubs();
  }

  static async hubCheckOne(hubId: string) {
    return await HubSyncService.checkHub(hubId);
  }

  static async hubSetTaskAutoUpdate(identifier: string, autoUpdate: boolean) {
    return await TaskService.setAutoUpdate(identifier, autoUpdate);
  }

  static async hubSetAppAutoUpdate(identifier: string, autoUpdate: boolean) {
    return await AppService.setAutoUpdate(identifier, autoUpdate);
  }

  static async hubSetPluginAutoUpdate(identifier: string, autoUpdate: boolean) {
    return await PluginService.setAutoUpdate(identifier, autoUpdate);
  }
}
