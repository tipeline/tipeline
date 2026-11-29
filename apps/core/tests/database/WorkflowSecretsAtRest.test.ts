import fs from 'node:fs';
import path from 'node:path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => {
  const nodeFs = require('fs') as typeof import('fs');
  const nodeOs = require('os') as typeof import('os');
  const nodePath = require('path') as typeof import('path');
  return nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'workflow-secrets-home-'));
});
vi.mock('node:os', async (original) => {
  const actual = await original<any>();
  const mocked = { ...actual, homedir: () => home };
  return { ...mocked, default: mocked };
});

import { TaskService } from '@database/services/TaskService';
import { sealExistingSecrets } from '@database/services/SecretSweep';
import Core from '@engine/Core';
import { isSealed } from '@utils/secretBox';

// A secret variable keeps its value in the workflow: sealed in the database file, plain
// for the rest of Core, and left out of what leaves the machine.
let knex: Knex;

const source = (value: unknown = 'sk-123') =>
  JSON.stringify({
    name: 'Keys',
    description: 'd',
    pipeline: {
      variables: [
        { name: 'apiKey', type: 'string', secret: true, value },
        { name: 'region', type: 'string', value: 'eu-west' },
      ],
      actions: [],
    },
  });
const storedValue = (text: string) => JSON.parse(text).pipeline.variables[0].value;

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
  for (const t of ['task_revision', 'trash_item', 'task', 'settings']) await knex(t).del();
});

describe('secret values written into a workflow', () => {
  it('are sealed in the table, its versions included, and plain when read', async () => {
    const task = await TaskService.install({ name: 'Keys', source: source() } as any);
    const row = await knex('task').where({ identifier: task.identifier }).first();
    expect(isSealed(storedValue(row.source))).toBe(true);
    expect(row.source).not.toContain('sk-123');
    expect(row.source).toContain('eu-west');
    expect(storedValue((await TaskService.getByIdentifier(task.identifier)).source)).toBe('sk-123');

    await TaskService.updateSource(task.identifier, source('sk-456'));
    expect(storedValue((await TaskService.getByIdentifier(task.identifier)).source)).toBe('sk-456');
    const revisions = await knex('task_revision').select('source');
    expect(revisions.length).toBeGreaterThan(0);
    for (const r of revisions) expect(r.source).not.toMatch(/sk-123|sk-456/);
  });

  it('a value of any type is sealed and comes back as it was', async () => {
    const value = { user: 'ana', password: 'correct-horse' };
    const task = await TaskService.install({
      name: 'Obj',
      source: JSON.stringify({ name: 'Obj', pipeline: { variables: [{ name: 'login', type: 'object', secret: true, value }], actions: [] } }),
    } as any);
    expect((await knex('task').where({ identifier: task.identifier }).first()).source).not.toContain('correct-horse');
    expect(JSON.parse((await TaskService.getByIdentifier(task.identifier)).source).pipeline.variables[0].value).toEqual(value);
  });

  it('an export leaves the value out', async () => {
    const task = await TaskService.install({ name: 'Keys', source: source() } as any);
    const exported = await Core.taskExportContent(task.identifier);
    expect(exported.content).not.toContain('sk-123');
    expect(exported.content).toContain('eu-west');
    expect(exported.secretsRedacted).toBe(1);
  });

  it('rows written before are sealed once: workflows, versions and the Trash', async () => {
    const [id] = await knex('task').insert({ identifier: 't-old', name: 'Old', source: source('sk-old') });
    await knex('task_revision').insert({ task_id: id, source: source('sk-older'), origin: 'edit', created_at: '2026-11-01 10:00:00' });
    await knex('trash_item').insert({
      kind: 'task',
      identifier: 't-gone',
      name: 'Gone',
      data: JSON.stringify({ row: { source: source('sk-trash') }, revisions: [{ source: source('sk-trash-v1') }] }),
      deleted_at: new Date().toISOString(),
    });

    await sealExistingSecrets();

    const all = JSON.stringify([
      await knex('task').select('source'),
      await knex('task_revision').select('source'),
      await knex('trash_item').select('data'),
    ]);
    expect(all).not.toMatch(/sk-old|sk-older|sk-trash/);
    expect(storedValue((await TaskService.getByIdentifier('t-old')).source)).toBe('sk-old');
  });
});
