import { describe, expect, it } from 'vitest';

import { pinActions } from '@/plugin/PluginKeys';

const step = (group: string) => ({ group, name: 'status', identifier: 's-' + group, params: {} });

// Which installed plugin a plain group in a workflow is pinned to when it's installed or saved.
describe('pinActions — plugins that are turned on come first', () => {
  it("pins a file's step to the plugin that's on, not Tipeline Hub's when that one is off", async () => {
    const actions = [step('drush')];
    await pinActions(actions, { keys: ['tipeline/drush', 'localhub/drush'], enabledKeys: ['localhub/drush'] });
    expect(actions[0].group).toBe('localhub/drush');
  });

  it("still prefers Tipeline Hub's when it's on, or when none is on", async () => {
    const both = [step('drush')];
    await pinActions(both, { keys: ['tipeline/drush', 'localhub/drush'], enabledKeys: ['tipeline/drush', 'localhub/drush'] });
    expect(both[0].group).toBe('tipeline/drush');
    const none = [step('drush')];
    await pinActions(none, { keys: ['tipeline/drush', 'localhub/drush'], enabledKeys: [] });
    expect(none[0].group).toBe('tipeline/drush');
  });

  it("keeps the workflow's own hub's plugin (or local/ for a file) even while it's off", async () => {
    const fromHub = [step('drush')];
    await pinActions(fromHub, { hubNamespace: 'localhub', keys: ['tipeline/drush', 'localhub/drush'], enabledKeys: ['tipeline/drush'] });
    expect(fromHub[0].group).toBe('localhub/drush');
    const file = [step('drush')];
    await pinActions(file, { keys: ['local/drush', 'tipeline/drush'], enabledKeys: ['tipeline/drush'] });
    expect(file[0].group).toBe('local/drush');
  });

  it('picks the only plugin that is on among several from other hubs', async () => {
    const actions = [step('slack')];
    await pinActions(actions, { keys: ['acme/slack', 'localhub/slack'], enabledKeys: ['acme/slack'] });
    expect(actions[0].group).toBe('acme/slack');
  });
});
