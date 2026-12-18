import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';

const resolve = vi.fn();
vi.mock('@/secrets/SecretResolver', () => ({
  SecretSession: class {
    resolve = resolve;
  },
}));

import { Task } from '@task/Task';
import { PipelineRunnerService } from '@database/services/PipelineRunnerService';
import { PipelineVariableService } from '@database/services/PipelineVariableService';
import { REDACTED_JSON } from '@utils/secretBox';
import { TaskValidator } from '@validation/TaskValidation';

// Real (in-memory) SQLite: a vault value must never reach the run's stored variables.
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
  resolve.mockReset();
  await knex('pipeline_variable').del();
  await knex('pipeline_block').del();
  await knex('pipeline').del();
  await knex('task').del();
});

const ref = { vault: 'vault-prod', path: 'billing/db', key: 'password' };

describe('variables read from a vault', () => {
  it('keep their vault reference through workflow validation', () => {
    const task: any = TaskValidator.validateFormat({
      name: 'Billing',
      description: 'd',
      pipeline: {
        variables: [{ type: 'string', name: 'dbPassword', valueFromSecret: ref }],
        actions: [{ group: 'string', name: 'trim', params: { value: '{{ dbPassword }}' } }],
      },
    });
    expect(task.pipeline.variables[0].valueFromSecret).toEqual(ref);
  });

  it('take the vault value and are always secret', async () => {
    resolve.mockResolvedValue('pw-123');
    const [variable] = await new Task().createVariables([
      { type: 'string', name: 'dbPassword', valueFromSecret: ref },
    ]);

    expect(resolve).toHaveBeenCalledWith(ref);
    expect(variable.getValue()).toBe('pw-123');
    expect(variable.isSecret()).toBe(true);
    expect(variable.isFromVault()).toBe(true);
  });

  it('fail the run with the variable named when the vault refuses', async () => {
    resolve.mockRejectedValue(
      new Error('vault-prod refused to read billing/db: permission denied')
    );
    await expect(
      new Task().createVariables([{ type: 'string', name: 'dbPassword', valueFromSecret: ref }])
    ).rejects.toThrow(
      'Variable "dbPassword": vault-prod refused to read billing/db: permission denied'
    );
  });

  it('are stored redacted, stay redacted when a step sets them, and are read again on resume', async () => {
    resolve.mockResolvedValue('pw-123');
    const [taskRow] = await knex('task')
      .insert({ identifier: 'billing', name: 'Billing', source: '{}' })
      .returning('id');
    const taskId = typeof taskRow === 'object' ? taskRow.id : taskRow;
    const variables = await new Task().createVariables([
      { type: 'string', name: 'dbPassword', valueFromSecret: ref },
      { type: 'string', name: 'plain', value: 'hello' },
    ]);
    const pipeline = await PipelineRunnerService.startPipeline('billing', variables);

    const stored = async () =>
      Object.fromEntries(
        (
          await knex('pipeline_variable').where({ pipeline_id: pipeline.id }).whereNull('block_id')
        ).map((r: any) => [r.name, r.value])
      );
    expect((await stored()).dbPassword).toBe(REDACTED_JSON);
    expect(JSON.stringify(await knex('pipeline_variable'))).not.toContain('pw-123');

    const [blockRow] = await knex('pipeline_block')
      .insert({ pipeline_id: pipeline.id })
      .returning('id');
    const blockId = typeof blockRow === 'object' ? blockRow.id : blockRow;
    await PipelineVariableService.updateValue(pipeline.id, 'dbPassword', 'pw-changed-by-step', {
      blockId,
      scope: 'task',
    });
    expect((await stored()).dbPassword).toBe(REDACTED_JSON);
    expect(JSON.stringify(await knex('pipeline_variable'))).not.toContain('pw-changed');

    // Resume: the workflow's variables are created again (reading the vault), then the stored
    // values are put back. The redacted vault value must not replace the fresh one.
    resolve.mockResolvedValue('pw-rotated');
    const resumed = new Task();
    await resumed.loadVariables([
      { type: 'string', name: 'dbPassword', valueFromSecret: ref },
      { type: 'string', name: 'plain', value: '' },
    ]);
    await resumed.updateVariablesFromRecords(
      await PipelineVariableService.getByPipelineId(pipeline.id)
    );
    expect(resumed.getPipeline().getVariableByName('dbPassword')?.getValue()).toBe('pw-rotated');
    expect(resumed.getPipeline().getVariableByName('plain')?.getValue()).toBe('hello');
    expect(taskId).toBeTruthy();
  });
});
