// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, effectScope, nextTick, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia, type Pinia } from 'pinia';

const { invokeCore } = vi.hoisted(() => ({ invokeCore: vi.fn(async (..._args: any[]): Promise<any> => null) }));
vi.mock('@/utils/invoke', () => ({ invokeCore }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { i18n } from '@/i18n';
import router from '@/router';
import { SEND } from '@/ipc-channels';
import { toast } from '@/components/ui/sonner';
import { maskWorkflowSource } from '@tipeline/agent/workflow-context';
import AgentChangeCard from '@/components/agent/AgentChangeCard.vue';
import { useAgentStore } from '@/store/agentStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useSaveTask } from '@/composables/useSaveTask';
import { useTaskSource } from '@/composables/useTaskSource';
import { useChangedSteps } from '@/composables/useChangedSteps';
import { changeParts, changeTakenBack, sourceYaml, type AssistantContextSource } from '@/utils/assistantContext';
import { isStepToFix } from '@/utils/assistantFix';

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const workflow = () => ({
  name: 'Backup DB',
  pipeline: {
    variables: [] as any[],
    actions: [
      { identifier: 'a', group: 'http', name: 'request', params: { url: 'https://x', timeout: 30 } },
      { identifier: 'b', group: 'ssh', name: 'exec', label: 'Restart', params: { password: 'hunter2' } },
    ] as any[],
  },
});
/** What the model hands back: secrets masked, the timeout raised. */
function proposal(edit: (source: any) => void = () => {}) {
  const source: any = maskWorkflowSource(workflow());
  source.pipeline.actions[0].params.timeout = 60;
  edit(source);
  return { summary: 'Raises the timeout', source, unrelated: [] as string[], warnings: [] as string[] };
}

const listeners = new Map<string, (event: unknown, response: any) => void>();
let pinia: Pinia;
let push: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.clearAllMocks();
  invokeCore.mockImplementation(async () => null);
  listeners.clear();
  (window as any).ipcRenderer = {
    send: vi.fn(),
    on: vi.fn((channel: string, handler: any) => listeners.set(channel, handler)),
    off: vi.fn((channel: string) => listeners.delete(channel)),
    invoke: vi.fn(),
  };
  push = vi.spyOn(router, 'push').mockResolvedValue(undefined as any);
  useSettingsStore().settings = { agent_provider: 'anthropic', agent_anthropic_api_key: 'sk', agent_mcp_token: 'tok' } as any;
});

const sent = () => vi.mocked((window as any).ipcRenderer.send).mock.calls;

/** A page showing the workflow: the builder, or a run's page (no `apply`). */
function page(live: { value: any }, kind: 'workflow' | 'run' = 'workflow') {
  const apply = vi.fn((next: any) => {
    live.value = next;
    return 'applied' as 'applied' | 'code';
  });
  const source: AssistantContextSource = {
    summary: () =>
      live.value ? { kind, identifier: 'backup-db', name: 'Backup DB', ...(kind === 'run' ? { runIdentifier: 'run-1' } : {}) } : null,
    build: async () => ({ kind, workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: 'x' } }),
    snapshot: () => (live.value ? copy(live.value) : null),
    ...(kind === 'workflow' ? { apply } : {}),
  };
  return { source, apply };
}

async function propose(agent: ReturnType<typeof useAgentStore>, prompt = 'timeout 60', change = proposal()) {
  const before = sent().length;
  await agent.submit(prompt);
  await vi.waitFor(() => expect(sent()).toHaveLength(before + 1));
  const turn = agent.turns.at(-1)!;
  listeners.get(`agent:${turn.id}`)!(null, { phase: 'change', text: '', change: copy(change) });
  return agent.turns.at(-1)!;
}

