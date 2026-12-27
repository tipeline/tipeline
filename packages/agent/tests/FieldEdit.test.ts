import { describe, expect, it, vi } from 'vitest';
import yaml from 'js-yaml';
import { newProblems } from '@/WorkflowAsk';
import { editField, fieldEditSystemPrompt, parseFieldEdit, type FieldEditRequest } from '@/FieldEdit';
import type { ChatMessage, LLMProvider, ToolClient } from '@/types';

/** Core's check, reduced to what these tests need: `fetch` isn't in a script, and a step's own problem. */
function core(alwaysWrong: string[] = []) {
  const checked: any[] = [];
  const callTool = vi.fn(async (name: string, args: any) => {
    if (name === 'describe_actions') return `docs of ${args.actions}`;
    const source: any = yaml.load(args.yaml);
    checked.push(source);
    const code = String(source.pipeline.actions[0].params.code ?? '');
    return JSON.stringify({ errors: [...alwaysWrong, ...(code.includes('fetch(') ? ['fetch is not available in scripts'] : [])] });
  });
  return { client: { listTools: vi.fn(), callTool, callToolRaw: vi.fn() } as unknown as ToolClient, callTool, checked };
}

function model(...replies: string[]) {
  const calls: ChatMessage[][] = [];
  const provider: LLMProvider = {
    chat: async (messages, tools) => {
      expect(tools).toEqual([]);
      calls.push([...messages]);
      return { text: replies.shift()!, toolCalls: [], usage: { inputTokens: 100, outputTokens: 10 } } as any;
    },
  };
  return { provider, calls };
}

const request = (over: Partial<FieldEditRequest> = {}): FieldEditRequest => ({
  prompt: 'turn the object into an array',
  kind: 'script',
  step: { identifier: 'a', group: 'script', name: 'runScript', params: { code: 'return data;', context: { data: '{= data =}' } } },
  field: { name: 'code', label: 'Code' },
  value: 'return data;',
  variables: [{ name: 'data', type: 'object' }, { name: '_global.region', type: 'string' }],
  ...over,
});

const json = (value: string, over: Partial<FieldEditRequest> = {}) =>
  request({
    kind: 'json',
    step: { identifier: 'a', group: 'api', name: 'request', params: { url: 'https://x', body: JSON.parse(value) } },
    field: { name: 'body' },
    value,
    ...over,
  });

