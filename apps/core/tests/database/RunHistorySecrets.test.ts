import fs from 'node:fs';
import path from 'node:path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { maskEnvValuesInRunHistory, maskSecretsInRunHistory } from '@database/services/RunHistorySecrets';
import { isSealed, seal, unseal } from '@utils/secretBox';
import { PipelineVariableService } from '@database/services/PipelineVariableService';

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

describe('masking environment values in run history', () => {
  const nested = [{ group: 'http', name: 'get', identifier: 'e3', params: { url: 'https://x.test/hook/{{ _env.HOOK_ID }}' } }];
  const source = {
    name: 'W',
    pipeline: {
      variables: [],
      actions: [
        { group: 'discord', name: 'sendMessage', identifier: 'e1', params: { botToken: '{{ _env.OLD_BOT_TOKEN }}', text: 'hi {{ name }}' } },
        { group: 'flow', name: 'ifConditional', identifier: 'e2', params: { actions: nested } },
      ],
    },
  };

  beforeEach(async () => {
    // The token was changed in .env since: only the stored input still has the old value.
    process.env.OLD_BOT_TOKEN = 'new-token-0000';
    delete process.env.HOOK_ID;
    const task = await knex('task').first();
    await knex('pipeline').insert({ id: 2, task_id: task.id, identifier: 'p2', status: 'completed', source: JSON.stringify(source) });
    await knex('pipeline_block').insert({ id: 2, pipeline_id: 2 });
    await knex('pipeline_action').insert([
      {
        pipeline_id: 2, block_id: 2, position: 0, identifier: 'e1', status: 'completed',
        params: JSON.stringify({ botToken: 'old-token-1234', text: 'hi Ana' }),
        result: JSON.stringify({ auth: 'Bot old-token-1234' }),
      },
      { pipeline_id: 2, block_id: 2, position: 1, identifier: 'e2', status: 'completed', params: JSON.stringify({ actions: nested }) },
      {
        pipeline_id: 2, block_id: 2, position: 2, identifier: 'e3', status: 'failed',
        params: JSON.stringify({ url: 'https://x.test/hook/hook-secret-99' }),
        error: 'GET https://x.test/hook/hook-secret-99 failed',
      },
    ]);
  });

  it('finds the values steps were given, even changed ones, and replaces them everywhere', async () => {
    const { secrets, changed } = await maskEnvValuesInRunHistory();
    // old-token-1234 and hook-secret-99 from the inputs, new-token-0000 from the environment,
    // and hunter2-pass stored under a `password` key in run 1.
    expect(secrets).toBe(4);
    expect(changed).toBeGreaterThan(0);
    const rows = await knex('pipeline_action').where({ pipeline_id: 2 }).orderBy('position').select('params', 'result', 'error');
    expect(JSON.parse(rows[0].params)).toEqual({ botToken: '[REDACTED]', text: 'hi Ana' });
    expect(JSON.parse(rows[0].result)).toEqual({ auth: 'Bot [REDACTED]' });
    expect(JSON.parse(rows[1].params).actions[0].params.url).toBe('https://x.test/hook/{{ _env.HOOK_ID }}');
    expect(JSON.parse(rows[2].params)).toEqual({ url: 'https://x.test/hook/[REDACTED]' });
    expect(rows[2].error).toBe('GET https://x.test/hook/[REDACTED] failed');
    // Other runs' rows without those values are left alone.
    expect((await knex('pipeline_action').where({ identifier: 'a3' }).first()).params).toBe(JSON.stringify({ city: 'Lima' }));
  });

  it('runs once', async () => {
    await maskEnvValuesInRunHistory();
    expect(await maskEnvValuesInRunHistory()).toEqual({ secrets: 0, changed: 0 });
  });
});

