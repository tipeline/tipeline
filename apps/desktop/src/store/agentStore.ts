import { defineStore } from 'pinia';
import { computed, markRaw, ref, shallowRef, watch } from 'vue';
import { generateIdentifier } from '@tipeline/utils';
import { FIELD_EDIT_MODELS, PROVIDERS, PROVIDER_LABELS, type ProviderName } from '@tipeline/agent/provider-names';
import type { ChoiceOption, DraftOutcome, EarlierChangeState, FieldEditRequest, ReusedWorkflow, RunProposal, RunResult, WorkflowChange } from '@tipeline/agent';
import { restoreHidden, sameWorkflow } from '@tipeline/agent/workflow-change';
import { fieldEditValue, withContext } from '@tipeline/agent/field-value';
import { maskWorkflowSource } from '@tipeline/agent/workflow-context';
import {
  CHOICE_MEMORY_SETTING,
  parseChoiceMemory,
  proposalFromChoice,
  rememberChoice,
} from '@tipeline/agent/choices';
import { INSTRUCTIONS_SETTING, type AgentInstructions } from '@tipeline/agent/instructions';
import { changeTakenBack, findStep, sourceYaml, type AssistantContextSource, type AssistantContextSummary } from '@/utils/assistantContext';
import type { FieldHandOff } from '@/utils/fieldAssist';
import { SEND } from '@/ipc-channels';
import { useRecentItemsStore } from '@/store/recentItems';
import { invokeCore } from '@/utils/invoke';
import { useSettingsStore } from '@/store/settingsStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useStreamStore } from '@/store/stream';
import { toast } from '@/components/ui/sonner';
import router from '@/router';
import { i18n } from '@/i18n';

const { t } = i18n.global;

const SIDEBAR_OPEN_KEY = 'tipeline.agent.sidebarOpen';
const SIDEBAR_WIDTH_KEY = 'tipeline.agent.sidebarWidth';
export const SIDEBAR_MIN_WIDTH = 340;
export const SIDEBAR_MAX_WIDTH = 720;
const SIDEBAR_DEFAULT_WIDTH = 400;

/**
 * Where one request is:
 * thinking → answer, or thinking → (choice →) proposal → running → done (or → scheduled,
 * when the request said how often and the user created the schedule),
 * or thinking → nomatch → drafting → drafted; dismissed when the user turns a
 * choice or proposal down; error from any step. With a page's context: thinking → answer,
 * or thinking → change (an edit to the workflow, for the user to apply or discard).
 */
export type TurnPhase =
  | 'thinking'
  | 'answer'
  | 'change'
  | 'nomatch'
  | 'drafting'
  | 'drafted'
  | 'choice'
  | 'proposal'
  | 'dismissed'
  | 'running'
  | 'done'
  | 'scheduled'
  | 'error';

export interface AgentTurn {
  /** Also the agent run's correlationId in Core's history. */
  id: string;
  prompt: string;
  phase: TurnPhase;
  /** The keywords of the search in progress, while thinking. */
  searching?: string;
  /** The model's reply: the whole answer, or the one line that comes with a proposal. */
  text?: string;
  proposal?: RunProposal;
  /** The options of a "which one?" question, and the values the agent read for whichever is picked. */
  choice?: { options: ChoiceOption[]; variables: Record<string, unknown> };
  /** When nothing fits: the workflow that would, described for drafting (the user may edit it). */
  draftRequest?: string;
  /** Workflows the draft should run as steps; the user may remove them or install ones from a hub. */
  reuse?: ReusedWorkflow[];
  /**
   * When it should run on its own, as the request said ("every 40 seconds"): for a proposal the
   * user is offered a schedule instead of a run; for a draft it's the proposed schedule.
   */
  schedule?: string;
  /** The schedule created from a proposal. */
  scheduled?: { scheduleIdentifier: string; cron: string | null; runAt?: string | null; everySeconds?: number | null; nextRunAt?: string | null };
  /** What drafting is doing right now. */
  draftStep?: string;
  /** The saved draft. */
  draft?: Extract<DraftOutcome, { kind: 'drafted' }>;
  /** Drafting stopped before writing: what can't be done and what the rest would do. Nothing was saved. */
  draftGap?: { missing: string[]; possible: string };
  /** Why the last drafting attempt failed, shown so the user can edit the description and try again. */
  draftError?: { text: string; errors: string[] };
  /** The request's key for remembering which workflow the user picks (see @tipeline/agent/choices). */
  requestKey?: string;
  /** On a Server workspace: the Server's id for this request, which its run is tied to. */
  requestId?: string;
  /** Values the run used, after the user's edits. */
  variables?: Record<string, unknown>;
  /** The run, matched from the live stream while it's going (exec_task only reports it at the end). */
  livePipeline?: string;
  result?: RunResult;
  /** The model's answer written from the outputs; undefined while it's being written. */
  answer?: string;
  error?: string;
  /** The instructions the request was sent with; drafting from it uses the same ones. */
  instructions?: AgentInstructions;
  /** Drafted from a planned node of a project map: the draft joins the project and becomes that node. */
  mapLink?: { projectIdentifier: string; nodeId: string };
  /** Asked with the page's context: what it was about, shown as the answer's label. */
  context?: {
    kind: 'workflow' | 'run';
    identifier: string;
    name: string;
    trimmed?: boolean;
    /** The run the answer was about: the last run in the builder, or the run page's run. */
    run?: { identifier: string; startedAt?: string | null };
  };
  /** The workflow on the page when it was asked, with its real values: what a change starts from. */
  base?: any;
  /** The proposed edit to the workflow. */
  change?: WorkflowChange & {
    /** What became of it; not set while it waits for the user. `replaced` by a follow-up's. */
    state?: 'applied' | 'discarded' | 'replaced';
    /** The workflow changed since, so it can't be applied. */
    stale?: boolean;
  };
  /** While thinking with a context: the model is reading something (action docs, other workflows). */
  reading?: boolean;
}

