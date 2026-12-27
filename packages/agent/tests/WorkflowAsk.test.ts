import { describe, it, expect, vi } from 'vitest';
import { askAboutWorkflow } from '@/WorkflowAsk';
import {
  capWorkflowContext,
  maskWorkflowSource,
  workflowContextSection,
  WORKFLOW_CONTEXT_MAX_CHARS,
  type WorkflowContext,
} from '@/workflowContext';
import { runAgent } from '@/AgentLoop';
import { summarizeRun } from '@/runResults';
import type { ChatMessage, ChatResult, LLMProvider, ToolClient, ToolDefinition } from '@/types';

const TOOLS = ['search_workflows', 'exec_task', 'list_tasks', 'list_actions', 'describe_actions', 'check_workflow', 'create_draft_workflow', 'authoring_guide']
  .map((name) => ({ name, inputSchema: { type: 'object' } }));

function fakeTools(available = TOOLS) {
  const callTool = vi.fn(async (name: string) => {
    if (name === 'describe_actions') return '{"actions":[{"type":"http.request"}]}';
    if (name === 'search_workflows') return '[]';
    throw new Error(`unexpected ${name}`);
  });
  const client: ToolClient = {
    listTools: vi.fn(async () => available),
    callTool,
    callToolRaw: vi.fn(),
  };
  return { client, callTool };
}

function scripted(replies: ChatResult[]) {
  const calls: Array<{ messages: ChatMessage[]; tools: ToolDefinition[] }> = [];
  const provider: LLMProvider = {
    chat: async (messages, tools) => {
      calls.push({ messages: [...messages], tools });
      const next = replies.shift();
      if (!next) throw new Error('no scripted reply left');
      return next;
    },
  };
  return { provider, calls };
}

const context = (overrides: Partial<WorkflowContext> = {}): WorkflowContext => ({
  kind: 'workflow',
  workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: 'name: Backup DB\npipeline:\n  actions: []\n', unsaved: true },
  selectedStep: { identifier: 's3', action: 'http.request', row: 3 },
  run: {
    pipelineIdentifier: 'p1',
    status: 'failed',
    failedStep: { identifier: 's3', action: 'http.request', status: 'failed', error: 'ETIMEDOUT' },
    variables: [{ name: 'token', value: null, hidden: true }],
  },
  ...overrides,
});

describe('maskWorkflowSource', () => {
  const source = {
    name: 'x',
    pipeline: {
      variables: [
        { name: 'apiKey', type: 'string', value: 'sk-live-123', secret: true },
        { name: 'db', type: 'dbConnection', value: { host: 'h', password: 'pw' } },
        { name: 'city', type: 'string', value: 'Lima' },
        { name: 'empty', type: 'string', secret: true },
      ],
      actions: [
        { identifier: 'a', group: 'ssh', name: 'exec', params: { host: 'web-01', password: 'hunter2', privateKey: '{{ key }}' } },
        {
          identifier: 'b',
          group: 'flow',
          name: 'if',
          params: { actions: [{ identifier: 'c', group: 'api', name: 'request', params: { token: 'abc', url: 'https://x' } }] },
        },
      ],
    },
  };

  it('hides secret and connection values and literal credential params, keeps references', () => {
    const masked = maskWorkflowSource(source);
    const vars = masked.pipeline.variables as any[];
    expect(vars[0].value).toBe('[hidden]');
    expect(vars[1].value).toBe('[hidden]');
    expect(vars[2].value).toBe('Lima');
    expect(vars[3]).not.toHaveProperty('value');
    const actions = masked.pipeline.actions as any[];
    expect(actions[0].params).toEqual({ host: 'web-01', password: '[hidden]', privateKey: '{{ key }}' });
    expect(actions[1].params.actions[0].params).toEqual({ token: '[hidden]', url: 'https://x' });
  });

  it('leaves the source it was given alone', () => {
    maskWorkflowSource(source);
    expect(source.pipeline.variables[0].value).toBe('sk-live-123');
  });
});

