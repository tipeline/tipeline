import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';

vi.mock('@database/services/PipelineActionService', () => ({
  PipelineActionService: { getByBlock: vi.fn(async () => []), updateStatus: vi.fn() },
}));
vi.mock('@database/services/PipelineVariableService', () => ({
  PipelineVariableService: { updateValue: vi.fn() },
}));

import { Block } from '@pipeline/Block';
import { Task } from '@task/Task';
import { Action } from '@action/Action';
import { Variable } from '@variable/Variable';
import { coreEvents } from '@engine/CoreEvents';
import { PipelineActionService } from '@database/services/PipelineActionService';
import { GlobalVariableService } from '@database/services/GlobalVariableService';

// What a step leaves behind, in its record (run history) and in the live event: never a
// secret's value, whether it comes from a secret variable or straight from a global secret.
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
  await GlobalVariableService.create({ name: 'apiKey', type: 'string', value: 'sk-global-123', secret: true });
  await GlobalVariableService.create({ name: 'region', type: 'string', value: 'eu-west', secret: false });
});
afterAll(() => knex.destroy());

beforeEach(async () => {
  await knex('cache_entries').del();
  vi.mocked(PipelineActionService.updateStatus).mockReset();
});

function makeTask(correlationId: string) {
  const task = new Task();
  task.setIdentifier('wf-1');
  task.setCorrelationId(correlationId);
  task.setShouldSave(true);
  task.getPipeline().setVariables([
    new Variable({ name: 'pw', type: 'string', value: 'hunter2-pass', secret: true } as any),
    new Variable({ name: 'out', type: 'string', value: '' } as any),
  ]);
  return task;
}

const message = (text: string, extra: Record<string, unknown> = {}) =>
  new Action({ group: 'system', name: 'message', identifier: 'm-1', params: { text }, destination: 'out', ...extra } as any);

async function run(task: Task, action: Action) {
  const events: any[] = [];
  const listener = (data: any) => events.push(data);
  coreEvents.on(`action:${task.getCorrelationId()}`, listener);
  await new Block([action], task, 0).run().finally(() => coreEvents.off(`action:${task.getCorrelationId()}`, listener));
  const stored = vi.mocked(PipelineActionService.updateStatus).mock.calls.map((call) => call[4]);
  return { events, stored };
}

const SECRETS = /sk-global-123|hunter2-pass/;

describe('Block — secrets in what a step leaves behind', () => {
  it('stores and shows a step with the secrets replaced, and other values as they are', async () => {
    const { events, stored } = await run(makeTask('c-1'), message('key={{ _global.apiKey }} pw={{ pw }} in {{ _global.region }}'));

    const completed = stored.find((s: any) => s?.params);
    expect(completed.params).toEqual({ text: 'key=[REDACTED] pw=[REDACTED] in eu-west' });
    expect(completed.result).toBe('key=[REDACTED] pw=[REDACTED] in eu-west');
    expect(JSON.stringify(stored)).not.toMatch(SECRETS);
    expect(JSON.stringify(events)).not.toMatch(SECRETS);
    expect(events[0].params.text).toContain('in eu-west');
  });

  it('masks a variable that a step filled from a global secret, in the live event', async () => {
    const { events } = await run(makeTask('c-2'), message('Bearer {{ _global.apiKey }}'));
    expect(events[0].changedVariables).toEqual([{ name: 'out', value: 'Bearer [REDACTED]' }]);
  });

  it('keeps an error message without the secret', async () => {
    const failing = new Action({
      group: 'script',
      name: 'runScript',
      identifier: 's-1',
      params: { code: "throw new Error('bad key {{ _global.apiKey }}')" },
    } as any);
    await expect(run(makeTask('c-3'), failing)).rejects.toThrow();
    const stored = vi.mocked(PipelineActionService.updateStatus).mock.calls.map((call) => call[4]);
    const failed = stored.find((s: any) => s?.error);
    expect(failed.error).toContain('[REDACTED]');
    expect(JSON.stringify(stored)).not.toMatch(SECRETS);
  });

  it('does not cache a result that holds a secret, and still caches one that does not', async () => {
    const trim = (text: string) =>
      new Action({ group: 'string', name: 'trim', identifier: 't-1', params: { string: text }, destination: 'out', cache: { ttl: '1h' } } as any);
    const skipped = await run(makeTask('c-4'), trim(' token {{ _global.apiKey }} '));
    expect(await knex('cache_entries').count({ n: '*' }).first()).toEqual({ n: 0 });
    // Said, not silent: the step's event tells the run page and the CLI why.
    expect(skipped.events[0].cacheSkipped).toBe('secret');

    const kept = await run(makeTask('c-5'), trim(' region {{ _global.region }} '));
    expect(await knex('cache_entries').count({ n: '*' }).first()).toEqual({ n: 1 });
    expect(kept.events[0].cacheSkipped).toBeUndefined();
  });
});

describe('Block — environment values in what a step leaves behind', () => {
  const saved = { ...process.env };
  beforeAll(() => {
    process.env.TEST_BOT_TOKEN = 'MTU3.env-token-xyz';
    process.env.TEST_SHORT = 'dev';
  });
  afterAll(() => {
    process.env = saved;
  });

  it('replaces every _env value a step reads, in its record and live event, but not short ones', async () => {
    const { events, stored } = await run(
      makeTask('c-env-1'),
      message('token={{ _env.TEST_BOT_TOKEN }} raw={{ _env.TEST_SHORT }} in {{ _global.region }}')
    );
    const completed = stored.find((s: any) => s?.params);
    expect(completed.params).toEqual({ text: 'token=[REDACTED] raw=dev in eu-west' });
    expect(completed.result).toBe('token=[REDACTED] raw=dev in eu-west');
    expect(JSON.stringify(stored)).not.toContain('env-token-xyz');
    expect(JSON.stringify(events)).not.toContain('env-token-xyz');
    expect(events[0].changedVariables).toEqual([{ name: 'out', value: 'token=[REDACTED] raw=dev in eu-west' }]);
  });

  it('hides a raw {= _env.KEY =} param too', async () => {
    const { stored } = await run(makeTask('c-env-2'), message('{= _env.TEST_BOT_TOKEN =}'));
    const completed = stored.find((s: any) => s?.params);
    expect(completed.params).toEqual({ text: '[REDACTED]' });
    expect(JSON.stringify(stored)).not.toContain('env-token-xyz');
  });
});
