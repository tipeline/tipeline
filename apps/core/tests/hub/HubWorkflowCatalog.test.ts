import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@database/services/HubService', () => ({
  HubService: { listEnabled: vi.fn(), getById: vi.fn() },
}));
vi.mock('@database/services/TaskService', () => ({
  TaskService: { getAll: vi.fn() },
}));
vi.mock('@database/services/PluginService', () => ({
  PluginService: { getByGroup: vi.fn(), getHubLink: vi.fn(), getAll: vi.fn() },
}));
vi.mock('@/hub/HubProviderFactory', () => ({
  HubProviderFactory: { getProvider: vi.fn() },
}));
vi.mock('@utils/Parser', () => ({
  Parser: { importFromFile: vi.fn() },
}));
vi.mock('@action/ActionRegistry', () => ({
  ActionRegistry: { string: {}, flow: {} },
}));
vi.mock('@/plugin/PluginActionRegistry', () => ({
  PluginActionRegistry: { 'tipeline/drupal': {} },
}));

import { HubWorkflowCatalog } from '@/hub/HubWorkflowCatalog';
import { HubService } from '@database/services/HubService';
import { TaskService } from '@database/services/TaskService';
import { PluginService } from '@database/services/PluginService';
import { HubProviderFactory } from '@/hub/HubProviderFactory';
import { Parser } from '@utils/Parser';

const teamHub = { id: 'h1', name: 'Team hub', enabled: true } as any;
const brokenHub = { id: 'h2', name: 'Broken hub' } as any;

const catalogs: Record<string, any[]> = {
  h1: [
    { type: 'task', identifier: 'greet', name: 'Greet someone', description: 'Says **hello**.', version: '1.0.0', file: 'tasks/greet.yml' },
    { type: 'task', identifier: 'installed-one', name: 'Already here', version: '1.0.0', file: 'x.yml' },
    { type: 'app', identifier: 'dash', name: 'Dashboard', version: '1.0.0', file: 'apps/dash.yml' },
    { type: 'plugin', identifier: 'hub-greeting', name: 'Hub Greeting Plugin', group: 'hubGreeting', version: '1.0.0', file: 'p.zip' },
  ],
};

const greetSource = {
  name: 'Greet someone',
  description: 'Says hello.',
  pipeline: {
    variables: [
      { type: 'string', name: 'person', label: 'Person', required: true, value: '', visibility: 'public' },
      { type: 'string', name: 'apiKey', secret: true, visibility: 'public' },
      { type: 'string', name: 'greeting', label: 'Greeting', visibility: 'public', output: true, value: '' },
    ],
    actions: [
      { group: 'string', name: 'upper' },
      { group: 'hubGreeting', name: 'hello' },
      { group: 'drupal', name: 'get' },
    ],
  },
};

// Installed from Tipeline Hub and loaded (see the PluginActionRegistry mock).
const DRUPAL = { group: 'tipeline/drupal', name: 'Drupal', identifier: 'd1', enabled: true, status: 'ok', hub_name: 'Tipeline Hub' };

const fetchCatalog = vi.fn(async (hub: any) => {
  if (hub.id === 'h2') throw new Error('offline');
  return catalogs[hub.id];
});
const fetchFile = vi.fn(async () => '/tmp/greet.yml');

beforeEach(() => {
  vi.clearAllMocks();
  HubWorkflowCatalog.clear();
  vi.mocked(HubService.listEnabled).mockResolvedValue([teamHub, brokenHub]);
  vi.mocked(HubService.getById).mockImplementation(async (id: string) => (id === 'h1' ? teamHub : null));
  vi.mocked(TaskService.getAll).mockResolvedValue([
    { identifier: 'local-1', hub_id: 'h1', hub_task_identifier: 'installed-one' },
    { identifier: 'local-2', hub_id: null, hub_task_identifier: null },
  ] as any);
  vi.mocked(HubProviderFactory.getProvider).mockReturnValue({ fetchCatalog, fetchFile } as any);
  vi.mocked(Parser.importFromFile).mockReturnValue(greetSource as any);
  vi.mocked(PluginService.getByGroup).mockResolvedValue(undefined as any);
  vi.mocked(PluginService.getAll).mockResolvedValue([DRUPAL] as any);
});