/** The project the user is in (its page, or one of its workflows or apps). */
export interface ActiveProject {
  identifier: string;
  name: string;
  color?: string | null;
  instructions?: string | null;
}

export interface AgentRunRecord {
  id: number;
  correlation_id: string;
  prompt: string;
  answer: string | null;
  status: 'running' | 'proposed' | 'done' | 'error';
  task_identifier: string | null;
  task_name: string | null;
  pipeline_identifier: string | null;
  error: string | null;
  /** Tokens the request used, when the provider reported them. */
  input_tokens?: number | null;
  output_tokens?: number | null;
  created_at: string;
  finished_at: string | null;
}

interface AgentConnection {
  provider: ProviderName;
  apiKey: string;
  baseURL?: string;
  model?: string;
  mcpToken: string;
  mcpUrl: string;
}

/** One of the user's requests as a Server keeps them (assistantHistory). */
interface ServerAssistantRequest {
  id: string;
  prompt: string;
  status: 'thinking' | 'answered' | 'proposed' | 'running' | 'completed' | 'failed';
  taskIdentifier: string | null;
  taskName: string | null;
  pipelineIdentifier: string | null;
  answer: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const SERVER_STATUS: Record<ServerAssistantRequest['status'], AgentRunRecord['status']> = {
  thinking: 'running',
  running: 'running',
  proposed: 'proposed',
  answered: 'done',
  completed: 'done',
  failed: 'error',
};

/** A Server's history in the shape the History page shows. */
export function fromServerHistory(items: ServerAssistantRequest[]): AgentRunRecord[] {
  return items.map((item, index) => ({
    id: index + 1,
    correlation_id: item.id,
    prompt: item.prompt,
    answer: item.answer,
    status: SERVER_STATUS[item.status] ?? 'done',
    task_identifier: item.taskIdentifier,
    task_name: item.taskName,
    pipeline_identifier: item.pipelineIdentifier,
    error: item.error,
    created_at: item.createdAt,
    finished_at: item.status === 'running' || item.status === 'thinking' ? null : item.updatedAt,
  }));
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private storage unavailable: the sidebar just forgets its state.
  }
}

/**
 * The assistant sidebar's conversation. AgentService (Electron main) does the
 * model and MCP work; this store keeps the turns, sends each step, and listens on
 * `agent:<id>` for the phases that come back.
 */
