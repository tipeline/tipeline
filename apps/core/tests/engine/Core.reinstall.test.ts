import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import Core from '@engine/Core';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import { coreEvents } from '@engine/CoreEvents';

// Installing a workflow file that is already installed, against a real database: what
// counts as a match, what counts as edited, Replace, and the silent reuse apps and
// sub-workflow steps do.
let knex: Knex;
let dir: string;

beforeAll(async () => {
  knex = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory: path.resolve(__dirname, '../../src/database/migrations') },
  });
  await knex.migrate.latest();
  Model.knex(knex);
});
afterAll(() => knex.destroy());

beforeEach(async () => {
  await knex('task').del();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reinstall-'));
});

const workflowYaml = (name: string, text = 'hello', tags: string[] = ['example']) => `name: ${name}
description: Test
tags: [${tags.join(', ')}]
pipeline:
  variables:
    - type: string
      name: out
      value: ''
  actions:
    - group: string
      name: camelCase
      params:
        string: ${text}
      destination:
        variable: out
`;

const write = (name: string, content: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
};

const editSource = async (identifier: string) => {
  const task = await TaskService.getByIdentifier(identifier);
  const source = JSON.parse(task.source);
  source.description = 'Changed in the builder';
  await Core.taskUpdateSource(identifier, JSON.stringify(source));
};

describe('file install matches', () => {
  it('finds nothing the first time, then the same file as unchanged', async () => {
    const yaml = workflowYaml('Array Demo');
    expect(await Core.taskInstallMatches(yaml)).toEqual([]);

    const installed = await Core.taskInstallFromContent(yaml, dir);
    const [match] = await Core.taskInstallMatches(yaml);
    expect(match).toMatchObject({ identifier: installed.identifier, name: 'Array Demo', sameFile: true, edited: false });
  });

  it('marks the workflow as edited once it is changed after the install', async () => {
    const yaml = workflowYaml('Array Demo');
    const installed = await Core.taskInstallFromContent(yaml, dir);
    await editSource(installed.identifier);

    const [match] = await Core.taskInstallMatches(yaml);
    expect(match).toMatchObject({ identifier: installed.identifier, sameFile: true, edited: true });
  });

  it('matches by name (any case) when the file changed, and builder-made workflows too', async () => {
    const installed = await Core.taskInstallFromContent(workflowYaml('Array Demo', 'v1'), dir);
    const made = await TaskService.install({ name: 'array demo  ', source: JSON.stringify({ name: 'array demo' }) });

    const matches = await Core.taskInstallMatches(workflowYaml('Array Demo', 'v2'));
    expect(matches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ identifier: installed.identifier, sameFile: false, edited: false }),
        expect.objectContaining({ identifier: made.identifier, sameFile: false, edited: null }),
      ])
    );
    expect(await Core.taskInstallMatches(workflowYaml('Something Else'))).toEqual([]);
  });

  it('a copy is still a separate workflow (install without asking)', async () => {
    const yaml = workflowYaml('Array Demo');
    const a = await Core.taskInstallFromContent(yaml, dir);
    const b = await Core.taskInstallFromContent(yaml, dir);
    expect(a.identifier).not.toBe(b.identifier);
    expect(await Core.taskInstallMatches(yaml)).toHaveLength(2);
  });
});

describe('Replace (reload from the file)', () => {
  it('keeps the identifier, takes the file contents and tags, and counts as unchanged again', async () => {
    const installed = await Core.taskInstallFromContent(workflowYaml('Array Demo', 'v1', ['old']), dir);
    await editSource(installed.identifier);

    const newer = workflowYaml('Array Demo', 'v2', ['fresh']);
    await Core.taskReloadContent(installed.identifier, newer, dir);

    const task = await TaskService.getByIdentifier(installed.identifier);
    expect(JSON.parse(task.source).pipeline.actions[0].params.string).toBe('v2');
    expect(task.tags).toEqual(['fresh']);
    const [match] = await Core.taskInstallMatches(newer);
    expect(match).toMatchObject({ identifier: installed.identifier, sameFile: true, edited: false });

    const origins = (await Core.taskRevisionList(installed.identifier)).map((r: any) => r.origin);
    expect(origins).toEqual(['reload', 'edit', 'created']);
  });

  // Values typed into the workflow's inputs on its Overview stay, as on a hub update:
  // a reload used to put every input back to the file's default.
  it('keeps the values saved in its inputs, and gives a new input its default', async () => {
    const inputs = (extra = '') => `name: Inputs
description: Test
pipeline:
  variables:
    - { type: string, name: files, visibility: public, value: sample.txt }
    - { type: number, name: count, visibility: public, value: 1 }${extra}
  actions:
    - group: string
      name: trim
      params:
        string: x
`;
    const installed = await Core.taskInstallFromContent(inputs(), dir);
    const source = JSON.parse((await TaskService.getByIdentifier(installed.identifier)).source);
    source.pipeline.variables[0].value = '/Users/someone/report.txt';
    await TaskService.updateSource(installed.identifier, JSON.stringify(source));

    await Core.taskReloadContent(installed.identifier, inputs('\n    - { type: string, name: region, visibility: public, value: eu }'), dir);

    const values = Object.fromEntries(
      JSON.parse((await TaskService.getByIdentifier(installed.identifier)).source).pipeline.variables.map((v: any) => [v.name, v.value])
    );
    expect(values).toEqual({ files: '/Users/someone/report.txt', count: 1, region: 'eu' });
  });

  it('without a folder (from elsewhere) still refuses files beside it', async () => {
    const installed = await Core.taskInstallFromContent(workflowYaml('Parent'), dir);
    const withChild = `name: Parent
description: Test
pipeline:
  actions:
    - group: subtask
      name: exec
      params:
        path: ./child.yml
`;
    await expect(Core.taskReloadContent(installed.identifier, withChild)).rejects.toThrow();
  });
});

