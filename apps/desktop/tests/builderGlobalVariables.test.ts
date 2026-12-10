// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { i18n } from '@/i18n';
import TemplateField from '@/components/ui/auto-form/TemplateField.vue';
import TaskVariablesPanel from '@/components/task/TaskVariablesPanel.vue';
import { globalVariableWrites } from '@/utils/variableUsage';
import { GLOBAL_VARIABLE_CATALOG, findGlobalReferences } from '@/utils/globalVariableCatalog';
import { findVariableReferenceTokens } from '@/utils/templateReferences';
import { moveVariableToGlobal } from '@/utils/variableToGlobal';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));

describe('globalVariableWrites', () => {
  it('collects globals written by a destination or a Set variable step, nested ones too', () => {
    const actions = [
      { group: 'http', name: 'request', destination: '_global.token', params: {} },
      { group: 'http', name: 'request', destination: 'local', params: {} },
      {
        group: 'flow',
        name: 'if',
        params: { actions: [{ group: 'variable', name: 'set', params: { name: '_global.counter', value: 1 } }] },
      },
      { group: 'variable', name: 'set', params: { name: 'notGlobal', value: 1 } },
    ];
    expect([...globalVariableWrites(actions)].sort()).toEqual(['counter', 'token']);
    expect(globalVariableWrites(undefined).size).toBe(0);
  });
});

describe('findGlobalReferences', () => {
  it('finds _global names inside template and value tokens, with their positions', () => {
    const text = 'a {{ _global.apiKey }} b {= _global.list[0].id =} {{ other }} _global.notInToken';
    const refs = findGlobalReferences(text, findVariableReferenceTokens(text));
    expect(refs.map((r) => r.name)).toEqual(['apiKey', 'list']);
    expect(text.slice(refs[0].from, refs[0].to)).toBe('_global.apiKey');
  });
});

describe('TemplateField missing globals', () => {
  const catalog = (known: string[] | null) => ({
    knownNames: computed(() => (known ? new Set(known) : null)),
    existingNames: computed(() => known ?? []),
    refresh: vi.fn(),
  });
  const mountField = (value: string, provided: ReturnType<typeof catalog> | null) =>
    mount(TemplateField, {
      props: { modelValue: value },
      global: {
        plugins: [i18n, createPinia()],
        provide: { taskVariables: ref([]), ...(provided ? { [GLOBAL_VARIABLE_CATALOG as symbol]: provided } : {}) },
      },
    });
  const hint = 'Create it';

  it('offers to create a global the field reads that does not exist', () => {
    const w = mountField('{{ _global.apiKey }} {{ _global.baseUrl }}', catalog(['baseUrl']));
    expect(w.text()).toContain('No global variable named "apiKey"');
    expect(w.text()).not.toContain('"baseUrl"');
    expect(w.findAll('button').filter((b) => b.text() === hint)).toHaveLength(1);
  });

  it('checks nothing while the list loads, or outside the builder', () => {
    expect(mountField('{{ _global.apiKey }}', catalog(null)).text()).not.toContain(hint);
    expect(mountField('{{ _global.apiKey }}', null).text()).not.toContain(hint);
  });
});

describe('moveVariableToGlobal', () => {
  it('rewrites reads and writes of the variable, nested steps too, and nothing else', () => {
    const actions = [
      {
        group: 'http',
        name: 'request',
        destination: 'apiKey',
        params: { url: 'https://x/{{ apiKey }}?q={{ apiKeys }}&{{ order.apiKey }}', headers: { a: '{= apiKey =}', b: 'apiKey' } },
      },
      {
        group: 'flow',
        name: 'if',
        params: {
          firstOperand: '{{ apiKey | upcase }}',
          actions: [
            { group: 'variable', name: 'set', params: { name: 'apiKey', value: '{% if apiKey == "apiKey" %}x{% endif %}' } },
          ],
        },
      },
    ];
    const { actions: out, blockedBy } = moveVariableToGlobal(actions, 'apiKey', 'key');
    expect(blockedBy).toEqual([]);
    expect(out[0].destination).toBe('_global.key');
    expect(out[0].params.url).toBe('https://x/{{ _global.key }}?q={{ apiKeys }}&{{ order.apiKey }}');
    expect(out[0].params.headers).toEqual({ a: '{= _global.key =}', b: 'apiKey' });
    expect(out[1].params.firstOperand).toBe('{{ _global.key | upcase }}');
    expect(out[1].params.actions[0].params).toEqual({
      name: '_global.key',
      value: '{% if _global.key == "apiKey" %}x{% endif %}',
    });
    // The input is left as it was.
    expect(actions[0].destination).toBe('apiKey');
  });

  it('reports a loop step that fills the variable in', () => {
    const actions = [{ group: 'flow', name: 'forEachLoop', params: { currentItem: 'row', array: '{= rows =}', actions: [] } }];
    expect(moveVariableToGlobal(actions, 'row', 'row').blockedBy).toHaveLength(1);
  });
});

