import fs from 'fs';
import os from 'os';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@database/services/HubUpdateEventService', () => ({
  HubUpdateEventService: { setAttention: vi.fn(), recordUpdated: vi.fn() },
}));
vi.mock('@database/services/HubService', () => ({ HubService: { getById: vi.fn(), listEnabled: vi.fn() } }));
vi.mock('@/hub/HubProviderFactory', () => ({ HubProviderFactory: { getProvider: vi.fn() } }));
vi.mock('@database/services/TaskService', () => ({
  TaskService: {
    getByHubRef: vi.fn(),
    getByIdentifier: vi.fn(),
    installFromHub: vi.fn(),
    uninstall: vi.fn(),
    getAll: vi.fn(),
    getInstalledForHub: vi.fn(),
    getUnchangedLocalCopies: vi.fn(async () => []),
    findHubCopy: vi.fn(async () => null),
    pinStoredPlugins: vi.fn(),
  },
}));
vi.mock('@database/services/AppService', () => ({
  AppService: { getByHubRef: vi.fn(), installFromHub: vi.fn(), uninstall: vi.fn(), updateImage: vi.fn() },
}));
vi.mock('@database/services/PluginService', () => ({
  PluginService: {
    getAll: vi.fn(),
    getByIdentifier: vi.fn(),
    getByGroup: vi.fn(),
    setEnabled: vi.fn(),
    unlinkHub: vi.fn(),
    remove: vi.fn(),
  },
}));
vi.mock('@/plugin/PluginLoader', () => ({
  PluginLoader: { reloadSingle: vi.fn(), unregister: vi.fn() },
  PLUGINS_DIR: path.join(os.tmpdir(), 'tipeline-rollback-plugins'),
  PLUGIN_STAGING_DIR: '.staging',
}));
vi.mock('@/plugin/PluginManifest', () => ({ readPluginManifest: vi.fn(() => ({ permissions: null })) }));
vi.mock('@/plugin/PluginActionRegistry', () => ({ PluginActionRegistry: {} }));

import { HubSyncService } from '@/hub/HubSyncService';
import { HubWorkflowCatalog } from '@/hub/HubWorkflowCatalog';
import { HubService } from '@database/services/HubService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { TaskService } from '@database/services/TaskService';
import { AppService } from '@database/services/AppService';
import { PluginService } from '@database/services/PluginService';
import { PluginLoader, PLUGINS_DIR } from '@/plugin/PluginLoader';
import { TaskValidator } from '@validation/TaskValidation';

// A local hub with an app whose two workflows use the hub's Drush plugin, not installed yet.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-rollback-hub-'));
const hub = { id: 'h1', name: 'Team Hub', namespace: 'teamhub', target: dir, enabled: true };
const workflow = (name: string) =>
  JSON.stringify({ name, version: '1.0.0', description: 'd', pipeline: { variables: [], actions: [{ group: 'drush', name: 'status', params: {} }] } });
fs.writeFileSync(path.join(dir, 'status.json'), workflow('Site status'));
fs.writeFileSync(path.join(dir, 'backup.json'), workflow('Back up'));
fs.writeFileSync(
  path.join(dir, 'app.json'),
  JSON.stringify({
    schemaVersion: 2,
    name: 'Drupal Ops',
    version: '1.0.0',
    workflows: { status: { hub: 'status' }, backup: { hub: 'backup' } },
    pages: [{ id: 'main', name: 'Main', runnables: { load: { mode: 'run', workflow: 'status', trigger: 'load' }, save: { mode: 'run', workflow: 'backup' } } }],
  })
);
const catalog = [
  { type: 'app', identifier: 'drupal-ops', version: '1.0.0', file: 'app.json' },
  { type: 'task', identifier: 'status', version: '1.0.0', file: 'status.json' },
  { type: 'task', identifier: 'backup', version: '1.0.0', file: 'backup.json' },
  { type: 'plugin', identifier: 'drush', name: 'Drush', group: 'drush', version: '1.0.0', permissions: null, file: 'drush.zip' },
];

let plugins: any[];
let tasks: Map<string, any>; // identifier → { name, hub ref }
const pluginDir = path.join(PLUGINS_DIR, 'hubs', 'h1', 'drush');

