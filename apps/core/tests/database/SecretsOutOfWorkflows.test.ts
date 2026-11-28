import fs from 'node:fs';
import path from 'node:path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => {
  const nodeFs = require('fs') as typeof import('fs');
  const nodeOs = require('os') as typeof import('os');
  const nodePath = require('path') as typeof import('path');
  return nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'secrets-out-home-'));
});
vi.mock('node:os', async (original) => {
  const actual = await original<any>();
  const mocked = { ...actual, homedir: () => home };
  return { ...mocked, default: mocked };
});

import { moveExistingSecretsOutOfWorkflows } from '@database/services/SecretsOutOfWorkflows';
import { TaskService } from '@database/services/TaskService';
import { isSealed, seal, unseal } from '@utils/secretBox';

// Real (in-memory) SQLite holding what older versions wrote: secret values inside workflows.
let knex: Knex;

const wf = (variables: any[]) => JSON.stringify({ name: 'Sales report', pipeline: { variables, actions: [] } });
const vars = async (table: string, where: Record<string, unknown>) =>
  JSON.parse((await knex(table).where(where).first()).source).pipeline.variables;
const global = async (name: string) => {
  const row = await knex('global_variable').where({ name }).first();
  return row && { ...row, plain: JSON.parse(unseal(row.value)) };
};

beforeAll(async () => {
  knex = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory: path.resolve(__dirname, '../../src/database/migrations') },
  });
  await knex.migrate.latest();
  Model.knex(knex);
});
afterAll(async () => {
  await knex.destroy();
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const table of ['task_revision', 'pipeline', 'trash_item', 'task', 'global_variable', 'settings']) await knex(table).del();
  const current = wf([
    { name: 'apiKey', type: 'string', secret: true, value: 'sk-now', description: 'The API key' },
    { name: 'region', type: 'string', value: 'eu' },
    { name: 'pw', type: 'string', secret: true, value: 'same' },
    { name: 'empty', type: 'string', secret: true, value: '' },
  ]);
  const [taskId] = await knex('task').insert({ identifier: 't-1', name: 'Sales report', source: current });
  await knex('task_revision').insert([
    { task_id: taskId, source: wf([{ name: 'apiKey', type: 'string', secret: true, value: 'sk-old' }]), origin: 'edit', created_at: '2026-11-01 10:00:00' },
    { task_id: taskId, source: wf([{ name: 'gone', type: 'string', secret: true, value: 'old-secret' }]), origin: 'edit', created_at: '2026-11-02 10:00:00' },
  ]);
  // Someone already keeps "same" as a global secret named pw: it's reused.
  await knex('global_variable').insert({ identifier: 'g-pw', name: 'pw', type: 'string', value: JSON.stringify('x'), secret: false });
  await knex('pipeline').insert({ task_id: taskId, identifier: 'p-1', status: 'completed', source: current });
  await knex('trash_item').insert({
    kind: 'task',
    identifier: 't-2',
    name: 'Old one',
    data: JSON.stringify({ row: { identifier: 't-2', name: 'Old one', source: wf([{ name: 'apiKey', type: 'string', secret: true, value: 'sk-trash' }]) }, revisions: [] }),
    deleted_at: new Date().toISOString(),
  });
});

describe('moving secrets out of workflows', () => {
  it('moves a workflow\'s values into global secrets and points it at them', async () => {
    const moved = await moveExistingSecretsOutOfWorkflows();

    expect(await vars('task', { identifier: 't-1' })).toEqual([
      { name: 'apiKey', type: 'string', secret: true, description: 'The API key', valueFromGlobal: 'apiKey' },
      { name: 'region', type: 'string', value: 'eu' },
      // A global named pw holds something else, so a new name.
      { name: 'pw', type: 'string', secret: true, valueFromGlobal: 'pw_sales_report' },
      { name: 'empty', type: 'string', secret: true, value: '' },
    ]);
    const apiKey = await global('apiKey');
    expect(isSealed(apiKey.value)).toBe(true);
    expect(apiKey).toMatchObject({ secret: 1, plain: 'sk-now', description: 'The API key' });
    expect((await global('pw_sales_report')).plain).toBe('same');
    expect((await global('pw')).value).toBe(JSON.stringify('x'));
    expect(moved.map((m) => [m.workflow, m.variable, m.global])).toEqual([
      ['Sales report', 'apiKey', 'apiKey'],
      ['Sales report', 'pw', 'pw_sales_report'],
      ['Old one', 'apiKey', 'apiKey_old_one'],
    ]);
  });

  it('older versions point at the same global, or lose a value nothing uses any more', async () => {
    await moveExistingSecretsOutOfWorkflows();
    const revisions = await knex('task_revision').orderBy('id').select('source');
    expect(revisions.map((r) => JSON.parse(r.source).pipeline.variables)).toEqual([
      [{ name: 'apiKey', type: 'string', secret: true, valueFromGlobal: 'apiKey' }],
      [{ name: 'gone', type: 'string', secret: true }],
    ]);
    expect(JSON.stringify(await knex('task_revision').select('source'))).not.toMatch(/sk-old|old-secret/);
  });

  it('a workflow in the Trash keeps working once restored, and runs keep no copy', async () => {
    await moveExistingSecretsOutOfWorkflows();
    const trashed = JSON.parse((await knex('trash_item').first()).data);
    expect(JSON.parse(trashed.row.source).pipeline.variables[0].valueFromGlobal).toBe('apiKey_old_one');
    expect((await global('apiKey_old_one')).plain).toBe('sk-trash');
    expect((await knex('pipeline').first()).source).not.toMatch(/sk-now|"same"/);
  });

  it('reuses a global secret already holding the same value', async () => {
    await knex('global_variable').insert({ identifier: 'g-k', name: 'apiKey', type: 'string', value: seal(JSON.stringify('sk-now')), secret: true });
    const moved = await moveExistingSecretsOutOfWorkflows();
    expect(moved[0]).toMatchObject({ variable: 'apiKey', global: 'apiKey', reused: true });
    expect(await knex('global_variable').where({ name: 'apiKey' })).toHaveLength(1);
  });

  it('runs once', async () => {
    await moveExistingSecretsOutOfWorkflows();
    await knex('task').where({ identifier: 't-1' }).update({ source: wf([{ name: 'x', type: 'string', secret: true, value: 'later' }]) });
    expect(await moveExistingSecretsOutOfWorkflows()).toEqual([]);
  });

  it('a source holding a secret value is never stored, whoever saves it', async () => {
    const source = wf([{ name: 'apiKey', type: 'string', secret: true, value: 'sk' }]);
    await expect(TaskService.install({ name: 'N', source } as any)).rejects.toThrow(/written into the workflow/);
    await expect(TaskService.updateSource('t-1', source)).rejects.toThrow(/written into the workflow/);
  });
});

