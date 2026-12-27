import { describe, expect, it } from 'vitest';
import { workflowContextSection } from '@tipeline/agent/workflow-context';
import { buildWorkflowContext, contextBreaks, contextRun, contextStep, findStep, workflowOutline } from '@/utils/assistantContext';

const source = {
  name: 'Backup DB',
  description: 'Dumps the database',
  pipeline: {
    variables: [
      { name: 'dbPassword', type: 'string', value: 's3cret', secret: true },
      { name: 'bucket', type: 'string', value: 'backups', visibility: 'private' },
    ],
    actions: [
      { identifier: 'a1', group: 'system', name: 'runApplication', params: { command: 'pg_dump' } },
      {
        identifier: 'a2',
        group: 'flow',
        name: 'if',
        params: {
          actions: [
            { identifier: 'a3', group: 'ssh', name: 'exec', params: { host: 'web-01', password: 'hunter2' } },
            { identifier: 'a4', group: 'http', name: 'request', description: 'Tell Slack', params: { url: 'https://x' } },
          ],
        },
      },
      { identifier: 'a5', group: 'email', name: 'send', params: {} },
    ],
  },
};

describe('findStep / contextStep', () => {
  it('numbers rows as the builder does, nested steps included', () => {
    expect(findStep(source.pipeline.actions, 'a1')?.row).toBe(1);
    expect(findStep(source.pipeline.actions, 'a3')?.row).toBe(3);
    expect(findStep(source.pipeline.actions, 'a4')?.row).toBe(4);
    expect(findStep(source.pipeline.actions, 'a5')?.row).toBe(5);
    expect(findStep(source.pipeline.actions, 'gone')).toBeNull();
  });

  it('names the picked step by action, row and description', () => {
    expect(contextStep(source, 'a4')).toEqual({ identifier: 'a4', action: 'http.request', row: 4, description: 'Tell Slack' });
    expect(contextStep(source, null)).toBeNull();
  });
});

describe('contextRun', () => {
  const pipeline = {
    identifier: 'p1',
    status: 'failed',
    started_at: '2026-12-26T10:00:00Z',
    finished_at: '2026-12-26T10:00:05Z',
    source: JSON.stringify(source),
    actions: [
      { identifier: 'a1', status: 'completed', started_at: '2026-12-26T10:00:00Z', finished_at: '2026-12-26T10:00:02Z' },
      { identifier: 'a3', status: 'failed', error: 'Permission denied' },
    ],
    variables: [
      { name: 'bucket', value: 'backups', hidden: false },
      { name: 'dbPassword', value: null, hidden: true },
    ],
  };

  it('finds the failed step, names steps from the run source and keeps hidden values hidden', () => {
    const run = contextRun(pipeline)!;
    expect(run.status).toBe('failed');
    expect(run.durationMs).toBe(5000);
    expect(run.failedStep).toMatchObject({ identifier: 'a3', action: 'ssh.exec', error: 'Permission denied' });
    expect(run.steps![0]).toMatchObject({ identifier: 'a1', action: 'system.runApplication', durationMs: 2000 });
    expect(run.variables).toEqual([
      { name: 'bucket', value: 'backups' },
      { name: 'dbPassword', value: null, hidden: true },
    ]);
  });

  it('is null without a run', () => {
    expect(contextRun(null)).toBeNull();
  });
});

describe('buildWorkflowContext', () => {
  it('sends the builder source as YAML with secrets masked and unsaved edits marked', () => {
    const edited = JSON.parse(JSON.stringify(source));
    edited.pipeline.actions[0].params.command = 'pg_dump --clean';
    const context = buildWorkflowContext({
      kind: 'workflow',
      identifier: 'backup-db',
      name: 'Backup DB',
      source: edited,
      unsaved: true,
      selectedStep: 'a3',
      pipeline: null,
    });
    expect(context.workflow.unsaved).toBe(true);
    expect(context.workflow.yaml).toContain('pg_dump --clean');
    expect(context.workflow.yaml).not.toContain('s3cret');
    expect(context.workflow.yaml).not.toContain('hunter2');
    expect(context.workflow.yaml).toContain('[hidden]');
    // Private variables are sent: the user owns the workflow.
    expect(context.workflow.yaml).toContain('bucket');
    expect(context.selectedStep).toMatchObject({ identifier: 'a3', row: 3 });
    expect(context.run).toBeNull();
    expect(context.trimmed).toBeUndefined();
  });

  it('takes a JSON string source too (a run page reads the saved workflow) and caps size', () => {
    const big = JSON.parse(JSON.stringify(source));
    big.pipeline.actions[0].params.command = 'x'.repeat(40_000);
    const context = buildWorkflowContext({ kind: 'run', identifier: 'backup-db', name: 'Backup DB', source: JSON.stringify(big) });
    expect(context.kind).toBe('run');
    expect(context.trimmed).toBe(true);
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(20_000);
  });
});

