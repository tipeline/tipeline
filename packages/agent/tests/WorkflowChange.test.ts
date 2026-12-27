import { describe, expect, it, vi } from 'vitest';
import yaml from 'js-yaml';
import { askAboutWorkflow } from '@/WorkflowAsk';
import { compareWorkflows, keepUntouchedText, restoreHidden, sameWorkflow, withStepIdentifiers } from '@/workflowChange';
import { maskWorkflowSource, type WorkflowContext } from '@/workflowContext';
import type { ChatMessage, ChatResult, LLMProvider, ToolClient, ToolDefinition } from '@/types';

const step = (identifier: string, params: Record<string, unknown> = {}, rest = {}) => ({
  identifier,
  group: 'http',
  name: 'request',
  params,
  ...rest,
});
const flow = (actions: unknown[], rest = {}, variables: unknown[] = []) => ({
  name: 'Backup DB',
  ...rest,
  pipeline: { variables, actions },
});
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const kinds = (before: unknown, after: unknown) =>
  compareWorkflows(before, after).steps.map((change) => `${change.kind} ${change.identifier}`);

describe('compareWorkflows', () => {
  const base = flow([step('a', { timeout: 30 }), step('b'), step('c')]);

  it('finds nothing in the same workflow, whatever its key order', () => {
    const same = flow([{ params: { timeout: 30 }, name: 'request', group: 'http', identifier: 'a' }, step('b'), step('c')]);
    expect(compareWorkflows(base, same)).toEqual({ steps: [], variables: false, details: false });
    expect(sameWorkflow(base, same)).toBe(true);
  });

  it('lists changed, added and removed steps', () => {
    expect(kinds(base, flow([step('a', { timeout: 60 }), step('n'), step('b')]))).toEqual(['changed a', 'added n', 'removed c']);
  });

  it('reports only the step that moved', () => {
    expect(kinds(base, flow([step('c'), step('a', { timeout: 30 }), step('b')]))).toEqual(['moved c']);
  });

  it('compares nested steps on their own, and sees one leave its loop', () => {
    const loop = (children: unknown[]) => step('loop', { actions: children });
    expect(kinds(flow([loop([step('x', { n: 1 })])]), flow([loop([step('x', { n: 2 })])]))).toEqual(['changed x']);
    expect(kinds(flow([loop([step('x')])]), flow([loop([]), step('x')]))).toEqual(['moved x']);
  });

  it('tells variables and details apart from steps', () => {
    const after = flow(base.pipeline.actions, { name: 'Other' }, [{ name: 'city' }]);
    expect(compareWorkflows(base, after)).toEqual({ steps: [], variables: true, details: true });
  });
});

describe('withStepIdentifiers', () => {
  it('gives new and duplicated steps their own identifier, nested ones too', () => {
    let n = 0;
    const source = flow([step('a'), step('a'), { group: 'flow', name: 'if', params: { actions: [{ group: 'x', name: 'y' }] } }]);
    const result = withStepIdentifiers(source, () => `new-${++n}`);
    expect(result.pipeline.actions.map((s: any) => s.identifier)).toEqual(['a', 'new-1', 'new-2']);
    expect(result.pipeline.actions[2].params.actions[0].identifier).toBe('new-3');
  });
});

