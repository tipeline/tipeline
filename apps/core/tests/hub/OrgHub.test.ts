import fs from 'fs';
import crypto from 'crypto';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyFromSeed, publicKeyOf, signItem, keyIdOf } from '@tipeline/utils/hubSigning';

const { home } = vi.hoisted(() => ({ home: `${process.env.TMPDIR ?? '/tmp'}/tipeline-org-hub-${process.pid}` }));

vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>();
  return { ...actual, default: { ...actual, homedir: () => home } };
});

import { HubSyncService } from '@/hub/HubSyncService';
import { HubService, OFFICIAL_HUB } from '@database/services/HubService';
import { HubUpdateEventService } from '@database/services/HubUpdateEventService';
import { TaskService } from '@database/services/TaskService';
import { PluginService } from '@database/services/PluginService';
import { PluginLoader, PLUGINS_DIR, REMOVED_PLUGINS_DIR } from '@/plugin/PluginLoader';
import { PluginActionRegistry } from '@/plugin/PluginActionRegistry';
import { ActionFactory } from '@action/ActionFactory';

// An organization's own hub: real migrations and services, a folder hub on disk.
let knex: Knex;
const hubDir = path.join(home, 'hub');
let items: any[] = [];

const orgKey = privateKeyFromSeed(Buffer.alloc(32, 3));
const ORG_PUBLIC = publicKeyOf(orgKey);
const otherKey = privateKeyFromSeed(Buffer.alloc(32, 9));

const checksumOf = (file: string) => `sha256:${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`;
const publish = () => fs.writeFileSync(path.join(hubDir, 'hub.json'), JSON.stringify({ items }));

function publishWorkflow(version: string, sign: crypto.KeyObject | null = null) {
  fs.writeFileSync(
    path.join(hubDir, 'hello.yml'),
    `name: Hello\nversion: ${version}\ndescription: d\npipeline:\n  variables: []\n  actions:\n    - group: system\n      name: message\n      params: { text: hi }\n`
  );
  const item: any = { type: 'task', identifier: 'hello', name: 'Hello', version, file: 'hello.yml', checksum: checksumOf(path.join(hubDir, 'hello.yml')) };
  if (sign) item.signature = signItem(sign, item);
  items = [item];
  publish();
  return item;
}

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
  await HubService.ensureOfficialHub();
});
afterAll(async () => {
  await knex.destroy();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(async () => {
  await knex('hub_update_event').del();
  await knex('task').del();
  await knex('hub').whereNot({ id: OFFICIAL_HUB.id }).del();
  items = [];
  publish();
});

describe('hub settings', () => {
  it('saves signing keys as people paste them, and shows them back', async () => {
    const hub = await HubService.add({
      name: 'Org',
      type: 'local_folder',
      target: hubDir,
      signingKeys: `${keyIdOf(ORG_PUBLIC)}:${ORG_PUBLIC}\n${ORG_PUBLIC}`,
    });
    expect(hub.signing_keys).toEqual([ORG_PUBLIC]);
    expect((await HubService.getById(hub.id))!.signing_keys).toEqual([ORG_PUBLIC]);
    expect((await HubService.getById(hub.id))!.auto_update).toBe(true);
  });

  it('refuses something that is not a public key, saving nothing', async () => {
    await expect(
      HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, signingKeys: 'my-private-key' })
    ).rejects.toThrow(/isn't a hub public key/);
    expect(await knex('hub').whereNot({ id: OFFICIAL_HUB.id })).toEqual([]);
  });

  it('keeps keys when left out of an update, and removes them when emptied', async () => {
    const { id } = await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, signingKeys: [ORG_PUBLIC] });
    await HubService.update(id, { name: 'Org hub' });
    expect((await HubService.getById(id))!.signing_keys).toEqual([ORG_PUBLIC]);
    await HubService.update(id, { signingKeys: null });
    expect((await HubService.getById(id))!.signing_keys).toBeNull();
  });

  it('lets Tipeline Hub hold its updates, but not be edited', async () => {
    expect((await HubService.setAutoUpdate(OFFICIAL_HUB.id, false)).auto_update).toBe(false);
    expect((await HubService.getById(OFFICIAL_HUB.id))!.auto_update).toBe(false);
    await HubService.setAutoUpdate(OFFICIAL_HUB.id, true);
    await expect(HubService.update(OFFICIAL_HUB.id, { signingKeys: [ORG_PUBLIC] })).rejects.toThrow(/built in/);
  });
});