describe('capWorkflowContext', () => {
  it('returns a small context unchanged, not marked trimmed', () => {
    const capped = capWorkflowContext(context());
    expect(capped.trimmed).toBeUndefined();
    expect(capped.workflow.yaml).toBe(context().workflow.yaml);
  });

  it('cuts long run values first and says so', () => {
    const big = context({
      run: { pipelineIdentifier: 'p1', status: 'completed', variables: [{ name: 'body', value: 'x'.repeat(30_000) }] },
    });
    const capped = capWorkflowContext(big);
    expect(capped.trimmed).toBe(true);
    expect(String(capped.run!.variables![0].value).length).toBeLessThan(600);
    expect(capped.workflow.yaml).toBe(big.workflow.yaml);
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(WORKFLOW_CONTEXT_MAX_CHARS);
  });

  it('cuts the YAML last, to fit', () => {
    const capped = capWorkflowContext(context({ workflow: { identifier: 'w', name: 'W', yaml: 'y'.repeat(50_000) } }));
    expect(capped.trimmed).toBe(true);
    expect(JSON.stringify(capped).length).toBeLessThanOrEqual(WORKFLOW_CONTEXT_MAX_CHARS);
    expect(capped.workflow.yaml.endsWith('… [cut]')).toBe(true);
  });
});

describe('workflowContextSection', () => {
  it('carries the YAML, the picked step, the run and the unsaved note', () => {
    const section = workflowContextSection(context());
    expect(section).toContain('open in the builder');
    expect(section).toContain('including edits not saved yet');
    expect(section).toContain('name: Backup DB');
    expect(section).toContain('step 3, http.request (identifier s3)');
    expect(section).toContain('The last run:');
    expect(section).toContain('ETIMEDOUT');
  });

  it('says when the workflow never ran, and words a run page differently', () => {
    expect(workflowContextSection(context({ run: null }))).toContain('has not run yet');
    expect(workflowContextSection(context({ kind: 'run' }))).toContain('looking at a run');
  });
});

