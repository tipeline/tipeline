import fs from 'fs';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { home } = vi.hoisted(() => ({
  home: `${process.env.TMPDIR ?? '/tmp'}/tipeline-hub-subworkflows-${process.pid}`,
}));

vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>();
  return { ...actual, default: { ...actual, homedir: () => home } };
});

import { HubSyncService } from '@/hub/HubSyncService';
import { HubService } from '@database/services/HubService';
import { HubUpdateEventService } from '@database/services/HubUpdateEventService';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import { TrashService } from '@database/services/TrashService';
import { PipelineService } from '@database/services/PipelineService';
import { HubUpdateHeldError } from '@/hub/HubUpdatePolicy';
import { reconcileHubSteps, withoutHubIdentifiers } from '@/hub/HubSubworkflows';
import { workflowNotes } from '@engine/WorkflowNotes';
import { GroupSubtask } from '@action/actions/subtask/actions';
import { GroupAlert } from '@action/actions/alert/actions';
import Core from '@engine/Core';

// Nothing mocked but the home folder: real migrations and services, a folder hub on disk.
let knex: Knex;
let hubId: string;
const hubDir = path.join(home, 'hub');
let items: any[] = [];

const checksumOf = (file: string) =>
  `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
const publish = () => fs.writeFileSync(path.join(hubDir, 'hub.json'), JSON.stringify({ items }));

const MESSAGE = { group: 'system', name: 'message', params: { text: 'hi' } };
const input = (name: string, extra: Record<string, unknown> = {}) => ({
  type: 'string',
  name,
  visibility: 'public',
  value: '',
  ...extra,
});
const output = (name: string, extra: Record<string, unknown> = {}) =>
  input(name, { output: true, ...extra });
const call = (hub: string, params: Record<string, unknown> = {}) => ({
  group: 'subtask',
  name: 'exec',
  label: `Run ${hub}`,
  params: { hub, ...params },
});

/** Publishes (or replaces) a workflow on the hub. JSON is YAML too. */
function publishWorkflow(
  id: string,
  opts: { name?: string; version?: string; variables?: any[]; steps?: any[] } = {}
) {
  const doc = {
    name: opts.name ?? id,
    version: opts.version ?? '1.0.0',
    description: 'd',
    pipeline: { variables: opts.variables ?? [], actions: opts.steps ?? [MESSAGE] },
  };
  const file = `${id}.yml`;
  fs.writeFileSync(path.join(hubDir, file), JSON.stringify(doc));
  items = items.filter((i) => !(i.type === 'task' && i.identifier === id));
  items.push({
    type: 'task',
    identifier: id,
    name: doc.name,
    version: doc.version,
    file,
    checksum: checksumOf(path.join(hubDir, file)),
  });
  publish();
}

function publishApp(id: string, doc: any) {
  const file = `${id}.app.yml`;
  fs.writeFileSync(path.join(hubDir, file), JSON.stringify(doc));
  items = items.filter((i) => !(i.type === 'app' && i.identifier === id));
  items.push({
    type: 'app',
    identifier: id,
    name: doc.name,
    version: doc.version,
    file,
    checksum: checksumOf(path.join(hubDir, file)),
  });
  publish();
}

const source = async (identifier: string) =>
  JSON.parse(((await TaskService.getByIdentifier(identifier)) as any).source);
const firstStep = async (identifier: string) => (await source(identifier)).pipeline.actions[0];
const taskCount = async () => Number((await knex('task').count({ n: '*' }))[0].n);

/** A summary child with input `site` and output `summary`. */
const summaryChild = (version = '1.0.0', variables = [input('site'), output('summary')]) =>
  publishWorkflow('summary', { name: 'Summary', version, variables });
/** A parent that passes `site` and reads `summary`. */
const statusParent = (version = '1.0.0', ref = 'summary') =>
  publishWorkflow('status', {
    name: 'Status',
    version,
    variables: [input('site'), input('result')],
    steps: [call(ref, { props: { site: '{{ site }}' }, outputs: { result: 'summary' } })],
  });

beforeAll(async () => {
  fs.mkdirSync(hubDir, { recursive: true });
  knex = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory: path.resolve(__dirname, '../../src/database/migrations') },
  });
  await knex.migrate.latest();
  Model.knex(knex);
  publish();
  hubId = (await HubService.add({ name: 'Team Hub', type: 'local_folder', target: hubDir })).id;
});
afterAll(async () => {
  await knex.destroy();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(async () => {
  await knex('hub_update_event').del();
  await knex('trash_item').del();
  await knex('task').del();
  await knex('app').del();
  items = [];
  publish();
});

describe('installing a hub workflow that calls others from its hub', () => {
  it('installs the child first and keeps both hub and identifier on the step', async () => {
    summaryChild();
    statusParent();

    const parent: any = await HubSyncService.installTask(hubId, 'status');

    const child: any = await TaskService.getByHubRef(hubId, 'summary');
    expect(child).toBeTruthy();
    expect((await firstStep(parent.identifier)).params).toMatchObject({
      hub: 'summary',
      identifier: child.identifier,
    });
  });

  it('reuses the child already installed from the hub', async () => {
    summaryChild();
    statusParent();
    const child: any = await HubSyncService.installTask(hubId, 'summary');

    const parent: any = await HubSyncService.installTask(hubId, 'status');

    expect(await taskCount()).toBe(2);
    expect((await firstStep(parent.identifier)).params.identifier).toBe(child.identifier);
  });

  it('resolves references nested in conditions', async () => {
    summaryChild();
    publishWorkflow('status', {
      name: 'Status',
      variables: [input('site')],
      steps: [
        {
          group: 'flow',
          name: 'ifConditional',
          params: {
            firstOperand: 'a',
            compareAs: 'string',
            operator: 'eq',
            secondOperand: 'a',
            actions: [call('summary', { props: { site: '{{ site }}' } })],
          },
        },
      ],
    });

    const parent: any = await HubSyncService.installTask(hubId, 'status');

    const nested = (await firstStep(parent.identifier)).params.actions[0];
    expect(nested.params).toMatchObject({
      hub: 'summary',
      identifier: (await TaskService.getByHubRef(hubId, 'summary'))!.identifier,
    });
  });

  it('links an identical, unedited copy installed from a file instead of installing it twice', async () => {
    summaryChild();
    statusParent();
    const local: any = await Core.taskInstall(path.join(hubDir, 'summary.yml'));

    const parent: any = await HubSyncService.installTask(hubId, 'status');

    expect(await taskCount()).toBe(2);
    expect((await firstStep(parent.identifier)).params.identifier).toBe(local.identifier);
    expect(((await TaskService.getByHubRef(hubId, 'summary')) as any).identifier).toBe(
      local.identifier
    );
  });

  it('installs a separate copy when asked to', async () => {
    summaryChild();
    statusParent();
    const local: any = await Core.taskInstall(path.join(hubDir, 'summary.yml'));

    const parent: any = await HubSyncService.installTask(hubId, 'status', { separateCopies: true });

    expect(await taskCount()).toBe(3);
    expect((await firstStep(parent.identifier)).params.identifier).not.toBe(local.identifier);
  });

  it('updates an installed child that lacks a name the parent uses, when the hub has it', async () => {
    summaryChild('1.0.0', [input('site')]);
    const child: any = await HubSyncService.installTask(hubId, 'summary');
    summaryChild('1.1.0');
    statusParent();

    await HubSyncService.installTask(hubId, 'status');

    expect(((await TaskService.getByIdentifier(child.identifier)) as any).version).toBe('1.1.0');
  });

  it('refuses, writing nothing, when even the hub version lacks a name the parent uses', async () => {
    summaryChild('1.0.0', [input('site')]);
    statusParent();

    await expect(HubSyncService.installTask(hubId, 'status')).rejects.toThrow(
      /"Status", step "Run summary" doesn't fit "Summary":\n.*no variable "summary"/s
    );
    expect(await taskCount()).toBe(0);
  });

  it('refuses a cycle and writes nothing', async () => {
    publishWorkflow('a', { name: 'A', steps: [call('b')] });
    publishWorkflow('b', { name: 'B', steps: [call('a')] });

    await expect(HubSyncService.installTask(hubId, 'a')).rejects.toThrow(
      'it would call itself: "A" → "B" → "A"'
    );
    expect(await taskCount()).toBe(0);
  });

  it('refuses a reference to another hub', async () => {
    publishWorkflow('status', { name: 'Status', steps: [call('other-hub:summary')] });

    await expect(HubSyncService.installTask(hubId, 'status')).rejects.toThrow(
      'a workflow on another hub'
    );
  });

  it('refuses a reference to a workflow this hub does not list', async () => {
    publishWorkflow('status', { name: 'Status', steps: [call('summary')] });

    await expect(HubSyncService.installTask(hubId, 'status')).rejects.toThrow(
      'calls "summary", which is not on hub "Team Hub"'
    );
    expect(await taskCount()).toBe(0);
  });

  it("refuses a call by its author's identifier or file", async () => {
    publishWorkflow('status', {
      name: 'Status',
      steps: [{ group: 'subtask', name: 'exec', params: { identifier: 'k3j9x' } }],
    });
    await expect(HubSyncService.installTask(hubId, 'status')).rejects.toThrow(
      `an identifier from its author's computer ("k3j9x")`
    );

    publishWorkflow('status', {
      name: 'Status',
      steps: [{ group: 'subtask', name: 'exec', params: { path: './summary.yml' } }],
    });
    await expect(HubSyncService.installTask(hubId, 'status')).rejects.toThrow(
      `a file on its author's computer`
    );
  });
});