describe('contextBreaks', () => {
  const a = { kind: 'workflow' as const, identifier: 'a', name: 'Backup DB' };
  const b = { kind: 'workflow' as const, identifier: 'b', name: 'Order report' };
  const aRun = { kind: 'run' as const, identifier: 'a', name: 'Backup DB' };

  it('adds nothing while the chat stays on one workflow', () => {
    const turns = [{ id: '1', context: a }, { id: '2' }, { id: '3', context: a }];
    expect(contextBreaks(turns, a)).toEqual({ before: new Map(), after: null });
  });

  it('marks a switch to another workflow, or to a run, between messages', () => {
    const turns = [{ id: '1', context: a }, { id: '2', context: b }, { id: '3', context: aRun }];
    const { before } = contextBreaks(turns, aRun);
    expect([...before.keys()]).toEqual(['2', '3']);
    expect(before.get('2')).toBe(b);
  });

  it('marks a workflow question after plain messages, but not one that starts the chat', () => {
    expect([...contextBreaks([{ id: '1', context: a }], a).before.keys()]).toEqual([]);
    expect([...contextBreaks([{ id: '1' }, { id: '2', context: a }], a).before.keys()]).toEqual(['2']);
  });

  it('ends with the page the chat has not been about yet', () => {
    expect(contextBreaks([{ id: '1', context: a }], b).after).toBe(b);
    expect(contextBreaks([{ id: '1' }], a).after).toBe(a);
    expect(contextBreaks([], a).after).toBeNull();
    expect(contextBreaks([{ id: '1', context: a }], null).after).toBeNull();
  });
});

describe('workflowOutline', () => {
  const titles = (group: string, name: string) => ({
    group: group === 'http' ? 'HTTP' : group === 'system' ? 'System' : group === 'flow' ? 'Flow' : group,
    action: name === 'request' ? 'HTTP Request' : name === 'message' ? 'Message' : name === 'ifConditional' ? 'If' : name,
  });
  // The order report example: 7 steps at the top, 9 rows in the builder.
  const actions = [
    { identifier: 's1', group: 'script', name: 'runScript', label: 'Fetch orders' },
    { identifier: 's2', group: 'script', name: 'runScript', label: 'Keep the raw response' },
    { identifier: 's3', group: 'script', name: 'runScript', label: 'Add up totals' },
    {
      identifier: 's4', group: 'flow', name: 'ifConditional', label: 'Any big orders?',
      params: { actions: [{ identifier: 's5', group: 'system', name: 'message', label: 'Flag the big order' }] },
    },
    { identifier: 's6', group: 'variable', name: 'set', label: 'Write the report' },
    {
      identifier: 's7', group: 'flow', name: 'ifConditional', label: 'Upload the report?',
      params: { actions: [{ identifier: 's8', group: 'http', name: 'request', label: 'Upload to the reports server' }] },
    },
    { identifier: 's9', group: 'system', name: 'message', disabled: true },
  ];

  it('numbers rows through nested steps and titles them as the builder does', () => {
    const outline = workflowOutline(actions, titles);
    expect(outline.map((step) => step.row)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(outline[4]).toEqual({ row: 5, title: 'Flag the big order', action: 'system.message', parentRow: 4 });
    expect(outline[7]).toMatchObject({ row: 8, title: 'Upload to the reports server', parentRow: 7 });
    expect(outline[8]).toEqual({ row: 9, title: 'System · Message', action: 'system.message', disabled: true });
  });

  it("titles a step whose label is only its action's name by the action", () => {
    const outline = workflowOutline([{ identifier: 'x', group: 'http', name: 'request', label: 'HTTP Request' }], titles);
    expect(outline[0].title).toBe('HTTP · HTTP Request');
    expect(workflowOutline([{ identifier: 'x', group: 'http', name: 'request' }])[0].title).toBe('http.request');
  });

  it('goes in the context and the prompt section', () => {
    const context = buildWorkflowContext({
      kind: 'workflow', identifier: 'r', name: 'Report', source: { pipeline: { actions } }, actionTitle: titles,
    });
    expect(context.outline).toHaveLength(9);
    const section = workflowContextSection(context);
    expect(section).toContain('9. System · Message (system.message, disabled)');
    expect(section).toContain('8. Upload to the reports server (http.request, inside step 7)');
  });
});
