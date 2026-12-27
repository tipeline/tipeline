// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia, type Pinia } from 'pinia';

const { invokeCore } = vi.hoisted(() => ({ invokeCore: vi.fn(async (..._args: any[]): Promise<any> => null) }));
vi.mock('@/utils/invoke', () => ({ invokeCore }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { getValidation } from '@tipeline/schemas';
import { i18n } from '@/i18n';
import router from '@/router';
import { SEND } from '@/ipc-channels';
import TaskDialogActionEdit from '@/components/task/TaskDialogActionEdit.vue';
import { useAgentStore } from '@/store/agentStore';
import { useSettingsStore } from '@/store/settingsStore';
import { appliedFieldValue, assistKind, assistVariables, kindOfValue, maskedFieldText } from '@/utils/fieldAssist';

const listeners = new Map<string, (event: unknown, response: any) => void>();
let pinia: Pinia;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.clearAllMocks();
  listeners.clear();
  (window as any).ipcRenderer = {
    send: vi.fn(),
    on: vi.fn((channel: string, handler: any) => listeners.set(channel, handler)),
    off: vi.fn((channel: string) => listeners.delete(channel)),
    invoke: vi.fn(),
  };
  useSettingsStore().settings = { agent_provider: 'anthropic', agent_anthropic_api_key: 'sk', agent_mcp_token: 'tok' } as any;
});
afterEach(() => {
  document.body.innerHTML = '';
});
// After the line above on purpose: hooks run last to first, so windows unmount before it.
enableAutoUnmount(afterEach);

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.body.querySelector<T>(`[data-testid="${id}"]`);
const settle = async () => {
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await flushPromises();
};
const click = async (id: string) => {
  const el = byId(id);
  if (!el) throw new Error(`no ${id}`);
  el.click();
  await settle();
};
const edits = () => vi.mocked((window as any).ipcRenderer.send).mock.calls.filter(([channel]: any[]) => channel === SEND.AGENT_EDIT_FIELD);

const script = () => ({ identifier: 's1', group: 'script', name: 'runScript', params: { code: 'return data;', context: { data: '{= data =}' } } as any });
async function openStep(step: any, props: Record<string, unknown> = {}) {
  const wrapper = mount(TaskDialogActionEdit, {
    props: { open: false, actionParams: null as any, variables: [{ name: 'data', type: 'object', value: { rows: [{ id: 1 }] } }], globalVariables: [], ...props } as any,
    global: { plugins: [i18n, router, pinia] },
    attachTo: document.body,
  });
  await wrapper.setProps({ actionParams: step, open: true });
  await settle();
  return wrapper;
}
async function ask(text: string) {
  const input = document.body.querySelector<HTMLInputElement>('[data-field-assist-prompt]')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle();
  return edits().at(-1)![1] as { correlationId: string; payload: any };
}
async function reply(id: string, response: any) {
  listeners.get(`agent:${id}`)!(null, response);
  await settle();
}

describe('which fields have the sparkle', () => {
  const kind = (group: string, name: string, field: string) =>
    assistKind(group, name, field, (getValidation(group, name, 'creation').fieldConfig as any)?.[field]);
  it.each([
    ['script', 'runScript', 'code', 'script'],
    ['string', 'template', 'content', 'template'],
    ['system', 'message', 'text', 'template'],
    ['api', 'request', 'url', 'template'],
    ['api', 'request', 'body', 'json'],
    ['http', 'request', 'data', 'json'],
    ['database', 'query', 'sql', 'sql'],
    ['string', 'match', 'pattern', 'regex'],
    ['string', 'containsRegex', 'pattern', 'regex'],
    ['flow', 'switchConditional', 'expression', 'expression'],
    ['api', 'request', 'method', null],
    ['api', 'request', 'headers', null],
    ['string', 'replaceAll', 'pattern', null],
    ['math', 'add', 'augend', null],
  ])('%s.%s %s → %s', (group, name, field, expected) => expect(kind(group, name, field)).toBe(expected));
});

