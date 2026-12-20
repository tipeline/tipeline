import path from 'node:path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PipelineVariableService } from '@database/services/PipelineVariableService';

// Real (in-memory) SQLite: a run keeps each variable's final value (no block) and a copy
// per block that changed it — which can be an earlier, partial value.
let knex: Knex;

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
});

beforeEach(async () => {
  for (const t of ['pipeline_variable', 'pipeline_block', 'pipeline', 'task']) await knex(t).del();
  const [taskId] = await knex('task').insert({ identifier: 't', name: 'T', source: '{}' });
  await knex('pipeline').insert([
    { id: 1, task_id: taskId, identifier: 'p1', status: 'completed', source: '{}' },
    { id: 2, task_id: taskId, identifier: 'p2', status: 'completed', source: '{}' },
  ]);
  await knex('pipeline_block').insert([
    { id: 10, pipeline_id: 2 },
    { id: 11, pipeline_id: 2 },
  ]);
  // Block copies first, with lower ids than the final value — the order rows come back
  // in must not decide which value a reader gets.
  await knex('pipeline_variable').insert([
    { id: 1, pipeline_id: 2, block_id: 10, name: 'sites', type: 'array', scope: 'task', value: JSON.stringify([{ name: 'A' }]) },
    { id: 2, pipeline_id: 2, block_id: 11, name: 'sites', type: 'array', scope: 'task', value: JSON.stringify([{ name: 'A' }, { name: 'B' }]) },
    { id: 3, pipeline_id: 2, name: 'sites', type: 'array', scope: 'task', value: JSON.stringify([{ name: 'A', ok: true }, { name: 'B', ok: false }]) },
    { id: 4, pipeline_id: 2, name: 'total', type: 'number', scope: 'task', value: '2' },
    { id: 5, pipeline_id: 1, name: 'sites', type: 'array', scope: 'task', value: JSON.stringify([]) },
  ]);
});

describe('PipelineVariableService.getByPipelineIds', () => {
  it("returns each variable's final value once per run, newest run first", async () => {
    const rows = await PipelineVariableService.getByPipelineIds([1, 2]);
    expect(rows.map((r) => [r.pipeline_id, r.name])).toEqual([
      [2, 'sites'],
      [2, 'total'],
      [1, 'sites'],
    ]);
    expect(JSON.parse(rows[0].value as string)).toEqual([{ name: 'A', ok: true }, { name: 'B', ok: false }]);
  });

  it('reads one variable by name', async () => {
    const rows = await PipelineVariableService.getByPipelineIds([2], 'sites');
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(3);
  });
});
