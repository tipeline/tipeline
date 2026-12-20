import { hubUpdateState } from '@/hub/HubUpdatePolicy';
import { assertCallerMaySave } from '@/policy/CallerLimits';
import { Task as TaskModel } from '@/database/models/Task';
import { TaskHubLink } from '@/database/models/TaskHubLink';
import { TagService } from '@/database/services/TagService';
import { TaskRevisionService } from '@/database/services/TaskRevisionService';
import type { RevisionOrigin } from '@/database/models/TaskRevision';
import { generateIdentifier } from '@tipeline/utils';
import { ProjectMembership, parseProjects, projectsSubquery } from '@/database/services/ProjectMembership';
import { AlertService } from '@/database/services/AlertService';
import { sourceHash } from '@utils/workflowFingerprint';
import { openSourceSecrets } from '@utils/secretBox';
import { keepInputValues } from '@/hub/keepInputValues';
import { coreEvents } from '@engine/CoreEvents';

const TASK_TAGS_SUBQUERY = `(
  SELECT COALESCE(json_group_array(tag.label), '[]')
  FROM task_tag
  JOIN tag ON tag.id = task_tag.tag_id
  WHERE task_tag.task_id = task.id
) as tags`;

// Every query that lists/details a task computes this instead of reading a
// stored column — 'hub' iff a task_hub_link row exists, fully redundant
// otherwise. Keep this expression identical everywhere it's used.
const SOURCE_TYPE_CASE = `CASE WHEN thl.id IS NOT NULL THEN 'hub' ELSE 'local' END`;

type LocalInstallData = {
  name: string;
  description?: string;
  author?: string;
  version?: string;
  platform?: 'windows' | 'linux' | 'macos';
  tags?: string[];
  metadata?: any;
  source?: string;
};

type HubInstallData = LocalInstallData & {
  hub_id: string;
  hub_user?: string;
  hub_task_identifier: string;
  hub_version: string;
  auto_update?: boolean;
};

/**
 * Pins the plugin groups a workflow names plainly (`gmail`) to the installed plugin each
 * resolves to (`tipeline/gmail`; see PluginKeys), so a saved workflow always runs with the
 * same plugin. `hubId`: the hub the workflow comes from, whose plugins come first.
 * Imported lazily: PluginKeys reaches the action registry, whose actions use this service.
 */
async function pinPlugins(source: string, hubId?: string | null): Promise<string> {
  const { pinSource, namespaceOfHub } = await import('@/plugin/PluginKeys');
  let hubNamespace: string | null = null;
  if (hubId) {
    const { HubService } = await import('@/database/services/HubService');
    const hub = await HubService.getById(hubId);
    if (hub) hubNamespace = namespaceOfHub(hub);
  }
  return await pinSource(source, { hubNamespace });
}

export class TaskService {
  static async install(data: LocalInstallData) {
    await assertCallerMaySave(data.source);
    if (data.source) {
      const pinned = await pinPlugins(data.source);
      if (pinned !== data.source && data.metadata?.installedSourceHash) {
        data = { ...data, metadata: { ...data.metadata, installedSourceHash: sourceHash(pinned) } };
      }
      data = { ...data, source: pinned };
    }
    const record = await TaskModel.query().insert({
      identifier: generateIdentifier(),
      name: data.name,
      description: data.description,
      author: data.author,
      version: data.version,
      platform: data.platform,
      metadata: data.metadata,
      source: data.source,
    });
    if (data.source) await TaskRevisionService.record({ id: record.id }, data.source, 'created');

    const normalizedTags = TagService.normalizeLabels(data.tags ?? []);
    const tagIds = await TagService.findOrCreateIds(normalizedTags);
    await TagService.setTaskTags(record.id, tagIds);

    return { ...record, tags: normalizedTags };
  }

