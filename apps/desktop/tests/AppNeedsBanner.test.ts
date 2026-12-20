// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { ref } from 'vue';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));

import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';
import { i18n } from '@/i18n';
import AppNeedsBanner from '@/components/app/AppNeedsBanner.vue';
import { useAppNeeds } from '@/composables/useAppNeeds';

const PERMS = { network: ['sheets.googleapis.com'], files: false, programs: false };
const needsPlan = (plugins: any[], workflows: any[] = []) => ({ hubId: 'h1', hubName: 'Local Hub', problems: [], usesPlugins: [], workflows, plugins });
const SHEETS_OFF = {
  group: 'localhub/googlesheets',
  key: 'localhub/googlesheets',
  state: 'disabled',
  pluginName: 'Google Sheets',
  pluginIdentifier: 'p-gs',
  permissions: PERMS,
  usedBy: ['Check all sites'],
};
const DRUSH_MISSING = {
  group: 'localhub/drush',
  state: 'notInstalled',
  usedBy: ['Check all sites'],
  hubPlugins: [{ hubId: 'h1', hubName: 'Local Hub', identifier: 'drush', name: 'Drush', key: 'localhub/drush', sameHub: true, permissions: null }],
};
DRUSH_MISSING['hubPlugin' as keyof typeof DRUSH_MISSING] = DRUSH_MISSING.hubPlugins[0] as any;

let wrapper: VueWrapper | null = null;
const body = () => document.body;
let plans: any[];

async function mountBanner() {
  const needs = useAppNeeds(ref('app-1'));
  await needs.refresh();
  wrapper = mount(AppNeedsBanner, {
    props: { appIdentifier: 'app-1', needs },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
  await flushPromises();
  return { wrapper, needs };
}

beforeEach(() => {
  vi.mocked(invokeCore).mockReset();
  vi.mocked(invokeCore).mockImplementation(async (channel: string, payload: any) => {
    if (channel === SEND.APP_DEPENDENCIES) return plans.shift() ?? needsPlan([]);
    if (channel === SEND.HUB_INSTALL_PLUGIN) return { identifier: 'p-drush', group: 'localhub/drush' };
    return { ok: true, payload };
  });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('AppNeedsBanner', () => {
  it('names a plugin that is off and turns it on after showing its permissions', async () => {
    plans = [needsPlan([SHEETS_OFF]), needsPlan([])];
    const { wrapper } = await mountBanner();

    expect(body().textContent).toContain('It needs Google Sheets, which is turned off.');
    (body().querySelector('[data-testid="app-needs-fix"]') as HTMLButtonElement).click();
    await flushPromises();
    // The dialog shows what it can do before anything happens.
    expect(body().textContent).toContain('Turn on Google Sheets?');
    expect(body().textContent).toContain('sheets.googleapis.com');
    expect(invokeCore).not.toHaveBeenCalledWith(SEND.PLUGIN_SET_ENABLED, expect.anything());

    (body().querySelector('[data-testid="app-needs-confirm"]') as HTMLButtonElement).click();
    await flushPromises();

    expect(invokeCore).toHaveBeenCalledWith(SEND.PLUGIN_SET_ENABLED, { identifier: 'p-gs', enabled: true });
    expect(wrapper.emitted('fixed')).toHaveLength(1);
    expect(body().querySelector('[data-testid="app-needs"]')).toBeNull();
  });

  it('installs a missing plugin from the hub that has it, and turns it on', async () => {
    plans = [needsPlan([DRUSH_MISSING]), needsPlan([])];
    await mountBanner();

    expect(body().textContent).toContain("It needs Drush, which isn't installed.");
    (body().querySelector('[data-testid="app-needs-fix"]') as HTMLButtonElement).click();
    await flushPromises();
    // Turning it on is the person's tick, not a default.
    const tick = body().querySelector('[data-testid="app-plan-turn-on"] input') as HTMLInputElement;
    expect(tick.checked).toBe(false);
    tick.click();
    await flushPromises();
    (body().querySelector('[data-testid="app-needs-confirm"]') as HTMLButtonElement).click();
    await flushPromises();

    expect(invokeCore).toHaveBeenCalledWith(SEND.HUB_INSTALL_PLUGIN, { hubId: 'h1', identifier: 'drush' });
    expect(invokeCore).toHaveBeenCalledWith(SEND.PLUGIN_SET_ENABLED, { identifier: 'p-drush', enabled: true });
  });

  it('offers to install workflows that were removed, with the plugins they need', async () => {
    plans = [needsPlan([DRUSH_MISSING], [{ alias: 'checkAll', hubIdentifier: 'check', name: 'Check all sites', state: 'install' }]), needsPlan([])];
    await mountBanner();

    expect(body().textContent).toContain('Its workflows were removed: Check all sites. Local Hub has them.');
    const button = [...body().querySelectorAll('[data-testid="app-needs-workflows"] button')][0] as HTMLButtonElement;
    button.click();
    await flushPromises();
    (body().querySelector('[data-testid="app-needs-confirm"]') as HTMLButtonElement).click();
    await flushPromises();

    expect(invokeCore).toHaveBeenCalledWith(SEND.APP_REPAIR, {
      appIdentifier: 'app-1',
      // Installed, but left off: nobody ticked it.
      plugins: { install: [{ hubId: 'h1', identifier: 'drush' }], enable: [] },
    });
  });

  it("a run's own error isn't taken for a missing plugin", async () => {
    plans = [needsPlan([SHEETS_OFF]), needsPlan([SHEETS_OFF]), needsPlan([SHEETS_OFF])];
    const { needs } = await mountBanner();

    expect(await needs.explains('Site unreachable: ECONNREFUSED')).toBe(false);
    expect(await needs.explains('"Check all sites" can\'t run: it needs plugins that are turned off: Google Sheets')).toBe(true);
  });
});