describe('TaskVariablesPanel copy / move to global', () => {
  const variable = { name: 'apiKey', type: 'string', value: 'abc', visibility: 'private' };
  const mountPanel = (actions: any[] = []) =>
    mount(TaskVariablesPanel, {
      props: { modelValue: [variable, { name: 'other', type: 'string' }], globalVariables: [], actions },
      global: {
        plugins: [i18n, createPinia()],
        stubs: { GlobalVariableDialog: true, Tooltip: true, TooltipTrigger: true, TooltipContent: true },
      },
    });

  it('copy leaves the workflow as it is', async () => {
    const w = mountPanel();
    const vm = w.vm as any;
    vm.openToGlobal(variable, 'copy');
    expect(vm.globalFormData).toMatchObject({ name: 'apiKey', type: 'string', value: 'abc' });
    vm.onGlobalVariableSaved({ name: 'apiKey' });
    await flushPromises();
    expect(w.emitted('update:modelValue')).toBeFalsy();
    expect(w.emitted('update:actions')).toBeFalsy();
    expect(w.emitted('globalsChanged')).toBeTruthy();
  });

  it('move points the steps at the global and removes the workflow variable', async () => {
    const w = mountPanel([{ group: 'string', name: 'x', params: { text: '{{ apiKey }}' } }]);
    const vm = w.vm as any;
    vm.openToGlobal(variable, 'move');
    vm.onGlobalVariableSaved({ name: 'sharedKey' });
    await flushPromises();
    expect((w.emitted('update:actions')?.[0]?.[0] as any[])[0].params.text).toBe('{{ _global.sharedKey }}');
    expect(w.emitted('update:modelValue')?.[0]?.[0]).toEqual([{ name: 'other', type: 'string' }]);
    expect(w.emitted('save')).toBeTruthy();
  });

  it('move refuses a variable a loop fills in', () => {
    const w = mountPanel([{ group: 'flow', name: 'forEachLoop', params: { currentItem: 'apiKey', actions: [] } }]);
    const vm = w.vm as any;
    vm.openToGlobal(variable, 'move');
    expect(vm.isGlobalFormOpen).toBe(false);
  });
});

describe('TemplateField missing workflow variables', () => {
  it('offers Create it in the step dialog and registers the variable for Save', async () => {
    const register = vi.fn();
    const w = mount(TemplateField, {
      props: { modelValue: '{{ customer }} {{ _run.id }} {% for x in rows %}{{ x }}{% endfor %}' },
      global: {
        plugins: [i18n, createPinia()],
        provide: { taskVariables: ref([{ name: 'rows', type: 'array' }]), registerPendingVariable: register },
      },
    });
    const buttons = w.findAll('button').filter((b) => b.text() === 'Create it');
    expect(buttons).toHaveLength(1);
    (w.vm as any).onLocalCreated({ name: 'customer', type: 'string', value: '' });
    expect(register).toHaveBeenCalledWith('create:customer', 'customer', 'string', {
      name: 'customer',
      type: 'string',
      value: '',
    });
  });

  it('shows no Create it outside the step dialog', () => {
    const w = mount(TemplateField, {
      props: { modelValue: '{{ customer }}' },
      global: { plugins: [i18n, createPinia()], provide: { taskVariables: ref([]) } },
    });
    expect(w.text()).not.toContain('Create it');
  });
});