describe('updating', () => {
  it('a parent keeps the identifier for an unchanged reference and resolves a changed one', async () => {
    summaryChild();
    publishWorkflow('report', { name: 'Report', variables: [input('site'), output('summary')] });
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const childId = (await firstStep(parent.identifier)).params.identifier;

    statusParent('1.1.0');
    await HubSyncService.updateTask(parent.identifier);
    expect((await firstStep(parent.identifier)).params.identifier).toBe(childId);

    statusParent('1.2.0', 'report');
    await HubSyncService.updateTask(parent.identifier);
    const report: any = await TaskService.getByHubRef(hubId, 'report');
    expect((await firstStep(parent.identifier)).params).toMatchObject({
      hub: 'report',
      identifier: report.identifier,
    });
  });

  it('a child update that drops an output a parent reads is held, and installs when accepted', async () => {
    summaryChild();
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');

    summaryChild('1.1.0', [input('site')]);
    const held = await HubSyncService.updateTask(child.identifier).catch((e) => e);
    expect(held).toBeInstanceOf(HubUpdateHeldError);
    expect(held.kind).toBe('breaks');
    expect(held.message).toContain('"Status", step "Run summary": output "summary" is gone');
    expect(held.problems).toEqual([
      {
        caller: { type: 'task', identifier: parent.identifier, name: 'Status' },
        where: 'step "Run summary"',
        step: 'Run summary',
        issues: [{ kind: 'no_output', name: 'summary' }],
      },
    ]);
    expect(((await HubUpdateEventService.list()) as any[]).map((e) => e.kind)).toContain(
      'breaks_workflows'
    );
    expect(((await TaskService.getByIdentifier(child.identifier)) as any).version).toBe('1.0.0');

    await HubSyncService.updateTask(child.identifier, { acceptBreaking: true });
    expect(((await TaskService.getByIdentifier(child.identifier)) as any).version).toBe('1.1.0');
  });

  it('a child update that adds a required input a parent does not set is held', async () => {
    summaryChild();
    statusParent();
    await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');

    summaryChild('1.1.0', [
      input('site'),
      output('summary'),
      input('environment', { required: true }),
    ]);

    await expect(HubSyncService.updateTask(child.identifier)).rejects.toThrow(
      'needs the new input "environment"'
    );
  });

  it("a child update that breaks an app's runnable is held", async () => {
    summaryChild();
    publishApp('dash', {
      schemaVersion: 2,
      name: 'Dashboard',
      version: '1.0.0',
      workflows: { health: { hub: 'summary' } },
      pages: [
        {
          id: 'main',
          name: 'Main',
          runnables: { check: { mode: 'run', workflow: 'health', outputs: ['summary'] } },
        },
      ],
    });
    const app: any = await HubSyncService.installApp(hubId, 'dash');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');
    expect(
      JSON.parse(((await AppService.getByIdentifier(app.identifier)) as any).source).workflows
        .health
    ).toEqual({
      hub: 'summary',
      identifier: child.identifier,
    });

    summaryChild('1.1.0', [input('site')]);

    await expect(HubSyncService.updateTask(child.identifier)).rejects.toThrow(
      'App "Dashboard", page "Main", runnable "check": output "summary" is gone'
    );
  });

  it('the update preview lists what the update would break', async () => {
    summaryChild();
    statusParent();
    await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');
    summaryChild('1.1.0', [input('site')]);

    const preview: any = await HubSyncService.previewUpdate('task', child.identifier);

    expect(preview.workflow.breaks).toHaveLength(1);
    expect(preview.workflow.breaks[0].caller.name).toBe('Status');
  });
});

