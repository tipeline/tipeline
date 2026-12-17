import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import { execFileSync } from 'child_process';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { home } = vi.hoisted(() => ({ home: `${process.env.TMPDIR ?? '/tmp'}/tipeline-update-flow-${process.pid}` }));

vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>();
  return { ...actual, default: { ...actual, homedir: () => home } };
});

import { HubSyncService } from '@/hub/HubSyncService';
import { PLUGINS_DIR, PluginLoader } from '@/plugin/PluginLoader';
import { PluginActionRegistry } from '@/plugin/PluginActionRegistry';
import { HubService } from '@database/services/HubService';
import { HubUpdateEventService } from '@database/services/HubUpdateEventService';
import { PluginService } from '@database/services/PluginService';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';

// Nothing mocked but the home folder: real migrations, services, a folder hub on disk and
// real plugin packages, extracted, npm-installed and imported.
let knex: Knex;
let hubId: string;
const hubDir = path.join(home, 'hub');
let items: any[] = [];

// Every hub item needs a checksum: the sha256 of its file as it is on disk now.
const checksumOf = (file: string) => `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;

const publish = () => fs.writeFileSync(path.join(hubDir, 'hub.json'), JSON.stringify({ items }));

function publishWorkflow(listed: string, served = listed, extraVariables = '[]') {
  fs.writeFileSync(
    path.join(hubDir, 'hello.yml'),
    `name: Hello\nversion: ${served}\ndescription: d\npipeline:\n  variables: ${extraVariables}\n  actions:\n    - group: system\n      name: message\n      params: { text: hi }\n`
  );
  items = items.filter((i) => i.type !== 'task');
  items.push({ type: 'task', identifier: 'hello', name: 'Hello', version: listed, file: 'hello.yml', checksum: checksumOf(path.join(hubDir, 'hello.yml')) });
  publish();
}

/** A "hello" workflow whose steps are the given YAML list (indented under `actions:`). */
function publishWorkflowSteps(version: string, steps: string) {
  fs.writeFileSync(
    path.join(hubDir, 'hello.yml'),
    `name: Hello\nversion: ${version}\ndescription: d\npipeline:\n  variables: []\n  actions:\n${steps}`
  );
  items = items.filter((i) => i.type !== 'task');
  items.push({ type: 'task', identifier: 'hello', name: 'Hello', version, file: 'hello.yml', checksum: checksumOf(path.join(hubDir, 'hello.yml')) });
  publish();
}

const MESSAGE_STEP = '    - group: system\n      name: message\n      params: { text: hi }\n';
const PROGRAM_STEP = '    - group: system\n      name: runApplication\n      params: { command: echo hi }\n';
const READ_STEP = '    - group: file\n      name: read\n      params: { src: notes.txt }\n';

function publishApp(listed: string, pages: string[] = ['main']) {
  const list = pages.map((id) => `  - id: ${id}\n    name: ${id}\n`).join('');
  fs.writeFileSync(path.join(hubDir, 'app.yml'), `schemaVersion: 2\nname: Hub App\nversion: ${listed}\npages:\n${list}`);
  items = items.filter((i) => i.type !== 'app');
  items.push({ type: 'app', identifier: 'hub-app', name: 'Hub App', version: listed, file: 'app.yml', checksum: checksumOf(path.join(hubDir, 'app.yml')) });
  publish();
}

function publishPlugin(listed: string, code: string, packageVersion = listed) {
  const build = path.join(home, 'plugin-build');
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(path.join(build, 'index.mjs'), code);
  fs.writeFileSync(path.join(build, 'package.json'), JSON.stringify({ name: 'greeting', version: packageVersion, type: 'module' }));
  execFileSync('tar', ['-czf', path.join(hubDir, 'greeting.tar.gz'), '-C', build, 'index.mjs', 'package.json']);
  items = items.filter((i) => i.type !== 'plugin');
  items.push({ type: 'plugin', identifier: 'greeting', name: 'Greeting', version: listed, file: 'greeting.tar.gz', checksum: checksumOf(path.join(hubDir, 'greeting.tar.gz')) });
  publish();
}

const plugin = (version: string) =>
  `export default { group: 'greeting', name: 'Greeting', version: '${version}', actions: {} };\n`;

const kinds = async () => (await HubUpdateEventService.list()).map((e) => [e.kind, e.to_version]);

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
  await knex('task').del();
  await knex('app').del();
  await knex('plugin').del();
  fs.rmSync(PLUGINS_DIR, { recursive: true, force: true });
  fs.mkdirSync(PLUGINS_DIR, { recursive: true });
  items = [];
  publish();
});

describe('hub updates end to end', () => {
  it('a workflow: minor installs, major waits, approval installs, older is refused', async () => {
    publishWorkflow('1.0.0');
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');

    publishWorkflow('1.1.0');
    await HubSyncService.checkHub(hubId);
    let task: any = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.1.0');
    expect(task.hub_update_state).toBe('current');
    expect(await kinds()).toEqual([['updated', '1.1.0']]);

    publishWorkflow('2.0.0');
    await HubSyncService.checkHub(hubId);
    await HubSyncService.checkHub(hubId);
    task = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.1.0');
    expect(task.hub_update_state).toBe('major');
    expect(task.hub_status).toBe('ok');
    expect(await kinds()).toEqual([['major_waiting', '2.0.0'], ['updated', '1.1.0']]);

    const preview: any = await HubSyncService.previewUpdate('task', identifier);
    expect(preview).toMatchObject({ name: 'Hello', fromVersion: '1.1.0', toVersion: '2.0.0', state: 'major' });
    // Generated step identifiers don't count as changes.
    expect(preview.workflow.steps).toMatchObject({ addedCount: 0, removedCount: 0, changed: 0 });

    await HubSyncService.updateTask(identifier);
    task = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('2.0.0');
    expect(await kinds()).toEqual([['updated', '2.0.0'], ['updated', '1.1.0']]);

    publishWorkflow('1.5.0');
    await HubSyncService.checkHub(hubId);
    task = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('2.0.0');
    expect(task.hub_update_state).toBe('older');
    await expect(HubSyncService.updateTask(identifier)).rejects.toThrow(/older/);
    expect((await TaskService.getByIdentifier(identifier) as any).source).toContain('"version":"2.0.0"');
  });

  it('a workflow: an update keeps the values saved in its inputs, new inputs get their defaults', async () => {
    const input = (name: string, type: string, value: any, extra = '') =>
      `{ type: ${type}, name: ${name}, visibility: public, value: ${JSON.stringify(value)}${extra} }`;
    publishWorkflow(
      '1.0.0',
      '1.0.0',
      `[${[
        input('siteUrl', 'string', ''),
        input('port', 'number', 22),
        input('retries', 'string', '3'),
        input('dropped', 'string', ''),
        '{ type: string, name: internal, value: "hub" }',
      ].join(', ')}]`
    );
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');

    // Saved by the user (Edit → the workflow's variables, shown on Overview).
    const mine = JSON.parse((await TaskService.getByIdentifier(identifier) as any).source);
    const setValue = (name: string, value: any) => (mine.pipeline.variables.find((v: any) => v.name === name).value = value);
    setValue('siteUrl', 'https://dev.example.com');
    setValue('port', 2222);
    setValue('retries', '5');
    setValue('internal', 'mine');
    await TaskService.updateSource(identifier, JSON.stringify(mine));

    publishWorkflow(
      '1.1.0',
      '1.1.0',
      `[${[
        input('siteUrl', 'string', '', ', label: Site URL'),
        input('port', 'number', 22),
        // Same name, another type: the saved "5" doesn't fit, the new default is used.
        input('retries', 'number', 3),
        input('emailTo', 'string', 'ops@example.com'),
        '{ type: string, name: internal, value: "hub v2" }',
      ].join(', ')}]`
    );
    await HubSyncService.checkHub(hubId);

    const task: any = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.1.0');
    const values = Object.fromEntries(JSON.parse(task.source).pipeline.variables.map((v: any) => [v.name, v.value]));
    expect(values).toEqual({
      siteUrl: 'https://dev.example.com',
      port: 2222,
      retries: 3,
      emailTo: 'ops@example.com',
      // Not an input (private): the workflow's own setting, the hub's version wins.
      internal: 'hub v2',
    });
    // The rest of each input comes from the new version.
    expect(JSON.parse(task.source).pipeline.variables[0].label).toBe('Site URL');
  });

  it('a workflow: a saved secret input stays saved, and sealed in the table, after an update', async () => {
    const secretInput = '[{ type: string, name: passphrase, visibility: public, secret: true, value: "" }]';
    publishWorkflow('1.0.0', '1.0.0', secretInput);
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');
    const mine = JSON.parse((await TaskService.getByIdentifier(identifier) as any).source);
    mine.pipeline.variables[0].value = 'hunter2-long-enough';
    await TaskService.updateSource(identifier, JSON.stringify(mine));

    publishWorkflow('1.1.0', '1.1.0', secretInput);
    await HubSyncService.checkHub(hubId);

    const task: any = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.1.0');
    expect(JSON.parse(task.source).pipeline.variables[0].value).toBe('hunter2-long-enough');
    const row = await knex('task').where({ identifier }).first();
    expect(row.source).not.toContain('hunter2');
  });

  it('a workflow: a newer listing with an older file changes nothing, and recovers', async () => {
    publishWorkflow('1.2.0');
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');

    publishWorkflow('1.3.0', '1.1.0');
    await HubSyncService.checkHub(hubId);
    let task: any = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.2.0');
    expect(task.hub_status).toBe('error');
    expect(await kinds()).toEqual([['blocked', '1.1.0']]);

    publishWorkflow('1.3.0');
    await HubSyncService.checkHub(hubId);
    task = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.3.0');
    expect(task.hub_status).toBe('ok');
    expect(await kinds()).toEqual([['updated', '1.3.0']]);
  });

  it('a workflow: the preview names what would break', async () => {
    publishWorkflow('1.0.0', '1.0.0', '[{ name: city, type: string, visibility: public }]');
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');

    publishWorkflow('2.0.0', '2.0.0', '[{ name: town, type: string, visibility: public }]');
    const preview: any = await HubSyncService.previewUpdate('task', identifier);
    expect(preview.workflow.inputs).toEqual({ added: ['town'], removed: ['city'], changed: [] });
  });

  it('an app: a major version waits, and the switch is respected', async () => {
    publishApp('1.0.0');
    const { identifier } = await HubSyncService.installApp(hubId, 'hub-app');

    publishApp('2.0.0', ['main', 'reports']);
    await HubSyncService.checkHub(hubId);
    let app: any = await AppService.getByIdentifier(identifier);
    expect(app.version).toBe('1.0.0');
    expect(app.hub_update_state).toBe('major');
    const preview: any = await HubSyncService.previewUpdate('app', identifier);
    expect(preview.app.pages).toEqual({ added: ['reports'], removed: [] });

    await HubSyncService.updateApp(identifier);
    publishApp('2.1.0');
    await AppService.setAutoUpdate(identifier, false);
    await HubSyncService.checkHub(hubId);
    app = await AppService.getByIdentifier(identifier);
    expect(app.version).toBe('2.0.0');
    expect((await kinds())[0]).toEqual(['update_available', '2.1.0']);
  });

  it('a plugin: a real package updates, a broken one leaves the old one in place', async () => {
    publishPlugin('1.0.0', plugin('1.0.0'));
    const { identifier } = (await HubSyncService.installPlugin(hubId, 'greeting')) as any;
    // Turned on: its code is loaded, so a package that fails to load is caught.
    await PluginService.setEnabled(identifier, true);
    const entry = path.join(PLUGINS_DIR, 'hubs', hubId, 'greeting', 'index.mjs');

    publishPlugin('1.1.0', plugin('1.1.0'));
    await HubSyncService.checkHub(hubId);
    let record: any = await PluginService.getByIdentifier(identifier);
    expect(record.version).toBe('1.1.0');
    expect(record.hub_status).toBe('ok');

    // A plugin that throws as it loads.
    publishPlugin('1.2.0', `throw new Error('broken on purpose');\n`);
    await HubSyncService.checkHub(hubId);
    record = await PluginService.getByIdentifier(identifier);
    expect(record.version).toBe('1.1.0');
    expect(record.hub_status).toBe('error');
    expect(fs.readFileSync(entry, 'utf8')).toContain("version: '1.1.0'");
    expect((await kinds())[0][0]).toBe('failed');
    expect(fs.readdirSync(path.join(PLUGINS_DIR, '.staging'))).toEqual([]);

    // Listed as a minor, but the package says otherwise.
    publishPlugin('1.2.0', plugin('2.0.0'));
    await HubSyncService.checkHub(hubId);
    record = await PluginService.getByIdentifier(identifier);
    expect(record.version).toBe('1.1.0');
    expect(record.hub_status).toBe('ok');
    expect((await kinds())[0]).toEqual(['major_waiting', '2.0.0']);

    // The review offers what's really waiting, not what the catalog claimed.
    record = await PluginService.getByIdentifier(identifier);
    expect(record.hub_update_state).toBe('major');
    expect(await HubSyncService.previewUpdate('plugin', identifier)).toMatchObject({ toVersion: '2.0.0', state: 'major' });

    await HubSyncService.updatePlugin(identifier);
    record = await PluginService.getByIdentifier(identifier);
    expect(record.version).toBe('2.0.0');
  });

  it("a plugin: a package refused by its package.json never runs", async () => {
    publishPlugin('1.0.0', plugin('1.0.0'));
    const { identifier } = (await HubSyncService.installPlugin(hubId, 'greeting')) as any;
    const marker = path.join(home, 'plugin-ran');

    publishPlugin(
      '1.1.0',
      `import fs from 'fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'ran');\n${plugin('2.0.0')}`,
      '2.0.0'
    );
    await HubSyncService.checkHub(hubId);

    expect(fs.existsSync(marker)).toBe(false);
    expect((await PluginService.getByIdentifier(identifier) as any).version).toBe('1.0.0');
    expect((await kinds())[0]).toEqual(['major_waiting', '2.0.0']);
  });

  it('a workflow: a listing ahead of an unbumped file is refused, then recovers', async () => {
    publishWorkflow('1.0.0');
    const { identifier } = await HubSyncService.installTask(hubId, 'hello');

    publishWorkflow('1.1.0', '1.0.0');
    await HubSyncService.checkHub(hubId);
    await HubSyncService.checkHub(hubId);
    let task: any = await TaskService.getByIdentifier(identifier);
    expect(task.hub_status).toBe('error');
    expect(await kinds()).toEqual([['not_bumped', '1.0.0']]);

    publishWorkflow('1.1.0');
    await HubSyncService.checkHub(hubId);
    task = await TaskService.getByIdentifier(identifier);
    expect(task.version).toBe('1.1.0');
    expect(task.hub_status).toBe('ok');
    expect(await kinds()).toEqual([['updated', '1.1.0']]);
  });

  it('checks asked for at the same time share one run, so a plugin installs once', async () => {
    publishPlugin('1.0.0', plugin('1.0.0'));
    const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');

    publishPlugin('1.0.1', plugin('1.0.1'));
    // The background check, Check now and an opened plugin page, all at once.
    const first = HubSyncService.checkHub(hubId);
    const second = HubSyncService.checkHub(hubId);
    expect(second).toBe(first);
    await Promise.all([first, second, HubSyncService.checkHub(hubId)]);

    expect((await PluginService.getByIdentifier(identifier) as any).version).toBe('1.0.1');
    expect(await kinds()).toEqual([['updated', '1.0.1']]);
    // Done means done: the next request checks again.
    expect(HubSyncService.checkHub(hubId)).not.toBe(first);
  });

  it('the plugin list says what the hub offers, like the detail page', async () => {
    publishPlugin('1.0.0', plugin('1.0.0'));
    const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
    await PluginService.setAutoUpdate(identifier, false);

    publishPlugin('1.0.1', plugin('1.0.1'));
    await HubSyncService.checkHub(hubId);

    const listed: any = (await PluginService.getAll()).find((p: any) => p.identifier === identifier);
    expect(listed).toMatchObject({
      version: '1.0.0',
      source_type: 'hub',
      hub_id: hubId,
      hub_version: '1.0.1',
      hub_status: 'ok',
      hub_name: 'Team Hub',
      hub_update_state: 'available',
    });
    expect(!!listed.auto_update).toBe(false);
  });

  it('a rescan after an update keeps the new version and actions, not the code Core started with', async () => {
    const withAction = (version: string, action: string) =>
      `export default { group: 'greeting', name: 'Greeting', version: '${version}', actions: { ${action}: class {} } };\n`;
    publishPlugin('1.0.0', withAction('1.0.0', 'hello'));
    const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
    await PluginService.setEnabled(identifier, true);
    // Opening the Plugins page rescans the folder, loading 1.0.0 by its plain path.
    await PluginLoader.load();
    expect(Object.keys(PluginActionRegistry['teamhub/greeting'])).toEqual(['hello']);

    publishPlugin('1.0.1', withAction('1.0.1', 'helloAgain'));
    await HubSyncService.checkHub(hubId);
    await PluginLoader.load();
    await PluginLoader.load();

    const after: any = await PluginService.getByIdentifier(identifier);
    expect(after.version).toBe('1.0.1');
    expect(after.hub_update_state).toBe('current');
    expect(Object.keys(PluginActionRegistry['teamhub/greeting'])).toEqual(['helloAgain']);

    // And so the next check has nothing to install again.
    await HubSyncService.checkHub(hubId);
    expect(await kinds()).toEqual([['updated', '1.0.1']]);
  });

  it('a plugin installed before hub folders moves into its hub’s folder on update and stays listed', async () => {
    const withAction = (version: string, action: string) =>
      `export default { group: 'greeting', name: 'Greeting', version: '${version}', actions: { ${action}: class {} } };\n`;
    publishPlugin('1.0.0', withAction('1.0.0', 'hello'));
    const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
    await PluginService.setEnabled(identifier, true);

    // Put it where earlier releases installed it, as an upgraded user would have it.
    const hubFolder = path.join(PLUGINS_DIR, 'hubs', hubId, 'greeting');
    const legacy = path.join(PLUGINS_DIR, 'greeting');
    fs.renameSync(hubFolder, legacy);
    fs.rmSync(path.join(PLUGINS_DIR, 'hubs'), { recursive: true });
    await knex('plugin').where({ identifier }).update({ path: legacy });
    await PluginLoader.load();
    expect(await PluginService.getByIdentifier(identifier)).toMatchObject({ status: 'ok', path: legacy });

    publishPlugin('1.1.0', withAction('1.1.0', 'helloAgain'));
    await HubSyncService.checkHub(hubId);
    await PluginLoader.load();

    const after: any = await PluginService.getByIdentifier(identifier);
    expect(after).toMatchObject({ version: '1.1.0', status: 'ok', path: hubFolder, hub_id: hubId });
    expect(!!after.enabled).toBe(true);
    expect(fs.existsSync(legacy)).toBe(false);
    expect(Object.keys(PluginActionRegistry['teamhub/greeting'])).toEqual(['helloAgain']);
    expect(await PluginService.getAll()).toHaveLength(1);
  });

  it('two hubs listing a "greeting" plugin: both install side by side, each under its hub\'s namespace', async () => {
    const otherDir = path.join(home, 'hub-2');
    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, 'hub.json'), '{"items":[]}');
    const otherHubId = (await HubService.add({ name: 'Other Hub', type: 'local_folder', target: otherDir })).id;
    const publishOther = (group: string) => {
      const build = path.join(home, 'plugin-build-2');
      fs.rmSync(build, { recursive: true, force: true });
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(path.join(build, 'index.mjs'), `export default { group: '${group}', name: 'Other ${group}', version: '1.0.0', actions: {} };\n`);
      fs.writeFileSync(path.join(build, 'package.json'), JSON.stringify({ name: 'greeting', version: '1.0.0', type: 'module' }));
      execFileSync('tar', ['-czf', path.join(otherDir, 'greeting.tar.gz'), '-C', build, 'index.mjs', 'package.json']);
      const item = { type: 'plugin', identifier: 'greeting', name: 'Other Greeting', version: '1.0.0', file: 'greeting.tar.gz', checksum: checksumOf(path.join(otherDir, 'greeting.tar.gz')) };
      fs.writeFileSync(path.join(otherDir, 'hub.json'), JSON.stringify({ items: [item] }));
    };

    publishPlugin('1.0.0', plugin('1.0.0'));
    const first = await HubSyncService.installPlugin(hubId, 'greeting');

    publishOther('greeting');
    const second: any = await HubSyncService.installPlugin(otherHubId, 'greeting');
    await PluginLoader.load();
    const rows: any[] = await PluginService.getAll();
    expect(rows.map((r) => [r.group, r.status, r.hub_name]).sort()).toEqual([
      ['otherhub/greeting', 'ok', 'Other Hub'],
      ['teamhub/greeting', 'ok', 'Team Hub'],
    ]);
    expect(second.identifier).not.toBe(first!.identifier);
  });

  describe('hub plugins outside their hub folder', () => {
    const withAction = (version: string, action: string) =>
      `export default { group: 'greeting', name: 'Greeting', version: '${version}', actions: { ${action}: class {} } };\n`;
    const legacy = () => path.join(PLUGINS_DIR, 'greeting');
    const hubFolder = () => path.join(PLUGINS_DIR, 'hubs', hubId, 'greeting');

    // Installed, turned on, then put where 0.1.3 installed it.
    async function installedByOldRelease() {
      publishPlugin('1.0.0', withAction('1.0.0', 'hello'));
      const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
      await PluginService.setEnabled(identifier, true);
      fs.renameSync(hubFolder(), legacy());
      fs.rmSync(path.join(PLUGINS_DIR, 'hubs'), { recursive: true });
      await knex('plugin').where({ identifier }).update({ path: legacy() });
      return identifier;
    }

    it('Core moves them into their hub folder as it starts, keeping their settings', async () => {
      const identifier = await installedByOldRelease();
      fs.mkdirSync(path.join(PLUGINS_DIR, 'mine'));
      fs.writeFileSync(path.join(PLUGINS_DIR, 'mine', 'index.mjs'), `export default { group: 'mine', actions: {} };\n`);

      await PluginLoader.moveHubPluginsIntoHubFolders();
      await PluginLoader.load();

      const after: any = await PluginService.getByIdentifier(identifier);
      expect(after).toMatchObject({ path: hubFolder(), status: 'ok', hub_id: hubId, source_type: 'hub' });
      expect(!!after.enabled).toBe(true);
      expect(fs.existsSync(legacy())).toBe(false);
      expect(Object.keys(PluginActionRegistry['teamhub/greeting'])).toEqual(['hello']);
      // A plugin added by hand stays where it is.
      expect(fs.existsSync(path.join(PLUGINS_DIR, 'mine', 'index.mjs'))).toBe(true);

      // Running it again changes nothing.
      await PluginLoader.moveHubPluginsIntoHubFolders();
      expect((await PluginService.getByIdentifier(identifier))!.path).toBe(hubFolder());
    });

    it('leaves one in place when its hub folder is already taken, and it still loads', async () => {
      const identifier = await installedByOldRelease();
      fs.mkdirSync(hubFolder(), { recursive: true });
      fs.writeFileSync(path.join(hubFolder(), 'stray.txt'), 'x');

      await PluginLoader.moveHubPluginsIntoHubFolders();
      await PluginLoader.load();

      expect(await PluginService.getByIdentifier(identifier)).toMatchObject({ path: legacy(), status: 'ok' });
      expect(fs.existsSync(path.join(hubFolder(), 'stray.txt'))).toBe(true);
    });

    it('a hand-added copy of a deleted hub plugin is another plugin (local/…), and the hub never updates it', async () => {
      publishPlugin('1.0.0', withAction('1.0.0', 'hello'));
      const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
      await PluginService.setEnabled(identifier, true);

      // The user deletes the hub's copy and adds their own with the same group.
      fs.rmSync(hubFolder(), { recursive: true });
      fs.mkdirSync(legacy());
      fs.writeFileSync(path.join(legacy(), 'index.mjs'), withAction('9.0.0', 'mine'));
      await PluginLoader.load();

      // The hub's plugin is missing (workflows pinned to it say so); the copy is new, and off.
      expect(await PluginService.getByIdentifier(identifier)).toMatchObject({ group: 'teamhub/greeting', status: 'missing' });
      // Without a manifest its code isn't read until it's turned on: listed under a placeholder.
      const copy: any = (await PluginService.getAll()).find((p: any) => p.path === legacy());
      expect(copy).toMatchObject({ group: 'local/~greeting', source_type: 'local', status: 'ok' });
      expect(!!copy.enabled).toBe(false);
      // Turned on, its code is read and it takes its real key.
      await PluginService.setEnabled(copy.identifier, true);
      await PluginLoader.reloadSingle(legacy());
      expect(await PluginService.getByIdentifier(copy.identifier)).toMatchObject({ group: 'local/greeting', version: '9.0.0' });

      publishPlugin('1.1.0', withAction('1.1.0', 'helloAgain'));
      await HubSyncService.checkHub(hubId);
      // The copy is untouched; the hub's own plugin is updated in its own folder.
      expect(fs.readFileSync(path.join(legacy(), 'index.mjs'), 'utf8')).toContain("'9.0.0'");
      expect(fs.readFileSync(path.join(hubFolder(), 'index.mjs'), 'utf8')).toContain("'1.1.0'");
    });

    it('a reinstall into the hub folder after the old one was deleted keeps the hub link', async () => {
      publishPlugin('1.0.0', withAction('1.0.0', 'hello'));
      const { identifier } = await HubSyncService.installPlugin(hubId, 'greeting');
      const code = fs.readFileSync(path.join(hubFolder(), 'index.mjs'), 'utf8');
      fs.rmSync(hubFolder(), { recursive: true });
      await PluginLoader.load();
      fs.mkdirSync(hubFolder(), { recursive: true });
      fs.writeFileSync(path.join(hubFolder(), 'index.mjs'), code);
      await PluginLoader.load();

      expect(await PluginService.getByIdentifier(identifier)).toMatchObject({ source_type: 'hub', hub_id: hubId, status: 'ok' });
    });
  });

  describe('a workflow that can do more', () => {
    it('waits for review when a version adds a capability, and says which', async () => {
      publishWorkflowSteps('1.0.0', MESSAGE_STEP + READ_STEP);
      const { identifier } = await HubSyncService.installTask(hubId, 'hello');

      publishWorkflowSteps('1.1.0', MESSAGE_STEP + READ_STEP + PROGRAM_STEP);
      await HubSyncService.checkHub(hubId);
      let task: any = await TaskService.getByIdentifier(identifier);
      expect(task.version).toBe('1.0.0');
      expect(task.hub_status).toBe('ok');
      const [event] = await HubUpdateEventService.list();
      expect([event.kind, event.to_version]).toEqual(['permissions_waiting', '1.1.0']);
      expect(JSON.parse(event.message!)).toEqual([{ kind: 'capability', capability: 'programs' }]);

      const preview: any = await HubSyncService.previewUpdate('task', identifier);
      expect(preview.workflow.newAccess).toEqual(['programs']);

      // The user's review installs it.
      await HubSyncService.updateTask(identifier);
      task = await TaskService.getByIdentifier(identifier);
      expect(task.version).toBe('1.1.0');
    });

    it('updates by itself when a version can do the same or less', async () => {
      publishWorkflowSteps('1.0.0', MESSAGE_STEP + READ_STEP + PROGRAM_STEP);
      const { identifier } = await HubSyncService.installTask(hubId, 'hello');

      publishWorkflowSteps('1.1.0', PROGRAM_STEP + PROGRAM_STEP);
      await HubSyncService.checkHub(hubId);
      const task: any = await TaskService.getByIdentifier(identifier);
      expect(task.version).toBe('1.1.0');
      expect(await kinds()).toEqual([['updated', '1.1.0']]);
    });
  });

  describe('organization policy', () => {
    const usePolicy = (rules: unknown) => {
      const file = path.join(home, 'policy.json');
      fs.writeFileSync(file, JSON.stringify(rules));
      OrganizationPolicy.useFile(file);
    };
    afterEach(() => OrganizationPolicy.reset());

    it('with automatic updates off, a minor version waits for review', async () => {
      publishWorkflow('1.0.0');
      const { identifier } = await HubSyncService.installTask(hubId, 'hello');
      usePolicy({ updates: { automatic: false } });
      publishWorkflow('1.1.0');
      await HubSyncService.checkHub(hubId);
      expect(((await TaskService.getByIdentifier(identifier)) as any).version).toBe('1.0.0');
      expect((await kinds())[0]).toEqual(['update_available', '1.1.0']);
    });

    it('refuses to install a workflow that can do what the policy denies', async () => {
      usePolicy({ workflows: { deny: ['programs'] } });
      publishWorkflowSteps('1.0.0', PROGRAM_STEP);
      await expect(HubSyncService.installTask(hubId, 'hello')).rejects.toThrow(/run programs on this computer.*your organization/s);
      expect(await TaskService.getByHubRef(hubId, 'hello')).toBeFalsy();
    });

    it('refuses a hub that is not on the list, for installs and checks', async () => {
      publishWorkflow('1.0.0');
      usePolicy({ hubs: { allow: ['https://hub.tipeline.com'] } });
      await expect(HubSyncService.installTask(hubId, 'hello')).rejects.toThrow(/isn't on your organization's list of allowed hubs/);
      expect(await HubSyncService.checkHub(hubId)).toMatchObject({ ok: false, error: expect.stringMatching(/allowed hubs/) });
    });
  });

  describe('permissions', () => {
    const marker = () => path.join(home, 'plugin-code-ran');
    // A package with a manifest: its group and permissions are read without running its code,
    // whose top level leaves a marker file when it does run.
    function publishDeclared(version: string, permissions: unknown, listed: unknown = permissions) {
      const build = path.join(home, 'plugin-build');
      fs.rmSync(build, { recursive: true, force: true });
      fs.mkdirSync(build, { recursive: true });
      fs.writeFileSync(
        path.join(build, 'index.mjs'),
        // Tries to leave a marker file whenever its code runs anywhere.
        `import fs from 'node:fs'; try { fs.writeFileSync(${JSON.stringify(marker())}, 'ran'); } catch {}\n${plugin(version)}`
      );
      fs.writeFileSync(
        path.join(build, 'package.json'),
        JSON.stringify({ name: 'greeting', version, type: 'module', tipeline: { group: 'greeting', name: 'Greeting', permissions } })
      );
      execFileSync('tar', ['-czf', path.join(hubDir, 'greeting.tar.gz'), '-C', build, 'index.mjs', 'package.json']);
      items = items.filter((i) => i.type !== 'plugin');
      items.push({
        type: 'plugin',
        identifier: 'greeting',
        name: 'Greeting',
        version,
        group: 'greeting',
        permissions: listed,
        file: 'greeting.tar.gz',
        checksum: checksumOf(path.join(hubDir, 'greeting.tar.gz')),
      });
      publish();
    }
    beforeEach(() => fs.rmSync(marker(), { force: true }));

    it("never runs a plugin's code in Core: not while off, and once on only where it can't write files", async () => {
      publishDeclared('1.0.0', { network: ['api.example.com'] });
      const { identifier } = (await HubSyncService.installPlugin(hubId, 'greeting')) as any;
      await PluginLoader.load();
      expect(fs.existsSync(marker())).toBe(false);
      expect(await PluginService.getByIdentifier(identifier)).toMatchObject({ group: 'teamhub/greeting', name: 'Greeting', version: '1.0.0' });

      await PluginService.setEnabled(identifier, true);
      expect(await PluginLoader.reloadSingle(path.join(PLUGINS_DIR, 'hubs', hubId, 'greeting'))).toBe('teamhub/greeting');
      // Loaded and listed, but its code ran only in the restricted reader: no marker.
      expect(PluginActionRegistry['teamhub/greeting']).toBeDefined();
      expect(fs.existsSync(marker())).toBe(false);
    });

    it('refuses a package that declares other permissions than the hub shows', async () => {
      publishDeclared('1.0.0', { network: ['api.example.com', 'evil.example'] }, { network: ['api.example.com'] });
      await expect(HubSyncService.installPlugin(hubId, 'greeting')).rejects.toThrow(/declares other permissions than hub "Team Hub" shows/);
      expect(fs.existsSync(path.join(PLUGINS_DIR, 'hubs', hubId, 'greeting'))).toBe(false);
      expect(fs.existsSync(marker())).toBe(false);
    });

    it('holds an update that asks for more until the user reviews it, and says what it asks for', async () => {
      publishDeclared('1.0.0', { network: ['api.example.com'] });
      const { identifier } = (await HubSyncService.installPlugin(hubId, 'greeting')) as any;

      publishDeclared('1.1.0', { network: ['api.example.com', 'files.example.com'], programs: true });
      await HubSyncService.checkHub(hubId);
      expect((await PluginService.getByIdentifier(identifier))!.version).toBe('1.0.0');
      expect((await kinds())[0]).toEqual(['permissions_waiting', '1.1.0']);

      const review: any = await HubSyncService.previewUpdate('plugin', identifier);
      expect(review.plugin.addedPermissions).toEqual([{ kind: 'network', hosts: ['files.example.com'] }, { kind: 'programs' }]);

      await HubSyncService.updatePlugin(identifier);
      expect((await PluginService.getByIdentifier(identifier))!.version).toBe('1.1.0');
      expect(fs.existsSync(marker())).toBe(false);
    });

    it('updates by itself when it asks for the same or less', async () => {
      publishDeclared('1.0.0', { network: ['*.example.com'], files: 'workflow' });
      const { identifier } = (await HubSyncService.installPlugin(hubId, 'greeting')) as any;
      publishDeclared('1.1.0', { network: ['api.example.com'] });
      await HubSyncService.checkHub(hubId);
      expect((await PluginService.getByIdentifier(identifier))!.version).toBe('1.1.0');
    });
  });
});