// The pass ran once already on databases from before (run_history_env_masked_v1), and only took
// values of 8+ characters: a short DRUSH_SSH_PASSPHRASE stayed in plain text.
describe('maskEnvValuesInRunHistory, secret-named values', () => {
  const source = {
    pipeline: {
      variables: [],
      actions: [
        {
          group: 'ssh', name: 'connect', identifier: 's1',
          params: { config: { host: 'h', port: '{{ _env.SSH_PORT }}', username: '{{ _env.SSH_USER }}', passphrase: '{{ _env.DRUSH_SSH_PASSPHRASE }}' } },
        },
        { group: 'ssh', name: 'connect', identifier: 's2', params: { config: { host: 'h', username: 'u', passphrase: '{{ site.pass }}' } } },
        { group: 'system', name: 'message', identifier: 's3', params: { text: '{{ note }}' } },
      ],
    },
  };

  beforeEach(async () => {
    process.env.DRUSH_SSH_PASSPHRASE = 'pw1234';
    process.env.SSH_PORT = '22';
    process.env.SSH_USER = 'root';
    await knex('settings').insert({ key: 'run_history_env_masked_v1', value: '1' });
    const task = await knex('task').first();
    await knex('pipeline').insert({ id: 3, task_id: task.id, identifier: 'p3', status: 'completed', source: JSON.stringify(source) });
    await knex('pipeline_block').insert({ id: 3, pipeline_id: 3 });
    await knex('pipeline_action').insert([
      { pipeline_id: 3, block_id: 3, position: 0, identifier: 's1', status: 'completed', params: JSON.stringify({ config: { host: 'h', port: '22', username: 'root', passphrase: 'pw1234' } }) },
      { pipeline_id: 3, block_id: 3, position: 1, identifier: 's2', status: 'completed', params: JSON.stringify({ config: { host: 'h', username: 'u', passphrase: 'site-pw' } }) },
      { pipeline_id: 3, block_id: 3, position: 2, identifier: 's3', status: 'completed', params: JSON.stringify({ text: 'used pw1234 and site-pw on port 22 as root' }), result: JSON.stringify('used pw1234 and site-pw on port 22 as root') },
    ]);
  });
  afterEach(() => {
    delete process.env.DRUSH_SSH_PASSPHRASE;
    delete process.env.SSH_PORT;
    delete process.env.SSH_USER;
  });

  it('masks short secret-named values and stored passphrases, not short ports or users', async () => {
    const { changed } = await maskEnvValuesInRunHistory();
    expect(changed).toBeGreaterThan(0);
    const rows = await knex('pipeline_action').where({ pipeline_id: 3 }).orderBy('position').select('params', 'result');
    expect(JSON.parse(rows[0].params).config).toEqual({ host: 'h', port: '22', username: 'root', passphrase: '[REDACTED]' });
    expect(JSON.parse(rows[1].params).config.passphrase).toBe('[REDACTED]');
    expect(JSON.parse(rows[2].result)).toBe('used [REDACTED] and [REDACTED] on port 22 as root');
  });

  it('runs once for the new names too', async () => {
    await maskEnvValuesInRunHistory();
    expect(await maskEnvValuesInRunHistory()).toEqual({ secrets: 0, changed: 0 });
  });
});

// A plain variable a step used as an SSH password/passphrase: sealed during the run itself.
describe('sealing a variable that holds a credential', () => {
  it('seals its current row and hides the history rows that show it', async () => {
    const cfg = { host: 'h', passphrase: 'obj-pw' };
    await knex('pipeline_variable').insert([
      { pipeline_id: 1, name: 'cfg', type: 'object', scope: 'task', value: JSON.stringify(cfg) },
      { pipeline_id: 1, block_id: 1, name: 'cfg', type: 'object', scope: 'task', value: JSON.stringify(cfg) },
    ]);
    await PipelineVariableService.sealHolding(1, 'cfg', cfg, ['obj-pw']);

    const rows = await knex('pipeline_variable').where({ name: 'cfg' }).orderBy('id');
    expect(isSealed(rows[0].value)).toBe(true);
    expect(JSON.parse(unseal(rows[0].value) as string)).toEqual(cfg);
    expect(rows[1].value).toBe('"[REDACTED]"');
    expect(JSON.stringify(await knex('pipeline_variable').select('value'))).not.toContain('obj-pw');
    // Untouched: other variables.
    expect((await knex('pipeline_variable').where({ name: 'city' }).first()).value).toBe(JSON.stringify('Lima'));
  });
});

// Once a run completes its sealed values are erased: they read as hidden, not as empty.
describe('erasing a completed run\'s secrets', () => {
  it('replaces sealed values with "[REDACTED]" and leaves the others', async () => {
    await PipelineVariableService.eraseSecrets(1);
    const rows = Object.fromEntries((await knex('pipeline_variable').where({ pipeline_id: 1 }).select('name', 'value')).map((r) => [r.name, r.value]));
    expect(rows.pw).toBe('"[REDACTED]"');
    expect(rows.city).toBe(JSON.stringify('Lima'));
  });
});