describe('askAboutWorkflow', () => {
  it('gives the model the context and only tools that save nothing', async () => {
    const { client } = fakeTools();
    const { provider, calls } = scripted([{ text: 'It backs up the database.' }]);

    const result = await askAboutWorkflow({ toolClient: client, provider }, 'What does this do?', context());

    expect(result.text).toBe('It backs up the database.');
    expect(calls[0].tools.map((t) => t.name).sort()).toEqual(
      ['authoring_guide', 'check_workflow', 'describe_actions', 'list_actions', 'list_tasks', 'propose_change', 'search_workflows']
    );
    expect(calls[0].messages[0].content).toContain('name: Backup DB');
    expect(calls[0].messages.at(-1)).toEqual({ role: 'user', content: 'What does this do?' });
  });

  it('runs read-only tools and refuses anything else', async () => {
    const { client, callTool } = fakeTools();
    const { provider, calls } = scripted([
      {
        toolCalls: [
          { id: 't1', name: 'describe_actions', arguments: { types: ['http.request'] } },
          { id: 't2', name: 'exec_task', arguments: { identifier: 'backup-db' } },
        ],
      },
      { text: 'Raise the timeout.' },
    ]);

    const result = await askAboutWorkflow({ toolClient: client, provider }, 'Why did it fail?', context());

    expect(result.text).toBe('Raise the timeout.');
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith('describe_actions', { types: ['http.request'] });
    const toolMessages = calls[1].messages.filter((m) => m.role === 'tool');
    expect(toolMessages[1].content).toContain('not available');
  });

  it('brings earlier questions along, noting another workflow', async () => {
    const { client } = fakeTools();
    const { provider, calls } = scripted([{ text: 'Step 5 sends the email.' }]);

    await askAboutWorkflow({ toolClient: client, provider }, 'and step 5?', context(), [
      { prompt: 'What does step 4 do?', answer: 'Zips the dump.', workflowName: 'Backup DB' },
      { prompt: 'What is this?', answer: 'A report.', workflowName: 'Weekly report' },
    ]);

    const roles = calls[0].messages.map((m) => m.role);
    expect(roles).toEqual(['system', 'user', 'assistant', 'user', 'assistant', 'user']);
    expect(calls[0].messages[1].content).toBe('What does step 4 do?');
    expect(calls[0].messages[3].content).toBe(
      'What is this? (asked about the workflow "Weekly report", not the one below)'
    );
  });

  it('tells earlier changes as notes, never as its own answers', async () => {
    const { client } = fakeTools();
    const { provider, calls } = scripted([{ text: 'ok' }]);

    await askAboutWorkflow({ toolClient: client, provider }, 'Rename the last step', context(), [
      { prompt: 'Timeout 60', change: { summary: 'Raises the timeout', state: 'undone' }, workflowName: 'Backup DB' },
      { prompt: 'What does step 4 do?', answer: 'Zips the dump.', workflowName: 'Backup DB' },
    ]);

    const [system, ...rest] = calls[0].messages;
    expect(system.content).toContain('- Asked "Timeout 60": Raises the timeout (the user applied it and then took it back)');
    expect(rest.map((m) => m.content)).toEqual(['What does step 4 do?', 'Zips the dump.', 'Rename the last step']);
  });

  it('notes an earlier question about another run of the same workflow', async () => {
    const { client } = fakeTools();
    const { provider, calls } = scripted([{ text: '4 orders.' }]);
    const base = context();
    const now = {
      ...base,
      run: { pipelineIdentifier: 'run-2', status: 'completed', startedAt: '2026-12-26 10:02' },
    };

    await askAboutWorkflow({ toolClient: client, provider }, 'How many orders?', now, [
      { prompt: 'Summarize this run', answer: '6 orders.', workflowName: base.workflow.name, runIdentifier: 'run-3', runStartedAt: '2026-12-26 10:03' },
      { prompt: 'Which step failed?', answer: 'None.', workflowName: base.workflow.name, runIdentifier: 'run-2' },
    ]);

    expect(calls[0].messages[1].content).toBe(
      'Summarize this run (asked about another run of this workflow started 2026-12-26 10:03, not the run below)'
    );
    expect(calls[0].messages[3].content).toBe('Which step failed?');
    expect(calls[0].messages[0].content).toContain('asked about another workflow or another run');
  });

  it('adds up the tokens of every model call', async () => {
    const { client } = fakeTools();
    const onUsage = vi.fn();
    const { provider } = scripted([
      { toolCalls: [{ id: 't1', name: 'search_workflows', arguments: {} }], usage: { inputTokens: 1000, outputTokens: 50 } },
      { text: 'Done.', usage: { inputTokens: 1200, outputTokens: 80 } },
    ]);

    const result = await askAboutWorkflow({ toolClient: client, provider, onUsage }, 'q', context());

    expect(result.usage).toEqual({ inputTokens: 2200, outputTokens: 130 });
    expect(onUsage).toHaveBeenCalledTimes(2);
  });

  it('asks for a Core restart when Core lacks the tools', async () => {
    const { client } = fakeTools([{ name: 'search_workflows', inputSchema: { type: 'object' } }]);
    const { provider } = scripted([]);
    await expect(askAboutWorkflow({ toolClient: client, provider }, 'q', context())).rejects.toThrow('out of date');
  });
});

describe('token usage in the other loops', () => {
  it('runAgent reports each model call', async () => {
    const { client } = fakeTools();
    const onUsage = vi.fn();
    const { provider } = scripted([{ text: 'Hi.', usage: { inputTokens: 10, outputTokens: 2 } }]);
    await runAgent({ toolClient: client, provider, onUsage }, 'hello');
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 10, outputTokens: 2 });
  });

  it('summarizeRun reports its call', async () => {
    const onUsage = vi.fn();
    const { provider } = scripted([{ text: 'Done.', usage: { inputTokens: 5, outputTokens: 1 } }]);
    await summarizeRun(provider, {
      prompt: 'p',
      workflowName: 'W',
      result: { status: 'completed', pipelineIdentifier: 'p1', durationMs: 10, outputs: {} },
      onUsage,
    });
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 5, outputTokens: 1 });
  });
});
