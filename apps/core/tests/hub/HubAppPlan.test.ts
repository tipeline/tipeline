import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@database/services/HubService', () => ({ HubService: { getById: vi.fn(), listEnabled: vi.fn() } }));
vi.mock('@/hub/HubProviderFactory', () => ({ HubProviderFactory: { getProvider: vi.fn() } }));
vi.mock('@database/services/TaskService', () => ({
  TaskService: {
    getByHubRef: vi.fn(),
    getByIdentifier: vi.fn(),
    getUnchangedLocalCopies: vi.fn(async () => []),
    findHubCopy: vi.fn(async () => null),
    getAll: vi.fn(async () => []),
  },
}));
vi.mock('@database/services/PluginService', () => ({
  PluginService: { getAll: vi.fn(), getByIdentifier: vi.fn(), getByGroup: vi.fn() },
}));
vi.mock('@action/ActionRegistry', () => ({ ActionRegistry: { system: {}, subtask: {} } }));
vi.mock('@/plugin/PluginActionRegistry', () => ({ PluginActionRegistry: {} }));
vi.mock('@/plugin/PluginManifest', () => ({ readPluginManifest: vi.fn() }));

import { checkPluginDecisions, planAppDependencies } from '@/hub/HubAppPlan';
import { HubWorkflowCatalog } from '@/hub/HubWorkflowCatalog';
import { HubService } from '@database/services/HubService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { TaskService } from '@database/services/TaskService';
import { PluginService } from '@database/services/PluginService';
import { readPluginManifest } from '@/plugin/PluginManifest';
import { OrganizationPolicy } from '@/policy/OrganizationPolicy';

// Two local hubs: the app's own (Team Hub) and another that also has some of its plugins.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-app-plan-'));
const teamHub = { id: 'h1', name: 'Team Hub', namespace: 'teamhub', target: dir, enabled: true } as any;
const otherHub = { id: 'h2', name: 'Other Hub', namespace: 'otherhub', target: dir, enabled: true } as any;

const step = (group: string, name = 'run', params: Record<string, unknown> = {}) => ({ group, name, params });
const callHub = (hub: string) => step('subtask', 'exec', { hub });
function publish(file: string, name: string, actions: any[]) {
  // JSON is YAML too.
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ name, version: '1.0.0', pipeline: { variables: [], actions } }));
}
publish('check.json', 'Check all sites', [step('googlesheets', 'read'), step('drush', 'status'), callHub('open-pr')]);
publish('backup.json', 'Back up a site', [step('drush', 'sqlDump'), step('system', 'message')]);
publish('open-pr.json', 'Open a pull request', [step('github', 'createPr')]);
const PERMS = { network: ['api.example.com'], files: false, programs: false };
const RUNS_PROGRAMS = { network: 'any', files: 'read', programs: true };

const appDoc = {
  schemaVersion: 2,
  name: 'Drupal Ops',
  version: '1.0.0',
  workflows: { checkAll: { hub: 'check' }, backup: { hub: 'backup' } },
  pages: [
    {
      id: 'main',
      name: 'Main',
      runnables: { load: { mode: 'run', workflow: 'checkAll', trigger: 'load' }, save: { mode: 'run', workflow: 'backup' } },
    },
  ],
};

const catalogs: Record<string, any[]> = {
  h1: [
    { type: 'app', identifier: 'drupal-ops', version: '1.0.0', file: 'app.json' },
    { type: 'task', identifier: 'check', version: '1.0.0', file: 'check.json' },
    { type: 'task', identifier: 'backup', version: '1.0.0', file: 'backup.json' },
    { type: 'task', identifier: 'open-pr', version: '1.0.0', file: 'open-pr.json' },
    { type: 'plugin', identifier: 'drush', name: 'Drush', group: 'drush', version: '1.0.6', permissions: RUNS_PROGRAMS, file: 'x' },
    { type: 'plugin', identifier: 'github', name: 'GitHub', group: 'github', version: '1.1.1', permissions: PERMS, file: 'x' },
  ],
  h2: [
    { type: 'plugin', identifier: 'drush-alt', name: 'Drush', group: 'drush', version: '2.0.0', permissions: PERMS, file: 'x' },
    { type: 'plugin', identifier: 'sheets', name: 'Google Sheets', group: 'googlesheets', version: '1.1.1', permissions: PERMS, file: 'x' },
  ],
};
let installedPlugins: any[] = [];
let policyFile: string;

