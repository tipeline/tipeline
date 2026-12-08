// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));

import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';
import { i18n } from '@/i18n';
import HubCatalogBrowser from '@/components/hub/HubCatalogBrowser.vue';

const HUB = { id: 'h1', name: 'Local', enabled: true };
const WORKFLOW = { type: 'task', identifier: 'calendar-events', name: 'Calendar events', version: '1.0.1' };
const NO_CAPABILITIES = { capabilities: [], unknownWorkflows: [] };
const CALENDAR = {
  group: 'googlecalendar',
  state: 'notInstalled',
  hubPlugin: { hubId: 'h1', hubName: 'Local', identifier: 'google-calendar', name: 'Google Calendar', key: 'local1/googlecalendar' },
};

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await nextTick();
};

/** Core answers by channel; `previews` are the HUB_PREVIEW_TASK answers in order. */
function core(previews: Array<{ missingPlugins: unknown[]; usesPlugins?: unknown[] }>) {
  const queue = [...previews];
  vi.mocked(invokeCore).mockImplementation(async (channel: string) => {
    switch (channel) {
      case SEND.HUB_LIST:
        return [HUB];
      case SEND.HUB_CATALOG:
        return [WORKFLOW];
      case SEND.TASK_LIST:
        return [];
      case SEND.HUB_PREVIEW_TASK:
        return { capabilities: NO_CAPABILITIES, ...queue.shift() };
      case SEND.HUB_INSTALL_PLUGIN:
        return { identifier: 'google-calendar' };
      case SEND.PLUGIN_SET_ENABLED:
        return { identifier: 'google-calendar', enabled: true };
      case SEND.HUB_INSTALL_TASK:
        return { identifier: 'calendar-events' };
      default:
        return undefined;
    }
  });
}