describe('silent reuse for apps and sub-workflow steps', () => {
  // The real example: apps keep only the workflows their pages use.
  const DASHBOARD = path.resolve(__dirname, '../../../../examples/apps/simple-dashboard.yml');

  it('an app reuses the bundled workflow until it is edited, then installs a fresh one', async () => {
    const idOf = (app: any) => JSON.parse(app.source).workflows.listRecords.identifier;
    const first = await Core.appInstall(DASHBOARD);
    const second = await Core.appInstall(DASHBOARD);
    expect(idOf(second)).toBe(idOf(first));

    await editSource(idOf(first));
    const third = await Core.appInstall(DASHBOARD);
    expect(idOf(third)).not.toBe(idOf(first));
    // The edited one is left as it was.
    expect((await TaskService.getByIdentifier(idOf(first))).description).toBe('Changed in the builder');
  });

  it('a sub-workflow file is installed once across installs, and again after it is edited', async () => {
    write('child.yml', workflowYaml('Child'));
    const parent = write(
      'parent.yml',
      `name: Parent
description: Test
pipeline:
  actions:
    - group: subtask
      name: exec
      params:
        path: ./child.yml
`
    );
    const childOf = async (identifier: string) =>
      JSON.parse((await TaskService.getByIdentifier(identifier)).source).pipeline.actions[0].params.identifier;

    const p1 = await Core.taskInstall(parent);
    const p2 = await Core.taskInstall(parent);
    expect(await childOf(p2.identifier)).toBe(await childOf(p1.identifier));
    expect((await knex('task').where({ name: 'Child' })).length).toBe(1);

    await editSource(await childOf(p1.identifier));
    const p3 = await Core.taskInstall(parent);
    expect(await childOf(p3.identifier)).not.toBe(await childOf(p1.identifier));
  });
});