beforeEach(() => {
  vi.clearAllMocks();
  HubWorkflowCatalog.clear();
  installedPlugins = [];
  vi.mocked(HubService.getById).mockImplementation(async (id: string) => ({ h1: teamHub, h2: otherHub })[id] ?? null);
  vi.mocked(HubService.listEnabled).mockResolvedValue([otherHub, teamHub]);
  vi.mocked(HubProviderFactory.getProvider).mockImplementation(
    () =>
      ({
        fetchCatalog: async (hub: any) => catalogs[hub.id],
        fetchFile: async (_hub: unknown, item: any) => path.join(dir, item.file),
      }) as any
  );
  vi.mocked(TaskService.getByHubRef).mockResolvedValue(undefined as any);
  vi.mocked(TaskService.getByIdentifier).mockResolvedValue(undefined as any);
  vi.mocked(PluginService.getAll).mockImplementation(async () => installedPlugins as any);
  vi.mocked(PluginService.getByIdentifier).mockImplementation(
    async (id: string) => installedPlugins.find((p) => p.identifier === id) as any
  );
  vi.mocked(readPluginManifest).mockReturnValue({ permissions: PERMS } as any);
  policyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-app-plan-policy-')), 'policy.json');
});
afterEach(() => OrganizationPolicy.reset());

const plan = async () => (await planAppDependencies(teamHub, appDoc, { mode: 'install' })).plan;
const byGroup = (p: Awaited<ReturnType<typeof plan>>, group: string) => p.plugins.find((x) => x.group === group)!;

describe('planning an app install', () => {
  it('works out every plugin all its workflows need, once each, sub-workflows included', async () => {
    const result = await plan();

    expect(result.problems).toEqual([]);
    expect(result.workflows.map((w) => [w.alias ?? null, w.name, w.state, w.calledBy ?? null])).toEqual([
      ['checkAll', 'Check all sites', 'install', null],
      [null, 'Open a pull request', 'install', 'Check all sites'],
      ['backup', 'Back up a site', 'install', null],
    ]);
    expect(result.plugins.map((p) => p.group).sort()).toEqual(['drush', 'github', 'googlesheets']);
    expect(byGroup(result, 'drush').usedBy).toEqual(['Check all sites', 'Back up a site']);
    expect(byGroup(result, 'github').usedBy).toEqual(['Open a pull request']);
    // Core groups (system, subtask) aren't plugins.
    expect(result.plugins.some((p) => p.group === 'system' || p.group === 'subtask')).toBe(false);
  });

  it('offers a plugin two hubs have from both, the app\'s own hub first, each with its permissions', async () => {
    const drush = byGroup(await plan(), 'drush');

    expect(drush.state).toBe('notInstalled');
    expect(drush.hubPlugins?.map((o) => [o.hubName, o.key, o.sameHub])).toEqual([
      ['Team Hub', 'teamhub/drush', true],
      ['Other Hub', 'otherhub/drush', false],
    ]);
    expect(drush.hubPlugin?.key).toBe('teamhub/drush');
    expect(drush.hubPlugins?.[0].permissions).toEqual(RUNS_PROGRAMS);
    // Only another hub has Google Sheets: that's where it comes from.
    expect(byGroup(await plan(), 'googlesheets').hubPlugins?.map((o) => o.key)).toEqual(['otherhub/googlesheets']);
  });

  it('says a plugin is installed but off, with the permissions it declares', async () => {
    installedPlugins = [
      { group: 'teamhub/drush', identifier: 'p-drush', name: 'Drush', enabled: false, status: 'ok', path: '/plugins/drush', hub_name: 'Team Hub' },
    ];
    vi.mocked(readPluginManifest).mockReturnValue({ permissions: RUNS_PROGRAMS } as any);

    const drush = byGroup(await plan(), 'drush');

    expect(drush).toMatchObject({ state: 'disabled', key: 'teamhub/drush', pluginIdentifier: 'p-drush', permissions: RUNS_PROGRAMS });
    expect(drush.blockedByPolicy).toBeUndefined();
  });

  it('marks what the organization forbids: an offer, and an installed plugin it would turn on', async () => {
    fs.writeFileSync(policyFile, JSON.stringify({ plugins: { deny: ['otherhub/*'], allowPrograms: false } }));
    OrganizationPolicy.useFile(policyFile);
    installedPlugins = [
      { group: 'teamhub/github', identifier: 'p-gh', name: 'GitHub', enabled: false, status: 'ok', path: '/plugins/github' },
    ];
    vi.mocked(readPluginManifest).mockReturnValue({ permissions: RUNS_PROGRAMS } as any);

    const result = await plan();
    const drush = byGroup(result, 'drush');

    // Team Hub's Drush runs programs, Other Hub is denied altogether.
    expect(drush.hubPlugins?.[0].blockedByPolicy).toMatch(/runs programs/);
    expect(drush.hubPlugins?.[1].blockedByPolicy).toMatch(/blocked by your organization/);
    expect(byGroup(result, 'github').blockedByPolicy).toMatch(/runs programs/);

    // Agreeing to install or turn them on is refused before anything happens.
    const decided = checkPluginDecisions(result, {
      install: [{ hubId: 'h2', identifier: 'drush-alt' }],
      enable: ['teamhub/github'],
    });
    expect(decided.problems).toEqual([
      expect.stringMatching(/otherhub\/drush is blocked/),
      expect.stringMatching(/teamhub\/github runs programs/),
    ]);
  });

  it('finds what an installed app is missing: a workflow removed since, and its plugin that is off', async () => {
    installedPlugins = [
      { group: 'teamhub/drush', identifier: 'p-drush', name: 'Drush', enabled: false, status: 'ok', path: '/p' },
    ];
    const backup = { identifier: 'local-backup', name: 'Back up a site', source: JSON.stringify({ pipeline: { actions: [step('teamhub/drush')] } }) };
    vi.mocked(TaskService.getByHubRef).mockImplementation(async (_h: string, ref: string) => (ref === 'backup' ? backup : undefined) as any);
    vi.mocked(TaskService.getByIdentifier).mockImplementation(async (id: string) => (id === 'local-backup' ? backup : undefined) as any);
    const installedApp = {
      ...appDoc,
      workflows: { checkAll: { hub: 'check', identifier: 'gone' }, backup: { hub: 'backup', identifier: 'local-backup' } },
    };

    const { plan: result } = await planAppDependencies(teamHub, installedApp, { mode: 'installed' });

    expect(result.workflows.find((w) => w.alias === 'checkAll')).toMatchObject({ state: 'install', hubIdentifier: 'check' });
    expect(result.workflows.find((w) => w.alias === 'backup')).toMatchObject({ state: 'installed', identifier: 'local-backup' });
    // One row for Drush: the removed workflow's hub copy names it `drush`, the installed one `teamhub/drush`.
    expect(result.plugins.filter((p) => p.key === 'teamhub/drush')).toHaveLength(1);
    expect(byGroup(result, 'teamhub/drush')).toMatchObject({ state: 'disabled', usedBy: ['Check all sites', 'Back up a site'] });
  });
  it('one row per plugin when installed workflows name it by key and the hub\'s copy by its group', async () => {
    installedPlugins = [{ group: 'teamhub/drush', identifier: 'p-drush', name: 'Drush', enabled: false, status: 'ok', path: '/p' }];
    const check = { identifier: 'local-check', name: 'Check all sites', source: JSON.stringify({ pipeline: { actions: [step('teamhub/drush')] } }) };
    vi.mocked(TaskService.getByHubRef).mockImplementation(async (_h: string, ref: string) => (ref === 'check' ? check : undefined) as any);
    vi.mocked(TaskService.getByIdentifier).mockImplementation(async (id: string) => (id === 'local-check' ? check : undefined) as any);

    // "backup" was removed: its hub file says plain `drush`, "check" (installed) says `teamhub/drush`.
    const { plan: result } = await planAppDependencies(teamHub, appDoc, { mode: 'installed' });

    const drush = result.plugins.filter((p) => p.key === 'teamhub/drush');
    expect(drush).toHaveLength(1);
    expect(drush[0].usedBy).toEqual(['Check all sites', 'Back up a site']);
  });
});