const calls = (channel: string) => vi.mocked(invokeCore).mock.calls.filter(([c]) => c === channel);
const buttonWithText = (text: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;

let wrapper: VueWrapper | null = null;

async function openAndInstall() {
  wrapper = mount(HubCatalogBrowser, {
    props: {
      itemType: 'task',
      installChannel: SEND.HUB_INSTALL_TASK,
      localListChannel: SEND.TASK_LIST,
      hubIdentifierField: 'hub_task_identifier',
      emptyTextKey: 'hub.tasksEmpty',
    },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
  await flush();
  buttonWithText('Install').click();
  await flush();
}

describe('hub workflow that needs plugins', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.mocked(invokeCore).mockReset();
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    document.body.innerHTML = '';
  });

  it('names the missing plugin instead of trying the install', async () => {
    core([{ missingPlugins: [CALENDAR] }]);
    await openAndInstall();

    const rows = document.body.querySelectorAll('[data-testid="needed-plugin"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Needs Google Calendar, which isn't installed.");
    expect(document.body.textContent).toContain('Turning a plugin on lets its code run on this computer.');
    expect(calls(SEND.HUB_INSTALL_TASK)).toHaveLength(0);
  });

  it('install and turn on: installs the plugin, turns it on, then installs the workflow', async () => {
    core([{ missingPlugins: [CALENDAR] }, { missingPlugins: [] }, { missingPlugins: [] }]);
    await openAndInstall();

    buttonWithText('Install and turn on Google Calendar from Local').click();
    await flush();

    expect(calls(SEND.HUB_INSTALL_PLUGIN)[0][1]).toEqual({ hubId: 'h1', itemIdentifier: 'google-calendar' });
    expect(calls(SEND.PLUGIN_SET_ENABLED)[0][1]).toEqual({ identifier: 'google-calendar', enabled: true });
    // Pinned to exactly the plugin it installed.
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toEqual({
      hubId: 'h1',
      itemIdentifier: 'calendar-events',
      pluginChoices: { googlecalendar: 'local1/googlecalendar' },
    });
    expect(document.body.querySelectorAll('[data-testid="needed-plugin"]')).toHaveLength(0);
  });

  it('a plugin that is installed but off only needs turning on', async () => {
    const off = { group: 'googlecalendar', state: 'disabled', pluginName: 'Google Calendar', pluginIdentifier: 'google-calendar' };
    core([{ missingPlugins: [off] }, { missingPlugins: [] }, { missingPlugins: [] }]);
    await openAndInstall();

    expect(document.body.textContent).toContain('Needs Google Calendar, which is turned off.');
    buttonWithText('Turn on Google Calendar').click();
    await flush();

    expect(calls(SEND.HUB_INSTALL_PLUGIN)).toHaveLength(0);
    expect(calls(SEND.PLUGIN_SET_ENABLED)[0][1]).toEqual({ identifier: 'google-calendar', enabled: true });
    expect(calls(SEND.HUB_INSTALL_TASK)).toHaveLength(1);
  });

  it('a plugin no hub offers gets no button, and nothing is installed', async () => {
    core([{ missingPlugins: [{ group: 'mystery', state: 'notInstalled' }] }]);
    await openAndInstall();

    const row = document.body.querySelector('[data-testid="needed-plugin"]')!;
    expect(row.textContent).toContain("Needs mystery, which isn't installed, and none of your hubs offers it.");
    expect(row.querySelector('button')).toBeNull();
    expect(calls(SEND.HUB_INSTALL_TASK)).toHaveLength(0);
  });

  it('shows the plugins it will use and where each came from, before installing', async () => {
    const telegram = { group: 'telegram', key: 'tipeline/telegram', pluginName: 'Telegram', pluginIdentifier: 't1', sourceHubName: 'Tipeline Hub', sameHub: false };
    core([{ missingPlugins: [], usesPlugins: [telegram] }]);
    await openAndInstall();

    const use = document.body.querySelector('[data-testid="plugin-use"]')!;
    expect(use.textContent).toContain('Telegram');
    expect(use.textContent).toContain('Tipeline Hub');
    expect(use.textContent).toContain("Not from this workflow's hub");
    expect(calls(SEND.HUB_INSTALL_TASK)).toHaveLength(0);

    buttonWithText('Install').click();
    await flush();
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toEqual({ hubId: 'h1', itemIdentifier: 'calendar-events' });
  });

  it('a workflow with no plugins installs without asking', async () => {
    core([{ missingPlugins: [], usesPlugins: [] }]);
    await openAndInstall();
    expect(document.body.querySelector('[data-testid="plugin-use"]')).toBeNull();
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toEqual({ hubId: 'h1', itemIdentifier: 'calendar-events' });
  });

  it('when several installed plugins could be meant, the one picked is sent with the install', async () => {
    const use = (key: string, source?: string) => ({
      group: 'googlecalendar',
      key,
      pluginName: 'Google Calendar',
      pluginIdentifier: key,
      ...(source ? { sourceHubName: source } : {}),
      sameHub: false,
    });
    const ambiguous = { group: 'googlecalendar', state: 'ambiguous', installed: [use('acme/googlecalendar', 'Acme'), use('local/googlecalendar')] };
    core([{ missingPlugins: [ambiguous] }, { missingPlugins: [ambiguous] }]);
    await openAndInstall();

    const options = [...document.body.querySelectorAll('[data-testid="plugin-offer"]')];
    expect(options.map((o) => o.textContent)).toEqual([expect.stringContaining('Acme'), expect.stringContaining('Added by hand')]);
    (options[1].querySelector('input') as HTMLInputElement).click();
    await flush();
    buttonWithText('Use Google Calendar from Added by hand').click();
    await flush();
    buttonWithText('Install').click();
    await flush();

    expect(calls(SEND.HUB_INSTALL_PLUGIN)).toHaveLength(0);
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toEqual({
      hubId: 'h1',
      itemIdentifier: 'calendar-events',
      pluginChoices: { googlecalendar: 'local/googlecalendar' },
    });
  });

  it('lists every hub that offers the plugin and installs from the one picked', async () => {
    const own = { hubId: 'h1', hubName: 'Local', identifier: 'google-calendar', name: 'Google Calendar', key: 'local1/googlecalendar', version: '1.0.0', sameHub: true, signed: false };
    const official = { hubId: 'tipeline-hub', hubName: 'Tipeline Hub', identifier: 'google-calendar', name: 'Google Calendar', key: 'tipeline/googlecalendar', version: '1.1.0', author: 'Tipeline', sameHub: false, signed: true };
    const offered = { ...CALENDAR, hubPlugin: own, hubPlugins: [own, official] };
    core([{ missingPlugins: [offered] }, { missingPlugins: [] }, { missingPlugins: [] }]);
    await openAndInstall();

    const offers = [...document.body.querySelectorAll('[data-testid="plugin-offer"]')];
    expect(offers).toHaveLength(2);
    for (const text of ['Local', '1.0.0', "This workflow's hub", 'Not signed']) expect(offers[0].textContent).toContain(text);
    for (const text of ['Tipeline Hub', '1.1.0', 'by Tipeline', 'Signed', "Not this workflow's hub"]) {
      expect(offers[1].textContent).toContain(text);
    }
    expect((offers[0].querySelector('input') as HTMLInputElement).checked).toBe(true);

    (offers[1].querySelector('input') as HTMLInputElement).click();
    await flush();
    buttonWithText('Install and turn on Google Calendar from Tipeline Hub').click();
    await flush();
    expect(calls(SEND.HUB_INSTALL_PLUGIN)[0][1]).toEqual({ hubId: 'tipeline-hub', itemIdentifier: 'google-calendar' });
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toMatchObject({ pluginChoices: { googlecalendar: 'tipeline/googlecalendar' } });
  });

  it("its own hub's plugin or the one already installed: preselects the hub's, and keeping yours pins it", async () => {
    const own = { hubId: 'h1', hubName: 'Local', identifier: 'telegram', name: 'Telegram', key: 'local1/telegram', sameHub: true, signed: true };
    const mine = { group: 'telegram', key: 'tipeline/telegram', pluginName: 'Telegram', pluginIdentifier: 't1', sourceHubName: 'Tipeline Hub', sameHub: false };
    const choice = { group: 'telegram', key: 'tipeline/telegram', state: 'choice', pluginName: 'Telegram', hubPlugin: own, hubPlugins: [own], installed: [mine] };
    core([{ missingPlugins: [choice] }, { missingPlugins: [choice] }]);
    await openAndInstall();

    expect(document.body.textContent).toContain("This workflow's hub has its own Telegram.");
    const options = [...document.body.querySelectorAll('[data-testid="plugin-offer"]')];
    expect(options).toHaveLength(2);
    expect((options[0].querySelector('input') as HTMLInputElement).checked).toBe(true);
    expect(options[1].textContent).toContain('Installed');
    expect(buttonWithText('Install and turn on Telegram from Local')).toBeTruthy();

    // Keep the one installed from Tipeline Hub instead.
    (options[1].querySelector('input') as HTMLInputElement).click();
    await flush();
    buttonWithText('Use Telegram from Tipeline Hub').click();
    await flush();
    buttonWithText('Install').click();
    await flush();
    expect(calls(SEND.HUB_INSTALL_PLUGIN)).toHaveLength(0);
    expect(calls(SEND.HUB_INSTALL_TASK)[0][1]).toEqual({
      hubId: 'h1',
      itemIdentifier: 'calendar-events',
      pluginChoices: { telegram: 'tipeline/telegram' },
    });
  });
});