beforeEach(() => {
  vi.clearAllMocks();
  HubWorkflowCatalog.clear();
  plugins = [];
  tasks = new Map();
  fs.mkdirSync(pluginDir, { recursive: true });

  vi.mocked(HubService.getById).mockResolvedValue(hub as any);
  vi.mocked(HubService.listEnabled).mockResolvedValue([hub] as any);
  vi.mocked(HubProviderFactory.getProvider).mockReturnValue({
    fetchCatalog: async () => catalog,
    fetchFile: async (_hub: unknown, item: any) => path.join(dir, item.file),
    fetchImageFile: async () => null,
  } as any);
  vi.spyOn(TaskValidator, 'validateActionTypes').mockResolvedValue([]);

  // The plugin install itself (download, unpack, load) is HubSyncService.installPlugin's own
  // business, covered elsewhere: here it adds a plugin row and its folder, starting off.
  vi.spyOn(HubSyncService, 'installPlugin').mockImplementation(async (_hubId: string, identifier: string) => {
    const record = { id: 7, identifier: `p-${identifier}`, group: `teamhub/${identifier}`, name: 'Drush', enabled: false, status: 'ok', path: pluginDir };
    plugins.push(record);
    return record as any;
  });
  vi.mocked(PluginService.getAll).mockImplementation(async () => plugins as any);
  vi.mocked(PluginService.getByIdentifier).mockImplementation(async (id: string) => plugins.find((p) => p.identifier === id) as any);
  vi.mocked(PluginService.getByGroup).mockImplementation(async (key: string) => plugins.find((p) => p.group === key) as any);
  vi.mocked(PluginService.setEnabled).mockImplementation(async (id: string, enabled: boolean) => {
    const record = plugins.find((p) => p.identifier === id);
    if (record) record.enabled = enabled;
    return record as any;
  });
  vi.mocked(PluginService.remove).mockImplementation(async (id: string) => {
    plugins = plugins.filter((p) => p.identifier !== id);
    return 1 as any;
  });

  vi.mocked(TaskService.getByHubRef).mockImplementation(
    async (_h: string, ref: string) => [...tasks.entries()].map(([identifier, t]) => ({ identifier, ...t })).find((t) => t.ref === ref) as any
  );
  vi.mocked(TaskService.getByIdentifier).mockImplementation(async (id: string) => (tasks.has(id) ? { identifier: id, ...tasks.get(id) } : undefined) as any);
  vi.mocked(TaskService.getAll).mockImplementation(async () => [...tasks.keys()].map((identifier) => ({ identifier })) as any);
  vi.mocked(TaskService.getInstalledForHub).mockImplementation(
    async () => [...tasks.entries()].map(([identifier, t]) => ({ identifier, name: t.name, version: '1.0.0', hub_version: '1.0.0' })) as any
  );
  vi.mocked(TaskService.uninstall).mockImplementation(async (id: string) => (tasks.delete(id) ? 1 : 0) as any);
  vi.mocked(AppService.getByHubRef).mockResolvedValue(undefined as any);
  vi.mocked(AppService.installFromHub).mockImplementation(async (data: any) => ({ identifier: 'app-1', ...data }));
});

const agreed = { plugins: { install: [{ hubId: 'h1', identifier: 'drush' }], enable: ['teamhub/drush'] } };