describe('parseFieldEdit', () => {
  it('reads the value and the note, keeping indentation', () => {
    expect(parseFieldEdit('Here:\n<value>\n  a\n    b\n</value>\n<note>Add x</note>')).toEqual({ value: '  a\n    b', note: 'Add x' });
    expect(parseFieldEdit('<value>SELECT 1</value>')).toEqual({ value: 'SELECT 1', note: '' });
  });
  it('takes an empty value as one, and a cut-off reply as none', () => {
    expect(parseFieldEdit('<value></value>').value).toBe('');
    expect(parseFieldEdit('<value>\nreturn 1; // <note>x</note>')).toEqual({ note: '' });
  });
  it('reads a long reply full of unclosed tags quickly', () => {
    const start = Date.now();
    expect(parseFieldEdit('<note>a'.repeat(100_000))).toEqual({ note: '' });
    expect(parseFieldEdit('<value>x</value>' + '<context>a'.repeat(100_000))).toEqual({ value: 'x', note: '' });
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it('leaves a <note> inside the value alone', () => {
    expect(parseFieldEdit('<value><note>hi</note></value>')).toEqual({ value: '<note>hi</note>', note: '' });
  });
});

describe('editField', () => {
  it('returns a checked rewrite, asking once without tools', async () => {
    const { client, checked } = core();
    const { provider, calls } = model('<value>\nreturn Object.values(data);\n</value>');
    const onUsage = vi.fn();
    const result = await editField({ toolClient: client, provider, onUsage }, request());
    expect(result).toEqual({ value: 'return Object.values(data);', note: '', usage: { inputTokens: 100, outputTokens: 10 } });
    expect(onUsage).toHaveBeenCalledTimes(1);
    const system = String(calls[0][0].content);
    expect(system).toContain('docs of script.runScript');
    expect(system).toContain('- data: object');
    expect(system).toContain('"data": "{= data =}"');
    // Global variables aren't the workflow's own, so they're not declared in the check.
    expect(checked[1].pipeline.variables).toEqual([{ name: 'data', type: 'object' }]);
  });

  it('sends a rewrite that breaks the sandbox back, and never shows it', async () => {
    const { client } = core();
    const { provider, calls } = model('<value>return fetch(data);</value>', '<value>return [data];</value>');
    expect((await editField({ toolClient: client, provider }, request())).value).toBe('return [data];');
    expect(calls[1].at(-1)!.content).toContain('fetch is not available');
  });

  it('lists what a script needs added to Context, only what is missing', async () => {
    const { client, checked } = core();
    const { provider, calls } = model(
      '<value>return [data, pass];</value><context>pass = x</context>',
      '<value>return [data, pass];</value>\n<context>{"data": "{= data =}", "pass": "{= myPass =}"}</context>'
    );
    const result = await editField({ toolClient: client, provider }, request({ language: 'Spanish' }));
    expect(result).toMatchObject({ value: 'return [data, pass];', note: '', context: { pass: '{= myPass =}' } });
    expect(calls[1].at(-1)!.content).toContain('<context> must be a JSON object');
    expect(calls[0][0].content).toContain('Write notes in Spanish');
    // Checked as it will be applied.
    expect(checked.at(-1).pipeline.actions[0].params.context).toEqual({ data: '{= data =}', pass: '{= myPass =}' });
  });

  it("doesn't take a name Context uses for something else", async () => {
    const { client } = core();
    const { provider, calls } = model(
      '<value>return data;</value><context>{"data": "{= other =}"}</context>',
      '<value>return other;</value><context>{"other": "{= other =}"}</context>'
    );
    expect((await editField({ toolClient: client, provider }, request())).context).toEqual({ other: '{= other =}' });
    expect(calls[1].at(-1)!.content).toContain('Context already has "data"');
  });

  it('gives up after three tries with the problems', async () => {
    const { client } = core();
    const { provider } = model('<value>return (;</value>', '<value>return (;</value>', '<value>return (;</value>');
    const result = await editField({ toolClient: client, provider }, request());
    expect(result).toMatchObject({ failed: true, usage: { inputTokens: 300, outputTokens: 30 } });
    expect(result.value).toBeUndefined();
    expect(result.note).toContain('Not valid JavaScript');
  });

  it("doesn't block on what was wrong with the step before", async () => {
    const { client } = core(['script.runScript: timeout must be a number']);
    const { provider } = model('<value>return [data];</value>');
    expect((await editField({ toolClient: client, provider }, request())).value).toBe('return [data];');
  });

  it('only compiles a script, never runs it', async () => {
    const { client } = core();
    const { provider } = model('<value>globalThis.__ran = true; await 1; return 1;</value>');
    await editField({ toolClient: client, provider }, request());
    expect((globalThis as any).__ran).toBeUndefined();
  });

  it('passes on why it can not be done', async () => {
    const { client } = core();
    const { provider } = model('<note>Needs an HTTP step first.</note>');
    expect(await editField({ toolClient: client, provider }, request())).toMatchObject({ note: 'Needs an HTTP step first.' });
  });

  it('drops a code fence, unless the field had one', async () => {
    const { client } = core();
    const fenced = '<value>\n```js\nreturn 1;\n```\n</value>';
    expect((await editField({ toolClient: client, provider: model(fenced).provider }, request())).value).toBe('return 1;');
    const markdown = request({ kind: 'template', value: '```js\nreturn 0;\n```' });
    expect((await editField({ toolClient: client, provider: model(fenced).provider }, markdown)).value).toBe('```js\nreturn 1;\n```');
  });

  it('checks a JSON body as the value it becomes', async () => {
    const { client, checked } = core();
    const validate = vi.fn(() => null);
    const { provider } = model("<value>{'a': 1}</value>", '<value>{"items": "{= data =}"}</value>');
    const result = await editField({ toolClient: client, provider, validate }, json('{"a":1}'));
    expect(result.value).toBe('{"items": "{= data =}"}');
    expect(validate).toHaveBeenCalledExactlyOnceWith({ items: '{= data =}' });
    expect(checked.at(-1).pipeline.actions[0].params.body).toEqual({ items: '{= data =}' });
  });

  it('refuses a secret moved to another key, and keeps credentials out of the request', async () => {
    const { client, callTool } = core();
    const { provider, calls } = model(
      '<value>{"password": "[hidden]", "copy": "[hidden]"}</value>',
      '<value>{"password": "[hidden]", "user": "ana"}</value>'
    );
    const over = { step: { identifier: 'a', group: 'api', name: 'request', params: { body: { password: 'hunter2' } } } };
    const result = await editField({ toolClient: client, provider }, json('{"password": "[hidden]"}', over));
    expect(result.value).toContain('"user": "ana"');
    expect(calls).toHaveLength(2);
    expect(JSON.stringify([calls, callTool.mock.calls])).not.toContain('hunter2');
  });

  it('refuses a broken regular expression, but not one with a variable in it', async () => {
    const { client } = core();
    const regex = request({ kind: 'regex', step: { identifier: 'a', group: 'string', name: 'match', params: {} }, field: { name: 'pattern' }, value: '' });
    const broken = model('<value>(\\d+</value>', '<value>(\\d+)</value>');
    expect((await editField({ toolClient: client, provider: broken.provider }, regex)).value).toBe('(\\d+)');
    const templated = model('<value>^{{ data }}(</value>');
    expect((await editField({ toolClient: client, provider: templated.provider }, regex)).value).toBe('^{{ data }}(');
  });

  it('builds a follow-up on the rewrite on screen', async () => {
    const { client } = core();
    const { provider, calls } = model('<value>return [1];</value>');
    await editField({ toolClient: client, provider }, request({ pending: { prompt: 'first', value: 'return [0];' } }));
    expect(calls[0][1].content).toContain('return [0];');
    expect(calls[0][1].content).not.toContain('return data;');
  });

  it("won't send a field too long to be written back", async () => {
    const { client } = core();
    const { provider, calls } = model();
    await expect(editField({ toolClient: client, provider }, request({ value: 'x'.repeat(20_001) }))).rejects.toThrow('too long');
    expect(calls).toHaveLength(0);
  });
});

describe('fieldEditSystemPrompt', () => {
  it('leaves unrelated settings out', () => {
    const r = request({ step: { identifier: 'a', group: 'script', name: 'runScript', params: { context: {}, note: 'private stuff' } } });
    expect(fieldEditSystemPrompt(r, '')).not.toContain('private stuff');
  });
});

describe('newProblems', () => {
  const at = (row: number, text: string) => `pipeline.actions[${row}] (database.query): ${text}`;
  it("fixing one setting doesn't make the step's other problems look new", () => {
    expect(newProblems([at(0, 'connection: Required; sql: Required')], [at(0, 'connection: Required')])).toEqual([]);
  });
  it('gives only the new ones, wherever the step is now', () => {
    expect(newProblems([at(0, 'connection: Required')], [at(1, 'connection: Required; sql: Required')])).toEqual([at(1, 'sql: Required')]);
    expect(newProblems([at(0, 'sql: Required')], [at(0, 'sql: Required'), at(1, 'sql: Required')])).toEqual([at(1, 'sql: Required')]);
  });
});
