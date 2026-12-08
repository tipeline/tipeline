// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));

import { i18n } from '@/i18n';
import { usePluginStore } from '@/store/pluginStore';
import { useActionT } from '@/composables/useActionT';

// How the builder names a plugin step: plugins are named by key (`tipeline/gmail`), and two
// hubs can each have a Gmail, so the source is added when the name alone is ambiguous.
function groupNames(groups: string[]): string[] {
  let names: string[] = [];
  mount(
    defineComponent({
      setup() {
        const { groupName } = useActionT();
        names = groups.map(groupName);
        return () => h('div');
      },
    }),
    { global: { plugins: [i18n] } }
  );
  return names;
}

describe('plugin step labels', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("shows the plugin's name, and its source when another installed plugin has the same group", () => {
    usePluginStore().plugins = [
      { group: 'tipeline/gmail', name: 'Gmail', hub_name: 'Tipeline Hub' },
      { group: 'acme/gmail', name: 'Gmail', hub_name: 'Acme' },
      { group: 'local/gmail', name: 'Gmail' },
      { group: 'tipeline/telegram', name: 'Telegram', hub_name: 'Tipeline Hub' },
    ];
    expect(groupNames(['tipeline/gmail', 'acme/gmail', 'local/gmail', 'tipeline/telegram', 'file'])).toEqual([
      'Gmail (Tipeline Hub)',
      'Gmail (Acme)',
      'Gmail (Added by hand)',
      'Telegram',
      'File',
    ]);
  });

  it('names a step whose plugin is gone by its group and namespace', () => {
    usePluginStore().plugins = [];
    expect(groupNames(['acme/gmail', 'gmail'])).toEqual(['gmail (acme)', 'gmail']);
  });
});
