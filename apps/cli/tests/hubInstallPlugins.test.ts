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

const CALENDAR = {
  group: 'googlecalendar',
  state: 'notInstalled',
  hubPlugin: { hubId: 'h1', hubName: 'Local', identifier: 'google-calendar', name: 'Google Calendar', key: 'local1/googlecalendar' },
};

/** Runs `tipeline hub install workflow h1 calendar-events` with Core answering each channel. */
let payloads: Record<string, any> = {};
async function installWith(replies: Record<string, any>, pluginChoices: Record<string, string> = {}) {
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
    handler(replies[event]);
  }) as any);
  await CommandService.hubInstall('workflow', 'h1', 'calendar-events', { pluginChoices });
  return sent;
}

const errors = () => vi.mocked(Printer.printError).mock.calls.map(([m]) => m).join('\n');

describe('tipeline hub install workflow', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
    vi.mocked(Printer.printMessage).mockReset();
    vi.mocked(Printer.printError).mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('names a missing plugin with the commands to install and turn it on, and installs nothing', async () => {
    const sent = await installWith({ hubPreviewTask: { success: true, data: { missingPlugins: [CALENDAR] } } });

    expect(sent).toEqual(['hubPreviewTask']);
    expect(errors()).toContain('Workflow "calendar-events" uses plugins that aren\'t ready, so nothing was installed.');
    expect(errors()).toContain(
      'Local: tipeline hub install plugin h1 google-calendar && tipeline plugin enable local1/googlecalendar'
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('a plugin that is installed but off: says how to turn it on', async () => {
    const off = { group: 'googlecalendar', state: 'disabled', pluginName: 'Google Calendar', pluginIdentifier: 'google-calendar' };
    await installWith({ hubPreviewTask: { success: true, data: { missingPlugins: [off] } } });

    expect(errors()).toContain('Needs Google Calendar, which is turned off. Turn it on with: tipeline plugin enable google-calendar');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('installs as before when every plugin is ready', async () => {
    const sent = await installWith({
      hubPreviewTask: { success: true, data: { missingPlugins: [] } },
      hubInstallTask: { success: true, data: { identifier: 'calendar-events' } },
    });

    expect(sent).toEqual(['hubPreviewTask', 'hubInstallTask']);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('several installed plugins could be meant: lists them, and --use settles it', async () => {
    const use = (key: string, source?: string) => ({ group: 'googlecalendar', key, pluginName: 'Google Calendar', pluginIdentifier: key, sameHub: false, ...(source ? { sourceHubName: source } : {}) });
    const ambiguous = { group: 'googlecalendar', state: 'ambiguous', installed: [use('acme/googlecalendar', 'Acme'), use('local/googlecalendar')] };
    await installWith({ hubPreviewTask: { success: true, data: { missingPlugins: [ambiguous] } } });
    expect(errors()).toContain('acme/googlecalendar (Acme): --use googlecalendar=acme/googlecalendar');
    expect(errors()).toContain('local/googlecalendar (added by hand): --use googlecalendar=local/googlecalendar');
    expect(exit).toHaveBeenCalledWith(1);

    const sent = await installWith(
      {
        hubPreviewTask: { success: true, data: { missingPlugins: [ambiguous] } },
        hubInstallTask: { success: true, data: { identifier: 'calendar-events' } },
      },
      { googlecalendar: 'local/googlecalendar' }
    );
    expect(sent).toEqual(['hubPreviewTask', 'hubInstallTask']);
    expect(JSON.stringify(payloads.hubInstallTask)).toContain('"pluginChoices":{"googlecalendar":"local/googlecalendar"}');
  });

  it('says which plugin each step will use before installing', async () => {
    const telegram = { group: 'telegram', key: 'tipeline/telegram', pluginName: 'Telegram', pluginIdentifier: 't1', sourceHubName: 'Tipeline Hub', sameHub: false };
    await installWith({
      hubPreviewTask: { success: true, data: { missingPlugins: [], usesPlugins: [telegram] } },
      hubInstallTask: { success: true, data: { identifier: 'calendar-events' } },
    });
    const messages = vi.mocked(Printer.printMessage).mock.calls.map(([m]) => m).join('\n');
    expect(messages).toContain("Uses Telegram (tipeline/telegram) from Tipeline Hub, not this workflow's hub.");
  });

  it("the hub has its own plugin but another is installed: installs with yours and says how to use the hub's", async () => {
    const choice = {
      group: 'telegram',
      key: 'tipeline/telegram',
      state: 'choice',
      pluginName: 'Telegram',
      hubPlugin: { hubId: 'h1', hubName: 'Local', identifier: 'telegram', name: 'Telegram', key: 'local1/telegram' },
      installed: [{ group: 'telegram', key: 'tipeline/telegram', pluginName: 'Telegram', pluginIdentifier: 't1', sourceHubName: 'Tipeline Hub', sameHub: false }],
    };
    const sent = await installWith({
      hubPreviewTask: { success: true, data: { missingPlugins: [choice] } },
      hubInstallTask: { success: true, data: { identifier: 'calendar-events' } },
    });
    expect(sent).toEqual(['hubPreviewTask', 'hubInstallTask']);
    const warnings = vi.mocked(Printer.printWarning).mock.calls.map(([m]) => m).join('\n');
    expect(warnings).toContain("This workflow's hub has its own Telegram (local1/telegram); this install uses yours, tipeline/telegram (Tipeline Hub).");
    expect(warnings).toContain('tipeline hub install plugin h1 telegram && tipeline plugin enable local1/telegram');
  });

  it('a failed check leaves the install to report the problem', async () => {
    const sent = await installWith({
      hubPreviewTask: { success: false, error: 'task "calendar-events" not found on hub "Local"' },
      hubInstallTask: { success: false, error: 'task "calendar-events" not found on hub "Local"' },
    });

    expect(sent).toEqual(['hubPreviewTask', 'hubInstallTask']);
    expect(errors()).toContain('not found on hub "Local"');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