describe('restoreHidden', () => {
  const original = flow(
    [step('a', { host: 'web', password: 'hunter2', maxTokens: 500 }), step('loop', { actions: [step('n', { token: 'abc' })] })],
    {},
    [
      { name: 'key', type: 'string', secret: true, value: 'sk-live' },
      { name: 'db', type: 'dbConnection', value: { host: 'h', password: 'pw' } },
    ]
  );
  const masked = () => copy(maskWorkflowSource(original)) as any;

  it('puts every hidden value back where it was', () => {
    const proposed = masked();
    proposed.pipeline.actions[0].params.host = 'web-2';
    proposed.pipeline.actions.reverse();
    const { source, misplaced } = restoreHidden(proposed, original);
    expect(misplaced).toEqual([]);
    expect(source.pipeline.actions[1].params).toEqual({ host: 'web-2', password: 'hunter2', maxTokens: 500 });
    expect(source.pipeline.actions[0].params.actions[0].params.token).toBe('abc');
    expect(source.pipeline.variables).toEqual(original.pipeline.variables);
  });

  it('refuses a hidden value in a new place, another action, or a variable no longer secret', () => {
    const copied = masked();
    copied.pipeline.actions.push(step('new', { password: '[hidden]' }));
    expect(restoreHidden(copied, original).misplaced).toEqual([{ where: 'http.request: params.password' }]);

    const swapped = masked();
    swapped.pipeline.actions[0].group = 'ssh';
    expect(restoreHidden(swapped, original).misplaced).toHaveLength(2);

    const exposed = masked();
    delete exposed.pipeline.variables[0].secret;
    expect(restoreHidden(exposed, original).misplaced).toEqual([{ where: 'variable key: value' }]);

    const embedded = masked();
    embedded.pipeline.actions[0].params.host = 'user:[hidden]@web';
    expect(restoreHidden(embedded, original).misplaced).toHaveLength(1);
  });

  it("never gives a list item another item's secret", () => {
    const servers = flow([step('a', { servers: [{ host: 'one', password: 'p1' }, { host: 'two', password: 'p2' }] })]);
    const params = (list: unknown[]) => flow([step('a', { servers: list })]);
    const one = { host: 'one', password: '[hidden]' };
    const two = { host: 'two', password: '[hidden]' };
    const restored = (list: unknown[]) => restoreHidden(params(list), servers);

    expect(restored([two]).source.pipeline.actions[0].params.servers).toEqual([{ host: 'two', password: 'p2' }]);
    expect(restored([two, one]).source.pipeline.actions[0].params.servers.map((s: any) => s.password)).toEqual(['p2', 'p1']);
    expect(restored([{ ...one, host: 'uno' }, two]).source.pipeline.actions[0].params.servers[0].password).toBe('p1');
    expect(restored([{ host: 'zwei', password: '[hidden]' }]).misplaced).toHaveLength(1);
  });
});

const TOOLS = ['describe_actions', 'check_workflow'].map((name) => ({ name, inputSchema: { type: 'object' } }));
const base = flow([step('a', { timeout: 30 }), step('b', { password: 'hunter2' })]);
const baseYaml = yaml.dump(maskWorkflowSource(base));

const context = (text = baseYaml): WorkflowContext => ({
  kind: 'workflow',
  workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: text },
});

/** Proposes each edit in turn; `check` plays Core. */
async function ask(
  edits: Array<{ edit?: (source: any) => void; steps?: string[] } | ChatResult>,
  check: (source: any) => { errors?: string[]; warnings?: string[] } = () => ({}),
  options: { text?: string; pending?: { summary: string; yaml: string } } = {}
) {
  const calls: Array<{ messages: ChatMessage[]; tools: ToolDefinition[] }> = [];
  const checked: string[] = [];
  const provider: LLMProvider = {
    chat: async (messages, tools) => {
      calls.push({ messages: [...messages], tools });
      const next: any = edits.shift();
      if (!next) throw new Error('no scripted reply left');
      if (!next.edit) return next;
      const source = yaml.load(baseYaml) as any;
      next.edit(source);
      return {
        toolCalls: [
          { id: `t${calls.length}`, name: 'propose_change', arguments: { summary: 'Edit', yaml: yaml.dump(source), steps: next.steps ?? [], settings: next.settings ?? [] } },
        ],
      };
    },
  };
  const toolClient: ToolClient = {
    listTools: async () => TOOLS,
    callToolRaw: vi.fn(),
    callTool: async (_name, args: any) => {
      checked.push(args.yaml);
      return JSON.stringify({ valid: true, errors: [], warnings: [], ...check(yaml.load(args.yaml)) });
    },
  };
  const result = await askAboutWorkflow({ toolClient, provider }, 'make the timeout 60s', context(options.text), [], options.pending);
  return { result, calls, checked, lastReply: () => calls.at(-1)!.messages.at(-1)!.content };
}

const raise = (source: any) => (source.pipeline.actions[0].params.timeout = 60);

describe('keepUntouchedText', () => {
  const text = 'Uploads the report. Use the inputs:\n\n- one\n- two\n';
  const moved = 'Uploads the\nreport. Use the inputs:\n\n- one\n\n- two';
  const inner = step('in', { body: text });
  const before = flow([step('a', { body: text, actions: [inner] })], { description: text }, [{ name: 'v', description: text }]);
  const after = flow([step('a', { body: moved, actions: [step('in', { body: moved })] })], { description: moved }, [
    { name: 'v', description: moved },
  ]);

  it('puts back text that only had its line breaks moved, everywhere', () => {
    expect(keepUntouchedText(after, before, new Set())).toEqual(before);
  });

  it('leaves what was asked for, and real edits', () => {
    const kept = keepUntouchedText(after, before, new Set(['in', 'description']));
    expect(kept.description).toBe(moved);
    expect(kept.pipeline.actions[0].params.body).toBe(text);
    expect(kept.pipeline.actions[0].params.actions[0].params.body).toBe(moved);
    expect(keepUntouchedText({ ...before, description: 'Other' }, before, new Set()).description).toBe('Other');
  });
});