describe('HubWorkflowCatalog.uninstalledWorkflows', () => {
  it('lists hub workflows that are not installed, and names hubs it could not reach', async () => {
    const { workflows, unreachableHubs } = await HubWorkflowCatalog.uninstalledWorkflows();

    expect(workflows).toEqual([
      {
        identifier: 'hub:h1:greet',
        name: 'Greet someone',
        description: 'Says hello.',
        inputs: [],
        hub: { id: 'h1', name: 'Team hub', itemIdentifier: 'greet', version: '1.0.0' },
      },
    ]);
    expect(unreachableHubs).toEqual(['Broken hub']);
  });

  it('returns nothing without enabled hubs', async () => {
    vi.mocked(HubService.listEnabled).mockResolvedValue([]);
    expect(await HubWorkflowCatalog.uninstalledWorkflows()).toEqual({ workflows: [], unreachableHubs: [] });
  });

  it('caches a catalog between searches', async () => {
    await HubWorkflowCatalog.uninstalledWorkflows();
    await HubWorkflowCatalog.uninstalledWorkflows();
    expect(fetchCatalog.mock.calls.filter(([hub]) => hub.id === 'h1')).toHaveLength(1);
  });
});

describe('HubWorkflowCatalog.withInputs', () => {
  it('fills in inputs for hub workflows from their file and leaves installed ones alone', async () => {
    const local = { identifier: 'local-2', name: 'Local', inputs: [] };
    const { workflows } = await HubWorkflowCatalog.uninstalledWorkflows();

    const [first, second] = await HubWorkflowCatalog.withInputs([local, ...workflows]);

    expect(first).toBe(local);
    expect(second.inputs).toEqual([{ name: 'person', type: 'string', label: 'Person', required: true }]);
    expect(second.outputs).toEqual([{ name: 'greeting', type: 'string', label: 'Greeting' }]);
  });

  it('keeps an empty list when the file cannot be read', async () => {
    fetchFile.mockRejectedValueOnce(new Error('gone'));
    const { workflows } = await HubWorkflowCatalog.uninstalledWorkflows();
    const [result] = await HubWorkflowCatalog.withInputs(workflows);
    expect(result.inputs).toEqual([]);
  });
});

const teamOffer = {
  hubId: 'h1',
  hubName: 'Team hub',
  identifier: 'hub-greeting',
  name: 'Hub Greeting Plugin',
  key: 'teamhub/hubGreeting',
  version: '1.0.0',
  signed: false,
  sameHub: true,
};
const official = { id: 'tipeline-hub', name: 'Tipeline Hub', type: 'remote', target: 'https://hub.tipeline.com', enabled: true } as any;
const hubsById = (id: string) => ({ h1: teamHub, 'tipeline-hub': official })[id as 'h1'] ?? null;
const installed = (key: string, extra: Record<string, unknown> = {}) => ({
  group: key,
  name: 'Greeting',
  identifier: key.replace('/', '-'),
  enabled: true,
  status: 'ok',
  ...extra,
});