  /**
   * Workflows on this machine installed from a file, not from a hub. A file install stores
   * `fileFingerprint` (the file's checked contents, see Core.workflowFingerprint) and
   * `installedSourceHash` (what it saved). Any later change to the saved workflow (builder,
   * code view, reload, restore) makes the two hashes differ, so `edited` needs no bookkeeping
   * on the edit paths.
   */
  private static async fileInstalls() {
    const rows = await TaskModel.knex()('task')
      .leftJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .whereNull('thl.id')
      .select('task.id', 'task.identifier', 'task.name', 'task.version', 'task.source', 'task.metadata', 'task.created_at')
      .orderBy('task.id');
    return rows.map((row: any) => {
      const metadata = row.metadata ? JSON.parse(row.metadata) : {};
      const installedSourceHash: string | undefined = metadata?.installedSourceHash;
      const source = openSourceSecrets(row.source) ?? '';
      return {
        identifier: row.identifier as string,
        name: row.name as string,
        version: (row.version ?? null) as string | null,
        createdAt: row.created_at as string,
        fileFingerprint: metadata?.fileFingerprint as string | undefined,
        // null: not installed from a file (made in the builder, by the assistant, a copy, ...).
        // Read straight from the table: the secrets are sealed there (see the Task model).
        edited: installedSourceHash ? sourceHash(source) !== installedSourceHash : null,
        draft: metadata?.draft === true,
        source,
      };
    });
  }

  /**
   * The workflow installed earlier from a file with these exact contents and not changed
   * since. Apps and sub-workflow steps that ship the same file reuse it instead of
   * installing a duplicate; one that was edited is left alone and a fresh copy installed.
   */
  static async getUnchangedFileInstall(fingerprint: string) {
    const all = await TaskService.fileInstalls();
    return all.find((t) => t.fileFingerprint === fingerprint && t.edited === false) ?? null;
  }

  /**
   * Workflows a file about to be installed may duplicate: installed from the same file
   * contents, or with the same name. Asked before an install from Desktop or the CLI.
   */
  static async getInstallMatches(fingerprint: string, name: string) {
    const wanted = name.trim().toLowerCase();
    const all = await TaskService.fileInstalls();
    return all
      .filter((t) => t.fileFingerprint === fingerprint || (t.name ?? '').trim().toLowerCase() === wanted)
      .map(({ fileFingerprint, source: _source, draft: _draft, ...t }) => ({ ...t, sameFile: fileFingerprint === fingerprint }));
  }

  /**
   * Workflows not from a hub with this name, with their current source: an import compares
   * them with the file to find one that is the same workflow (same name, same steps).
   */
  static async getSameNameWithSource(name: string) {
    const wanted = name.trim().toLowerCase();
    const all = await TaskService.fileInstalls();
    return all
      .filter((t) => (t.name ?? '').trim().toLowerCase() === wanted)
      .map(({ identifier, source }) => ({ identifier, source }));
  }

  static async installFromHub(data: HubInstallData) {
    await assertCallerMaySave(data.source);
    // What the hub install saved, so an edit afterwards shows (see hubEdited).
    if (data.source) data = { ...data, metadata: { ...(data.metadata ?? {}), installedSourceHash: sourceHash(data.source) } };
    const record = await TaskModel.transaction(async (trx) => {
      const task = await TaskModel.query(trx).insert({
        identifier: generateIdentifier(),
        name: data.name,
        description: data.description,
        author: data.author,
        version: data.version,
        platform: data.platform,
        metadata: data.metadata,
        source: data.source,
      });

      await TaskHubLink.query(trx).insert({
        task_id: task.id,
        hub_id: data.hub_id,
        hub_user: data.hub_user,
        hub_task_identifier: data.hub_task_identifier,
        hub_version: data.hub_version,
        hub_status: 'ok',
        auto_update: data.auto_update ?? true,
        last_synced_at: new Date().toISOString(),
      } as any);

      if (data.source) await TaskRevisionService.record({ id: task.id }, data.source, 'hub', { trx });

      return task;
    });

    const normalizedTags = TagService.normalizeLabels(data.tags ?? []);
    const tagIds = await TagService.findOrCreateIds(normalizedTags);
    await TagService.setTaskTags(record.id, tagIds);

    return TaskService.getByIdentifier(record.identifier);
  }

