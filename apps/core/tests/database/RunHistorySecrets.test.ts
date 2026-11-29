import fs from 'node:fs';
import path from 'node:path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const home = vi.hoisted(() => {
  const nodeFs = require('fs') as typeof import('fs');
  const nodeOs = require('os') as typeof import('os');
  const nodePath = require('path') as typeof import('path');
  return nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'history-secrets-home-'));
});
vi.mock('node:os', async (original) => {
  const actual = await original<any>();
  const mocked = { ...actual, homedir: () => home };
  return { ...mocked, default: mocked };
});

import { maskSecretsInRunHistory } from '@database/services/RunHistorySecrets';
import { isSealed, seal, unseal } from '@utils/secretBox';

// Real (in-memory) SQLite holding run history from before step records were masked.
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
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(async () => {
  for (const t of ['pipeline_action', 'pipeline_variable', 'pipeline_block', 'pipeline', 'task', 'global_variable', 'cache_entries', 'settings']) await knex(t).del();
  await knex('global_variable').insert({ identifier: 'g1', name: 'apiKey', type: 'string', value: seal(JSON.stringify('sk-global-123')), secret: true });
  await knex('global_variable').insert({ identifier: 'g2', name: 'region', type: 'string', value: JSON.stringify('eu-west'), secret: false });
  const [taskId] = await knex('task').insert({ identifier: 't', name: 'T', source: '{}' });
  await knex('pipeline').insert({ id: 1, task_id: taskId, identifier: 'p', status: 'failed', source: '{}', metadata: JSON.stringify({ reason: 'action_error', message: 'login failed for hunter2-pass' }) });
  await knex('pipeline_block').insert({ id: 1, pipeline_id: 1 });
  await knex('pipeline_variable').insert([
    { pipeline_id: 1, name: 'pw', type: 'string', scope: 'task', value: seal(JSON.stringify('hunter2-pass')) },
    { pipeline_id: 1, name: 'auth', type: 'string', scope: 'task', value: JSON.stringify('Bearer sk-global-123') },
    { pipeline_id: 1, name: 'city', type: 'string', scope: 'task', value: JSON.stringify('Lima') },
  ]);
  await knex('pipeline_action').insert([
    { pipeline_id: 1, block_id: 1, position: 0, identifier: 'a1', status: 'completed', params: JSON.stringify({ text: 'key sk-global-123 in eu-west' }), result: JSON.stringify('key sk-global-123 in eu-west') },
    { pipeline_id: 1, block_id: 1, position: 1, identifier: 'a2', status: 'failed', params: JSON.stringify({ password: 'hunter2-pass' }), error: 'bad password hunter2-pass' },
    { pipeline_id: 1, block_id: 1, position: 2, identifier: 'a3', status: 'completed', params: JSON.stringify({ city: 'Lima' }), result: JSON.stringify(3) },
  ]);
  const entry = (key: string, value: unknown) => ({ key, kind: 'action', label: 'string.trim', value: JSON.stringify(value), size_bytes: 10, ttl_seconds: 3600, created_at: new Date().toISOString() });
  await knex('cache_entries').insert([entry('k1', 'token sk-global-123'), entry('k2', 'Lima')]);
});

describe('masking secrets in run history', () => {
  it('replaces every known secret in step records and run messages, and leaves the rest', async () => {
    const { changed } = await maskSecretsInRunHistory();
    expect(changed).toBeGreaterThan(0);

    const steps = await knex('pipeline_action').orderBy('position').select('params', 'result', 'error');
    expect(steps).toEqual([
      { params: JSON.stringify({ text: 'key [REDACTED] in eu-west' }), result: JSON.stringify('key [REDACTED] in eu-west'), error: null },
      { params: JSON.stringify({ password: '[REDACTED]' }), result: null, error: 'bad password [REDACTED]' },
      { params: JSON.stringify({ city: 'Lima' }), result: 3, error: null }, // untouched (SQLite reads "3" back as a number)
    ]);
    expect(JSON.parse((await knex('pipeline').first()).metadata).message).toBe('login failed for [REDACTED]');
  });

  it('seals a variable a step filled with a secret, and drops cached results holding one', async () => {
    await maskSecretsInRunHistory();
    const rows = await knex('pipeline_variable').orderBy('id').select('name', 'value');
    const auth = rows.find((r) => r.name === 'auth')!;
    expect(isSealed(auth.value)).toBe(true);
    expect(JSON.parse(unseal(auth.value))).toBe('Bearer sk-global-123');
    expect(rows.find((r) => r.name === 'city')!.value).toBe(JSON.stringify('Lima'));
    expect(await knex('cache_entries').pluck('key')).toEqual(['k2']);
  });

  it('runs once', async () => {
    await maskSecretsInRunHistory();
    await knex('pipeline_action').where({ identifier: 'a3' }).update({ params: JSON.stringify({ x: 'sk-global-123' }) });
    expect(await maskSecretsInRunHistory()).toEqual({ secrets: 0, changed: 0 });
  });
});