describe('field text and value', () => {
  const step = () => ({ identifier: 'a', group: 'api', name: 'request', params: { body: { password: 'hunter2', count: 5 } } });
  it('hides credentials in the text and puts them back on apply', () => {
    const text = maskedFieldText(step(), 'body');
    expect(text).not.toContain('hunter2');
    expect(appliedFieldValue(step(), 'body', 'json', text.replace('5', '6'))).toEqual({ value: { password: 'hunter2', count: 6 } });
    expect(appliedFieldValue(step(), 'body', 'json', '{"copy": "[hidden]"}')).toBeNull();
  });
  it('treats a body that is not JSON as text', () => {
    expect(kindOfValue('json', 'a=1&b=2')).toBe('text');
    expect(kindOfValue('json', '{= data =}')).toBe('json');
    expect(kindOfValue('json', undefined)).toBe('json');
  });
  it('names the fields inside a variable, never their values', () => {
    const list = assistVariables([{ name: 'user', type: 'object' }], { user: { email: 'ana@x' } });
    expect(list).toEqual([{ name: 'user', type: 'object' }, { name: 'user.email', type: 'string' }]);
  });
});

describe("the sparkle in a step's window", () => {
  it('shows only once the Assistant is set up', async () => {
    useSettingsStore().settings = { theme: 'dark' } as any;
    await openStep(script());
    expect(byId('field-assist-open')).toBeNull();
    useSettingsStore().settings = { agent_provider: 'anthropic', agent_anthropic_api_key: 'sk' } as any;
    await settle();
    expect(byId('field-assist-open')).toBeTruthy();
  });

  it.each([
    ['the script editor', script(), 'code', 'Run script'],
    ['a template editor', { identifier: 't', group: 'string', name: 'template', params: { content: 'Hi' } }, 'content', 'Insert reference'],
    ['a one-line field', { identifier: 'u', group: 'api', name: 'request', params: { url: 'https://x.test', method: 'GET' } }, 'url', 'Insert reference'],
    ['a value field', { identifier: 'w', group: 'flow', name: 'switchConditional', params: { expression: 'a' } }, 'expression', 'Insert reference'],
  ])('is one button, just before the other ones of %s', async (_, step, field, next) => {
    await openStep(step);
    const sparkles = document.body.querySelectorAll(`[data-field-assist="${field}"] [data-testid="field-assist-open"]`);
    expect(sparkles).toHaveLength(1);
    const buttons = [...sparkles[0].parentElement!.querySelectorAll('button')];
    expect(buttons[0]).toBe(sparkles[0]);
    expect(buttons[1].getAttribute('aria-label')).toBe(next);
  });

  it.each([undefined, { a: 1 }, '{= data =}'])('is in the header of the body, open or closed (%j)', async (body) => {
    await openStep({ identifier: 'b', group: 'api', name: 'request', params: { url: 'https://x.test', method: 'POST', body } });
    const sparkles = document.body.querySelectorAll('[data-field-assist="body"] [data-testid="field-assist-open"]');
    expect(sparkles).toHaveLength(1);
    expect(sparkles[0].closest('[data-slot="accordion-content"]')).toBeNull();
    expect(sparkles[0].parentElement!.closest('button')).toBeNull();
  });

  it.each([
    ['system', 'message', { text: 'Hi' }, 'text'],
    ['database', 'query', { sql: 'select 1' }, 'sql'],
  ])('has the buttons of %s.%s on the line of its label, not over the text', async (group, name, params, field) => {
    await openStep({ identifier: 'm', group, name, params });
    const el = document.body.querySelector(`[data-field-assist="${field}"]`)!;
    const line = el.querySelector('label')!.parentElement!;
    expect(el.querySelectorAll('label')).toHaveLength(1);
    expect(line.contains(el.querySelector('[data-testid="field-assist-open"]'))).toBe(true);
    expect(line.querySelector('[aria-label^="Expand editor"]')).toBeTruthy();
    expect(line.querySelector('codemirror')).toBeNull();
    expect(line.className).not.toContain('absolute');
  });

  it('opens a JSON body full size from the buttons above it', async () => {
    await openStep({ identifier: 'b', group: 'api', name: 'request', params: { url: 'https://x.test', method: 'POST', body: { a: 1 } } });
    const body = document.body.querySelector('[data-field-assist="body"]')!;
    body.querySelector<HTMLElement>('[title="Raw JSON"]')!.click();
    await settle();
    const expand = body.querySelectorAll<HTMLElement>('[aria-label^="Expand editor"]');
    expect(expand).toHaveLength(1);
    expand[0].click();
    await settle();
    expect(byId('field-assist-open-expanded')).toBeTruthy();
  });

  it('names the icon buttons on hover, and the {} menu still opens', async () => {
    const button = (label: string) => document.body.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
    const hover = async (el: HTMLElement) => {
      el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
      await new Promise((resolve) => setTimeout(resolve, 350));
      await settle();
      return document.body.querySelector('[data-slot="tooltip-content"]')?.textContent ?? '';
    };
    const scriptStep = await openStep(script());
    expect(await hover(button('Run script'))).toContain('Run script');
    scriptStep.unmount();
    await openStep({ identifier: 't', group: 'string', name: 'template', params: { content: 'Hi' } });
    expect(await hover(button('Insert reference'))).toContain('Insert reference');
    button('Insert reference').dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    await settle();
    expect(document.body.querySelector('[role="menu"]')!.textContent).toContain('data');
  });

  it('sends the one field, with the small model', async () => {
    await openStep(script());
    await click('field-assist-open');
    const { payload } = await ask('turn it into an array');
    expect(payload.model).toBe('claude-haiku-5-5');
    expect(payload.request).toMatchObject({
      prompt: 'turn it into an array',
      kind: 'script',
      value: 'return data;',
      field: { name: 'code' },
      step: { identifier: 's1', group: 'script', name: 'runScript' },
    });
    expect(payload.request.variables).toContainEqual({ name: 'data.rows', type: 'array' });
  });

  it('uses the model set for single fields, and the main one behind a base URL', async () => {
    const settings = useSettingsStore();
    settings.settings = { ...settings.settings, agent_anthropic_field_model: 'mine' } as any;
    await openStep(script());
    await click('field-assist-open');
    expect((await ask('x')).payload.model).toBe('mine');
    await click('field-assist-cancel');
    settings.settings = { agent_provider: 'openai', agent_openai_api_key: 'k', agent_openai_base_url: 'http://proxy', agent_openai_model: 'house', agent_mcp_token: 't' } as any;
    await settle();
    expect((await ask('x')).payload.model).toBe('house');
  });

  it('applies to the field, undoes it, and saves nothing by itself', async () => {
    const step = script();
    const wrapper = await openStep(step);
    await click('field-assist-open');
    const { correlationId } = await ask('array');
    await reply(correlationId, { phase: 'field_value', value: 'return [data];', note: 'All good' });
    expect(byId('field-assist-note')!.textContent).toBe('All good');
    expect(byId('field-assist')!.textContent).toContain('return [data];');
    await click('field-assist-apply');
    expect(byId('field-assist-applied')).toBeTruthy();
    expect(step.params.code).toBe('return data;');
    await click('field-assist-undo');
    expect(byId('field-assist-applied')).toBeNull();

    const again = await ask('array');
    expect(again.payload.request.value).toBe('return data;');
    await reply(again.correlationId, { phase: 'field_value', value: 'return [data];' });
    await click('field-assist-apply');
    expect(wrapper.emitted('handleSave')).toBeUndefined();
    document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(step.params.code).toBe('return [data];');
  });

  it('says what to add to Context by key and value, also after a follow-up', async () => {
    await openStep(script());
    await click('field-assist-open');
    const first = await ask('add myPass');
    expect(first.payload.request.language).toBe('English');
    await reply(first.correlationId, { phase: 'field_value', value: 'return [data, myPass];', context: { myPass: '{= myPass =}' } });
    const shown = () => [...byId('field-assist-context')!.querySelectorAll('dt, dd')].map((el) => el.textContent);
    expect(shown()).toEqual(['Key', 'myPass', 'Value', '{= myPass =}']);
    const second = await ask('swap them');
    await reply(second.correlationId, { phase: 'field_value', value: 'return [myPass, data];' });
    expect(shown()).toEqual(['Key', 'myPass', 'Value', '{= myPass =}']);
    const third = await ask('drop it again');
    await reply(third.correlationId, { phase: 'field_value', value: 'return [data];' });
    expect(byId('field-assist-context')).toBeNull();
  });

  const withPass = { phase: 'field_value', value: 'return [data, myPass];', context: { myPass: '{= myPass =}' } };
  const save = async () => {
    document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
  };

  it('applies the code and Context together, and a later edit of Context keeps both', async () => {
    const step = script();
    step.params.context = { data: '{= data =}', limit: 5 };
    await openStep(step);
    await click('field-assist-open');
    await reply((await ask('add myPass')).correlationId, withPass);
    expect(byId('field-assist-context')!.textContent).toContain('Apply also adds this to Context');
    await click('field-assist-apply');
    expect(byId('field-assist-applied')!.textContent).toContain('and to Context');
    const keys = [...document.body.querySelectorAll<HTMLInputElement>('input[placeholder="Key"]')];
    expect(keys.map((input) => input.value)).toEqual(['data', 'limit', 'myPass']);
    await save();
    expect(step.params).toMatchObject({ code: 'return [data, myPass];', context: { data: '{= data =}', limit: 5, myPass: '{= myPass =}' } });
  });

  it('keeps the added entry when Context is edited by hand afterwards', async () => {
    const step = script();
    await openStep(step);
    await click('field-assist-open');
    await reply((await ask('add myPass')).correlationId, withPass);
    await click('field-assist-apply');
    const first = document.body.querySelector<HTMLInputElement>('input[placeholder="Key"]')!;
    first.value = 'rows';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(byId('field-assist-applied')).toBeNull();
    await save();
    expect(step.params.context).toEqual({ rows: '{= data =}', myPass: '{= myPass =}' });
  });

  it('undoes the code and Context together', async () => {
    const step = script();
    step.params.context = { data: '{= data =}', limit: 5 };
    await openStep(step);
    await click('field-assist-open');
    await reply((await ask('add myPass')).correlationId, withPass);
    await click('field-assist-apply');
    await click('field-assist-undo');
    await save();
    expect(step.params).toMatchObject({ code: 'return data;' });
    expect(step.params.context).toEqual({ data: '{= data =}', limit: 5 });
  });

  it('can add only to Context, and says so when Context holds a variable', async () => {
    const step = script();
    const wrapper = await openStep(step);
    await click('field-assist-open');
    await reply((await ask('pass more')).correlationId, { phase: 'field_value', value: 'return data;', context: { data2: '{= x =}' } });
    // Not used by the script, so not added.
    expect(byId('field-assist-context')).toBeNull();
    wrapper.unmount();

    const missing = { ...script(), params: { code: 'return myPass;' } as any };
    const second = await openStep(missing);
    await click('field-assist-open');
    const only = { phase: 'field_value', value: 'return myPass;', context: { myPass: '{= myPass =}' } };
    await reply((await ask('fix it')).correlationId, only);
    await click('field-assist-apply');
    await save();
    expect(missing.params.context).toEqual({ myPass: '{= myPass =}' });
    second.unmount();

    await openStep({ ...script(), params: { code: 'return 1;', context: '{= data =}' } as any });
    await click('field-assist-open');
    await reply((await ask('add myPass')).correlationId, withPass);
    expect(byId('field-assist-context')!.textContent).toContain('Context holds a variable');
    await click('field-assist-apply');
    expect(byId('field-assist-applied')!.textContent).not.toContain('and to Context');
  });

  it('builds a follow-up on the rewrite on screen, and drops a canceled answer', async () => {
    await openStep(script());
    await click('field-assist-open');
    const first = await ask('array');
    await reply(first.correlationId, { phase: 'field_value', value: 'return [data];' });
    const second = await ask('sorted');
    expect(second.payload.request.pending).toEqual({ prompt: 'array', value: 'return [data];' });
    await click('field-assist-cancel');
    await reply(second.correlationId, { phase: 'field_value', value: 'return "late";' });
    expect(byId('field-assist')!.textContent).not.toContain('late');
    expect(byId('field-assist')!.textContent).toContain('return [data];');
  });

  it('shows what went wrong and keeps the request', async () => {
    await openStep(script());
    await click('field-assist-open');
    const { correlationId } = await ask('array');
    await reply(correlationId, { phase: 'error', error: 'Not valid JavaScript' });
    expect(byId('field-assist')!.querySelector('[role="alert"]')!.textContent).toBe('Not valid JavaScript');
    expect(document.body.querySelector<HTMLInputElement>('[data-field-assist-prompt]')!.value).toBe('array');
  });

  it('Escape closes the box, not the window', async () => {
    const wrapper = await openStep(script());
    await click('field-assist-open');
    document.body
      .querySelector('[data-field-assist-prompt]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(byId('field-assist')).toBeNull();
    expect(wrapper.emitted('update:open')).toBeUndefined();
  });

  it('shows the same panel in the full-size editor, and brings it back', async () => {
    const step = script();
    await openStep(step);
    await click('field-assist-open');
    const { correlationId } = await ask('array');
    const expand = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Expand editor'))!;
    expand.click();
    await settle();
    const full = () => byId('field-assist-open-expanded')?.closest('[role="dialog"]');
    expect(full()!.contains(byId('field-assist'))).toBe(true);
    // Asked under the field, answered here.
    await reply(correlationId, { phase: 'field_value', value: 'return [data];' });
    expect(document.body.querySelectorAll('[data-testid="field-assist"]')).toHaveLength(1);
    await click('field-assist-apply');
    expect(full()!.contains(byId('field-assist-undo'))).toBe(true);

    [...full()!.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Close')!.click();
    await settle();
    expect(document.body.querySelector('[data-field-assist="code"]')!.contains(byId('field-assist-undo'))).toBe(true);
    await click('field-assist-undo');
    expect(byId('field-assist-applied')).toBeNull();
  });

  it('opens and closes from the full-size editor, where Escape closes only the panel', async () => {
    await openStep(script());
    [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Expand editor'))!.click();
    await settle();
    await click('field-assist-open-expanded');
    document.body
      .querySelector('[data-field-assist-prompt]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(byId('field-assist')).toBeNull();
    expect(byId('field-assist-open-expanded')).toBeTruthy();
  });

  it('rewrites a JSON body, keeping types and the real password', async () => {
    const step = { identifier: 'r', group: 'api', name: 'request', params: { url: 'https://x.test', method: 'POST', body: { password: 'hunter2', count: 5 } } as any };
    await openStep(step);
    document.body.querySelector<HTMLElement>('[data-field-assist="body"] [data-testid="field-assist-open"]')!.click();
    await settle();
    const { correlationId, payload } = await ask('six');
    expect(JSON.stringify(payload)).not.toContain('hunter2');
    await reply(correlationId, { phase: 'field_value', value: '{"password":"[hidden]","count":6}' });
    await click('field-assist-apply');
    document.body.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await settle();
    expect(step.params.body).toEqual({ password: 'hunter2', count: 6 });
  });
});

describe('Open in Assistant', () => {
  function builder(workflow: any) {
    const apply = vi.fn((next: any) => {
      workflow.value = next;
      return 'applied' as const;
    });
    useAgentStore().registerContext({
      summary: () => ({ kind: 'workflow', identifier: 'w', name: 'Work' }),
      build: async () => ({ kind: 'workflow', workflow: { identifier: 'w', name: 'Work', yaml: 'x' } }),
      snapshot: () => JSON.parse(JSON.stringify(workflow.value)),
      apply,
    });
    return apply;
  }

  it('goes on in the panel with the rewrite as a change to the workflow', async () => {
    const secret = { identifier: 'z', group: 'ssh', name: 'exec', params: { password: 'hunter2' } };
    const workflow = { value: { name: 'Work', pipeline: { variables: [], actions: [secret, script()] } } };
    const apply = builder(workflow);
    const wrapper = await openStep(script());
    await click('field-assist-open');
    const { correlationId } = await ask('array');
    await reply(correlationId, { phase: 'field_value', value: 'return [data];' });
    await click('field-assist-handoff');

    expect(wrapper.emitted('update:open')).toEqual([[false]]);
    const agent = useAgentStore();
    expect(agent.sidebarOpen).toBe(true);
    const turn = agent.turns.at(-1)!;
    expect(turn).toMatchObject({ phase: 'change', context: { identifier: 'w' } });
    expect(turn.prompt).toContain('Step 2');
    expect(JSON.stringify(turn.change)).not.toContain('hunter2');
    await agent.applyChange(turn.id);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(workflow.value.pipeline.actions.map((s: any) => s.params)).toEqual([
      { password: 'hunter2' },
      { code: 'return [data];', context: { data: '{= data =}' } },
    ]);
  });

  it('takes the Context entries along to the panel', async () => {
    const workflow = { value: { name: 'Work', pipeline: { variables: [], actions: [script()] } } };
    builder(workflow);
    await openStep(script());
    await click('field-assist-open');
    await reply((await ask('add myPass')).correlationId, { phase: 'field_value', value: 'return [data, myPass];', context: { myPass: '{= myPass =}' } });
    await click('field-assist-handoff');
    const agent = useAgentStore();
    await agent.applyChange(agent.turns.at(-1)!.id);
    expect(workflow.value.pipeline.actions[0].params).toEqual({
      code: 'return [data, myPass];',
      context: { data: '{= data =}', myPass: '{= myPass =}' },
    });
  });

  it('is not offered for a step that was never saved', async () => {
    builder({ value: { name: 'Work', pipeline: { actions: [script()] } } });
    await openStep(script(), { isNew: true });
    await click('field-assist-open');
    const { correlationId } = await ask('array');
    await reply(correlationId, { phase: 'field_value', value: 'return [data];' });
    expect(byId('field-assist-handoff')).toBeNull();
  });
});
