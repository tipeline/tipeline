// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { i18n } from '@/i18n';
import TaskVariablesPanel from '@/components/task/TaskVariablesPanel.vue';
import { buildGlobalUsageIndex } from '@/utils/variableUsage';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));

describe('buildGlobalUsageIndex', () => {
  it('counts each step once per global it reads or writes, nested steps too', () => {
    const actions = [
      { identifier: 'a', group: 'http', name: 'request', params: { url: '{{ _global.baseUrl }}/x/{{ _global.baseUrl }}' } },
      { identifier: 'b', group: 'http', name: 'request', destination: '_global.token', params: { body: '{= _global.payload =}' } },
      {
        identifier: 'c',
        group: 'flow',
        name: 'if',
        params: {
          actions: [{ identifier: 'd', group: 'variable', name: 'set', params: { name: '_global.counter', value: '{{ _global.baseUrl }}' } }],
        },
      },
      { identifier: 'e', group: 'http', name: 'request', destination: 'local', params: { url: '{{ local }} _global.notInToken' } },
    ];
    const index = buildGlobalUsageIndex(actions);
    expect(index.get('baseUrl')?.map((l) => l.actionIdentifier)).toEqual(['a', 'd']);
    expect(index.get('token')).toHaveLength(1);
    expect(index.get('payload')).toHaveLength(1);
    expect(index.get('counter')).toHaveLength(1);
    expect(index.has('notInToken')).toBe(false);
    expect(index.has('local')).toBe(false);
    expect(buildGlobalUsageIndex(undefined).size).toBe(0);
  });
});

describe('TaskVariablesPanel tabs', () => {
  const globals = [
    { name: 'unused', type: 'string', value: '1' },
    { name: 'apiKey', type: 'string', value: '2' },
  ];
  const actions = [{ group: 'http', name: 'request', params: { url: '{{ _global.apiKey }}' } }];
  const mountPanel = (props: Record<string, unknown> = {}) =>
    mount(TaskVariablesPanel, {
      props: { modelValue: [{ name: 'local', type: 'string' }], globalVariables: globals, actions, ...props },
      global: {
        plugins: [i18n, createPinia()],
        stubs: {
          GlobalVariableDialog: true,
          Tooltip: { template: '<div><slot /></div>' },
          TooltipTrigger: { template: '<div><slot /></div>' },
          TooltipContent: true,
        },
      },
    });
  const tabButton = (w: ReturnType<typeof mountPanel>, label: string) =>
    w.findAll('[role="group"] button').find((b) => b.text().startsWith(label))!;

  beforeEach(() => localStorage.clear());

  it('starts on Workflow with counts on both tabs', () => {
    const w = mountPanel();
    expect(tabButton(w, 'Workflow').attributes('aria-pressed')).toBe('true');
    expect(tabButton(w, 'Workflow').text()).toContain('1');
    expect(tabButton(w, 'Global').text()).toContain('2');
    expect(w.text()).toContain('local');
    expect(w.text()).not.toContain('apiKey');
  });

  it('lists the globals this workflow uses first, under headings', async () => {
    const w = mountPanel();
    await tabButton(w, 'Global').trigger('click');
    const text = w.text();
    expect(text).toContain('Used in this workflow');
    expect(text).toContain('Other globals');
    expect(text.indexOf('apiKey')).toBeLessThan(text.indexOf('unused'));
  });

  it('skips headings when every global is in one group', async () => {
    const w = mountPanel({ actions: [] });
    await tabButton(w, 'Global').trigger('click');
    expect(w.text()).not.toContain('Used in this workflow');
    expect(w.text()).not.toContain('Other globals');
  });

  it('remembers the last tab, but debugging always opens on Workflow', async () => {
    const first = mountPanel();
    await tabButton(first, 'Global').trigger('click');
    await nextTick();
    expect(tabButton(mountPanel(), 'Global').attributes('aria-pressed')).toBe('true');
    expect(tabButton(mountPanel({ isDebug: true }), 'Workflow').attributes('aria-pressed')).toBe('true');
  });

  it('newVariable opens the form for the open tab', async () => {
    const w = mountPanel();
    const vm = w.vm as any;
    vm.newVariable();
    expect(w.emitted('update:showNew')?.[0]).toEqual([true]);
    expect(vm.isGlobalFormOpen).toBe(false);
    await tabButton(w, 'Global').trigger('click');
    vm.newVariable();
    expect(vm.isGlobalFormOpen).toBe(true);
    expect(vm.globalFormMode).toBe('create');
  });
});