describe('checking what the person agreed to', () => {
  it('lists the plugins still needed when nothing was agreed to', async () => {
    const decided = checkPluginDecisions(await plan());
    expect(decided.unresolved.map((p) => p.group).sort()).toEqual(['drush', 'github', 'googlesheets']);
    expect(decided.installs).toEqual([]);
  });

  it('installs the hub picked for each plugin and turns on what was agreed', async () => {
    const decided = checkPluginDecisions(await plan(), {
      install: [
        { hubId: 'h2', identifier: 'drush-alt' },
        { hubId: 'h1', identifier: 'github' },
        { hubId: 'h2', identifier: 'sheets' },
      ],
      enable: ['otherhub/drush'],
    });
    expect(decided.problems).toEqual([]);
    expect(decided.unresolved).toEqual([]);
    expect(decided.installs.map((i) => [i.group, i.key])).toEqual([
      ['drush', 'otherhub/drush'],
      ['github', 'teamhub/github'],
      ['googlesheets', 'otherhub/googlesheets'],
    ]);
    expect(decided.enables).toEqual(['otherhub/drush']);
  });

  it('refuses two hubs for one plugin, and a plugin the app does not need', async () => {
    const decided = checkPluginDecisions(await plan(), {
      install: [
        { hubId: 'h1', identifier: 'drush' },
        { hubId: 'h2', identifier: 'drush-alt' },
        { hubId: 'h1', identifier: 'evil' },
      ],
    });
    expect(decided.problems).toEqual([
      'Pick one hub for the "drush" plugin, not two.',
      'The plugin "evil" from hub "h1" isn\'t one this app needs.',
    ]);
  });

  it('a plugin that is only off does not stop the install', async () => {
    installedPlugins = [
      { group: 'teamhub/drush', identifier: 'p-drush', name: 'Drush', enabled: false, status: 'ok', path: '/p' },
      { group: 'teamhub/github', identifier: 'p-gh', name: 'GitHub', enabled: false, status: 'ok', path: '/p' },
      { group: 'otherhub/googlesheets', identifier: 'p-gs', name: 'Sheets', enabled: false, status: 'ok', path: '/p' },
    ];
    const decided = checkPluginDecisions(await plan());
    expect(decided.unresolved).toEqual([]);
    expect(decided.problems).toEqual([]);
  });
});