export const useAgentStore = defineStore('agent', () => {
  const turns = ref<AgentTurn[]>([]);
  const sidebarOpen = ref(readStored(SIDEBAR_OPEN_KEY) === 'true');
  const storedWidth = Number(readStored(SIDEBAR_WIDTH_KEY));
  const sidebarWidth = ref(
    storedWidth >= SIDEBAR_MIN_WIDTH && storedWidth <= SIDEBAR_MAX_WIDTH ? storedWidth : SIDEBAR_DEFAULT_WIDTH
  );
  const history = ref<AgentRunRecord[]>([]);
  const historyLoading = ref(false);
  /** A request sent before any provider was set up: the sidebar puts it back in its box. */
  const pendingPrompt = ref('');
  /** The project of the page the user is on: its instructions go with their requests. */
  const activeProject = ref<ActiveProject | null>(null);
  /** Bumped to put the cursor in the sidebar's box, also when the sidebar is already open. */
  const composerFocusRequest = ref(0);

  watch(sidebarOpen, (open) => writeStored(SIDEBAR_OPEN_KEY, String(open)));
  watch(sidebarWidth, (width) => writeStored(SIDEBAR_WIDTH_KEY, String(width)));

  /** True while the model is thinking, a run is going or a draft is being written: the header icon pulses. */
  const working = computed(() =>
    turns.value.some((turn) => turn.phase === 'thinking' || turn.phase === 'running' || turn.phase === 'drafting')
  );
  const busyThinking = computed(() => turns.value.some((turn) => turn.phase === 'thinking'));

  /**
   * Of the projects a workflow or app is in, the one whose instructions apply: the only
   * one, or of several the project opened most recently (likely the one you came from).
   */
  function pickProject(item: { projects?: { identifier: string }[] } | null | undefined): string | null {
    const ids = (item?.projects ?? []).map((p) => p.identifier);
    if (ids.length <= 1) return ids[0] ?? null;
    const recent = useRecentItemsStore().recent('project', 50).find((r) => ids.includes(r.identifier));
    return recent?.identifier ?? ids[0];
  }

  /** The project a page belongs to: the project's own page, or the project of its workflow or app. */
  async function projectOfRoute(path: string, params: Record<string, any>): Promise<ActiveProject | null> {
    let identifier: string | null = null;
    if (path.startsWith('/projects/')) identifier = params.pid ?? null;
    else if (path.startsWith('/tasks/') && params.tid) {
      identifier = pickProject(await invokeCore<any>(SEND.TASK_DETAIL, { identifier: params.tid }));
    } else if (path.startsWith('/apps/') && params.aid) {
      identifier = pickProject(await invokeCore<any>(SEND.APP_DETAIL, { identifier: params.aid }));
    }
    if (!identifier) return null;
    const project = await invokeCore<any>(SEND.PROJECT_DETAIL, { identifier });
    return project ? { identifier, name: project.name, color: project.color, instructions: project.instructions } : null;
  }

  let routeLookup = 0;
  /** Looks the page's project up again; also before each request, so edited instructions apply. */
  async function refreshActiveProject() {
    const route = router.currentRoute.value;
    const lookup = ++routeLookup;
    const project = await projectOfRoute(route.path, route.params).catch(() => null);
    // A later navigation started its own lookup: that one decides.
    if (lookup === routeLookup) activeProject.value = project;
    return project;
  }
  watch(() => router.currentRoute.value.fullPath, () => void refreshActiveProject(), { immediate: true });

  /** Global instructions from Settings plus the active project's. */
  async function currentInstructions(): Promise<AgentInstructions> {
    const project = await refreshActiveProject();
    return {
      global: useSettingsStore().get(INSTRUCTIONS_SETTING) || undefined,
      project: project?.instructions ? { name: project.name, text: project.instructions } : undefined,
    };
  }

  const listeners = new Map<string, (_: any, response: any) => void>();
  const streamWatches = new Map<string, () => void>();

  function turn(id: string): AgentTurn | undefined {
    return turns.value.find((entry) => entry.id === id);
  }

  function stopListening(id: string) {
    const handler = listeners.get(id);
    if (handler) window.ipcRenderer.off(`agent:${id}`, handler);
    listeners.delete(id);
    streamWatches.get(id)?.();
    streamWatches.delete(id);
  }

  function listen(id: string) {
    stopListening(id);
    const handler = (_: any, response: any) => onPhase(id, response);
    listeners.set(id, handler);
    window.ipcRenderer.on(`agent:${id}`, handler);
  }

  function onPhase(id: string, response: any) {
    const entry = turn(id);
    if (!entry) return;
    if (response?.requestId) entry.requestId = response.requestId;
    switch (response.phase) {
      case 'thinking':
        entry.phase = 'thinking';
        break;
      case 'searching':
        entry.searching = response.query || '';
        break;
      case 'reading':
        entry.reading = true;
        break;
      case 'answer':
        entry.phase = 'answer';
        entry.text = response.text;
        entry.requestKey = response.requestKey;
        stopListening(id);
        break;
      case 'change':
        // A follow-up's change has the earlier one in it.
        replaceWaitingChanges(entry.context?.identifier);
        entry.phase = 'change';
        entry.text = response.text;
        entry.change = response.change;
        stopListening(id);
        break;
      case 'nomatch':
        entry.phase = 'nomatch';
        entry.text = response.text;
        entry.draftRequest = response.draftRequest;
        entry.reuse = response.reuse ?? [];
        entry.schedule = response.schedule || undefined;
        entry.requestKey = response.requestKey;
        stopListening(id);
        break;
      case 'draft_progress':
        entry.phase = 'drafting';
        entry.draftStep = response.step;
        break;
      case 'drafted':
        entry.phase = 'drafted';
        entry.draft = response.draft;
        stopListening(id);
        void loadHistory();
        if (entry.mapLink) void linkToMap(entry.mapLink, response.draft.identifier);
        // Straight to the builder to test it, as the request asked.
        router.push(`/tasks/${response.draft.identifier}/edit`);
        break;
      case 'draft_gap':
        entry.phase = 'nomatch';
        entry.draftGap = { missing: response.missing ?? [], possible: response.possible ?? '' };
        stopListening(id);
        break;
      case 'draft_failed':
        entry.phase = 'nomatch';
        entry.draftError = { text: response.text, errors: response.errors ?? [] };
        stopListening(id);
        break;
      case 'choice':
        entry.phase = 'choice';
        entry.text = response.text;
        entry.choice = { options: response.options, variables: response.variables ?? {} };
        entry.schedule = response.schedule || undefined;
        entry.requestKey = response.requestKey;
        stopListening(id);
        break;
      case 'proposal':
        entry.phase = 'proposal';
        entry.text = response.text;
        entry.proposal = response.proposal;
        entry.schedule = response.schedule || undefined;
        entry.requestKey = response.requestKey;
        stopListening(id);
        break;
      case 'task_running':
        entry.phase = 'running';
        watchForPipelineStart(id, response.identifier);
        break;
      case 'run_finished':
        entry.result = response.result;
        break;
      case 'done':
        entry.phase = 'done';
        entry.result = response.result;
        entry.answer = response.answer ?? '';
        stopListening(id);
        announceIfHidden(entry);
        void loadHistory();
        break;
      case 'error':
        entry.phase = 'error';
        entry.error = response.error;
        stopListening(id);
        if (!sidebarOpen.value) toast.error(t('agent.failed'), { description: response.error });
        void loadHistory();
        break;
    }
  }

  function replaceWaitingChanges(workflow: string | undefined) {
    for (const other of turns.value) {
      if (other.change && !other.change.state && other.context?.identifier === workflow) other.change.state = 'replaced';
    }
  }

  function announceIfHidden(entry: AgentTurn) {
    if (sidebarOpen.value || !entry.result) return;
    const failed = entry.result.status === 'failed';
    (failed ? toast.error : toast.success)(entry.proposal?.name ?? t('agent.finished'), {
      description: entry.answer || t(`agent.result.${entry.result.status}`),
      action: { label: t('agent.sidebar.open'), onClick: () => (sidebarOpen.value = true) },
    });
  }

  /**
   * exec_task only reports the pipeline once the run is over, so the live link
   * comes from the stream store: the next start event for this workflow.
   */
  function watchForPipelineStart(id: string, identifier: string) {
    const streamStore = useStreamStore();
    const since = Date.now();
    const tryMatch = () => {
      const hit = streamStore.events.find(
        (e) => e.type === 'start' && e.taskIdentifier === identifier && e.timestamp >= since
      );
      const entry = turn(id);
      if (hit && entry) {
        entry.livePipeline = hit.pipelineIdentifier;
        streamWatches.get(id)?.();
        streamWatches.delete(id);
      }
    };
    tryMatch();
    if (!turn(id)?.livePipeline) streamWatches.set(id, watch(() => streamStore.events.length, tryMatch));
  }

  /**
   * The provider the user picked, or else the one they gave a key to. None on a fresh
   * install: no provider comes with Tipeline, so none is shown until the user chooses.
   */
  function chosenProvider(): ProviderName | null {
    const settingsStore = useSettingsStore();
    const stored = settingsStore.get('agent_provider') as ProviderName;
    if ((PROVIDERS as readonly string[]).includes(stored)) return stored;
    return PROVIDERS.find((provider) => settingsStore.get(`agent_${provider}_api_key`)) ?? null;
  }

  /**
   * On a Server workspace the Server's own Assistant answers, with the key its admin set
   * (Settings → Assistant there): nothing to set up on this machine. Drafting new
   * workflows still happens on a local workspace.
   */
  const remote = computed(() => useConnectionStore().isRemote);

  /**
   * Pages that give the Assistant their context (the builder, a run page), newest last: the
   * newest open one is used. Not on a Server workspace: its Assistant takes no context yet.
   */
  const contextSources = shallowRef<AssistantContextSource[]>([]);
  const contextSource = computed(() => (remote.value ? null : (contextSources.value.at(-1) ?? null)));
  /** What the context bar shows; null when the page gives no context. */
  const context = computed<AssistantContextSummary | null>(() => contextSource.value?.summary() ?? null);
  /** "Don't use": the next question goes without the context. */
  const contextOff = ref(false);
  /** The last context sent was cut to fit. */
  const contextTrimmed = ref(false);
  watch(
    () => context.value?.identifier,
    () => {
      contextOff.value = false;
      contextTrimmed.value = false;
    }
  );

  /** A page starts giving its context; call the returned function when it closes. */
  function registerContext(source: AssistantContextSource): () => void {
    contextSources.value = [...contextSources.value, source];
    return () => {
      contextSources.value = contextSources.value.filter((entry) => entry !== source);
    };
  }

  /** The chosen provider has a key: the Assistant can answer. */
  const configured = computed(() => {
    if (remote.value) return true;
    const provider = chosenProvider();
    return !!provider && !!useSettingsStore().get(`agent_${provider}_api_key`);
  });

  /** The chosen provider's name, only once it's set up. */
  const providerLabel = computed(() => {
    const provider = chosenProvider();
    return configured.value && provider ? PROVIDER_LABELS[provider] : '';
  });

  async function connection(): Promise<AgentConnection | null> {
    const settingsStore = useSettingsStore();
    const provider = chosenProvider();
    const apiKey = provider ? settingsStore.get(`agent_${provider}_api_key`) : '';
    const baseURL = settingsStore.get(`agent_${provider}_base_url`) || undefined;
    const model = settingsStore.get(`agent_${provider}_model`) || undefined;
    const mcpUrl = settingsStore.get('agent_mcp_url', 'http://127.0.0.1:4002/mcp');

    // Falls back to Core's own API token when nothing's configured — covers the
    // case where the user runs the agent before ever opening Settings.
    let mcpToken = settingsStore.get('agent_mcp_token');
    if (!mcpToken) {
      mcpToken = await settingsStore.getApiToken().catch(() => '');
    }

    if (!provider || !apiKey || !mcpToken) {
      toast.error(t('agent.notConfigured'), {
        description: provider
          ? t('agent.notConfiguredDescription', { provider: PROVIDER_LABELS[provider] ?? provider })
          : t('agent.notConfiguredNoProvider'),
        action: { label: t('agent.openSettings'), onClick: () => router.push('/settings/agent') },
      });
      return null;
    }
    return { provider, apiKey, baseURL, model, mcpToken, mcpUrl };
  }

  /**
   * Sends a request. Before any provider key is set, the request waits in `pendingPrompt`
   * and the sidebar opens on its setup message instead of failing; the sidebar puts the
   * request back in its box to send once set up (returns true: it was taken).
   */
  async function submit(text: string) {
    const settingsStore = useSettingsStore();
    if (!Object.keys(settingsStore.settings).length) await settingsStore.load().catch(() => {});
    if (!configured.value) {
      pendingPrompt.value = text;
      sidebarOpen.value = true;
      return true;
    }

    if (remote.value) {
      pendingPrompt.value = '';
      const id = generateIdentifier();
      turns.value.push({ id, prompt: text, phase: 'thinking' });
      listen(id);
      // The Server reads its own instructions and the project's.
      const project = await refreshActiveProject();
      window.ipcRenderer.send(SEND.ASSISTANT_ASK, {
        correlationId: id,
        payload: { prompt: text, ...(project ? { projectIdentifier: project.identifier } : {}) },
      });
      return true;
    }

    const source = contextSource.value;
    const withContext = !!source?.summary() && !contextOff.value;
    contextOff.value = false;
    if (withContext) return askWithContext(text, source!);

    const config = await connection();
    if (!config) return false;
    pendingPrompt.value = '';

    const id = generateIdentifier();
    turns.value.push({ id, prompt: text, phase: 'thinking' });
    listen(id);
    const rememberedChoices = parseChoiceMemory(useSettingsStore().get(CHOICE_MEMORY_SETTING));
    const instructions = await currentInstructions();
    const entry = turn(id);
    if (entry) entry.instructions = instructions;
    window.ipcRenderer.send(SEND.AGENT_PROMPT, {
      correlationId: id,
      payload: JSON.parse(JSON.stringify({ ...config, prompt: text, rememberedChoices, instructions })),
    });
    return true;
  }

  /**
   * A question about the page's workflow or run, or a change to make to it: goes with its
   * context (the workflow as the builder holds it, the picked step, the last run), the earlier
   * context questions of this chat and the change still waiting. What comes back is text or a
   * change to review; nothing is saved.
   */
  async function askWithContext(text: string, source: AssistantContextSource) {
    const config = await connection();
    if (!config) return false;
    pendingPrompt.value = '';
    const summary = source.summary()!;

    const id = generateIdentifier();
    const earlier = turns.value.filter(
      (entry) => entry.context && ((entry.phase === 'answer' && entry.text) || entry.change)
    );
    turns.value.push({
      id,
      prompt: text,
      phase: 'thinking',
      context: { kind: summary.kind, identifier: summary.identifier, name: summary.name },
    });
    listen(id);

    try {
      let base: any = null;
      const [built, instructions] = await Promise.all([
        source.build().then((context) => {
          // Right as the context is built: the same workflow the model gets.
          base = source.snapshot?.() ?? null;
          return context;
        }),
        currentInstructions(),
      ]);
      if (!built) throw new Error(t('agent.context.unavailable'));
      contextTrimmed.value = !!built.trimmed;
      const entry = turn(id);
      if (entry) {
        entry.instructions = instructions;
        if (base) entry.base = markRaw(base);
        if (entry.context && built.trimmed) entry.context.trimmed = true;
        if (entry.context && built.run) {
          entry.context.run = { identifier: built.run.pipelineIdentifier, startedAt: built.run.startedAt ?? null };
        }
      }
      const waiting = turns.value.findLast(
        (other) => other.change && !other.change.state && other.context?.identifier === summary.identifier
      );
      const pending =
        waiting?.change && base && sameWorkflow(waiting.base, base)
          ? { summary: waiting.change.summary, yaml: sourceYaml(JSON.parse(JSON.stringify(waiting.change.source))) }
          : undefined;
      // Earlier answers about a workflow come along, so "and step 5?" makes sense. Each says
      // which run it was about, so an answer about another run isn't taken for this one.
      const history = earlier.map((entry) => ({
        prompt: entry.prompt,
        ...(entry.change
          ? {
              change: {
                summary: entry.change.summary,
                state: earlierState(entry, entry.context!.identifier === summary.identifier ? base : null),
              },
            }
          : { answer: entry.text! }),
        workflowName: entry.context!.name,
        ...(entry.context!.run
          ? { runIdentifier: entry.context!.run.identifier, runStartedAt: entry.context!.run.startedAt ?? null }
          : {}),
      }));
      window.ipcRenderer.send(SEND.AGENT_ASK_WORKFLOW, {
        correlationId: id,
        payload: JSON.parse(JSON.stringify({ ...config, prompt: text, context: built, history, pending, instructions })),
      });
    } catch (error: any) {
      onPhase(id, { phase: 'error', error: error?.message ?? String(error) });
    }
    return true;
  }

  /** What became of a proposed change, for a later question. `now` is its workflow as it is, if known. */
  function earlierState(entry: AgentTurn, now: any): EarlierChangeState {
    const { state, source } = entry.change!;
    if (state === 'applied' && now && entry.base && changeTakenBack(entry.base, source, now)) return 'undone';
    return state ?? 'waiting';
  }

  /** A change waiting for its workflow's builder to open. */
  const applyWhenOpen = ref<string | null>(null);

  /**
   * Applies a proposed change to the builder, as one undo step. From anywhere else (a run's
   * page, another workflow) it opens the workflow's builder first. Refused when the workflow
   * is no longer the one the change was made from.
   */
  async function applyChange(id: string) {
    const entry = turn(id);
    if (!entry?.change || entry.change.state || !entry.context) return;
    const source = contextSource.value;
    const current = context.value?.identifier === entry.context.identifier && source?.apply ? source.snapshot?.() : null;
    if (!source?.apply || !current) {
      if (applyWhenOpen.value === id) return; // on its way: the watch below applies it
      applyWhenOpen.value = id;
      await router.push(`/tasks/${entry.context.identifier}/edit`);
      return;
    }
    applyWhenOpen.value = null;
    if (!sameWorkflow(current, entry.base)) {
      entry.change.stale = true;
      return;
    }
    entry.change.stale = false;
    const { source: next, misplaced } = restoreHidden(JSON.parse(JSON.stringify(entry.change.source)), current);
    if (misplaced.length) {
      toast.error(t('agent.change.hiddenMoved'), { description: misplaced.map((m) => m.where).join(', ') });
      return;
    }
    if (source.apply(next) === 'code') {
      toast.error(t('agent.change.codeOpen'));
      return;
    }
    entry.change.state = 'applied';
  }

  function discardChange(id: string) {
    const change = turn(id)?.change;
    if (change && !change.state) change.state = 'discarded';
  }

  /** Asks again for a change that went stale, from the workflow as it is now. */
  function retryChange(id: string) {
    const entry = turn(id);
    if (!entry?.change?.stale || busyThinking.value) return;
    entry.change.state = 'discarded';
    return submit(entry.prompt);
  }

  /** The model for single fields: the user's, or the provider's small one. */
  function fieldModel({ provider, baseURL, model }: AgentConnection): string | undefined {
    // Another server behind a base URL has its own model names.
    return useSettingsStore().get(`agent_${provider}_field_model`) || (baseURL ? model : FIELD_EDIT_MODELS[provider]);
  }

  /**
   * Rewrites one field of a step (the sparkle in its settings). Outside the chat: the field
   * shows the result. Null when the Assistant isn't set up; throws what went wrong.
   */
  async function editField(request: FieldEditRequest): Promise<{ value?: string; note: string; context?: Record<string, string> } | null> {
    const config = await connection();
    if (!config) return null;
    const instructions = await currentInstructions();
    const id = generateIdentifier();
    const channel = `agent:${id}`;
    return new Promise((resolve, reject) => {
      const handler = (_: any, response: any) => {
        if (response.phase === 'error') reject(new Error(response.error));
        else if (response.phase === 'field_value') resolve({ value: response.value, note: response.note ?? '', context: response.context });
        else if (response.phase === 'field_note') resolve({ note: response.note });
        else return;
        window.ipcRenderer.off(channel, handler);
        void loadHistory();
      };
      window.ipcRenderer.on(channel, handler);
      window.ipcRenderer.send(SEND.AGENT_EDIT_FIELD, {
        correlationId: id,
        payload: JSON.parse(JSON.stringify({ ...config, model: fieldModel(config), request, instructions })),
      });
    });
  }

  /** The builder is open to take a field's rewrite as a change to its workflow. */
  const canTakeOverField = computed(() => !!contextSource.value?.apply && !!context.value);

  /**
   * "Open in Assistant" on a field's rewrite: goes on in the panel, with the rewrite as a
   * change to the workflow, waiting to be applied. With no rewrite, the request is asked there.
   */
  async function takeOverField(handOff: FieldHandOff) {
    const source = contextSource.value;
    const summary = source?.summary();
    const base = source?.snapshot?.();
    const found = findStep(base?.pipeline?.actions, handOff.stepIdentifier);
    if (!summary || !found) return;
    contextOff.value = false;
    sidebarOpen.value = true;
    // Names the field: the panel is about the whole workflow.
    const prompt = t('agent.field.handOffPrompt', { row: found.row, field: handOff.label, prompt: handOff.prompt });
    if (handOff.text === undefined) {
      await submit(prompt);
      return;
    }
    const proposed: any = maskWorkflowSource(base);
    const { step } = findStep(proposed.pipeline.actions, handOff.stepIdentifier)!;
    const added = handOff.context && withContext(step.params?.context, handOff.context);
    step.params = {
      ...step.params,
      ...(added ? { context: added } : {}),
      [handOff.field]: fieldEditValue(handOff.kind, handOff.text),
    };
    replaceWaitingChanges(summary.identifier);
    turns.value.push({
      id: generateIdentifier(),
      prompt,
      phase: 'change',
      text: handOff.note || undefined,
      context: { kind: summary.kind, identifier: summary.identifier, name: summary.name },
      base: markRaw(base),
      change: { summary: handOff.prompt, source: proposed, unrelated: [], warnings: [] },
    });
    composerFocusRequest.value++;
  }

  /** A failed run to fix, waiting for its page to give its context. */
  const fixWhenOpen = ref<string | null>(null);

  /**
   * "Fix with Assistant": opens the panel on the run and asks for a change to its workflow
   * that fixes it. From elsewhere (Needs you) it goes to the run's page first.
   */
  async function fixRun(run: { taskIdentifier: string; pipelineIdentifier: string }) {
    if (busyThinking.value) return;
    sidebarOpen.value = true;
    fixWhenOpen.value = run.pipelineIdentifier;
    if (context.value?.runIdentifier === run.pipelineIdentifier) return askForFix();
    await router.push({
      name: 'PipelineDetail',
      params: { tid: run.taskIdentifier, pipelineId: run.pipelineIdentifier },
    });
  }

  async function askForFix() {
    fixWhenOpen.value = null;
    contextOff.value = false;
    await submit(t('agent.change.fixPrompt'));
  }

  watch(context, (now) => {
    if (fixWhenOpen.value && now?.runIdentifier === fixWhenOpen.value) void askForFix();
    const waiting = applyWhenOpen.value ? turn(applyWhenOpen.value) : null;
    if (waiting && now?.identifier === waiting.context?.identifier && contextSource.value?.apply) void applyChange(waiting.id);
  });
  // Went elsewhere before the page was ready: don't act on it later.
  watch(
    () => router.currentRoute.value.fullPath,
    () => {
      const { params, name } = router.currentRoute.value;
      if (fixWhenOpen.value && params.pipelineId !== fixWhenOpen.value) fixWhenOpen.value = null;
      const waiting = applyWhenOpen.value ? turn(applyWhenOpen.value) : null;
      if (!waiting || name !== 'TaskEdit' || params.tid !== waiting.context?.identifier) applyWhenOpen.value = null;
    }
  );

  /**
   * From a planned node of a project map: opens the sidebar on a draft offer built from the
   * map (the brief and the workflows to reuse), for the user to check and send. Nothing is
   * sent to the model until they do.
   */
  async function draftFromMap(
    brief: string,
    reuse: ReusedWorkflow[],
    mapLink: { projectIdentifier: string; nodeId: string }
  ) {
    const id = generateIdentifier();
    turns.value.push({
      id,
      prompt: brief,
      phase: 'nomatch',
      text: t('projectMap.assistant.offer'),
      draftRequest: brief,
      reuse: JSON.parse(JSON.stringify(reuse)),
      instructions: await currentInstructions(),
      mapLink: { ...mapLink },
    });
    sidebarOpen.value = true;
  }

  /** The draft joins the map's project and takes the planned node's place. */
  async function linkToMap(mapLink: { projectIdentifier: string; nodeId: string }, taskIdentifier: string) {
    try {
      await invokeCore(SEND.PROJECT_ASSIGN_TASK, { projectIdentifier: mapLink.projectIdentifier, taskIdentifier });
      await invokeCore(SEND.PROJECT_MAP_LINK, {
        identifier: mapLink.projectIdentifier,
        nodeId: mapLink.nodeId,
        key: `task:${taskIdentifier}`,
      });
    } catch (error: any) {
      toast.error(t('projectMap.assistant.linkFailed'), { description: error?.message ?? String(error) });
    }
  }

  /** Opens the sidebar with a request already sent: the dashboard's box. */
  function ask(text: string) {
    sidebarOpen.value = true;
    return submit(text);
  }

  /** Runs a proposal with the values from its form. */
  async function runProposal(id: string, variables: Record<string, unknown>) {
    const entry = turn(id);
    if (!entry?.proposal || entry.phase !== 'proposal') return;
    if (remote.value) {
      entry.phase = 'running';
      entry.variables = variables;
      entry.livePipeline = undefined;
      listen(id);
      window.ipcRenderer.send(SEND.ASSISTANT_RUN, {
        correlationId: id,
        payload: JSON.parse(
          JSON.stringify({
            requestId: entry.requestId,
            identifier: entry.proposal.identifier,
            name: entry.proposal.name,
            variables,
          })
        ),
      });
      return;
    }
    const config = await connection();
    if (!config) return;

    entry.phase = 'running';
    entry.variables = variables;
    entry.livePipeline = undefined;
    listen(id);
    window.ipcRenderer.send(SEND.AGENT_RUN, {
      correlationId: id,
      payload: JSON.parse(
        JSON.stringify({
          ...config,
          prompt: entry.prompt,
          identifier: entry.proposal.identifier,
          name: entry.proposal.name,
          variables,
        })
      ),
    });
  }

  /**
   * Schedules a proposal instead of running it: the workflow runs on its own `when` (plain
   * words or a cron), with the values from its form. Nothing runs now.
   */
  async function scheduleProposal(id: string, variables: Record<string, unknown>, when: string) {
    const entry = turn(id);
    if (!entry?.proposal || entry.phase !== 'proposal' || !when.trim()) return false;
    try {
      const created = await invokeCore<{ scheduleIdentifier: string }>(SEND.SCHEDULE_SET, {
        identifier: entry.proposal.identifier,
        when: when.trim(),
        variables: JSON.parse(JSON.stringify(variables)),
      });
      const all = (await invokeCore<any[]>(SEND.SCHEDULE_LIST).catch(() => [])) ?? [];
      const saved = all.find((s) => s.scheduleIdentifier === created?.scheduleIdentifier);
      entry.schedule = when.trim();
      entry.variables = variables;
      entry.scheduled = {
        scheduleIdentifier: created?.scheduleIdentifier ?? '',
        cron: saved?.cron ?? null,
        runAt: saved?.runAt ?? null,
        everySeconds: saved?.everySeconds ?? null,
        nextRunAt: saved?.nextRunAt ?? null,
      };
      entry.phase = 'scheduled';
      return true;
    } catch (error: any) {
      toast.error(t('agent.schedule.failed'), { description: error?.message ?? String(error) });
      return false;
    }
  }

  /**
   * Has the assistant write the workflow described (the user may have edited it) and save it as a draft.
   * With `acceptMissing` (after drafting stopped on parts it can't do) the rest is drafted, marked incomplete.
   * `schedule` (when it runs on its own) goes with the draft as its proposed schedule; empty means none.
   */
  async function draft(id: string, request: string, acceptMissing: string[] = [], schedule = entryScheduleOf(id)) {
    const entry = turn(id);
    const text = request.trim();
    if (entry?.phase !== 'nomatch' || !text) return;
    if (remote.value) {
      toast.info(t('agent.remote.noDrafts'));
      return;
    }
    const config = await connection();
    if (!config) return;

    entry.phase = 'drafting';
    entry.draftStep = 'writing';
    entry.draftRequest = text;
    entry.schedule = schedule.trim() || undefined;
    entry.draftError = undefined;
    entry.draftGap = undefined;
    listen(id);
    window.ipcRenderer.send(SEND.AGENT_DRAFT, {
      correlationId: id,
      payload: JSON.parse(
        JSON.stringify({
          ...config,
          request: text,
          reuse: entry.reuse ?? [],
          acceptMissing,
          schedule: entry.schedule,
          instructions: entry.instructions,
        })
      ),
    });
  }

  function entryScheduleOf(id: string): string {
    return turn(id)?.schedule ?? '';
  }

  /** Leaves a workflow out of the draft; it's built from actions instead, or not at all. */
  function removeReuse(id: string, identifier: string) {
    const entry = turn(id);
    if (entry?.reuse) entry.reuse = entry.reuse.filter((w) => w.identifier !== identifier);
  }

  /** A workflow to reuse was installed from its hub: the draft runs the installed copy. */
  function adoptInstalledReuse(id: string, identifier: string, installed: { identifier: string; name?: string }) {
    const entry = turn(id);
    if (!entry?.reuse) return;
    entry.reuse = entry.reuse.map((w) =>
      w.identifier === identifier ? { identifier: installed.identifier, name: installed.name ?? w.name } : w
    );
  }

  function dismissProposal(id: string) {
    const entry = turn(id);
    if (entry?.phase === 'proposal' || entry?.phase === 'choice' || entry?.phase === 'nomatch') entry.phase = 'dismissed';
  }

  /** Saves which workflow the user picked for this kind of request, so next time it's proposed first. */
  async function remember(entry: AgentTurn, choice: { identifier: string; name: string }) {
    if (!entry.requestKey) return;
    if (remote.value) {
      // Each user's picks are kept on the Server.
      await invokeCore(SEND.ASSISTANT_CHOOSE, { requestKey: entry.requestKey, identifier: choice.identifier, name: choice.name }).catch(
        (error) => console.error('[agentStore] Could not save the choice:', error)
      );
      return;
    }
    const settingsStore = useSettingsStore();
    try {
      const memory = parseChoiceMemory(settingsStore.get(CHOICE_MEMORY_SETTING));
      const next = rememberChoice(memory, entry.requestKey, choice);
      await settingsStore.set(CHOICE_MEMORY_SETTING, JSON.stringify(next));
    } catch (error) {
      // Forgetting a pick only means the question comes back next time.
      console.error('[agentStore] Could not save the choice:', error);
    }
  }

  /** Answers a "which one?" question: the picked workflow becomes the proposal, the rest alternatives. */
  function choose(id: string, identifier: string) {
    const entry = turn(id);
    if (entry?.phase !== 'choice' || !entry.choice) return;
    const proposal = proposalFromChoice(entry.choice.options, identifier, entry.choice.variables);
    if (!proposal) return;
    entry.proposal = proposal;
    entry.text = '';
    entry.phase = 'proposal';
    void remember(entry, proposal);
  }

  /** Swaps a proposal for one of its alternatives; its form starts from the workflow's defaults. */
  function switchProposal(id: string, identifier: string) {
    const entry = turn(id);
    const current = entry?.proposal;
    const alternative = current?.alternatives.find((alt) => alt.identifier === identifier);
    if (!entry || !current || !alternative) return;
    // Switching away from a proposal is a pick too: remember it like an answer to "which one?".
    void remember(entry, alternative);
    // After a "which one?" every option is known, so the values the agent read carry over.
    const fromChoice = entry.choice
      ? proposalFromChoice(entry.choice.options, identifier, entry.choice.variables)
      : null;
    if (fromChoice) {
      entry.proposal = fromChoice;
      return;
    }
    entry.proposal = {
      identifier: alternative.identifier,
      name: alternative.name,
      variables: {},
      inputs: [],
      alternatives: [
        { identifier: current.identifier, name: current.name, ...(current.hub ? { hub: current.hub } : {}) },
        ...current.alternatives.filter((alt) => alt.identifier !== identifier),
      ],
      ...(alternative.hub ? { hub: alternative.hub } : {}),
    };
  }

  /**
   * After a hub workflow is installed, the proposal points at the installed copy
   * (it has its own identifier) and keeps the values the agent read, so the
   * normal run form takes over.
   */
  function adoptInstalled(id: string, installed: { identifier: string; name?: string }) {
    const entry = turn(id);
    if (!entry?.proposal?.hub) return;
    const next: RunProposal = {
      ...entry.proposal,
      identifier: installed.identifier,
      name: installed.name ?? entry.proposal.name,
    };
    delete next.hub;
    // A pick remembered as the hub entry now means the installed copy.
    const memory = remote.value ? {} : parseChoiceMemory(useSettingsStore().get(CHOICE_MEMORY_SETTING));
    if (entry.requestKey && memory[entry.requestKey]?.identifier === entry.proposal.identifier) {
      void remember(entry, next);
    }
    entry.proposal = next;
  }

  function newChat() {
    for (const id of [...listeners.keys()]) stopListening(id);
    // A run already going keeps going in Core; it's still in History.
    turns.value = [];
    pendingPrompt.value = '';
  }

  async function loadHistory() {
    historyLoading.value = true;
    try {
      history.value = remote.value
        ? fromServerHistory((await invokeCore<ServerAssistantRequest[]>(SEND.ASSISTANT_HISTORY, {})) ?? [])
        : ((await invokeCore<AgentRunRecord[]>(SEND.AGENT_RUN_LIST)) ?? []);
    } finally {
      historyLoading.value = false;
    }
  }

  return {
    configured,
    providerLabel,
    chosenProvider,
    turns,
    sidebarOpen,
    sidebarWidth,
    composerFocusRequest,
    working,
    busyThinking,
    history,
    historyLoading,
    pendingPrompt,
    activeProject,
    refreshActiveProject,
    context,
    contextOff,
    contextTrimmed,
    registerContext,
    clearContextStep: () => contextSource.value?.clearStep?.(),
    submit,
    ask,
    applyChange,
    discardChange,
    retryChange,
    fixRun,
    editField,
    canTakeOverField,
    takeOverField,
    runProposal,
    scheduleProposal,
    dismissProposal,
    switchProposal,
    choose,
    draft,
    draftFromMap,
    adoptInstalled,
    removeReuse,
    adoptInstalledReuse,
    newChat,
    loadHistory,
  };
});