describe('HubWorkflowCatalog.preview', () => {
  it('reports inputs, the plugin each step will use, and the ones this Core lacks with where to get them', async () => {
    const preview = await HubWorkflowCatalog.preview('h1', 'greet');

    expect(preview).toMatchObject({
      hubId: 'h1',
      hubName: 'Team hub',
      itemIdentifier: 'greet',
      name: 'Greet someone',
      version: '1.0.0',
      inputs: [{ name: 'person', type: 'string', label: 'Person', required: true }],
    });
    // string is built in; drupal resolves to Tipeline Hub's, which is loaded; hubGreeting isn't installed.
    expect(preview.missingPlugins).toEqual([
      { group: 'hubGreeting', state: 'notInstalled', hubPlugin: teamOffer, hubPlugins: [teamOffer] },
    ]);
    expect(preview.usesPlugins).toEqual([
      {
        group: 'drupal',
        key: 'tipeline/drupal',
        pluginName: 'Drupal',
        pluginIdentifier: 'd1',
        sourceHubName: 'Tipeline Hub',
        sameHub: false,
      },
    ]);
  });

  it('says what the workflow can do: its plugin steps run add-on code', async () => {
    const preview = await HubWorkflowCatalog.preview('h1', 'greet');
    expect(preview.capabilities).toEqual({
      capabilities: [
        {
          capability: 'addon',
          review: true,
          steps: [
            { action: 'hubGreeting.hello', label: 'hubGreeting.hello' },
            { action: 'drupal.get', label: 'drupal.get' },
          ],
        },
      ],
      unknownWorkflows: [],
    });
  });

  it('tells a turned-off plugin from one that is on but not loaded, or gone', async () => {
    vi.mocked(PluginService.getAll).mockResolvedValue([DRUPAL, installed('teamhub/hubGreeting', { enabled: false })] as any);
    expect((await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins).toEqual([
      {
        group: 'hubGreeting',
        key: 'teamhub/hubGreeting',
        state: 'disabled',
        pluginName: 'Greeting',
        pluginIdentifier: 'teamhub-hubGreeting',
      },
    ]);

    vi.mocked(PluginService.getAll).mockResolvedValue([DRUPAL, installed('teamhub/hubGreeting')] as any);
    expect((await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins[0].state).toBe('notLoaded');

    vi.mocked(PluginService.getAll).mockResolvedValue([DRUPAL, installed('teamhub/hubGreeting', { status: 'missing' })] as any);
    expect((await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins[0].state).toBe('missing');
  });

  it('reads the file once per item version', async () => {
    await HubWorkflowCatalog.preview('h1', 'greet');
    await HubWorkflowCatalog.preview('h1', 'greet');
    expect(fetchFile).toHaveBeenCalledTimes(1);
  });

  it('fails clearly for an unknown hub or item', async () => {
    await expect(HubWorkflowCatalog.preview('nope', 'greet')).rejects.toThrow('Hub "nope" not found');
    await expect(HubWorkflowCatalog.preview('h1', 'missing')).rejects.toThrow('not found on hub "Team hub"');
  });
});

describe('HubWorkflowCatalog.preview: which plugin a step uses', () => {
  beforeEach(() => {
    vi.mocked(HubService.getById).mockImplementation(async (id: string) => hubsById(id));
  });

  it("uses the workflow's own hub's plugin over Tipeline Hub's when both are installed", async () => {
    vi.mocked(PluginService.getAll).mockResolvedValue([
      DRUPAL,
      installed('tipeline/hubGreeting', { hub_name: 'Tipeline Hub' }),
      installed('teamhub/hubGreeting', { enabled: false, hub_name: 'Team hub' }),
    ] as any);
    const [missing] = (await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins;
    expect(missing).toMatchObject({ key: 'teamhub/hubGreeting', state: 'disabled' });
  });

  it("falls back to Tipeline Hub's when its hub doesn't offer one, and says so", async () => {
    const ownPlugin = catalogs.h1.find((i) => i.type === 'plugin')!;
    catalogs.h1 = catalogs.h1.filter((i) => i !== ownPlugin);
    vi.mocked(PluginService.getAll).mockResolvedValue([
      DRUPAL,
      installed('tipeline/hubGreeting', { enabled: false, hub_name: 'Tipeline Hub' }),
    ] as any);
    const preview = await HubWorkflowCatalog.preview('h1', 'greet');
    catalogs.h1.push(ownPlugin);
    expect(preview.missingPlugins[0]).toMatchObject({ key: 'tipeline/hubGreeting', state: 'disabled' });
    expect(preview.usesPlugins.map((use) => [use.key, use.sourceHubName, use.sameHub])).toContainEqual([
      'tipeline/hubGreeting',
      'Tipeline Hub',
      false,
    ]);
  });

  it("offers its hub's own plugin when only another hub's is installed, instead of using that one silently", async () => {
    vi.mocked(PluginService.getAll).mockResolvedValue([DRUPAL, installed('tipeline/hubGreeting', { hub_name: 'Tipeline Hub' })] as any);
    const preview = await HubWorkflowCatalog.preview('h1', 'greet');
    const [choice] = preview.missingPlugins;
    expect(choice).toMatchObject({ group: 'hubGreeting', key: 'tipeline/hubGreeting', state: 'choice' });
    expect(choice.hubPlugin).toEqual(teamOffer);
    expect(choice.installed!.map((use) => use.key)).toEqual(['tipeline/hubGreeting']);
    expect(preview.usesPlugins.map((use) => use.key)).toEqual(['tipeline/drupal']);
  });

  it('asks which one when several are installed and none is from its hub or Tipeline Hub', async () => {
    vi.mocked(PluginService.getAll).mockResolvedValue([
      DRUPAL,
      installed('acme/hubGreeting', { hub_name: 'Acme' }),
      installed('local/hubGreeting'),
    ] as any);
    const [missing] = (await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins;
    expect(missing.state).toBe('ambiguous');
    // Its own hub's plugin, not installed, is offered too.
    expect(missing.hubPlugin).toEqual(teamOffer);
    expect(missing.installed!.map((use) => [use.key, use.sourceHubName ?? 'by hand'])).toEqual([
      ['acme/hubGreeting', 'Acme'],
      ['local/hubGreeting', 'by hand'],
    ]);
  });
});

describe('HubWorkflowCatalog.preview: which hubs offer a missing plugin', () => {
  const third = { id: 'h3', name: 'Third hub', type: 'local_folder', target: '/hubs/3', enabled: true } as any;
  const plugin = (version: string) => ({ type: 'plugin', identifier: 'greeting', name: 'Greeting', group: 'hubGreeting', version, file: 'g.zip' });
  const ownPlugin = catalogs.h1.find((i) => i.type === 'plugin')!;

  beforeEach(() => {
    catalogs['tipeline-hub'] = [plugin('2.0.0')];
    catalogs.h3 = [plugin('0.9.0')];
    vi.mocked(HubService.listEnabled).mockResolvedValue([third, official, teamHub]);
    vi.mocked(HubService.getById).mockImplementation(async (id: string) => hubsById(id));
  });
  afterEach(() => {
    delete catalogs['tipeline-hub'];
    delete catalogs.h3;
    if (!catalogs.h1.includes(ownPlugin)) catalogs.h1.push(ownPlugin);
  });

  it("lists every hub that has it: the workflow's own first, then Tipeline Hub, then the rest", async () => {
    const [missing] = (await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins;
    expect(missing.hubPlugins!.map((o) => [o.hubName, o.key, o.version, o.sameHub, o.signed])).toEqual([
      ['Team hub', 'teamhub/hubGreeting', '1.0.0', true, false],
      ['Tipeline Hub', 'tipeline/hubGreeting', '2.0.0', false, true],
      ['Third hub', 'thirdhub/hubGreeting', '0.9.0', false, false],
    ]);
    expect(missing.hubPlugin).toEqual(missing.hubPlugins![0]);
  });

  it("preselects Tipeline Hub when the workflow's hub doesn't have it", async () => {
    catalogs.h1 = catalogs.h1.filter((i) => i.type !== 'plugin');
    const [missing] = (await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins;
    expect(missing.hubPlugins!.map((o) => o.hubName)).toEqual(['Tipeline Hub', 'Third hub']);
    expect(missing.hubPlugin!.hubName).toBe('Tipeline Hub');
  });

  it('offers nothing when no hub has it', async () => {
    delete catalogs['tipeline-hub'];
    delete catalogs.h3;
    vi.mocked(HubService.listEnabled).mockResolvedValue([teamHub]);
    catalogs.h1 = catalogs.h1.filter((i) => i.type !== 'plugin');
    const [missing] = (await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins;
    expect(missing).toEqual({ group: 'hubGreeting', state: 'notInstalled' });
  });

  it('reads the catalog again, so a plugin added a moment ago is offered', async () => {
    catalogs.h1 = catalogs.h1.filter((i) => i.type !== 'plugin');
    vi.mocked(HubService.listEnabled).mockResolvedValue([teamHub]);
    expect((await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins[0].hubPlugin).toBeUndefined();
    catalogs.h1.push(ownPlugin);
    expect((await HubWorkflowCatalog.preview('h1', 'greet')).missingPlugins[0].hubPlugin?.key).toBe('teamhub/hubGreeting');
  });
});
