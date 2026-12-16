// @vitest-environment happy-dom
// A run request that's refused or lost is said so: once, Run on a workflow's Overview did
// nothing at all (no run, no Core log line, no toast) and there was no telling where it went.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, nextTick } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';

const toastMock = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: toastMock }));
vi.mock('vue-sonner', () => ({ toast: toastMock }));

import { i18n } from '@/i18n';
import VariableForm from '@/components/forms/VariableForm.vue';
import { RUN_ANSWER_TIMEOUT_MS, useTaskExecution } from '@/composables/useTaskExecution';
import { failRefusedRequest, forwardStreamRequest, REFUSED_MESSAGE } from '../electron/main/utils/runRequests';

// The renderer's side of IPC: what the main process would push on a channel.
let listeners: Map<string, (event: any, msg: any) => void>;
let sent: any[];
function push(channel: string, msg: any) {
  listeners.get(channel)?.({}, msg);
}

beforeEach(() => {
  listeners = new Map();
  sent = [];
  (window as any).ipcRenderer = {
    on: vi.fn((channel: string, fn: any) => listeners.set(channel, fn)),
    off: vi.fn((channel: string) => listeners.delete(channel)),
    send: vi.fn((channel: string, payload: any) => sent.push({ channel, payload })),
  };
  Object.values(toastMock).forEach((fn) => fn.mockReset());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mountExecution() {
  let api!: ReturnType<typeof useTaskExecution>;
  mount(
    defineComponent({
      setup() {
        api = useTaskExecution();
        return () => null;
      },
    }),
    { global: { plugins: [i18n] } }
  );
  return api;
}

describe('a run request with no answer', () => {
  it('says so after the timeout, and lets Run be clicked again', async () => {
    vi.useFakeTimers();
    const run = mountExecution();
    run.executeTask('wf-1', { backup: '/b.sql.gz' });
    expect(sent[0].payload.payload.identifier).toBe('wf-1');
    expect(run.isRunning.value).toBe(true);

    vi.advanceTimersByTime(RUN_ANSWER_TIMEOUT_MS + 10);
    await nextTick();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    expect(toastMock.warning.mock.calls[0][0]).toBe(i18n.global.t('tasks.runNoAnswer'));
    expect(toastMock.warning.mock.calls[0][1].description).toContain(sent[0].payload.correlationId);
    expect(run.isRunning.value).toBe(false);
  });

  it('carries on when the run starts late', async () => {
    vi.useFakeTimers();
    const run = mountExecution();
    run.executeTask('wf-1');
    vi.advanceTimersByTime(RUN_ANSWER_TIMEOUT_MS + 10);
    await nextTick();

    const { correlationId } = sent[0].payload;
    push(`stream:${correlationId}`, { type: 'start', data: { pipelineIdentifier: 'p-1' } });
    await nextTick();
    expect(run.isRunning.value).toBe(true);
    expect(run.events.value.map((e) => e.type)).toEqual(['start']);
  });

  it('says nothing when the run starts in time', async () => {
    vi.useFakeTimers();
    const run = mountExecution();
    run.executeTask('wf-1');
    push(`stream:${sent[0].payload.correlationId}`, { type: 'start', data: { pipelineIdentifier: 'p-1' } });
    vi.advanceTimersByTime(RUN_ANSWER_TIMEOUT_MS * 2);
    await nextTick();
    expect(toastMock.warning).not.toHaveBeenCalled();
    expect(run.isRunning.value).toBe(true);
  });

  it("says when it waits for Core to connect, and doesn't count that as an answer", async () => {
    vi.useFakeTimers();
    const run = mountExecution();
    run.executeTask('wf-1');
    push(`stream:${sent[0].payload.correlationId}`, { type: 'queued' });
    await nextTick();
    expect(toastMock.info).toHaveBeenCalledWith(i18n.global.t('tasks.runQueued'));
    expect(run.events.value).toEqual([]);
    vi.advanceTimersByTime(RUN_ANSWER_TIMEOUT_MS + 10);
    await nextTick();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
  });

  it('shows a refusal from the main process like any refused run', async () => {
    const run = mountExecution();
    run.executeTask('wf-1');
    push(`stream:${sent[0].payload.correlationId}`, { type: 'error', error: REFUSED_MESSAGE });
    await nextTick();
    expect(toastMock.error).toHaveBeenCalledWith(i18n.global.t('tasks.taskFailed'), { description: REFUSED_MESSAGE });
    expect(run.isRunning.value).toBe(false);
  });
});

describe('the main process', () => {
  it('tells the request when it waits for Core to connect', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const notify = vi.fn();
    expect(forwardStreamRequest(() => 'queued', 'exec', { correlationId: 'c-1' }, notify)).toBe('queued');
    expect(notify).toHaveBeenCalledWith('stream:c-1', { type: 'queued', correlationId: 'c-1' });

    notify.mockClear();
    forwardStreamRequest(() => 'sent', 'exec', { correlationId: 'c-2' }, notify);
    expect(notify).not.toHaveBeenCalled();
  });

  it("fails a request Core refused, as a query and as a run, instead of leaving it unanswered", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const settle = vi.fn();
    const notify = vi.fn();
    expect(failRefusedRequest({ event: 'exec', correlationId: 'c-3' }, settle, notify)).toBe(true);
    expect(settle).toHaveBeenCalledWith('c-3', null, REFUSED_MESSAGE);
    expect(notify).toHaveBeenCalledWith('stream:c-3', { type: 'error', correlationId: 'c-3', error: REFUSED_MESSAGE });
    // A refused token names no request: nothing to fail.
    expect(failRefusedRequest({}, settle, notify)).toBe(false);
  });
});

describe('the input form refusing to submit', () => {
  it('names the fields to fix, including one that is not on the form', async () => {
    const wrapper = mount(VariableForm, {
      props: {
        fields: [
          { type: 'string', name: 'backup', label: 'Backup path', value: '', required: true, visibility: 'public' },
          { type: 'string', name: 'drushPath', label: 'Drush path', value: '', required: true, visibility: 'protected' },
          { type: 'string', name: 'siteUrl', label: 'Site URL', value: '', visibility: 'public' },
        ] as any,
      },
      global: { plugins: [i18n, createPinia()], stubs: { codemirror: true } },
    });
    await wrapper.get('form').trigger('submit');
    await vi.waitFor(() => expect(toastMock.error).toHaveBeenCalled());
    await flushPromises();

    expect(wrapper.emitted('submit')).toBeFalsy();
    const [title, options] = toastMock.error.mock.calls[0];
    expect(title).toBe(i18n.global.t('common.fixFormErrors'));
    expect(options.description).toContain('Backup path');
    expect(options.description).toContain(i18n.global.t('common.notOnForm', { name: 'Drush path' }));
    expect(options.description).not.toContain('Site URL');
  });
});