describe('a hub with signing keys', () => {
  it('installs an item signed with its key', async () => {
    const { id } = await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, signingKeys: [ORG_PUBLIC] });
    publishWorkflow('1.0.0', orgKey);
    await expect(HubSyncService.installTask(id, 'hello')).resolves.toBeTruthy();
  });

  it('refuses an unsigned item, one signed with another key, and one changed after signing', async () => {
    const { id } = await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, signingKeys: [ORG_PUBLIC] });

    publishWorkflow('1.0.0');
    await expect(HubSyncService.installTask(id, 'hello')).rejects.toThrow(/isn't signed.*the hub's owner/);

    publishWorkflow('1.0.0', otherKey);
    await expect(HubSyncService.installTask(id, 'hello')).rejects.toThrow(/isn't one of this hub's signing keys/);

    const item = publishWorkflow('1.0.0', orgKey);
    items = [{ ...item, version: '1.0.1' }];
    publish();
    await expect(HubSyncService.installTask(id, 'hello')).rejects.toThrow(/failed its signature check/);

    expect(await knex('task')).toEqual([]);
  });

  it('does not update to an unsigned version, keeping the installed one', async () => {
    const { id } = await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, signingKeys: [ORG_PUBLIC] });
    publishWorkflow('1.0.0', orgKey);
    const { identifier } = await HubSyncService.installTask(id, 'hello');

    publishWorkflow('1.1.0');
    await HubSyncService.checkHub(id);
    expect(((await TaskService.getByIdentifier(identifier)) as any).version).toBe('1.0.0');
  });

  it('a hub without keys still takes unsigned items', async () => {
    const { id } = await HubService.add({ name: 'Plain', type: 'local_folder', target: hubDir });
    publishWorkflow('1.0.0');
    await expect(HubSyncService.installTask(id, 'hello')).resolves.toBeTruthy();
  });
});

describe('a hub with automatic updates off', () => {
  it('holds a minor update for review, and installs it once switched back on', async () => {
    const { id } = await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir, autoUpdate: false });
    publishWorkflow('1.0.0');
    const { identifier } = await HubSyncService.installTask(id, 'hello');

    publishWorkflow('1.1.0');
    await HubSyncService.checkHub(id);
    const held: any = await TaskService.getByIdentifier(identifier);
    expect(held.version).toBe('1.0.0');
    expect(held.hub_update_state).toBe('available');
    expect((await HubUpdateEventService.list()).map((e) => e.kind)).not.toContain('updated');

    await HubService.setAutoUpdate(id, true);
    await HubSyncService.checkHub(id);
    expect(((await TaskService.getByIdentifier(identifier)) as any).version).toBe('1.1.0');
  });
});

