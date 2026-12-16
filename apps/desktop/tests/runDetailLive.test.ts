// @vitest-environment happy-dom
// The run page while a run goes on: the step it's on spins and is highlighted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn(async () => []) }));

import { i18n } from '@/i18n';
import { useStreamStore } from '@/store/stream';
import TaskHistoryDetailTab from '@/components/task/TaskHistoryDetailTab.vue';

const PIPE = 'p-1';
const source = {
  pipeline: {
    actions: [
      { identifier: 'a1', group: 'system', name: 'message', params: { text: 'hi' } },
      { identifier: 'w', group: 'flow', name: 'wait', params: { timeout: 3000 } },
      {
        identifier: 'loop',
        group: 'flow',
        name: 'simpleLoop',
        params: {
          actions: [
            { identifier: 'b1', group: 'system', name: 'message', params: {} },
            { identifier: 'b2', group: 'flow', name: 'wait', params: { timeout: 1000 } },
          ],
        },
      },
      { identifier: 'a4', group: 'system', name: 'message', params: {} },
    ],
  },
};

// As Core has it a moment into the run: the first step running.
const detail = {
  identifier: PIPE,
  status: 'running',
  started_at: new Date(1000).toISOString(),
  source: JSON.stringify(source),
  variables: [],
  children: [],
  metadata: {},
  actions: [
    { identifier: 'a1', status: 'running', started_at: new Date(1000).toISOString(), block_id: 1 },
    { identifier: 'w', status: 'pending', block_id: 1 },
    { identifier: 'loop', status: 'pending', block_id: 1 },
    { identifier: 'a4', status: 'pending', block_id: 1 },
  ],
};

let clock = 2000;
function push(type: string, data: any = {}) {
  clock += 100;
  useStreamStore().addEvent({
    type: type as any,
    correlationId: 'c',
    taskIdentifier: 'wf',
    pipelineIdentifier: PIPE,
    timestamp: clock,
    data: { pipelineIdentifier: PIPE, ...data },
  });
}

async function mountPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/tasks/:tid/pipelines/:pipelineId', name: 'PipelineDetail', component: TaskHistoryDetailTab }],
  });
  await router.push(`/tasks/wf/pipelines/${PIPE}`);
  const wrapper = mount(TaskHistoryDetailTab, { global: { plugins: [i18n, router] } });
  await flushPromises();
  return wrapper;
}

const row = (wrapper: any, key: string) => wrapper.find(`[data-testid="run-step-row"][data-step="${key}"]`);
const dot = (wrapper: any, key: string) => row(wrapper, key).find('[data-status]').attributes('data-status');
const currentRows = (wrapper: any) =>
  wrapper.findAll('[data-testid="run-step-row"][data-current]').map((r: any) => r.attributes('data-step'));

describe('run page, live', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    (window as any).ipcRenderer = {
      invoke: vi.fn(async (channel: string) => (channel.toLowerCase().includes('detail') ? detail : null)),
      on: vi.fn(),
      off: vi.fn(),
    };
  });

  it('spins and highlights the step the run is on, top level and inside a loop', async () => {
    const wrapper = await mountPage();
    expect(dot(wrapper, 'a1')).toBe('running');
    expect(currentRows(wrapper)).toEqual(['a1']);

    push('start');
    push('action', { identifier: 'a1', result: null });
    await flushPromises();
    expect(dot(wrapper, 'a1')).toBe('completed');
    expect(dot(wrapper, 'w')).toBe('running');
    expect(currentRows(wrapper)).toEqual(['w']);

    push('action', { identifier: 'w', result: null });
    push('action', { identifier: 'b1', result: null });
    await flushPromises();
    expect(currentRows(wrapper)).toEqual(['b2']);
  });

  it('keeps going after waiting for an approval (a paused end, then a new start)', async () => {
    const wrapper = await mountPage();
    push('start');
    push('action', { identifier: 'a1', result: null });
    // The next step asks for approval: the job ends, the run waits.
    push('end', { status: 'paused' });
    await flushPromises();

    // Approved: the same run starts again and carries on from the step that waited.
    push('start');
    await flushPromises();
    expect(dot(wrapper, 'w')).toBe('running');
    expect(currentRows(wrapper)).toEqual(['w']);

    push('action', { identifier: 'w', result: null });
    await flushPromises();
    expect(dot(wrapper, 'w')).toBe('completed');
    expect(dot(wrapper, 'loop')).toBe('running');
    expect(currentRows(wrapper)).toEqual(['loop']);
  });
});