describe('app install check and choices', () => {
  const EXAMPLE_DIR = path.resolve(__dirname, '../../../../examples/apps');
  const DASHBOARD = path.join(EXAMPLE_DIR, 'simple-dashboard.yml');
  const idOf = (app: any, alias = 'listRecords') => JSON.parse(app.source).workflows[alias].identifier;
  const workflowCount = async () => (await knex('task').count({ n: '*' }))[0].n;
  const appCount = async () => (await knex('app').count({ n: '*' }))[0].n;

  beforeEach(async () => {
    await knex('app_revision').del();
    await knex('app').del();
  });

  // An export of the installed app: the app file plus its workflows as they are now.
  const exportCopy = async (app: any) => {
    fs.mkdirSync(path.join(dir, 'workflows'));
    fs.copyFileSync(DASHBOARD, path.join(dir, 'app.yml'));
    for (const [alias, file] of [
      ['listRecords', 'list-records.yml'],
      ['setStatus', 'update-record-status.yml'],
    ]) {
      const { content } = await Core.taskExportContent(idOf(app, alias));
      fs.writeFileSync(path.join(dir, 'workflows', file), content);
    }
    return path.join(dir, 'app.yml');
  };

  it('asks nothing the first time', async () => {
    const check = await Core.appInstallCheck(DASHBOARD);
    expect(check.app).toEqual({ name: 'Simple Dashboard', matches: [] });
    expect(check.workflows.map((w) => [w.alias, w.reuse, w.matches])).toEqual([
      ['listRecords', null, []],
      ['setStatus', null, []],
    ]);
  });

  it('finds the app by name and reuses identical workflows without asking about them', async () => {
    const first: any = await Core.appInstall(DASHBOARD);
    const check = await Core.appInstallCheck(DASHBOARD);
    expect(check.app.matches).toEqual([
      { identifier: first.identifier, name: 'Simple Dashboard', version: '2.0.0', createdAt: expect.any(String) },
    ]);
    expect(check.workflows.map((w) => w.reuse)).toEqual([idOf(first), idOf(first, 'setStatus')]);
    expect(check.workflows.every((w) => w.matches.length === 0)).toBe(true);
  });

  it('reuses a workflow re-imported from an export even though its steps got new identifiers', async () => {
    const first: any = await Core.appInstall(DASHBOARD);
    // The edit makes the file install no longer "unchanged"; the export carries the edit.
    await editSource(idOf(first));
    const file = await exportCopy(first);
    const check = await Core.appInstallCheck(file);
    expect(check.workflows.map((w) => w.reuse)).toEqual([idOf(first), idOf(first, 'setStatus')]);

    const tasksBefore = await workflowCount();
    const again: any = await Core.appInstall(file, { app: { replace: first.identifier } });
    expect(await workflowCount()).toBe(tasksBefore);
    expect(again.identifier).toBe(first.identifier);
    expect(await appCount()).toBe(1);
  });

  it('asks about an edited workflow with the same name, and each choice does what it says', async () => {
    const first: any = await Core.appInstall(DASHBOARD);
    const edited = idOf(first);
    await editSource(edited);

    const check = await Core.appInstallCheck(DASHBOARD);
    const list = check.workflows.find((w) => w.alias === 'listRecords')!;
    expect(list.reuse).toBeNull();
    expect(list.matches).toEqual([expect.objectContaining({ identifier: edited, sameFile: true, edited: true })]);

    // Use mine: the app points at the edited workflow, nothing new is installed.
    const tasksBefore = await workflowCount();
    const kept: any = await Core.appInstall(DASHBOARD, {
      app: { replace: first.identifier },
      workflows: { listRecords: { use: edited } },
    });
    expect(idOf(kept)).toBe(edited);
    expect(await workflowCount()).toBe(tasksBefore);
    expect((await TaskService.getByIdentifier(edited)).description).toBe('Changed in the builder');

    // Replace: the same workflow gets the file's contents back.
    await Core.appInstall(DASHBOARD, { app: { replace: first.identifier }, workflows: { listRecords: { replace: edited } } });
    expect(await workflowCount()).toBe(tasksBefore);
    expect((await TaskService.getByIdentifier(edited)).description).not.toBe('Changed in the builder');
    expect(await appCount()).toBe(1);

    // Copy: a new workflow and, without an app choice, a new app.
    const copy: any = await Core.appInstall(DASHBOARD, { workflows: { listRecords: 'copy' } });
    expect(idOf(copy)).not.toBe(edited);
    expect(await workflowCount()).toBe(tasksBefore + 1);
    expect(await appCount()).toBe(2);
  });

  it('replacing an edited app puts the file back in place, keeping its identifier and history', async () => {
    const first: any = await Core.appInstall(DASHBOARD);
    const edited = { ...JSON.parse(first.source), pages: [] };
    await AppService.updateSource(first.identifier, JSON.stringify(edited));
    const replaced: any = await Core.appInstall(DASHBOARD, { app: { replace: first.identifier } });
    expect(replaced.identifier).toBe(first.identifier);
    expect(JSON.parse(replaced.source)).toEqual(JSON.parse(first.source));
    expect(await knex('app_revision').count({ n: '*' })).toEqual([{ n: 3 }]);
  });

  it('refuses a choice that names something missing, before writing anything', async () => {
    await expect(Core.appInstall(DASHBOARD, { app: { replace: 'nope' } })).rejects.toThrow('App to replace not found');
    await expect(
      Core.appInstall(DASHBOARD, { workflows: { listRecords: { use: 'nope' } } })
    ).rejects.toThrow('Workflow chosen for "listRecords" not found');
    expect(await workflowCount()).toBe(0);
    expect(await appCount()).toBe(0);
  });
});

// Every change to a workflow is announced, so a page showing it (the desktop's Overview)
// reloads it, also when the change came from the CLI, a hub update or the Assistant.
describe('announcing a changed workflow', () => {
  it('announces an edit, new details, a reload and an uninstall, by identifier', async () => {
    const heard: Array<{ identifier: string; origin: string }> = [];
    const listener = (change: { identifier: string; origin: string }) => heard.push(change);
    coreEvents.on('task:changed', listener);
    try {
      const installed = await Core.taskInstallFromContent(workflowYaml('Announced'), dir);
      const id = installed.identifier;
      await editSource(id);
      await TaskService.updateMeta(id, { name: 'Renamed' });
      await Core.taskReloadContent(id, workflowYaml('Announced', 'v2'), dir);
      await TaskService.uninstall(id);
      expect(heard).toEqual([
        { identifier: id, origin: 'edit' },
        { identifier: id, origin: 'edit' },
        { identifier: id, origin: 'reload' },
        { identifier: id, origin: 'uninstall' },
      ]);
    } finally {
      coreEvents.off('task:changed', listener);
    }
  });
});
