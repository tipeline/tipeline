import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-ipc', () => ({ default: { config: {}, of: {}, connectTo: vi.fn(), disconnect: vi.fn() } }));
vi.mock('@tipeline/agent', () => ({
  McpClient: class {},
  createProvider: vi.fn(),
  runAgentPrompt: vi.fn(),
  PROVIDERS: [],
}));
vi.mock('../src/Printer', () => ({
  default: { printMessage: vi.fn(), printError: vi.fn(), printWarning: vi.fn() },
}));

import CommandService from '../src/CommandService';
import Printer from '../src/Printer';

const PERMS = { network: ['sheets.googleapis.com'], files: false, programs: false };
// Drupal Ops: Drush on two hubs (the app's own first), Google Sheets installed but off.
const PLAN = {
  name: 'Drupal Ops',
  hubName: 'Local Hub',
  problems: [],
  workflows: [
    { alias: 'checkAll', name: 'Drupal: Check all sites', state: 'install' },
    { name: 'Drupal: Health summary', state: 'install', calledBy: 'Drupal: Check all sites' },
  ],
  plugins: [
    {
      group: 'drush',
      state: 'notInstalled',
      usedBy: ['Drupal: Check all sites'],
      hubPlugin: { hubId: 'local', hubName: 'Local Hub', identifier: 'drush', name: 'Drush', key: 'localhub/drush', permissions: null },
      hubPlugins: [
        { hubId: 'local', hubName: 'Local Hub', identifier: 'drush', name: 'Drush', key: 'localhub/drush', permissions: null },
        { hubId: 'other', hubName: 'Other', identifier: 'drush2', name: 'Drush', key: 'other/drush', permissions: PERMS },
      ],
    },
    {
      group: 'googlesheets',
      key: 'localhub/googlesheets',
      state: 'disabled',
      pluginName: 'Google Sheets',
      pluginIdentifier: 'p-gs',
      permissions: PERMS,
      usedBy: ['Drupal: Check all sites'],
    },
  ],
};

let payloads: Record<string, any> = {};
async function install(options: Parameters<typeof CommandService.hubInstall>[3] = {}) {
  const sent: string[] = [];
  payloads = {};
  vi.spyOn(CommandService, 'connectAndHandle').mockImplementation(((
    event: string,
    payload: any,
    listeners: Record<string, (r: any) => void>
  ) => {
    sent.push(event);
    payloads[event] = payload;
    const [handler] = Object.values(listeners);
    if (event === 'hubPlanApp') handler({ success: true, data: PLAN });
    else handler({ success: true, data: { identifier: 'app-1', dependencies: { installedPlugins: [], enabledPlugins: [], installedWorkflows: [] } } });
  }) as any);
  vi.spyOn(CommandService, 'closeConnection').mockImplementation(() => undefined as any);
  await CommandService.hubInstall('app', 'local', 'drupal-ops', options);
  return sent;
}

const printed = (fn: any) => vi.mocked(fn).mock.calls.map(([m]: any) => m).join('\n');

describe('tipeline hub install app', () => {
  beforeEach(() => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
    vi.mocked(Printer.printMessage).mockReset();
    vi.mocked(Printer.printError).mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('lists the plugins it needs and installs nothing without --with-plugins', async () => {
    const sent = await install();

    expect(sent).toEqual(['hubPlanApp']);
    expect(printed(Printer.printError)).toContain('"Drupal Ops" needs plugins that aren\'t installed:');
    expect(printed(Printer.printError)).toContain('Drush (used by Drupal: Check all sites): on Local Hub (local), Other (other)');
    expect(printed(Printer.printError)).toContain('Run again with --with-plugins');
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it('--with-plugins installs each from the app\'s hub, off, and turns nothing on', async () => {
    const sent = await install({ withPlugins: true });

    expect(sent).toEqual(['hubPlanApp', 'hubInstallApp']);
    expect(payloads.hubInstallApp.payload.plugins).toEqual({ install: [{ hubId: 'local', identifier: 'drush' }], enable: [] });
    expect(printed(Printer.printMessage)).toContain('Installs plugin Drush from Local Hub (localhub/drush) (used by Drupal: Check all sites). It starts off.');
    expect(printed(Printer.printMessage)).toContain('Installs workflow "Drupal: Health summary" (called by "Drupal: Check all sites").');
    // An installed plugin that's off is said, with how to turn it on.
    expect(printed(Printer.printMessage)).toContain('Google Sheets is installed but off');
  });

  it('--plugin-hub picks another hub; --enable-plugins prints what each can do, then turns it on', async () => {
    await install({ withPlugins: true, enablePlugins: true, pluginHubs: { drush: 'other' } });

    expect(payloads.hubInstallApp.payload.plugins).toEqual({
      install: [{ hubId: 'other', identifier: 'drush2' }],
      enable: ['other/drush', 'localhub/googlesheets'],
    });
    const out = printed(Printer.printMessage);
    expect(out).toContain('Installs plugin Drush from Other (other/drush) (used by Drupal: Check all sites) and turns it on. It can:');
    expect(out).toContain('Turns on Google Sheets (localhub/googlesheets) (used by Drupal: Check all sites). It can:');
    expect(out).toMatch(/sheets\.googleapis\.com/);
  });
});
