import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';

vi.mock('@database/services/PipelineActionService', () => ({
  PipelineActionService: { getByBlock: vi.fn(async () => []), updateStatus: vi.fn() },
}));
vi.mock('@database/services/PipelineVariableService', () => ({
  PipelineVariableService: { updateValue: vi.fn(), sealHolding: vi.fn() },
}));

import { Block } from '@pipeline/Block';
import { Task } from '@task/Task';
import { Action } from '@action/Action';
import { Variable } from '@variable/Variable';
import { coreEvents } from '@engine/CoreEvents';
import { PipelineActionService } from '@database/services/PipelineActionService';
import { PipelineVariableService } from '@database/services/PipelineVariableService';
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

// An SSH connection's passphrase (or password, or private key) is never stored or shown, however
// it was given: a short _env value, typed into the step, from a plain variable or an object.
describe("Block — an SSH connection's passphrase", () => {
  const saved = { ...process.env };
  beforeAll(() => {
    process.env.TEST_SSH_PASSPHRASE = 'pw1234';
    process.env.TEST_SSH_PORT = '1';
  });
  afterAll(() => {
    process.env = saved;
  });

  function sshTask(correlationId: string) {
    const task = makeTask(correlationId);
    task.getPipeline().setVariables([
      ...task.getPipeline().getVariables(),
      new Variable({ name: 'sshPass', type: 'string', value: 'var-pw' } as any),
      new Variable({ name: 'cfg', type: 'object', value: { host: '127.0.0.1', port: 1, username: 'u', passphrase: 'obj-pw' } } as any),
    ]);
    return task;
  }
  const connect = (identifier: string, config: unknown) =>
    new Action({ group: 'ssh', name: 'connect', identifier, params: { config }, onError: 'continue' } as any);

  it('hides a short _env passphrase by its name, and leaves a short port as it is', async () => {
    const { stored, events } = await run(
      sshTask('c-ssh-1'),
      connect('s1', { host: '127.0.0.1', port: '{{ _env.TEST_SSH_PORT }}', username: 'u', passphrase: '{{ _env.TEST_SSH_PASSPHRASE }}' })
    );
    const record = stored.find((s: any) => s?.params);
    expect(record.params.config.passphrase).toBe('[REDACTED]');
    expect(record.params.config.port).toBe('1');
    expect(JSON.stringify(stored)).not.toContain('pw1234');
    expect(JSON.stringify(events)).not.toContain('pw1234');
  });

  it('hides one typed into the step, or from a plain variable, and anywhere else the run shows it', async () => {
    const task = sshTask('c-ssh-2');
    const typed = await run(task, connect('s2', { host: '127.0.0.1', port: 1, username: 'u', passphrase: 'lit-pw' }));
    expect(typed.stored.find((s: any) => s?.params).params.config).toMatchObject({ passphrase: '[REDACTED]', username: 'u' });
    expect(JSON.stringify(typed.stored)).not.toContain('lit-pw');

    vi.mocked(PipelineActionService.updateStatus).mockReset();
    const fromVariable = await run(task, connect('s3', { host: '127.0.0.1', port: 1, username: 'u', password: '{{ sshPass }}' }));
    expect(fromVariable.stored.find((s: any) => s?.params).params.config.password).toBe('[REDACTED]');
    expect(JSON.stringify(fromVariable.events)).not.toContain('var-pw');

    // The same run echoing it later: hidden there too.
    vi.mocked(PipelineActionService.updateStatus).mockReset();
    const echoed = await run(task, message('pass was {{ sshPass }}', { identifier: 'm-2' }));
    expect(echoed.stored.find((s: any) => s?.params).result).toBe('pass was [REDACTED]');
  });

  it('hides one inside an object given as the whole config', async () => {
    const { stored, events } = await run(sshTask('c-ssh-3'), connect('s4', '{= cfg =}'));
    const record = stored.find((s: any) => s?.params);
    expect(record.params.config).toMatchObject({ passphrase: '[REDACTED]', username: 'u' });
    expect(JSON.stringify(stored)).not.toContain('obj-pw');
    expect(JSON.stringify(events)).not.toContain('obj-pw');
  });

  // The run's variables were saved when it started, before any step said what they hold.
  it('seals the saved rows of the plain variables that hold it', async () => {
    vi.mocked(PipelineVariableService.sealHolding).mockReset();
    await run(sshTask('c-ssh-4'), connect('s5', '{= cfg =}'));
    await run(sshTask('c-ssh-5'), connect('s6', { host: '127.0.0.1', port: 1, username: 'u', password: '{{ sshPass }}' }));
    const sealed = vi.mocked(PipelineVariableService.sealHolding).mock.calls.map((call) => call[1]);
    expect(sealed).toContain('cfg');
    expect(sealed).toContain('sshPass');
    expect(sealed).not.toContain('out');
  });
});