  static async uninstall(identifier: string) {
    const row = await TaskModel.query().findOne({ identifier }).select('id');
    if (!row) throw new Error(`Workflow "${identifier}" not found`);
    const count = await TaskModel.query().delete().where({ id: row.id });
    await ProjectMembership.forget('task', row.id);
    await AlertService.deleteForTask(identifier);
    announceTaskChanged(identifier, 'uninstall');
    return count;
  }

  static async getAll() {
    const knex = TaskModel.knex();
    const rows = await knex('task')
      .leftJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .leftJoin('hub', 'hub.id', 'thl.hub_id')
      .select(
        'task.identifier',
        'task.name',
        'task.description',
        'task.author',
        'task.version',
        'task.platform',
        knex.raw(`json_extract(task.metadata, '$.image') as image`),
        knex.raw(`json_extract(task.metadata, '$.draft') as draft`),
        knex.raw(`json_extract(task.metadata, '$.draftSchedule') as draftSchedule`),
        // Lives in the workflow file, not metadata: it travels with exports and hub installs.
        knex.raw(`json_extract(task.source, '$.helper') as helper`),
        knex.raw(`${SOURCE_TYPE_CASE} as source_type`),
        'thl.hub_id',
        'thl.hub_task_identifier',
        'thl.hub_version',
        'hub.name as hub_name',
        'task.created_at',
        knex.raw(`${TASK_TAGS_SUBQUERY}`),
        knex.raw(projectsSubquery('task')),
        knex.raw(`(
          SELECT status FROM pipeline
          WHERE task_id = task.id
          ORDER BY started_at DESC
          LIMIT 1
        ) as last_run_status`),
        knex.raw(`(
          SELECT started_at FROM pipeline
          WHERE task_id = task.id
          ORDER BY started_at DESC
          LIMIT 1
        ) as last_run_at`),
        knex.raw(`(
          SELECT identifier FROM pipeline
          WHERE task_id = task.id
          ORDER BY started_at DESC
          LIMIT 1
        ) as last_run_identifier`),
        // The last ten runs' statuses, newest first: the strip on the Workflows list.
        knex.raw(`(
          SELECT json_group_array(status) FROM (
            SELECT status FROM pipeline
            WHERE task_id = task.id AND started_at IS NOT NULL
            ORDER BY started_at DESC
            LIMIT 10
          )
        ) as recent_runs`)
      )
      .orderBy('task.created_at', 'desc');

    return rows.map((row) => ({
      ...row,
      tags: JSON.parse(row.tags),
      projects: parseProjects(row.projects),
      recent_runs: row.recent_runs ? JSON.parse(row.recent_runs) : [],
    }));
  }

  /**
   * Pins workflows that still name a plugin plainly (`gmail`), because it wasn't installed
   * when they were saved, now that it may be (see PluginKeys). Run after plugins load or a
   * plugin is installed. A technical rewrite like the namespace migration, so no revision;
   * a workflow that counted as unchanged since its file install still does. Returns how many
   * changed.
   */
  static async pinStoredPlugins(): Promise<number> {
    const { pinActions, installedPluginKeys, namespaceOfHub } = await import('@/plugin/PluginKeys');
    const keys = await installedPluginKeys();
    if (!keys.length) return 0;
    const rows: any[] = await TaskModel.knex()('task')
      .leftJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .leftJoin('hub', 'hub.id', 'thl.hub_id')
      .select('task.id', 'task.source', 'task.metadata', 'hub.id as hub_id', 'hub.name as hub_name', 'hub.namespace as hub_namespace');
    let changed = 0;
    for (const row of rows) {
      if (!row.source) continue;
      let parsed: any;
      try {
        parsed = JSON.parse(row.source);
      } catch {
        continue;
      }
      const hubNamespace = row.hub_id ? namespaceOfHub({ id: row.hub_id, name: row.hub_name, namespace: row.hub_namespace }) : null;
      await pinActions(parsed?.pipeline?.actions, { hubNamespace, keys });
      const next = JSON.stringify(parsed);
      if (next === row.source) continue;
      let metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      if (metadata?.installedSourceHash && metadata.installedSourceHash === sourceHash(row.source)) {
        metadata = { ...metadata, installedSourceHash: sourceHash(next) };
      }
      await TaskModel.query().patch({ source: next, metadata } as any).where({ id: row.id });
      changed++;
    }
    return changed;
  }