describe('notes and removal', () => {
  it('flags a parent whose hub child was edited, until a hub update replaces the edit', async () => {
    summaryChild();
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');
    expect(await workflowNotes(parent.identifier)).toEqual([]);

    const edited = await source(child.identifier);
    edited.description = 'changed here';
    await Core.taskUpdateSource(child.identifier, edited);
    expect((await workflowNotes(parent.identifier)).map((n) => n.kind)).toEqual(['modified_child']);

    summaryChild('1.1.0');
    await HubSyncService.updateTask(child.identifier);
    expect(await workflowNotes(parent.identifier)).toEqual([]);
  });

  it('notes a child that is gone, naming it and the Trash', async () => {
    summaryChild();
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');

    await TrashService.trash('task', child.identifier);

    expect(await workflowNotes(parent.identifier)).toEqual([
      expect.objectContaining({
        kind: 'missing_child',
        name: 'Summary',
        hub: 'summary',
        inTrash: true,
      }),
    ]);
  });

  it('a run of a parent whose child is gone says what to install, and finds it once reinstalled', async () => {
    summaryChild();
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const child: any = await TaskService.getByHubRef(hubId, 'summary');
    const step = await firstStep(parent.identifier);
    await TrashService.trash('task', child.identifier);

    const fakeParent: any = {
      getPipeline: () => ({
        getVariables: () => [],
        getVariableByName: () => ({}),
        getIdentifier: () => '',
      }),
      getCallStack: () => [],
      getIdentifier: () => parent.identifier,
      getName: () => 'Status',
      getAlertsMutedBy: () => null,
      getRunContext: () => ({}),
    };
    await expect(
      GroupSubtask.exec({ ...step.params, props: {}, outputs: {} }, fakeParent)
    ).rejects.toThrow(
      '"Status" needs "Summary" from hub "Team Hub". Install it again from the Hub, or restore it from the Trash.'
    );

    const reinstalled: any = await HubSyncService.installTask(hubId, 'summary');
    expect(reinstalled.identifier).not.toBe(child.identifier);
    expect(await workflowNotes(parent.identifier)).toEqual([]);
  });

  it('a save drops hub from a step pointed at another workflow, and repairs a stale identifier', async () => {
    summaryChild();
    publishWorkflow('report', { name: 'Report', variables: [input('site'), output('summary')] });
    statusParent();
    const parent: any = await HubSyncService.installTask(hubId, 'status');
    const report: any = await HubSyncService.installTask(hubId, 'report');

    const picked = await source(parent.identifier);
    picked.pipeline.actions[0].params.identifier = report.identifier;
    await Core.taskUpdateSource(parent.identifier, picked);
    expect((await firstStep(parent.identifier)).params.hub).toBeUndefined();

    const before = {
      pipeline: {
        actions: [
          {
            identifier: 's1',
            group: 'subtask',
            name: 'exec',
            params: { hub: 'report', identifier: 'gone' },
          },
        ],
      },
    };
    const next = structuredClone(before);
    await reconcileHubSteps(before, next, hubId);
    expect(next.pipeline.actions[0].params).toEqual({
      hub: 'report',
      identifier: report.identifier,
    });
  });

  it('an export keeps only the hub reference', () => {
    const exported = withoutHubIdentifiers({
      pipeline: { actions: [call('summary', { identifier: 'local-1' })] },
    });
    expect(exported.pipeline.actions[0].params).toEqual({ hub: 'summary' });
  });
});

