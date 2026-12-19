// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { reactive } from 'vue';
import { i18n } from '@/i18n';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn() }));
vi.mock('@/utils/detachedWindows', () => ({
  openInWindow: vi.fn(),
  windowPaths: { run: (t: string, p: string) => `/window/runs/${t}/${p}` },
}));

import RunsWidget from '@/components/app/widgets/RunsWidget.vue';
import { APP_RUNTIME } from '@/components/app/appRuntimeKey';
import { invokeCore } from '@/utils/invoke';
import { openInWindow } from '@/utils/detachedWindows';
import { notifyApprovalDecided } from '@/composables/useRunChanges';
import { useStreamStore } from '@/store/stream';

const now = Date.now();
const iso = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
const RUNS = [
  { pipelineIdentifier: 'p-3', taskIdentifier: 'wf', workflow: 'sync', workflowName: 'Sync', status: 'running', startedAt: iso(30), finishedAt: null, trigger: { type: 'app', name: 'Billing' }, message: null },
  { pipelineIdentifier: 'p-2', taskIdentifier: 'wf', workflow: 'sync', workflowName: 'Sync', status: 'failed', startedAt: iso(7200), finishedAt: iso(7195), trigger: { type: null, name: null }, message: 'Disk full' },
];

function mountRuns(props: Record<string, unknown> = {}, editable = false) {
  const runnables = reactive<Record<string, any>>({});
  const pinia = createPinia();
  setActivePinia(pinia);
  const w = mount(RunsWidget, {
    props: { props, componentId: 'history', editable },
    global: {
      plugins: [i18n, pinia],
      provide: { [APP_RUNTIME as symbol]: { appIdentifier: () => 'app-1', pageId: () => 'p', runnables } },
    },
  });
  return { w, runnables };
}

afterEach(() => vi.mocked(invokeCore).mockReset());

describe('RunsWidget', () => {
  it("asks core for the app's runs (only the filters set) and lists them", async () => {
    vi.mocked(invokeCore).mockResolvedValue(RUNS);
    const { w } = mountRuns({ workflows: ['sync'], statuses: [], limit: 5 });
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledWith('appRunsList', { appIdentifier: 'app-1', workflows: ['sync'], statuses: undefined, limit: 5 });
    const rows = w.findAll('li[data-status]');
    expect(rows.map((r) => r.attributes('data-status'))).toEqual(['running', 'failed']);
    expect(rows[0].text()).toContain('App · Billing');
    expect(rows[0].text()).toContain('just now');
    expect(rows[1].text()).toContain('Disk full');
    expect(rows[1].text()).toContain('2 hours ago');
    expect(rows[1].text()).toContain('5s');
    expect(w.text()).toContain('1 active');
    w.unmount();
  });

  it('a row click fires rowClick with the run; open opens it in its own window', async () => {
    vi.mocked(invokeCore).mockResolvedValue(RUNS);
    const { w } = mountRuns();
    await flushPromises();
    await w.findAll('li[data-status]')[1].trigger('click');
    expect(w.emitted('event')![0]).toEqual(['rowClick', { selectedRun: RUNS[1] }]);
    await w.findAll('button[aria-label="Open the run"]')[1].trigger('click');
    expect(openInWindow).toHaveBeenCalledWith('/window/runs/wf/p-2', 'Sync');
    // only the running run can be canceled
    expect(w.findAll('li[data-status]')[0].find('button[aria-label*="ancel"], [title*="ancel"]').exists()).toBe(true);
    w.unmount();
  });

  it('refreshes when a run started from the page begins or ends', async () => {
    vi.mocked(invokeCore).mockResolvedValue([]);
    const { w, runnables } = mountRuns();
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(1);
    expect(w.text()).toContain('No runs yet');
    runnables.save = { isRunning: true };
    await flushPromises();
    runnables.save = { isRunning: false };
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(3);
    w.unmount();
  });

  const waiting = { ...RUNS[0], pipelineIdentifier: 'p-4', status: 'paused' };
  const resumed = { ...waiting, status: 'running' };
  const streamEvent = (type: string, pipelineIdentifier: string) => ({
    type: type as any,
    correlationId: 'c',
    taskIdentifier: 'wf',
    pipelineIdentifier,
    timestamp: Date.now(),
  });

  it('polls a waiting run quickly, like a running one', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(invokeCore).mockResolvedValue([waiting]);
      const { w } = mountRuns();
      await flushPromises();
      expect(invokeCore).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(3000);
      expect(invokeCore).toHaveBeenCalledTimes(2);
      w.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes right away when an approval is decided in this window', async () => {
    vi.mocked(invokeCore).mockResolvedValueOnce([waiting]).mockResolvedValue([resumed]);
    const { w } = mountRuns();
    await flushPromises();
    expect(w.get('li[data-status]').attributes('data-status')).toBe('paused');
    notifyApprovalDecided();
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(2);
    expect(w.get('li[data-status]').attributes('data-status')).toBe('running');
    w.unmount();
  });

  it('refreshes when a listed waiting run moves on (decided in another window or client)', async () => {
    vi.mocked(invokeCore).mockResolvedValueOnce([waiting, RUNS[0]]).mockResolvedValue([resumed, RUNS[0]]);
    const { w } = mountRuns();
    await flushPromises();
    const stream = useStreamStore();
    // Progress of a run already shown running, or of runs not listed, waits for the poll.
    stream.addEvent(streamEvent('action', 'p-3'));
    stream.addEvent(streamEvent('action', 'other'));
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(1);
    stream.addEvent(streamEvent('action', 'p-4'));
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(2);
    expect(w.findAll('li[data-status]')[0].attributes('data-status')).toBe('running');
    // A listed run ending shows at once.
    stream.addEvent(streamEvent('end_all', 'p-3'));
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(3);
    w.unmount();
  });

  it('a refresh asked for mid-load runs once that load is done', async () => {
    let finish!: (v: unknown) => void;
    vi.mocked(invokeCore)
      .mockImplementationOnce(() => new Promise((r) => (finish = r)))
      .mockResolvedValue([resumed]);
    const { w } = mountRuns();
    notifyApprovalDecided();
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(1);
    finish([waiting]);
    await flushPromises();
    expect(invokeCore).toHaveBeenCalledTimes(2);
    expect(w.get('li[data-status]').attributes('data-status')).toBe('running');
    w.unmount();
  });

  it('the builder shows sample runs without asking core', () => {
    const { w } = mountRuns({}, true);
    expect(invokeCore).not.toHaveBeenCalled();
    expect(w.findAll('li[data-status]').length).toBe(3);
    w.unmount();
  });
});