  static async getAllWithSource(): Promise<
    { identifier: string; name: string; source: string | null; metadata?: Record<string, any> | null }[]
  > {
    return await TaskModel.query().select('identifier', 'name', 'source', 'metadata') as any;
  }

  static async getByIdentifier(identifier: string) {
    const knex = TaskModel.knex();
    const row = await knex('task')
      .leftJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .leftJoin('hub', 'hub.id', 'thl.hub_id')
      .select(
        'task.*',
        knex.raw(projectsSubquery('task')),
        knex.raw(`${SOURCE_TYPE_CASE} as source_type`),
        'thl.hub_id',
        'thl.hub_task_identifier',
        'thl.hub_version',
        'thl.hub_status',
        'thl.auto_update',
        'thl.last_synced_at',
        'hub.name as hub_name',
        knex.raw(`${TASK_TAGS_SUBQUERY}`)
      )
      .where('task.identifier', identifier)
      .first();

    return row
      ? {
          ...row,
          // Read straight from the table: the secrets are sealed there (see the Task model).
          source: openSourceSecrets(row.source),
          tags: JSON.parse(row.tags),
          projects: parseProjects(row.projects),
          metadata: row.metadata ? JSON.parse(row.metadata) : row.metadata,
          hub_update_state: hubUpdateState(row.version, row.hub_version),
        }
      : row;
  }

  static async getById(id: number) {
    return await TaskModel.query().findOne({ id });
  }

  static async getByHubRef(hubId: string, hubTaskIdentifier: string) {
    const knex = TaskModel.knex();
    const row = await knex('task')
      .innerJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .where({ 'thl.hub_id': hubId, 'thl.hub_task_identifier': hubTaskIdentifier })
      .select('task.*', 'thl.hub_id', 'thl.hub_task_identifier', 'thl.hub_version', 'thl.hub_status', 'thl.auto_update')
      .first();
    return row ? { ...row, source: openSourceSecrets(row.source) } : row;
  }

  /**
   * Whether a hub workflow was changed since the hub install or update saved it: true or
   * false, or null when that isn't known (installed before Tipeline recorded it).
   */
  static hubEdited(record: { source?: string | null; metadata?: any } | null | undefined): boolean | null {
    let metadata = record?.metadata;
    if (typeof metadata === 'string') {
      try {
        metadata = JSON.parse(metadata);
      } catch {
        metadata = null;
      }
    }
    const saved: string | undefined = metadata?.installedSourceHash;
    if (!saved || typeof record?.source !== 'string') return null;
    return sourceHash(record.source) !== saved;
  }

  /**
   * The workflow installed from a hub under this catalog identifier: from that hub when
   * `hubId` is given, else the one copy from any hub (none when several hubs have one).
   */
  static async findHubCopy(hubTaskIdentifier: string, hubId?: string | null): Promise<{ identifier: string; name: string } | null> {
    if (hubId) {
      const own = await TaskService.getByHubRef(hubId, hubTaskIdentifier);
      return own ? { identifier: own.identifier, name: own.name } : null;
    }
    const copies = await TaskService.getByCatalogIdentifier(hubTaskIdentifier);
    return copies.length === 1 ? { identifier: copies[0].identifier, name: copies[0].name } : null;
  }

  /** Workflows installed from any hub under this catalog identifier, one per hub. */
  static async getByCatalogIdentifier(hubTaskIdentifier: string) {
    const knex = TaskModel.knex();
    return (await knex('task')
      .innerJoin('task_hub_link as thl', 'thl.task_id', 'task.id')
      .where('thl.hub_task_identifier', hubTaskIdentifier)
      .select('task.identifier', 'task.name', 'thl.hub_id')
      .orderBy('task.id')) as { identifier: string; name: string; hub_id: string }[];
  }