describe('proposing a change', () => {
  it('hands back a checked change, with secrets still hidden from Core and the model', async () => {
    const { result, checked } = await ask([{ edit: raise, steps: ['a'] }]);
    expect(result.change).toMatchObject({ summary: 'Edit', unrelated: [], warnings: [] });
    expect((result.change!.source as any).pipeline.actions[0].params.timeout).toBe(60);
    expect(JSON.stringify(result.change)).not.toContain('hunter2');
    expect(checked.join()).not.toContain('hunter2');
  });

  it('sends a failed check back, and gives up after three tries', async () => {
    const check = (source: any) => (source.pipeline.actions[0].params.timeout === 60 ? { errors: ['timeout is too long'] } : {});
    const fixed = await ask([{ edit: raise, steps: ['a'] }, { edit: (s) => (s.pipeline.actions[0].params.timeout = 50), steps: ['a'] }], check);
    expect(fixed.lastReply()).toContain('timeout is too long');
    expect(fixed.result.change).toBeDefined();

    const attempt = { edit: raise, steps: ['a'] };
    const { result } = await ask([attempt, { ...attempt }, { ...attempt }], check);
    expect(result).toMatchObject({ failed: true });
    expect(result.change).toBeUndefined();
    expect(result.text).toContain('timeout is too long');
  });

  it('does not blame a change for problems the workflow already had', async () => {
    const check = (source: any) => ({
      errors: source.pipeline.actions.map((_: any, i: number) => `pipeline.actions[${i}] (http.request): "url" is required.`).slice(-1),
      warnings: ['Global variable "x" doesn\'t exist yet.'],
    });
    const { result } = await ask([{ edit: (s) => s.pipeline.actions.unshift({ group: 'log', name: 'info', params: {} }) }], check);
    expect(result.change).toMatchObject({ warnings: [] });
  });

  it('asks once about steps the request did not call for, then flags them', async () => {
    const both = (s: any) => {
      raise(s);
      s.pipeline.actions[1].params.retries = 3;
    };
    const { result, calls, lastReply } = await ask([{ edit: both, steps: ['a'] }, { edit: both, steps: ['a'] }]);
    expect(calls).toHaveLength(2);
    expect(lastReply()).toContain('did not list: step b');
    expect(result.change?.unrelated).toEqual(['b']);
  });

  it('does the same for the name, description and existing variables, unless they were asked for', async () => {
    const edit = (s: any) => {
      raise(s);
      s.name = 'Renamed';
    };
    const { result, lastReply } = await ask([{ edit, steps: ['a'] }, { edit, steps: ['a'] }]);
    expect(lastReply()).toContain("did not list: the workflow's name");
    expect(result.change?.unrelated).toEqual([':details']);
    const asked = await ask([{ edit, steps: ['a'], settings: ['name'] }]);
    expect(asked.result.change?.unrelated).toEqual([]);
  });

  it('refuses a secret copied to a new step', async () => {
    const { lastReply } = await ask([
      { edit: (s) => s.pipeline.actions.push({ group: 'ssh', name: 'exec', params: { password: '[hidden]' } }) },
      { text: 'Use a variable for the password.' },
    ]);
    expect(lastReply()).toContain('ssh.exec: params.password holds [hidden]');
  });

  it('gives a follow-up the pending change, whose steps count as asked for', async () => {
    const pending = yaml.load(baseYaml) as any;
    raise(pending);
    const { result, calls } = await ask(
      [{ edit: (s) => { raise(s); s.pipeline.actions.push({ group: 'log', name: 'info', params: {} }); } }],
      undefined,
      { pending: { summary: 'Raises the timeout', yaml: yaml.dump(pending) } }
    );
    expect(calls[0].messages[0].content).toContain('has not applied yet: Raises the timeout');
    expect(result.change?.unrelated).toEqual([]);
  });

  it('only answers when the workflow was cut to fit', async () => {
    const long = `${baseYaml}description: ${'x'.repeat(30_000)}\n`;
    const { calls } = await ask([{ text: 'Too long to edit.' }], undefined, { text: long });
    expect(calls[0].tools.map((tool) => tool.name)).toEqual(['describe_actions']);
    expect(calls[0].messages[0].content).toContain('too long to edit here');
  });
});
