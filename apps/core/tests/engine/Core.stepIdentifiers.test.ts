import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import Core from '@engine/Core';
import { TaskService } from '@database/services/TaskService';

// A run keys its steps by identifier, so every step needs its own. A save from the
// Desktop's code view can come with steps that have none (typed or pasted in).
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
afterAll(() => knex.destroy());
beforeEach(() => knex('task').del());

const step = (text: string, identifier?: string) => ({
  group: 'string',
  name: 'trim',
  params: { string: text },
  ...(identifier !== undefined ? { identifier } : {}),
});

async function saved(actions: any[]) {
  const task = await TaskService.install({ name: 'Steps', source: JSON.stringify({ name: 'Steps', description: 'd', pipeline: { actions: [] } }) } as any);
  await Core.taskUpdateSource(task.identifier, JSON.stringify({ name: 'Steps', description: 'd', pipeline: { actions } }));
  return JSON.parse((await TaskService.getByIdentifier(task.identifier)).source).pipeline.actions;
}

describe('step identifiers on save', () => {
  it('gives steps without one, or with an empty one, their own', async () => {
    const actions = await saved([step('a'), step('b', ''), step('c')]);
    const ids = actions.map((a: any) => a.identifier);
    expect(ids.every((id: string) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(3);
  });

  it('keeps the ones steps have, and replaces a repeated one', async () => {
    const actions = await saved([step('a', 'keep-1'), step('b', 'keep-1'), step('c', 'keep-2')]);
    expect(actions[0].identifier).toBe('keep-1');
    expect(actions[1].identifier).not.toBe('keep-1');
    expect(actions[2].identifier).toBe('keep-2');
  });

  it('nested steps too', async () => {
    const loop = { group: 'flow', name: 'ifConditional', identifier: 'if-1', params: { firstOperand: '1', operator: 'eq', secondOperand: '1', actions: [step('x'), step('y')] } };
    const [saved1] = await saved([loop]);
    const nested = saved1.params.actions.map((a: any) => a.identifier);
    expect(nested.every(Boolean)).toBe(true);
    expect(new Set(nested).size).toBe(2);
  });
});
