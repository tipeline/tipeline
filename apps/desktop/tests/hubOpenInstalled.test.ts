// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { invokeCore } from '@/utils/invoke';
import { toast } from '@/components/ui/sonner';
import { SEND } from '@/ipc-channels';
import { i18n } from '@/i18n';
import HubCatalogBrowser from '@/components/hub/HubCatalogBrowser.vue';

// An installed hub item's card says so and opens the copy installed here, whose identifier
// can differ from the hub's. An install ends with a toast that opens it too.
const HUB = { id: 'team', name: 'Team Hub', enabled: true };
const Stub = { template: '<div />' };
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await nextTick();
};
// A navigation finishes after a macrotask.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let wrapper: VueWrapper | null = null;
let router: Router;
let localRows: any[] = [];

beforeEach(async () => {
  setActivePinia(createPinia());
  localRows = [];
  vi.mocked(toast.success).mockReset();
  vi.mocked(invokeCore).mockReset();
  vi.mocked(invokeCore).mockImplementation(async (channel: string) => {
    if (channel === SEND.HUB_LIST) return [HUB];
    if (channel === SEND.TASK_LIST || channel === SEND.PLUGIN_LIST)
      return localRows;
    if (channel === SEND.HUB_CATALOG) {
      return [
        {
          type: 'task',
          identifier: 'daily-summary',
          name: 'Daily summary',
          version: '1.0.0',
        },
        { type: 'plugin', identifier: 'crm', name: 'CRM', version: '2.0.0' },
      ].filter((item) => item.type === currentType);
    }
    if (channel === SEND.HUB_INSTALL_PLUGIN) {
      localRows = [
        {
          identifier: 'crm-local',
          source_type: 'hub',
          hub_id: 'team',
          hub_plugin_identifier: 'crm',
        },
      ];
      return { identifier: 'crm-local' };
    }
    return undefined;
  });
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/hub', component: Stub },
      { path: '/tasks/:tid/overview', name: 'TaskOverview', component: Stub },
      { path: '/apps/:aid', name: 'AppDetail', component: Stub },
      { path: '/plugins/:pid', name: 'PluginDetail', component: Stub },
    ],
  });
  await router.push('/hub');
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

let currentType: 'task' | 'plugin' = 'task';
function mountBrowser(type: 'task' | 'plugin') {
  currentType = type;
  wrapper = mount(HubCatalogBrowser, {
    props:
      type === 'task'
        ? {
            itemType: 'task',
            installChannel: SEND.HUB_INSTALL_TASK,
            localListChannel: SEND.TASK_LIST,
            hubIdentifierField: 'hub_task_identifier',
            emptyTextKey: 'hub.tasksEmpty',
          }
        : {
            itemType: 'plugin',
            installChannel: SEND.HUB_INSTALL_PLUGIN,
            localListChannel: SEND.PLUGIN_LIST,
            hubIdentifierField: 'hub_plugin_identifier',
            emptyTextKey: 'hub.pluginsEmpty',
          },
    global: { plugins: [i18n, router] },
    attachTo: document.body,
  });
}
const button = (id: string) =>
  document.body.querySelector(
    `[data-testid="${id}"]`
  ) as HTMLButtonElement | null;

describe('opening an installed hub item', () => {
  it("opens the installed workflow's Overview from its card", async () => {
    localRows = [
      {
        identifier: 'daily-summary-2',
        source_type: 'hub',
        hub_id: 'team',
        hub_task_identifier: 'daily-summary',
      },
    ];
    mountBrowser('task');
    await flush();

    const open = button('hub-card-open-installed');
    expect(open?.textContent).toContain('Open');
    expect(open?.getAttribute('aria-label')).toBe(
      'Installed. Open Daily summary'
    );
    expect(button('hub-card-action')?.textContent).not.toContain('Install');

    open!.click();
    await settle();
    expect(router.currentRoute.value.fullPath).toBe(
      '/tasks/daily-summary-2/overview'
    );
  });

  it("doesn't count a copy from another hub or from a file", async () => {
    localRows = [
      {
        identifier: 'a',
        source_type: 'hub',
        hub_id: 'other',
        hub_task_identifier: 'daily-summary',
      },
      { identifier: 'daily-summary', source_type: 'file' },
    ];
    mountBrowser('task');
    await flush();

    expect(button('hub-card-open-installed')).toBeNull();
    expect(button('hub-card-action')?.textContent).toContain('Install');
  });

  it('ends an install with a toast whose Open goes to the plugin', async () => {
    mountBrowser('plugin');
    await flush();

    (
      button('hub-card-action')!.querySelector('button') as HTMLButtonElement
    ).click();
    await flush();

    expect(toast.success).toHaveBeenCalledTimes(1);
    const [title, options] = vi.mocked(toast.success).mock.calls[0] as [
      string,
      any,
    ];
    expect(title).toBe('Installed CRM');
    expect(options.action.label).toBe('Open');
    options.action.onClick();
    await settle();
    expect(router.currentRoute.value.fullPath).toBe('/plugins/crm-local');
  });
});