describe('installing an app with its plugins', () => {
  it('installs nothing and names the plugins when none were agreed to', async () => {
    await expect(HubSyncService.installApp('h1', 'drupal-ops')).rejects.toThrow(
      /needs plugins that aren't installed, so nothing was installed:\n {2}Drush: install it from Team Hub \(teamhub\/drush\)/
    );
    expect(HubSyncService.installPlugin).not.toHaveBeenCalled();
    expect(TaskService.installFromHub).not.toHaveBeenCalled();
  });

  it('installs the plugin, turns it on, then the workflows and the app, each workflow pinned to it', async () => {
    vi.mocked(TaskService.installFromHub).mockImplementation(async (data: any) => {
      const identifier = `local-${data.hub_task_identifier}`;
      tasks.set(identifier, { name: data.name, ref: data.hub_task_identifier, source: data.source });
      return { identifier } as any;
    });

    const app: any = await HubSyncService.installApp('h1', 'drupal-ops', agreed);

    expect(HubSyncService.installPlugin).toHaveBeenCalledWith('h1', 'drush');
    expect(plugins[0].enabled).toBe(true);
    expect(PluginLoader.reloadSingle).toHaveBeenCalledWith(pluginDir);
    const saved = vi.mocked(TaskService.installFromHub).mock.calls.map(([d]: any) => JSON.parse(d.source).pipeline.actions[0].group);
    expect(saved).toEqual(['teamhub/drush', 'teamhub/drush']);
    expect(app.dependencies).toEqual({
      installedPlugins: [{ identifier: 'p-drush', key: 'teamhub/drush', name: 'Drush' }],
      enabledPlugins: [{ identifier: 'p-drush', key: 'teamhub/drush', name: 'Drush' }],
      installedWorkflows: [
        { identifier: 'local-status', name: 'Site status' },
        { identifier: 'local-backup', name: 'Back up' },
      ],
    });
  });

  it('a plugin the person did not turn on is installed off', async () => {
    vi.mocked(TaskService.installFromHub).mockImplementation(async (data: any) => {
      tasks.set(`local-${data.hub_task_identifier}`, { name: data.name, ref: data.hub_task_identifier });
      return { identifier: `local-${data.hub_task_identifier}` } as any;
    });

    const app: any = await HubSyncService.installApp('h1', 'drupal-ops', { plugins: { install: agreed.plugins.install } });

    expect(plugins[0].enabled).toBe(false);
    expect(PluginService.setEnabled).not.toHaveBeenCalled();
    expect(app.dependencies.enabledPlugins).toEqual([]);
  });

  it('when a workflow fails partway, removes what it installed, turns the plugin off and removes it, and says so', async () => {
    vi.mocked(TaskService.installFromHub).mockImplementation(async (data: any) => {
      if (data.hub_task_identifier === 'backup') throw new Error('disk full');
      tasks.set(`local-${data.hub_task_identifier}`, { name: data.name, ref: data.hub_task_identifier });
      return { identifier: `local-${data.hub_task_identifier}` } as any;
    });

    const error = await HubSyncService.installApp('h1', 'drupal-ops', agreed).catch((e) => e);

    expect(error.message).toBe(
      'Couldn\'t install "Drupal Ops" from hub "Team Hub" while installing its workflows: disk full\n' +
        'Nothing was kept. Removed again: workflow "Site status", turned Drush off again, plugin Drush.'
    );
    expect(TaskService.uninstall).toHaveBeenCalledWith('local-status');
    expect(tasks.size).toBe(0);
    expect(PluginService.setEnabled).toHaveBeenLastCalledWith('p-drush', false);
    expect(PluginLoader.unregister).toHaveBeenCalledWith('teamhub/drush');
    expect(PluginService.remove).toHaveBeenCalledWith('p-drush');
    expect(plugins).toEqual([]);
    expect(fs.existsSync(pluginDir)).toBe(false);
    // Its hub's folder held only this plugin.
    expect(fs.existsSync(path.dirname(pluginDir))).toBe(false);
    expect(AppService.installFromHub).not.toHaveBeenCalled();
  });

  it('when the app itself fails to save, its workflows and plugin go too', async () => {
    vi.mocked(TaskService.installFromHub).mockImplementation(async (data: any) => {
      tasks.set(`local-${data.hub_task_identifier}`, { name: data.name, ref: data.hub_task_identifier });
      return { identifier: `local-${data.hub_task_identifier}` } as any;
    });
    vi.mocked(AppService.installFromHub).mockRejectedValue(new Error('database is locked'));

    await expect(HubSyncService.installApp('h1', 'drupal-ops', agreed)).rejects.toThrow(
      /database is locked\nNothing was kept\. Removed again: workflow "Site status", workflow "Back up", turned Drush off again, plugin Drush\./
    );
    expect(tasks.size).toBe(0);
    expect(plugins).toEqual([]);
  });

  it('says what it could not remove', async () => {
    vi.mocked(TaskService.installFromHub).mockImplementation(async (data: any) => {
      if (data.hub_task_identifier === 'backup') throw new Error('disk full');
      tasks.set(`local-${data.hub_task_identifier}`, { name: data.name, ref: data.hub_task_identifier });
      return { identifier: `local-${data.hub_task_identifier}` } as any;
    });
    vi.mocked(TaskService.uninstall).mockRejectedValue(new Error('locked'));

    await expect(HubSyncService.installApp('h1', 'drupal-ops', agreed)).rejects.toThrow(
      /These couldn't be removed, remove them by hand: workflow "Site status" \(locked\)\./
    );
    // The rest is still undone.
    expect(plugins).toEqual([]);
  });
});