describe('plugin namespaces: which plugin a hub workflow is pinned to', () => {
  function publishPluginWorkflow(version = '1.0.0', group = 'chatty') {
    fs.writeFileSync(
      path.join(hubDir, 'chat.yml'),
      `name: Chat\nversion: ${version}\ndescription: d\npipeline:\n  variables: []\n  actions:\n    - group: ${group}\n      name: send\n      params: { text: hi }\n`
    );
    items = [{ type: 'task', identifier: 'chat', name: 'Chat', version, file: 'chat.yml', checksum: checksumOf(path.join(hubDir, 'chat.yml')) }];
    publish();
  }
  async function installedPlugin(key: string, fromHubId: string | null) {
    const [id] = await knex('plugin').insert({ identifier: key.replace('/', '-'), group: key, name: 'Chatty', path: `/x/${key}`, enabled: true });
    if (fromHubId) await knex('plugin_hub_link').insert({ plugin_id: id, hub_id: fromHubId, hub_plugin_identifier: 'chatty', hub_version: '1.0.0' });
  }
  const storedGroup = async (identifier: string) =>
    JSON.parse(((await TaskService.getByIdentifier(identifier)) as any).source).pipeline.actions[0].group;
  const addOrg = async () => (await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir })).id;

  beforeEach(async () => {
    await knex('plugin_hub_link').del();
    await knex('plugin').del();
  });

  it("gives a hub a namespace made from its name, unless it declares one", async () => {
    expect((await HubService.getById(await addOrg()))!.namespace).toBe('org');
    expect((await HubService.getById(OFFICIAL_HUB.id))!.namespace).toBe('tipeline');
  });

  it('refuses a hub namespace that is reserved or taken', async () => {
    await addOrg();
    await expect(HubService.add({ name: 'X', type: 'local_folder', target: hubDir, namespace: 'tipeline' })).rejects.toThrow(/belongs to Tipeline Hub/);
    await expect(HubService.add({ name: 'X', type: 'local_folder', target: hubDir, namespace: 'local' })).rejects.toThrow(/plugins added by hand/);
    await expect(HubService.add({ name: 'X', type: 'local_folder', target: hubDir, namespace: 'org' })).rejects.toThrow(/already used by hub "Org"/);
    // A second hub with the same name gets the next free one.
    expect((await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir })).namespace).toBe('org2');
  });

  it("pins a plain group to the hub's own plugin, over Tipeline Hub's", async () => {
    const id = await addOrg();
    await installedPlugin('tipeline/chatty', OFFICIAL_HUB.id);
    await installedPlugin('org/chatty', id);
    publishPluginWorkflow();
    const { identifier } = await HubSyncService.installTask(id, 'chat');
    expect(await storedGroup(identifier)).toBe('org/chatty');
  });

  it("pins to Tipeline Hub's plugin when its hub has none, and to the only one otherwise", async () => {
    const id = await addOrg();
    await installedPlugin('tipeline/chatty', OFFICIAL_HUB.id);
    publishPluginWorkflow();
    expect(await storedGroup((await HubSyncService.installTask(id, 'chat')).identifier)).toBe('tipeline/chatty');

    await knex('task').del();
    await knex('plugin').del();
    await installedPlugin('local/chatty', null);
    expect(await storedGroup((await HubSyncService.installTask(id, 'chat')).identifier)).toBe('local/chatty');
  });

  it('takes the pick from the install dialog, and refuses one not installed', async () => {
    const id = await addOrg();
    publishPluginWorkflow();
    await expect(HubSyncService.installTask(id, 'chat')).rejects.toThrow(/needs the "chatty" plugin, which isn't installed/);
    expect(await knex('task')).toEqual([]);

    await installedPlugin('acme/chatty', null);
    await installedPlugin('local/chatty', null);
    const { identifier } = await HubSyncService.installTask(id, 'chat', { pluginChoices: { chatty: 'acme/chatty' } });
    expect(await storedGroup(identifier)).toBe('acme/chatty');
  });

  it('keeps the plugin a workflow was pinned to across updates, even when its hub adds its own', async () => {
    const id = await addOrg();
    await installedPlugin('tipeline/chatty', OFFICIAL_HUB.id);
    publishPluginWorkflow('1.0.0');
    const { identifier } = await HubSyncService.installTask(id, 'chat');
    expect(await storedGroup(identifier)).toBe('tipeline/chatty');

    await installedPlugin('org/chatty', id);
    publishPluginWorkflow('1.1.0');
    await HubSyncService.updateTask(identifier);
    expect(((await TaskService.getByIdentifier(identifier)) as any).version).toBe('1.1.0');
    expect(await storedGroup(identifier)).toBe('tipeline/chatty');
  });

  it('a workflow saved before its plugin was installed is pinned once it is', async () => {
    const source = JSON.stringify({ name: 'Mine', pipeline: { variables: [], actions: [{ group: 'chatty', name: 'send', params: {} }] } });
    const { identifier } = await TaskService.install({ name: 'Mine', source });
    expect(await storedGroup(identifier)).toBe('chatty');
    await installedPlugin('tipeline/chatty', OFFICIAL_HUB.id);
    expect(await TaskService.pinStoredPlugins()).toBe(1);
    expect(await storedGroup(identifier)).toBe('tipeline/chatty');
    expect(await TaskService.pinStoredPlugins()).toBe(0);
  });

  it('a workflow can name an exact plugin', async () => {
    const id = await addOrg();
    await installedPlugin('org/chatty', id);
    await installedPlugin('tipeline/chatty', OFFICIAL_HUB.id);
    publishPluginWorkflow('1.0.0', 'tipeline/chatty');
    expect(await storedGroup((await HubSyncService.installTask(id, 'chat')).identifier)).toBe('tipeline/chatty');
  });
});