describe('a workflow file that names a hub workflow', () => {
  const fileWith = (ref: string) =>
    JSON.stringify({
      name: 'From disk',
      version: '1.0.0',
      description: 'd',
      pipeline: { variables: [], actions: [call(ref)] },
    });

  it('installs against the copy installed from a hub', async () => {
    summaryChild();
    const child: any = await HubSyncService.installTask(hubId, 'summary');

    const task: any = await Core.taskInstallFromContent(fileWith('summary'));

    expect((await firstStep(task.identifier)).params).toMatchObject({
      hub: 'summary',
      identifier: child.identifier,
    });
  });

  it('is refused when no hub copy is installed', async () => {
    await expect(Core.taskInstallFromContent(fileWith('summary'))).rejects.toThrow(
      '"From disk" calls "summary" from a hub. Install it from its hub first, then install this file again.'
    );
  });
});

describe('muteAlerts', () => {
  it('a muted run raises and resolves nothing', async () => {
    summaryChild();
    const child: any = await HubSyncService.installTask(hubId, 'summary');
    const task: any = {
      getIdentifier: () => child.identifier,
      getAlertsMutedBy: () => 'Status',
      getShouldSave: () => false,
      getPipeline: () => ({ getId: () => 0, getIdentifier: () => '' }),
    };

    const raised = await GroupAlert.raise({ title: 'Site down' }, task);
    expect(raised.id).toBeNull();
    expect(await GroupAlert.resolve({ key: 'Site down' }, task)).toEqual({ resolved: false });
    expect(Number((await knex('alert').count({ n: '*' }))[0].n)).toBe(0);
  });

  it('not muted: raises it, and the run that called it lists it too', async () => {
    summaryChild();
    const child: any = await HubSyncService.installTask(hubId, 'summary');
    const parentRun = await PipelineService.create(child.id, 'running', { source: '{}' });
    const childRun = await PipelineService.create(child.id, 'running', { source: '{}' });
    const task: any = {
      getIdentifier: () => child.identifier,
      getAlertsMutedBy: () => null,
      getShouldSave: () => true,
      getPipeline: () => ({ getId: () => childRun.id, getIdentifier: () => childRun.identifier }),
      getParentRun: () => ({ pipelineIdentifier: parentRun.identifier }),
    };

    const raised = await GroupAlert.raise({ title: 'Site down' }, task);
    expect(raised.id).toBeTruthy();
    expect(raised.isNew).toBe(true);
    for (const run of [childRun, parentRun]) {
      const record: any = await PipelineService.getById(run.id);
      const metadata = typeof record.metadata === 'string' ? JSON.parse(record.metadata) : record.metadata;
      expect(metadata.alerts.map((a: any) => a.id)).toEqual([raised.id]);
    }
    await knex('alert').del();
  });

  it('says it was muted, and both the run and the run that called it list the alert', async () => {
    summaryChild();
    const child: any = await HubSyncService.installTask(hubId, 'summary');
    const parentRun = await PipelineService.create(child.id, 'running', { source: '{}' });
    const childRun = await PipelineService.create(child.id, 'running', { source: '{}' });
    const task: any = {
      getIdentifier: () => child.identifier,
      getAlertsMutedBy: () => 'Status',
      getShouldSave: () => true,
      getPipeline: () => ({ getId: () => childRun.id, getIdentifier: () => childRun.identifier }),
      getParentRun: () => ({ pipelineIdentifier: parentRun.identifier }),
    };

    const raised = await GroupAlert.raise({ title: 'Site down', level: 'info' }, task);
    expect(raised).toEqual({ id: null, key: 'Site down', count: 0, isNew: false, mutedBy: 'Status' });
    const note = { title: 'Site down', level: 'info', mutedBy: 'Status' };
    for (const run of [childRun, parentRun]) {
      const record: any = await PipelineService.getById(run.id);
      const metadata = typeof record.metadata === 'string' ? JSON.parse(record.metadata) : record.metadata;
      expect(metadata.mutedAlerts).toEqual([note]);
    }
  });
});

