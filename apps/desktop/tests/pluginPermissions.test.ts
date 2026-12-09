// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { i18n } from '@/i18n';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import PluginOfferPicker from '@/components/hub/PluginOfferPicker.vue';

// What a plugin declares, in plain words (apps/docs/internals/plugin-permissions.md).
const lines = (props: Record<string, unknown>) =>
  mount(PluginPermissionsList, { props, global: { plugins: [i18n] } })
    .findAll('[data-testid="plugin-permission"]')
    .map((row) => row.text());

describe('plugin permissions, as people read them', () => {
  it('lists each thing a plugin declares', () => {
    expect(lines({ permissions: { network: ['api.github.com', 'uploads.github.com'], files: 'workflow', programs: true } })).toEqual([
      'Connects to api.github.com, uploads.github.com',
      'Reads and writes files your workflows point it to',
      'Runs programs on this computer (full access: the programs it starts can do anything you can)',
    ]);
    expect(lines({ permissions: { network: 'any', files: 'write', programs: false } })).toEqual([
      'Connects to any address',
      'Reads and writes files anywhere on this computer',
    ]);
  });

  it('says when a plugin needs nothing, and warns when it declares nothing', () => {
    expect(lines({ permissions: { network: [], files: false, programs: false } })).toEqual(['Needs no network, files or programs']);
    expect(lines({ permissions: null })[0]).toContain('Not declared: full access');
  });

  it("lists only what an update adds, and nothing when permissions aren't known", () => {
    expect(lines({ added: [{ kind: 'network', hosts: ['files.example.com'] }, { kind: 'programs' }] })).toEqual([
      'Connects to files.example.com',
      'Runs programs on this computer (full access: the programs it starts can do anything you can)',
    ]);
    expect(lines({})).toEqual([]);
  });
});

describe("a workflow's plugin options", () => {
  const offer = (hubName: string, extra: Record<string, unknown>) => ({
    hubId: hubName, hubName, identifier: 'telegram', name: 'Telegram', key: `${hubName}/telegram`, sameHub: false, ...extra,
  });
  const rows = (offers: unknown[]) =>
    mount(PluginOfferPicker, { props: { offers, group: 'telegram', readonly: true, modelValue: '' }, global: { plugins: [i18n] } })
      .findAll('[data-testid="plugin-offer"]');

  it("show each hub's permissions, and say so when a hub doesn't list them", () => {
    const [listed, unlisted, installed] = rows([
      offer('catalog', { permissions: { network: ['api.telegram.org'], files: 'workflow', programs: false } }),
      offer('tipeline', {}),
      offer('local', { installed: true }),
    ]);
    expect(listed.findAll('[data-testid="plugin-permission"]').map((r) => r.text())).toEqual([
      'Connects to api.telegram.org',
      'Reads and writes files your workflows point it to',
    ]);
    expect(listed.find('[data-testid="plugin-offer-permissions-unlisted"]').exists()).toBe(false);
    expect(unlisted.find('[data-testid="plugin-offer-permissions-unlisted"]').text()).toContain("doesn't list what this version can do");
    expect(installed.find('[data-testid="plugin-offer-permissions-unlisted"]').exists()).toBe(false);
  });
});
