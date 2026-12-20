// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { coreValidations, type AppSource } from '@tipeline/schemas';
import { i18n } from '@/i18n';
import AppWidget from '@/components/app/AppWidget.vue';
import DataAsOfIcon from '@/components/app/DataAsOfIcon.vue';
import { useBuilderStore } from '@/store/builderStore';
import { analyzeApp } from '@/utils/appProblems';

const icon = '[data-testid="app-data-as-of"]';
const mountIcon = (value: unknown) =>
  mount(DataAsOfIcon, { props: { value }, attachTo: document.body, global: { plugins: [i18n] } });

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('DataAsOfIcon', () => {
  it('says how old the data is, and keeps up as time passes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 3, 14, 45));
    const w = mountIcon(new Date(2026, 2, 3, 14, 5).toISOString());
    const label = () => w.find(icon).attributes('aria-label');
    expect(label()).toMatch(/^From 40 minutes ago · Mar 3, 2:05\sPM$/);

    vi.advanceTimersByTime(20 * 60_000);
    await nextTick();
    expect(label()).toMatch(/^From 1 hour ago · /);
    w.unmount();
  });

  it('takes epoch milliseconds, as a number or as text', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 3, 14, 45));
    const at = new Date(2026, 2, 3, 14, 44, 30).getTime();
    for (const value of [at, String(at)]) {
      const w = mountIcon(value);
      expect(w.find(icon).attributes('aria-label')).toMatch(/^From a moment ago · Mar 3/);
      w.unmount();
    }
  });

  it('shows the year when it is not this year', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 3, 14, 45));
    const w = mountIcon('2025-12-24T10:00:00');
    expect(w.find(icon).attributes('aria-label')).toContain('Dec 24, 2025');
    w.unmount();
  });

  it('shows nothing for a value that is not a date', () => {
    for (const value of ['', 'soon', null, undefined]) {
      const w = mountIcon(value);
      expect(w.find(icon).exists()).toBe(false);
      w.unmount();
    }
  });
});

describe('AppWidget — dataAsOf', () => {
  const text = (frame?: 'none') => ({
    id: 'note',
    type: 'text',
    name: 'Note',
    layout: { x: 0, y: 0, w: 4, h: 4 },
    ...(frame ? { frame } : {}),
    props: { content: 'Hello' },
    events: {},
  });
  const mountWidget = (props: Record<string, unknown>) =>
    mount(AppWidget, {
      props: { component: text() as any, props: { content: 'Hello' }, ...props },
      global: { plugins: [i18n] },
    });

  it('shows the clock when the data has a date, on any frame', () => {
    const w = mountWidget({ dataAsOf: Date.now() - 60 * 60_000 });
    expect(w.find(icon).exists()).toBe(true);
    const frameless = mountWidget({ component: text('none'), dataAsOf: Date.now() });
    expect(frameless.find(icon).exists()).toBe(true);
  });

  it('shows nothing without one, or in the builder', () => {
    expect(mountWidget({}).find(icon).exists()).toBe(false);
    expect(mountWidget({ dataAsOf: null }).find(icon).exists()).toBe(false);
    expect(mountWidget({ dataAsOf: Date.now(), editable: true }).find(icon).exists()).toBe(false);
  });
});

function source(dataAsOf?: string): AppSource {
  return {
    schemaVersion: 3,
    workflows: { report: { identifier: 'wf-report' } },
    state: { lastCheckAt: null },
    pages: [
      {
        id: 'p',
        name: 'P',
        showInMenu: true,
        events: { load: [{ type: 'run', runnable: 'report' }] },
        runnables: {
          report: {
            mode: 'run',
            workflow: 'report',
            trigger: 'manual',
            inputs: {},
            outputs: ['rows'],
            persist: false,
            onSuccess: [],
            onError: [],
          },
        },
        components: [
          {
            id: 'sales',
            type: 'table',
            name: 'Sales',
            layout: { x: 0, y: 0, w: 12, h: 20 },
            ...(dataAsOf !== undefined ? { dataAsOf } : {}),
            props: { data: '{= runnables.report.outputs.rows =}' },
            events: {},
          } as any,
        ],
      },
    ],
  } as AppSource;
}

describe('dataAsOf in the schema', () => {
  it('takes a binding, an ISO date or epoch milliseconds', () => {
    for (const value of ['{= runnables.report.cachedAt =}', '2026-03-03T14:05:00Z', 1772546700000]) {
      const parsed = coreValidations.appObject.parseAppSource(
        JSON.stringify(source(value as any))
      ) as AppSource;
      expect((parsed.pages[0].components[0] as any).dataAsOf).toBe(value);
    }
  });

  it('rejects anything else', () => {
    expect(() =>
      coreValidations.appObject.parseAppSource(JSON.stringify(source({ at: 1 } as any)))
    ).toThrow();
  });
});

describe('dataAsOf in the builder', () => {
  const catalog = new Map([
    ['wf-report', { name: 'Report', variables: [{ name: 'rows', type: 'array', visibility: 'public', output: true } as any] }],
  ]);

  it('checks its bindings like a prop', () => {
    expect(analyzeApp(source('{= runnables.report.cachedAt =}'), catalog)).toEqual([]);
    expect(analyzeApp(source('{= state.lastCheckAt =}'), catalog)).toEqual([]);
    const problems = analyzeApp(source('{= runnables.nope.cachedAt =}'), catalog);
    expect(problems).toEqual([
      expect.objectContaining({ componentId: 'sales', prop: 'dataAsOf' }),
    ]);
  });

  it('is set and cleared through updateComponent', () => {
    setActivePinia(createPinia());
    const store = useBuilderStore();
    store.source = source();
    store.selectedPageId = 'p';
    const component = () => (store.source as any).pages[0].components[0];

    store.updateComponent('sales', { dataAsOf: ' {= state.lastCheckAt =} ' });
    expect(component().dataAsOf).toBe('{= state.lastCheckAt =}');
    store.updateComponent('sales', { dataAsOf: '' });
    expect('dataAsOf' in component()).toBe(false);
  });

  it('follows a renamed runnable or component', () => {
    setActivePinia(createPinia());
    const store = useBuilderStore();
    const s = source('{= runnables.report.cachedAt =}');
    s.pages[0].components.push({
      id: 'stamp',
      type: 'text',
      name: 'Stamp',
      layout: { x: 0, y: 20, w: 4, h: 4 },
      dataAsOf: '{= sales.selectedRow.at =}',
      props: { content: 'x' },
      events: {},
    } as any);
    store.source = s;
    store.selectedPageId = 'p';

    store.saveRunnable('report', 'weekly', (store.source as any).pages[0].runnables.report);
    store.renameComponent('sales', 'salesTable');
    const [table, stamp] = (store.source as any).pages[0].components;
    expect(table.dataAsOf).toBe('{= runnables.weekly.cachedAt =}');
    expect(stamp.dataAsOf).toBe('{= salesTable.selectedRow.at =}');
  });
});