describe('applying a proposed change', () => {
  it('puts it in the builder with the real secrets', async () => {
    const live = ref<any>(workflow());
    const { source, apply } = page(live);
    const agent = useAgentStore();
    agent.registerContext(source);
    const turn = await propose(agent);
    expect(turn.phase).toBe('change');
    expect(JSON.stringify(sent())).not.toContain('hunter2');

    await agent.applyChange(turn.id);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(live.value.pipeline.actions.map((s: any) => s.params)).toEqual([{ url: 'https://x', timeout: 60 }, { password: 'hunter2' }]);
    expect(turn.change!.state).toBe('applied');
    await agent.applyChange(turn.id);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('refuses when the workflow changed since, until the edit is undone', async () => {
    const live = ref<any>(workflow());
    const { source, apply } = page(live);
    const agent = useAgentStore();
    agent.registerContext(source);
    const turn = await propose(agent);

    live.value.name = 'Renamed';
    await agent.applyChange(turn.id);
    expect(apply).not.toHaveBeenCalled();
    expect(turn.change).toMatchObject({ stale: true });

    await agent.retryChange(turn.id);
    expect(turn.change!.state).toBe('discarded');
    expect(sent()).toHaveLength(2);
    expect(sent()[1][1].payload.prompt).toBe('timeout 60');
  });

  it('opens the builder first from a run page, and applies once it has loaded', async () => {
    const run = page(ref<any>(workflow()), 'run');
    const agent = useAgentStore();
    const leave = agent.registerContext(run.source);
    const turn = await propose(agent);
    await agent.applyChange(turn.id);
    expect(push).toHaveBeenCalledWith('/tasks/backup-db/edit');
    leave();

    const live = ref<any>(null);
    const builder = page(live);
    agent.registerContext(builder.source);
    await nextTick();
    expect(builder.apply).not.toHaveBeenCalled();
    live.value = workflow();
    await vi.waitFor(() => expect(builder.apply).toHaveBeenCalledTimes(1));
    expect(turn.change!.state).toBe('applied');
  });

  it('keeps the change waiting while the YAML editor is open', async () => {
    const { source, apply } = page(ref<any>(workflow()));
    apply.mockReturnValue('code');
    const agent = useAgentStore();
    agent.registerContext(source);
    const turn = await propose(agent);
    await agent.applyChange(turn.id);
    expect(turn.change!.state).toBeUndefined();
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('follow-ups', () => {
  it('sends the change still waiting, and the new one replaces it', async () => {
    const agent = useAgentStore();
    agent.registerContext(page(ref<any>(workflow())).source);
    const first = await propose(agent);
    await propose(agent, 'also log the result');

    const { payload } = sent()[1][1];
    expect(payload.pending.summary).toBe('Raises the timeout');
    expect(payload.pending.yaml).toContain('timeout: 60');
    expect(payload.history[0]).toMatchObject({ prompt: 'timeout 60', change: { summary: 'Raises the timeout', state: 'waiting' } });
    expect(first.change!.state).toBe('replaced');
  });

  it('starts over after a discard or an edit', async () => {
    const live = ref<any>(workflow());
    const agent = useAgentStore();
    agent.registerContext(page(live).source);
    const first = await propose(agent);
    agent.discardChange(first.id);
    await propose(agent, 'again');
    expect(sent()[1][1].payload.pending).toBeUndefined();
    live.value.name = 'Renamed';
    await propose(agent, 'and again');
    expect(sent()[2][1].payload.pending).toBeUndefined();
  });
});

describe('what a later question hears about an applied change', () => {
  it('says it was undone once the workflow is back as it was, also after other edits', async () => {
    const live = ref<any>(workflow());
    const agent = useAgentStore();
    agent.registerContext(page(live).source);
    const turn = await propose(agent);
    await agent.applyChange(turn.id);

    const stateSent = async () => {
      await agent.submit('next');
      return sent().at(-1)![1].payload.history[0].change.state;
    };
    expect(await stateSent()).toBe('applied');
    live.value = workflow(); // undo
    expect(await stateSent()).toBe('undone');
    live.value.pipeline.actions[1].params.command = 'uptime';
    expect(await stateSent()).toBe('undone');
  });

  it('knows a step it added is gone, and one still there', () => {
    const { source } = proposal((s) => {
      s.pipeline.actions[0].params.timeout = 30;
      s.pipeline.actions.push({ identifier: 'n', group: 'log', name: 'info', params: {} });
    });
    expect(changeTakenBack(workflow(), source, workflow())).toBe(true);
    const applied: any = workflow();
    applied.pipeline.actions.push({ identifier: 'n', group: 'log', name: 'info', params: { text: 'edited' } });
    expect(changeTakenBack(workflow(), source, applied)).toBe(false);
  });
});

describe('steps marked after Apply', () => {
  it('marks what was added or edited, not what was removed, and stops after a while', async () => {
    vi.useFakeTimers();
    const scope = effectScope();
    try {
      const { changedSteps, showChanges } = scope.run(() => useChangedSteps())!;
      const next: any = workflow();
      next.pipeline.actions = [{ ...next.pipeline.actions[0], label: 'Fetch' }, { identifier: 'n', group: 'log', name: 'info' }];
      await showChanges(workflow(), next);
      expect([...changedSteps.value]).toEqual(['a', 'n']);
      vi.advanceTimersByTime(4000);
      expect(changedSteps.value.size).toBe(0);
    } finally {
      scope.stop();
      vi.useRealTimers();
    }
  });
});

describe('Fix with Assistant', () => {
  const run = { taskIdentifier: 'backup-db', pipelineIdentifier: 'run-1' };

  it('asks right away on the run page', async () => {
    const agent = useAgentStore();
    agent.registerContext(page(ref<any>(workflow()), 'run').source);
    await agent.fixRun(run);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(agent.sidebarOpen).toBe(true);
    expect(sent()[0][0]).toBe(SEND.AGENT_ASK_WORKFLOW);
    expect(sent()[0][1].payload.prompt).toBe('Fix the step that failed');
  });

  it('opens the run first from Needs you, and asks once', async () => {
    const agent = useAgentStore();
    await agent.fixRun(run);
    expect(push).toHaveBeenCalledWith({ name: 'PipelineDetail', params: { tid: 'backup-db', pipelineId: 'run-1' } });
    expect(sent()).toHaveLength(0);
    agent.registerContext(page(ref<any>(workflow()), 'run').source);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    await flushPromises();
    expect(sent()).toHaveLength(1);
  });

  it('is offered on the failed step itself, not around it or in a sub-workflow', () => {
    const child = { identifier: 'c', status: 'failed' };
    const loop = { identifier: 'l', status: 'failed', params: { actions: [child] } };
    const inSub = { identifier: 's1', status: 'failed' };
    const sub = { identifier: 's', status: 'failed', childSteps: [inSub] };
    const steps = [{ identifier: 'ok', status: 'completed' }, loop, sub];
    expect([steps[0], loop, child, sub, inSub].map((step) => isStepToFix(step, steps))).toEqual([false, false, true, true, false]);
  });
});

describe('the change card', () => {
  it('sends and shows long text on its own lines, not folded', () => {
    const line = 'word '.repeat(60).trim();
    expect(sourceYaml({ description: `${line}\n\nEnd\n` })).toBe(`description: |\n  ${line}\n\n  End\n`);
  });


  it('lists parts by builder row, without showing a secret', () => {
    const { source } = proposal((s) => {
      s.pipeline.actions.splice(1, 0, { identifier: 'n', group: 'log', name: 'info', params: {} });
      s.pipeline.actions[2].params.password = 'typed-by-hand';
      s.pipeline.variables.push({ name: 'city', type: 'string' });
    });
    const parts = changeParts(workflow(), source);
    expect(parts.map((p) => [p.section, p.kind, p.row])).toEqual([
      ['step', 'changed', 1],
      ['step', 'added', 2],
      ['variables', 'changed', undefined],
    ]);
    expect(JSON.stringify(parts)).not.toMatch(/hunter2|typed-by-hand/);
  });

  it('shows the diff, warns about steps not asked for, and applies or discards', async () => {
    const live = ref<any>(workflow());
    const agent = useAgentStore();
    agent.registerContext(page(live).source);
    const change = { ...proposal((s) => (s.pipeline.actions[1].params.command = 'uptime')), unrelated: ['b'] };
    const turn = await propose(agent, 'timeout 60', change);
    const wrapper = mount(AgentChangeCard, { props: { turn }, global: { plugins: [i18n, pinia] } });

    expect(wrapper.findAll('[data-testid="agent-change-part"]')).toHaveLength(2);
    expect(wrapper.text()).toContain('timeout: 60');
    expect(wrapper.text()).not.toContain('hunter2');
    expect(wrapper.find('[data-testid="agent-change-unrelated"]').text()).toContain('Step 2 · Restart');

    await wrapper.find('[data-testid="agent-change-apply"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="agent-change-state"]').text()).toContain('Applied');
    expect(wrapper.find('[data-testid="agent-change-apply"]').exists()).toBe(false);
  });
});

describe('applySource in the builder', () => {
  // "Unsaved" is shared by every open builder: close each one, so only the test's own saves.
  let close = () => {};
  afterEach(() => {
    close();
    useSaveTask().clearDirty();
  });

  async function builder() {
    const task = ref<any>(null);
    let source!: ReturnType<typeof useTaskSource>;
    const Builder = defineComponent({
      setup() {
        source = useTaskSource('backup-db', task);
        return () => null;
      },
    });
    const wrapper = mount(Builder, { global: { plugins: [i18n, pinia, router] } });
    close = () => wrapper.unmount();
    task.value = { id: '1', name: 'Backup DB', source: JSON.stringify(workflow()) };
    await nextTick();
    return source;
  }

  it('is one undo step, apart from an edit not saved yet', async () => {
    const source = await builder();
    source.parsedSource.value.name = 'Typed';
    const next = copy(source.parsedSource.value);
    next.pipeline.actions = [];
    next.pipeline.variables = [{ name: 'x' }];
    expect(source.applySource(next)).toBe('applied');
    source.onUndo();
    expect(source.parsedSource.value).toEqual({ ...workflow(), name: 'Typed' });
    source.onUndo();
    expect(source.parsedSource.value).toEqual(workflow());
  });

  it('leaves the YAML editor alone', async () => {
    const source = await builder();
    source.enterCodeView();
    expect(source.applySource({ name: 'Other' })).toBe('code');
    expect(source.parsedSource.value).toEqual(workflow());
  });

  it('survives a save that was already on its way, and is saved itself', async () => {
    vi.useFakeTimers();
    try {
      const source = await builder();
      let finish!: (value: unknown) => void;
      invokeCore.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
      const saving = source.onSave();
      source.applySource({ ...workflow(), name: 'Applied' });
      finish({ name: 'Backup DB', source: JSON.stringify(workflow()) });
      await saving;
      expect(source.parsedSource.value.name).toBe('Applied');

      await vi.advanceTimersByTimeAsync(1600);
      const saves = invokeCore.mock.calls.filter(([channel]) => channel === SEND.TASK_UPDATE_SOURCE);
      expect(JSON.parse(saves.at(-1)![1].source).name).toBe('Applied');
    } finally {
      vi.useRealTimers();
    }
  });
});