describe('two plugins with the same group, side by side', () => {
  const writePlugin = (dir: string, says: string) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'index.mjs'),
      `export default { group: 'greeting', name: 'Greeting', version: '1.0.0', actions: { say: async () => '${says}' } };\n`
    );
  };

  beforeEach(async () => {
    await knex('plugin_hub_link').del();
    await knex('plugin').del();
    fs.rmSync(PLUGINS_DIR, { recursive: true, force: true });
  });

  it('loads both under their keys, and each step runs the one it names', async () => {
    const id = (await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir })).id;
    writePlugin(path.join(PLUGINS_DIR, 'hubs', id, 'greeting'), 'from org');
    writePlugin(path.join(PLUGINS_DIR, 'greeting'), 'from my copy');
    await PluginLoader.load();
    for (const plugin of await PluginService.getAll()) await PluginService.setEnabled(plugin.identifier, true);
    await PluginLoader.load();

    expect((await PluginService.getAll()).map((p: any) => p.group).sort()).toEqual(['local/greeting', 'org/greeting']);
    const run = async (group: string) => (await ActionFactory.create({ group, name: 'say', params: {} })).execute({} as any, null);
    expect(await run('org/greeting')).toBe('from org');
    expect(await run('local/greeting')).toBe('from my copy');
    // A workflow file run without being installed: the plugin added by hand comes first.
    expect(await run('greeting')).toBe('from my copy');
  });

  it('Remove uninstalls a plugin for good: still gone after the next scan, its folder kept as a backup', async () => {
    const id = (await HubService.add({ name: 'Org', type: 'local_folder', target: hubDir })).id;
    const folder = path.join(PLUGINS_DIR, 'hubs', id, 'greeting');
    writePlugin(folder, 'from org');
    writePlugin(path.join(PLUGINS_DIR, 'greeting'), 'from my copy');
    await PluginLoader.load();
    for (const plugin of await PluginService.getAll()) await PluginService.setEnabled(plugin.identifier, true);
    await PluginLoader.load();

    const org: any = (await PluginService.getAll()).find((p: any) => p.group === 'org/greeting');
    await HubUpdateEventService.recordUpdated({ type: 'plugin', identifier: org.identifier, name: 'Greeting' }, '1.1.0');
    const { movedTo } = await PluginLoader.uninstall(org.identifier);
    expect((await HubUpdateEventService.list()).filter((e) => e.item_identifier === org.identifier)).toEqual([]);
    expect(fs.existsSync(folder)).toBe(false);
    expect(movedTo!.startsWith(REMOVED_PLUGINS_DIR)).toBe(true);
    expect(fs.readFileSync(path.join(movedTo!, 'index.mjs'), 'utf8')).toContain('from org');
    expect(PluginActionRegistry['org/greeting']).toBeUndefined();

    await PluginLoader.load();
    expect((await PluginService.getAll()).map((p: any) => p.group)).toEqual(['local/greeting']);
    expect(PluginActionRegistry['local/greeting']).toBeDefined();
  });
});
