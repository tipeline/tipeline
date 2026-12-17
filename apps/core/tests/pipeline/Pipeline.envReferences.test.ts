import { afterEach, describe, expect, it } from 'vitest';

import { Task } from '@task/Task';
import { Action } from '@action/Action';

// A run resumed after an approval is a new Pipeline: the steps before the approval don't run
// again, so the `_env` values only they read must still be known as secrets.
describe('Pipeline — environment values of steps that have not run', () => {
  afterEach(() => {
    delete process.env.TEST_RESUME_HOST;
    delete process.env.TEST_RESUME_DIR;
  });

  it('knows every _env value the workflow reads, nested steps included, before any step runs', () => {
    process.env.TEST_RESUME_HOST = '203.0.113.10';
    process.env.TEST_RESUME_DIR = '/srv/www/site';
    const task = new Task();
    const pipeline = task.getPipeline();
    pipeline.setActions([
      new Action({
        group: 'script', name: 'runScript', identifier: 'a-1',
        params: { code: 'return env;', context: { env: { host: '{{ _env.TEST_RESUME_HOST }}' } } },
      } as any),
      new Action({
        group: 'flow', name: 'ifConditional', identifier: 'a-2',
        params: {
          firstOperand: true, compareAs: 'boolean', operator: 'isTrue',
          actions: [{ group: 'system', name: 'message', identifier: 'a-3', params: { text: 'cd {{ _env.TEST_RESUME_DIR }}' } }],
        },
      } as any),
    ]);

    expect(pipeline.secretTexts()).toEqual([]);
    pipeline.noteWorkflowEnvReferences();
    expect(pipeline.secretTexts()).toEqual(expect.arrayContaining(['203.0.113.10', '/srv/www/site']));
    expect(pipeline.containsSecret('connected to 203.0.113.10')).toBe(true);
  });
});
