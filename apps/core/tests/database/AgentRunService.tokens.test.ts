import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { AgentRunService } from '@database/services/AgentRunService';

// Real in-memory SQLite with the real migrations, like an upgraded install.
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

beforeEach(async () => {
  await knex('agent_run').del();
});

const row = async (id: string) => knex('agent_run').where({ correlation_id: id }).first();

describe('AgentRunService token use', () => {
  it('records the tokens an answered request used', async () => {
    await AgentRunService.create('r1', 'What does this do?');
    await AgentRunService.complete('r1', 'It backs up.', { inputTokens: 5200, outputTokens: 140 });
    expect(await row('r1')).toMatchObject({ status: 'done', input_tokens: 5200, output_tokens: 140 });
  });

  it('adds up a request recorded in steps: proposal, then its run summary', async () => {
    await AgentRunService.create('r2', 'deploy');
    await AgentRunService.markProposed('r2', null, 'Deploy app', 'Deploy app', { inputTokens: 3000, outputTokens: 60 });
    await AgentRunService.complete('r2', 'Deployed.', { inputTokens: 800, outputTokens: 40 });
    expect(await row('r2')).toMatchObject({ input_tokens: 3800, output_tokens: 100 });
  });

  it('counts tokens on a failed request too', async () => {
    await AgentRunService.create('r3', 'q');
    await AgentRunService.fail('r3', 'boom', { inputTokens: 10, outputTokens: 0 });
    expect(await row('r3')).toMatchObject({ status: 'error', input_tokens: 10, output_tokens: 0 });
  });

  it('leaves the counts empty when the provider reported none, and ignores bad numbers', async () => {
    await AgentRunService.create('r4', 'q');
    await AgentRunService.complete('r4', 'a');
    expect(await row('r4')).toMatchObject({ input_tokens: null, output_tokens: null });

    await AgentRunService.create('r5', 'q');
    await AgentRunService.complete('r5', 'a', { inputTokens: -3, outputTokens: Number.NaN });
    expect(await row('r5')).toMatchObject({ input_tokens: null, output_tokens: null });
  });

  it('lists the counts with the history', async () => {
    await AgentRunService.create('r6', 'q');
    await AgentRunService.complete('r6', 'a', { inputTokens: 1, outputTokens: 2 });
    const [listed] = await AgentRunService.list();
    expect(listed).toMatchObject({ input_tokens: 1, output_tokens: 2 });
  });
});
