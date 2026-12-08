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
import { useHubStore } from '@/store/hubStore';

// A hub whose list can't be read says so, and never shows the items of the hub picked before.
const OFFICIAL = { id: 'tipeline-hub', name: 'Tipeline Hub', enabled: true };
const TEAM = { id: 'team', name: 'Team One', enabled: true };
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await nextTick();
};
let wrapper: VueWrapper | null = null;

beforeEach(() => {
  setActivePinia(createPinia());
  vi.mocked(invokeCore).mockReset();
  vi.mocked(invokeCore).mockImplementation(async (channel: string, payload: any) => {
    if (channel === SEND.HUB_LIST) return [OFFICIAL, TEAM];
    if (channel === SEND.TASK_LIST) return [];
    if (channel === SEND.HUB_CATALOG) {
      if (payload.hubId === 'team') throw new Error('Hub catalog not found at "/hubs/hub.json"');
      return [{ type: 'task', identifier: 'drupal-health-summary', name: 'Drupal: Daily health summary', version: '1.0.0' }];
    }
    return undefined;
  });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('a hub whose list fails', () => {
  it("shows the error instead of the previous hub's items", async () => {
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
    expect(document.body.textContent).toContain('Drupal: Daily health summary');

    useHubStore().selectedHubId = 'team';
    await flush();
    expect(document.body.textContent).not.toContain('Drupal: Daily health summary');
    expect(document.body.querySelector('[data-testid="hub-catalog-error"]')?.textContent).toContain(
      `Couldn't read the list of hub "Team One": Hub catalog not found at "/hubs/hub.json"`
    );
  });
});