describe('examples/hubs/subworkflows-hub', () => {
  it('installs the Site Checker app with both workflows, and holds the breaking Site Summary for it', async () => {
    // A copy, so publish.mjs switches versions there and not in the repo.
    const example = path.join(home, 'example-hub');
    fs.cpSync(path.resolve(__dirname, '../../../../examples/hubs/subworkflows-hub'), example, {
      recursive: true,
    });
    const exampleHub = (await HubService.add({ name: 'Example Hub', type: 'local_folder', target: example })).id;

    const app: any = await HubSyncService.installApp(exampleHub, 'site-checker');
    const summary: any = await TaskService.getByHubRef(exampleHub, 'site-summary');
    const status: any = await TaskService.getByHubRef(exampleHub, 'site-status');
    expect(summary && status).toBeTruthy();
    expect(await taskCount()).toBe(2);
    const appSource = JSON.parse((await knex('app').where({ identifier: app.identifier }).first()).source);
    expect(appSource.workflows).toEqual({
      status: { hub: 'site-status', identifier: status.identifier },
      summary: { hub: 'site-summary', identifier: summary.identifier },
    });
    expect((await firstStep(status.identifier)).params).toMatchObject({
      hub: 'site-summary',
      identifier: summary.identifier,
    });

    execFileSync(process.execPath, [path.join(example, 'publish.mjs'), 'breaking']);
    const held = await HubSyncService.updateTask(summary.identifier).catch((e) => e);
    expect(held).toBeInstanceOf(HubUpdateHeldError);
    expect(held.kind).toBe('breaks');
    expect(held.problems.map((p: any) => [p.caller.type, p.caller.name]).sort()).toEqual([
      ['app', 'Site Checker'],
      ['task', 'Site Status'],
    ]);
  });
});