  /**
   * Workflows not linked to a hub, installed from a file and not edited since, with their
   * source: the copies a hub install may link instead of installing the same workflow twice.
   */
  static async getUnchangedLocalCopies() {
    return (await TaskService.fileInstalls())
      .filter((t) => t.edited === false && !t.draft)
      .map(({ identifier, name, source }) => ({ identifier, name, source }));
  }

  /**
   * Links a workflow already installed to a hub item, as if installed from it: it keeps its
   * identifier (so what calls it keeps working) and updates from the hub from now on.
   */
  static async linkToHub(identifier: string, link: { hub_id: string; hub_task_identifier: string; hub_version: string }) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) throw new Error(`Workflow "${identifier}" not found`);
    await TaskModel.transaction(async (trx) => {
      await TaskHubLink.query(trx).insert({
        task_id: record.id,
        hub_id: link.hub_id,
        hub_task_identifier: link.hub_task_identifier,
        hub_version: link.hub_version,
        hub_status: 'ok',
        auto_update: true,
        last_synced_at: new Date().toISOString(),
      } as any);
      if (record.source) {
        await TaskModel.query(trx)
          .findOne({ identifier })
          .patch({ metadata: { ...((record.metadata as any) ?? {}), installedSourceHash: sourceHash(record.source) } } as any);
      }
    });
    announceTaskChanged(identifier, 'hub');
    return TaskService.getByIdentifier(identifier);
  }

  /**
   * Undoes `linkToHub` (a hub install that failed after linking a copy): the workflow is a
   * file install again, with the metadata it had.
   */
  static async unlinkFromHub(identifier: string, metadata: unknown) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) return;
    await TaskModel.transaction(async (trx) => {
      await TaskHubLink.query(trx).delete().where({ task_id: record.id });
      await TaskModel.query(trx).findOne({ identifier }).patch({ metadata: (metadata ?? null) as any });
    });
    announceTaskChanged(identifier, 'hub');
  }

  /**
   * Puts back a hub workflow as it was before an update that's being undone (a hub install
   * that failed after updating it): its source and columns, and its link's hub version.
   */
  static async restoreHubSnapshot(
    identifier: string,
    snapshot: {
      source: string;
      metadata: unknown;
      name: string;
      description?: string | null;
      author?: string | null;
      version?: string | null;
      platform?: string | null;
      hub_version?: string | null;
    }
  ) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) return;
    await TaskModel.query().findOne({ identifier }).patch({
      source: snapshot.source,
      metadata: (snapshot.metadata ?? null) as any,
      name: snapshot.name,
      description: snapshot.description ?? undefined,
      author: snapshot.author ?? undefined,
      version: snapshot.version ?? undefined,
      platform: (snapshot.platform ?? undefined) as any,
    });
    await TaskRevisionService.record(record, snapshot.source, 'restore');
    if (snapshot.hub_version) {
      await TaskHubLink.query().patch({ hub_version: snapshot.hub_version } as any).where({ task_id: record.id });
    }
    announceTaskChanged(identifier, 'hub');
  }

  /** Every task installed from a given hub — used to detect ones whose catalog entry disappeared. */
  static async getInstalledForHub(hubId: string) {
    const knex = TaskModel.knex();
    return await knex('task_hub_link as thl')
      .innerJoin('task', 'task.id', 'thl.task_id')
      .where('thl.hub_id', hubId)
      .select(
        'task.identifier',
        'task.name',
        'task.version',
        'thl.hub_task_identifier',
        'thl.hub_version',
        'thl.auto_update',
        'thl.hub_status'
      );
  }

  static async setHubStatus(identifier: string, status: 'ok' | 'missing' | 'error') {
    const task = await TaskModel.query().findOne({ identifier }).select('id');
    if (!task) return;
    await TaskHubLink.query().patch({ hub_status: status } as any).where({ task_id: task.id });
  }

  /**
   * Applies a hub update: re-syncs the dedicated name/description/author/version/
   * platform columns and tags from the freshly-fetched `source` (same mirroring
   * `updateSource` does for a manual code-view save), plus hub_version/last_synced_at
   * on the link row.
   */
  static async markSynced(identifier: string, hubVersion: string, source: string) {
    await assertCallerMaySave(source);
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) return null;

    // The values saved in the workflow's inputs stay (see keepInputValues).
    source = keepSavedInputs(record.source, source);
    const parsed = JSON.parse(source);
    await TaskModel.query().findOne({ identifier }).patch({
      source,
      // The update replaces local edits, so the copy counts as unedited again.
      metadata: { ...((record.metadata as any) ?? {}), installedSourceHash: sourceHash(source) },
      name: parsed.name,
      description: parsed.description,
      author: parsed.author,
      version: parsed.version,
      platform: parsed.platform,
    });
    await TaskRevisionService.record(record, source, 'hub');
    await TaskHubLink.query()
      .patch({ hub_version: hubVersion, last_synced_at: new Date().toISOString() } as any)
      .where({ task_id: record.id });

    if (parsed.tags !== undefined) {
      const normalizedTags = TagService.normalizeLabels(parsed.tags);
      const tagIds = await TagService.findOrCreateIds(normalizedTags);
      await TagService.setTaskTags(record.id, tagIds);
    }

    announceTaskChanged(identifier, 'hub');
    return TaskService.getByIdentifier(identifier);
  }

  /** Refreshes just the "latest known at hub" version, without applying anything — drives the "update available" badge when auto_update is off. */
  static async setHubVersion(identifier: string, hubVersion: string) {
    const task = await TaskModel.query().findOne({ identifier }).select('id');
    if (!task) return null;
    const count = await TaskHubLink.query().patch({ hub_version: hubVersion } as any).where({ task_id: task.id });
    if (!count) return null;
    return TaskService.getByIdentifier(identifier);
  }

  static async setAutoUpdate(identifier: string, autoUpdate: boolean) {
    const task = await TaskModel.query().findOne({ identifier }).select('id');
    if (!task) return null;
    const count = await TaskHubLink.query().patch({ auto_update: autoUpdate }).where({ task_id: task.id });
    if (!count) return null;
    return TaskService.getByIdentifier(identifier);
  }

  /** `platform: null` clears it ("runs anywhere"); left out, it stays as it was. */
  static async updateMeta(identifier: string, data: { name?: string; description?: string; author?: string; version?: string; platform?: 'windows' | 'linux' | 'macos' | null; tags?: string[] }) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) throw new Error(`Workflow not found: ${identifier}`);

    const { tags, ...metaData } = data;

    if (Object.keys(metaData).length) {
      await TaskModel.query().findOne({ identifier }).patch(metaData);
    }

    let normalizedTags: string[] | undefined;
    if (tags !== undefined) {
      normalizedTags = TagService.normalizeLabels(tags);
      const tagIds = await TagService.findOrCreateIds(normalizedTags);
      await TagService.setTaskTags(record.id, tagIds);
    }

    if (record.source) {
      const source = JSON.parse(record.source as string);
      const patchSource: any = { ...source, ...metaData };
      if (patchSource.platform === null) delete patchSource.platform;
      if (normalizedTags !== undefined) patchSource.tags = normalizedTags;
      const next = JSON.stringify(patchSource);
      await TaskModel.query().findOne({ identifier }).patch({ source: next });
      await TaskRevisionService.record(record, next, 'edit');
    }

    announceTaskChanged(identifier, 'edit');
    return TaskService.getByIdentifier(identifier);
  }

  /** Read-modify-write of the `metadata` JSON column — the only place a Task's image lives. */
  static async updateImage(identifier: string, relativePath: string | null) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) throw new Error(`Workflow not found: ${identifier}`);

    const metadata = { ...(record.metadata ?? {}), image: relativePath ?? undefined };
    if (relativePath === null) delete metadata.image;

    await TaskModel.query().findOne({ identifier }).patch({ metadata });
    return TaskService.getByIdentifier(identifier);
  }

  /** Marks a workflow as a draft, or as ready (see task/Draft.ts). */
  static async setDraft(identifier: string, draft: boolean) {
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) throw new Error(`Workflow not found: ${identifier}`);

    const metadata = { ...(record.metadata ?? {}) };
    if (draft) metadata.draft = true;
    else {
      delete metadata.draft;
      // A proposed schedule belongs to the draft: once ready it's turned on or dropped.
      delete metadata.draftSchedule;
    }

    await TaskModel.query().findOne({ identifier }).patch({ metadata });
    return TaskService.getByIdentifier(identifier);
  }

  static async updateSource(
    identifier: string,
    source: string,
    origin: RevisionOrigin = 'edit',
    options: { restoredFrom?: number } = {}
  ) {
    await assertCallerMaySave(source);
    const record = await TaskModel.query().findOne({ identifier });
    if (!record) return null;
    const link = await TaskHubLink.query().findOne({ task_id: record.id });
    source = await pinPlugins(source, link?.hub_id);

    // The source blob carries its own name/description/author/version/platform/tags
    // (same fields updateMeta edits) — keep the dedicated columns in sync so
    // list/detail queries, which read those columns rather than parsing source,
    // don't go stale after a code-view save.
    const parsed = JSON.parse(source);
    await TaskModel.query().findOne({ identifier }).patch({
      source,
      name: parsed.name,
      description: parsed.description,
      author: parsed.author,
      version: parsed.version,
      platform: parsed.platform,
    });
    await TaskRevisionService.record(record, source, origin, options);

    if (parsed.tags !== undefined) {
      const normalizedTags = TagService.normalizeLabels(parsed.tags);
      const tagIds = await TagService.findOrCreateIds(normalizedTags);
      await TagService.setTaskTags(record.id, tagIds);
    }

    announceTaskChanged(identifier, origin);
    return TaskService.getByIdentifier(identifier);
  }

  /**
   * Replaces a workflow with a file's contents, keeping its identifier, runs and schedules.
   * The workflow then counts as installed from that file: `fileInstall` is the
   * fingerprint + saved-source hash pair a file install stores (see fileInstalls).
   */
  static async reload(
    identifier: string,
    data: {
      name: string;
      description?: string;
      author?: string;
      version?: string;
      platform?: 'windows' | 'linux' | 'macos';
      tags?: string[];
      source: string;
      fileFingerprint?: string;
    }
  ) {
    await assertCallerMaySave(data.source);
    const before = await TaskModel.query().findOne({ identifier });
    if (!before) return null;
    const link = await TaskHubLink.query().findOne({ task_id: before.id });
    // A new version of the file, like a hub update: the values saved in its inputs stay.
    data = { ...data, source: await pinPlugins(keepSavedInputs(before.source, data.source), link?.hub_id) };
    const metadata = data.fileFingerprint
      ? { ...((before.metadata as any) ?? {}), fileFingerprint: data.fileFingerprint, installedSourceHash: sourceHash(data.source) }
      : before.metadata;
    await TaskModel.query()
      .patch({
        name: data.name,
        description: data.description,
        author: data.author,
        version: data.version,
        platform: data.platform,
        source: data.source,
        metadata,
      } as any)
      .where({ identifier });
    await TaskRevisionService.record(before, data.source, 'reload');
    if (data.tags !== undefined) {
      const normalizedTags = TagService.normalizeLabels(data.tags);
      await TagService.setTaskTags(before.id, await TagService.findOrCreateIds(normalizedTags));
    }
    announceTaskChanged(identifier, 'reload');
    return TaskModel.query().findOne({ identifier });
  }
}

/**
 * `next` (a workflow's new source) with the values saved in `current`'s inputs carried over
 * (see keepInputValues). An unreadable old source has nothing to keep.
 */
function keepSavedInputs(current: string | null | undefined, next: string): string {
  let previous: any = null;
  try {
    previous = current ? JSON.parse(current) : null;
  } catch {
    previous = null;
  }
  return JSON.stringify(keepInputValues(previous, JSON.parse(next)).source);
}

/**
 * Tells whoever listens that a workflow changed (`task:changed`): the Server passes it on to
 * every client as `onTaskChanged`, so a page showing the workflow reloads it, whether the
 * change came from that page, the CLI, a hub update or the Assistant.
 */
function announceTaskChanged(identifier: string, origin: string) {
  coreEvents.emit('task:changed', { identifier, origin });
}
