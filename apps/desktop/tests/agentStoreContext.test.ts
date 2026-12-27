// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('@/utils/invoke', () => ({ invokeCore: vi.fn(async () => null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { SEND } from '@/ipc-channels';
import { useAgentStore } from '@/store/agentStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { AssistantContextSource } from '@/utils/assistantContext';

// A page that gives the Assistant its context: questions go with it, read-only.
const listeners = new Map<string, (event: unknown, response: any) => void>();
beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  listeners.clear();
  (window as any).ipcRenderer = {
    send: vi.fn(),
    on: vi.fn((channel: string, handler: any) => listeners.set(channel, handler)),
    off: vi.fn((channel: string) => listeners.delete(channel)),
    invoke: vi.fn(),
  };
  const settings = useSettingsStore();
  settings.settings = {
    agent_provider: 'anthropic',
    agent_anthropic_api_key: 'sk-test',
    agent_mcp_token: 'tok',
  } as any;
});

const sent = () => vi.mocked((window as any).ipcRenderer.send).mock.calls;

function builderSource(overrides: Partial<AssistantContextSource> = {}): AssistantContextSource {
  return {
    summary: () => ({ kind: 'workflow', identifier: 'backup-db', name: 'Backup DB', runStatus: 'failed' }),
    build: async () => ({
      kind: 'workflow',
      workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: 'name: Backup DB\n' },
      run: null,
    }),
    ...overrides,
  };
}

describe('asking with the page context', () => {
  it('sends the question with the context on its own channel, labelled', async () => {
    const agent = useAgentStore();
    agent.registerContext(builderSource());
    expect(agent.context?.name).toBe('Backup DB');

    await agent.submit('Why did it fail?');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    const [channel, message] = sent()[0];
    expect(channel).toBe(SEND.AGENT_ASK_WORKFLOW);
    expect(message.payload.prompt).toBe('Why did it fail?');
    expect(message.payload.context.workflow.yaml).toBe('name: Backup DB\n');
    expect(message.payload.history).toEqual([]);
    expect(agent.turns[0].context).toMatchObject({ kind: 'workflow', name: 'Backup DB' });
  });

  it("brings earlier context answers along, and \"Don't use\" skips the context once", async () => {
    const agent = useAgentStore();
    agent.registerContext(builderSource());
    await agent.submit('What does step 4 do?');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    listeners.get(`agent:${agent.turns[0].id}`)!(null, { phase: 'answer', text: 'Zips the dump.' });

    await agent.submit('and step 5?');
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1][1].payload.history).toEqual([
      { prompt: 'What does step 4 do?', answer: 'Zips the dump.', workflowName: 'Backup DB' },
    ]);

    agent.contextOff = true;
    await agent.submit('run the sales report');
    await vi.waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent()[2][0]).toBe(SEND.AGENT_PROMPT);
    expect(agent.turns[2].context).toBeUndefined();
    expect(agent.contextOff).toBe(false);
  });

  it('says which run an earlier answer was about, after moving to another run', async () => {
    const agent = useAgentStore();
    const runPage = (id: string, startedAt: string) =>
      builderSource({
        summary: () => ({ kind: 'run', identifier: id, name: 'Backup DB', runStatus: 'completed' }),
        build: async () => ({
          kind: 'run',
          workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: 'name: Backup DB\n' },
          run: { pipelineIdentifier: id, status: 'completed', startedAt },
        }),
      });

    const unregister = agent.registerContext(runPage('run-3', '2026-12-26T10:03:00Z'));
    await agent.submit('Summarize this run');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    listeners.get(`agent:${agent.turns[0].id}`)!(null, { phase: 'answer', text: '6 orders.' });
    unregister();

    agent.registerContext(runPage('run-2', '2026-12-26T10:02:00Z'));
    await agent.submit('How many orders?');
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1][1].payload.history).toEqual([
      {
        prompt: 'Summarize this run',
        answer: '6 orders.',
        workflowName: 'Backup DB',
        runIdentifier: 'run-3',
        runStartedAt: '2026-12-26T10:03:00Z',
      },
    ]);
    expect(sent()[1][1].payload.context.run.pipelineIdentifier).toBe('run-2');
  });

  it('marks the answer trimmed when the context was cut', async () => {
    const agent = useAgentStore();
    agent.registerContext(
      builderSource({
        build: async () => ({
          kind: 'workflow',
          workflow: { identifier: 'backup-db', name: 'Backup DB', yaml: '…' },
          trimmed: true,
        }),
      })
    );
    await agent.submit('Explain');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(agent.contextTrimmed).toBe(true);
    expect(agent.turns[0].context?.trimmed).toBe(true);
  });

  it('works as before once the page closes', async () => {
    const agent = useAgentStore();
    const unregister = agent.registerContext(builderSource());
    unregister();
    expect(agent.context).toBeNull();
    await agent.submit('hello');
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0][0]).toBe(SEND.AGENT_PROMPT);
  });

  it('shows an error when the page cannot build its context', async () => {
    const agent = useAgentStore();
    agent.registerContext(builderSource({ build: async () => null }));
    await agent.submit('Explain');
    await vi.waitFor(() => expect(agent.turns[0].phase).toBe('error'));
    expect(sent()).toHaveLength(0);
  });
});
