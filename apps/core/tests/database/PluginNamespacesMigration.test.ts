import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The one-time migration that names plugins by key and pins stored workflows to them,
// run on a database shaped like one from before it.
const MIGRATIONS = path.resolve(__dirname, '../../src/database/migrations');
let knex: Knex;

const workflow = (...groups: string[]) =>
  JSON.stringify({
    name: 'W',
    pipeline: {
      variables: [],
      actions: [
        ...groups.map((group) => ({ group, name: 'send', params: {} })),
        { group: 'flow', name: 'loop', params: { actions: [{ group: 'gmail', name: 'list', params: {} }] } },
      ],
    },
  });
const groupsIn = (source: string) => {
  const actions = JSON.parse(source).pipeline.actions;
  return [...actions.map((a: any) => a.group), actions.at(-1).params.actions[0].group];
};

beforeEach(async () => {
  knex = knexFactory({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true, migrations: { directory: MIGRATIONS } });
  // Everything before plugin namespaces.
  await knex.migrate.up({ name: '00000000000000_initial_schema.js' });
  await knex.migrate.up({ name: '20261207000000_hub_trust_settings.js' });

  await knex('hub').insert([
    { id: 'tipeline-hub', name: 'Tipeline Hub', type: 'remote', target: 'https://hub.tipeline.com', enabled: true },
    { id: 'h1', name: 'Local Hub #1', type: 'local_folder', target: '/hubs/1', enabled: true },
    { id: 'h2', name: 'Local Hub #1', type: 'local_folder', target: '/hubs/2', enabled: true },
  ]);
  const plugin = async (identifier: string, group: string, hubId: string | null) => {
    const [id] = await knex('plugin').insert({ identifier, group, name: group, path: `/p/${identifier}`, enabled: true });
    if (hubId) await knex('plugin_hub_link').insert({ plugin_id: id, hub_id: hubId, hub_plugin_identifier: group, hub_version: '1.0.0' });
  };
  await plugin('p-gmail', 'gmail', 'tipeline-hub');
  await plugin('p-docs', 'googledocs', 'h1');
  await plugin('p-discord', 'discord', null);

  const [taskId] = await knex('task').insert({ identifier: 't1', name: 'W', source: workflow('gmail', 'googledocs', 'discord', 'system', 'unknownplugin') });
  await knex('task_revision').insert({ task_id: taskId, source: workflow('gmail'), origin: 'created', created_at: new Date().toISOString() });
  await knex('pipeline').insert([
    { identifier: 'run-paused', task_id: taskId, status: 'paused', source: workflow('gmail') },
    { identifier: 'run-done', task_id: taskId, status: 'completed', source: workflow('gmail') },
  ]);
  await knex('trash_item').insert({
    kind: 'task',
    identifier: 't2',
    name: 'Trashed',
    data: JSON.stringify({ row: { identifier: 't2', source: workflow('discord') } }),
    deleted_at: new Date().toISOString(),
  });

  await knex.migrate.latest();
});
afterEach(async () => {
  await knex.destroy();
});

describe('plugin namespaces migration', () => {
  it('gives every hub a unique namespace, Tipeline Hub "tipeline"', async () => {
    const hubs = await knex('hub').select('id', 'namespace').orderBy('id');
    expect(Object.fromEntries(hubs.map((h) => [h.id, h.namespace]))).toEqual({
      h1: 'localhub1',
      h2: 'localhub12',
      'tipeline-hub': 'tipeline',
    });
  });

  it("names each plugin by its key: its hub's namespace, or local", async () => {
    const plugins = await knex('plugin').select('identifier', 'group').orderBy('identifier');
    expect(plugins).toEqual([
      { identifier: 'p-discord', group: 'local/discord' },
      { identifier: 'p-docs', group: 'localhub1/googledocs' },
      { identifier: 'p-gmail', group: 'tipeline/gmail' },
    ]);
  });

  it('pins workflows, saved versions, open runs and the Trash; leaves core groups, unknown ones and finished runs', async () => {
    const task = await knex('task').where({ identifier: 't1' }).first();
    expect(groupsIn(task.source)).toEqual([
      'tipeline/gmail',
      'localhub1/googledocs',
      'local/discord',
      'system',
      'unknownplugin',
      'flow',
      'tipeline/gmail',
    ]);
    expect(groupsIn((await knex('task_revision').first()).source)[0]).toBe('tipeline/gmail');
    const runs = Object.fromEntries((await knex('pipeline').select('identifier', 'source')).map((r) => [r.identifier, r.source]));
    expect(groupsIn(runs['run-paused'])[0]).toBe('tipeline/gmail');
    expect(groupsIn(runs['run-done'])[0]).toBe('gmail');
    const trashed = JSON.parse((await knex('trash_item').first()).data);
    expect(groupsIn(trashed.row.source)[0]).toBe('local/discord');
  });
});
