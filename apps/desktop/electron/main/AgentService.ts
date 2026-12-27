import { ipcMain, BrowserWindow } from 'electron';
import {
  McpClient,
  askAboutWorkflow,
  createProvider,
  draftWorkflow,
  editField,
  parseRunResult,
  PROVIDER_LABELS,
  runAgent,
  summarizeRun,
  type AgentInstructions,
  type ChoiceMemory,
  type FieldEditRequest,
  type PendingChange,
  type ProviderName,
  type ReusedWorkflow,
  type TokenUsage,
  type ToolCall,
  type WorkflowAskTurn,
  type WorkflowContext,
} from '@tipeline/agent';
import { generateIdentifier } from '@tipeline/utils';
import { SEND, CORE } from './utils/ipc-channels';
import { CoreService } from './utils/CoreService';
import { paramSyntaxProblems } from '../../src/utils/bindingSyntax';

/**
 * Runs `@tipeline/agent` from the main process — it needs outbound network access
 * (Core's MCP endpoint, the configured LLM provider's API) and API keys that
 * shouldn't live in the renderer. Both steps are fire-and-forget from the renderer
 * (ipcRenderer.send), with phase updates pushed back on `agent:<correlationId>`:
 *
 * 1. AGENT_PROMPT — the model searches the workflows and answers in text, asks
 *    which of a few workflows is meant, or proposes a run (`answer` / `choice` /
 *    `proposal`). Nothing runs at this step.
 * 2. AGENT_RUN — after the user confirms the proposal's form: runs the workflow
 *    through MCP `exec_task`, then asks the model to answer the original request
 *    from the run's public outputs (`task_running` → `run_finished` → `done`).
 *
 * 3. AGENT_DRAFT — when nothing fits and the user asks for one: the model writes
 *    a workflow and Core saves it as a draft (`draft_progress` → `drafted`).
 *
 * 4. AGENT_ASK_WORKFLOW — a question about the workflow on the user's page, with
 *    that page's context (the builder's workflow, the picked step, the last run).
 *    It answers in text (`answer`), or proposes an edited workflow that Core has
 *    checked (`change`). Nothing is saved: the user applies it in the builder.
 *
 * 5. AGENT_EDIT_FIELD — rewrites one field of a step from a short request, with a small
 *    context and usually a cheaper model (`field_value` / `field_note`). The user applies it.
 *
 * Every step reports the tokens it used to the history (added up per request).
 *
 * Each turn is also persisted to Core (agent_run table) via CoreService.localRequest —
 * always local, since the agent feature is local-workspace-only. Persistence failures
 * are logged and swallowed so they never interrupt the live flow.
 */
export class AgentService {
  private readonly window: BrowserWindow;

  constructor(window: BrowserWindow) {
    this.window = window;
  }

  init() {
    ipcMain.on(SEND.AGENT_PROMPT, (_, message: { correlationId: string; payload: AgentPromptPayload }) => {
      void this.prompt(message.correlationId, message.payload);
    });
    ipcMain.on(SEND.AGENT_RUN, (_, message: { correlationId: string; payload: AgentRunPayload }) => {
      void this.run(message.correlationId, message.payload);
    });
    ipcMain.on(SEND.AGENT_DRAFT, (_, message: { correlationId: string; payload: AgentDraftPayload }) => {
      void this.draft(message.correlationId, message.payload);
    });
    ipcMain.on(SEND.AGENT_ASK_WORKFLOW, (_, message: { correlationId: string; payload: AgentAskWorkflowPayload }) => {
      void this.askWorkflow(message.correlationId, message.payload);
    });
    ipcMain.on(SEND.AGENT_EDIT_FIELD, (_, message: { correlationId: string; payload: AgentEditFieldPayload }) => {
      void this.editField(message.correlationId, message.payload);
    });
  }

  /** Adds up the tokens of one step's model calls, for the history. */
  private meter() {
    const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    let reported = false;
    return {
      onUsage: (call: TokenUsage) => {
        reported = true;
        usage.inputTokens += call.inputTokens;
        usage.outputTokens += call.outputTokens;
      },
      /** What to record: nothing when the provider never reported tokens. */
      total: (): TokenUsage | undefined => (reported ? { ...usage } : undefined),
    };
  }

  /**
   * AGENT_ASK_WORKFLOW — answers a question about the workflow on the user's page, or
   * proposes a change to it. The page built the context (secrets masked); nothing is saved.
   */
  private async askWorkflow(correlationId: string, payload: AgentAskWorkflowPayload) {
    const send = (msg: Record<string, any>) => this.send(`agent:${correlationId}`, msg);
    await this.record(CORE.AGENT_RUN_CREATE, { correlationId, prompt: payload.prompt });
    const meter = this.meter();
    try {
      const { mcpClient, provider, providerLabel } = this.connect(payload);
      send({ phase: 'thinking' });
      const { text, change, failed } = await askAboutWorkflow(
        {
          toolClient: mcpClient,
          provider,
          providerLabel,
          instructions: payload.instructions,
          onUsage: meter.onUsage,
          onToolCall: (call: ToolCall) => send({ phase: 'reading', tool: call.name }),
          newIdentifier: generateIdentifier,
        },
        payload.prompt,
        payload.context,
        payload.history ?? [],
        payload.pending
      );
      if (failed) {
        send({ phase: 'error', error: text });
        void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: text, usage: meter.total() });
      } else if (change) {
        send({ phase: 'change', text, change });
        void this.record(CORE.AGENT_RUN_COMPLETE, {
          correlationId,
          answer: `Proposed a change: ${change.summary}`,
          usage: meter.total(),
        });
      } else {
        send({ phase: 'answer', text });
        void this.record(CORE.AGENT_RUN_COMPLETE, { correlationId, answer: text, usage: meter.total() });
      }
    } catch (error: any) {
      const message = error.message ?? String(error);
      send({ phase: 'error', error: message });
      void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: message, usage: meter.total() });
    }
  }

  /** AGENT_EDIT_FIELD — a new text for one field of a step, checked; the user applies it. */
  private async editField(correlationId: string, payload: AgentEditFieldPayload) {
    const send = (msg: Record<string, any>) => this.send(`agent:${correlationId}`, msg);
    const { request } = payload;
    await this.record(CORE.AGENT_RUN_CREATE, { correlationId, prompt: request.prompt });
    const meter = this.meter();
    const fail = (error: string) => {
      send({ phase: 'error', error });
      void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error, usage: meter.total() });
    };
    try {
      const { mcpClient, provider, providerLabel } = this.connect(payload);
      const { value, note, context, failed } = await editField(
        {
          toolClient: mcpClient,
          provider,
          providerLabel,
          instructions: payload.instructions,
          onUsage: meter.onUsage,
          // The step's settings can't be saved with a malformed template in them.
          validate: (value) => {
            const problem = paramSyntaxProblems({ [request.field.name]: value }, request.step.group)[0];
            return problem ? `Malformed {{ }}, {% %} or {= =} (${problem.issue.code}).` : null;
          },
        },
        request
      );
      if (failed) return fail(note);
      send(value === undefined ? { phase: 'field_note', note } : { phase: 'field_value', value, note, context });
      const field = `${request.step.group}.${request.step.name}: ${request.field.name}`;
      void this.record(CORE.AGENT_RUN_COMPLETE, {
        correlationId,
        answer: value === undefined ? note : `Rewrote a field (${field})`,
        usage: meter.total(),
      });
    } catch (error: any) {
      fail(error.message ?? String(error));
    }
  }

  private connect(config: AgentConnection) {
    return {
      mcpClient: new McpClient({ url: config.mcpUrl, token: config.mcpToken }),
      provider: createProvider({
        provider: config.provider,
        apiKey: config.apiKey,
        baseURL: config.baseURL,
        model: config.model,
      }),
      providerLabel: PROVIDER_LABELS[config.provider] ?? config.provider,
    };
  }

  private async prompt(correlationId: string, payload: AgentPromptPayload) {
    const send = (msg: Record<string, any>) => this.send(`agent:${correlationId}`, msg);
    await this.record(CORE.AGENT_RUN_CREATE, { correlationId, prompt: payload.prompt });
    const meter = this.meter();

    try {
      const { mcpClient, provider, providerLabel } = this.connect(payload);
      send({ phase: 'thinking' });

      const outcome = await runAgent(
        {
          toolClient: mcpClient,
          provider,
          providerLabel,
          rememberedChoices: payload.rememberedChoices ?? {},
          instructions: payload.instructions,
          onUsage: meter.onUsage,
          onToolCall: (call: ToolCall) => {
            if (call.name === 'search_workflows') send({ phase: 'searching', query: call.arguments.query ?? '' });
          },
        },
        payload.prompt
      );

      if (outcome.kind === 'answer') {
        send({ phase: 'answer', text: outcome.text, requestKey: outcome.requestKey });
        void this.record(CORE.AGENT_RUN_COMPLETE, { correlationId, answer: outcome.text, usage: meter.total() });
      } else if (outcome.kind === 'nomatch') {
        send({
          phase: 'nomatch',
          text: outcome.text,
          draftRequest: outcome.draftRequest,
          reuse: outcome.reuse,
          schedule: outcome.schedule,
          requestKey: outcome.requestKey,
        });
        void this.record(CORE.AGENT_RUN_COMPLETE, { correlationId, answer: outcome.text, usage: meter.total() });
      } else if (outcome.kind === 'choice') {
        send({
          phase: 'choice',
          text: outcome.text,
          options: outcome.options,
          variables: outcome.variables,
          schedule: outcome.schedule,
          requestKey: outcome.requestKey,
        });
        void this.record(CORE.AGENT_RUN_MARK_PROPOSED, {
          correlationId,
          taskIdentifier: null,
          taskName: outcome.options.map((o) => o.name).join(' / '),
          answer: outcome.text,
          usage: meter.total(),
        });
      } else {
        const { proposal } = outcome;
        send({ phase: 'proposal', text: outcome.text, proposal, schedule: outcome.schedule, requestKey: outcome.requestKey });
        void this.record(CORE.AGENT_RUN_MARK_PROPOSED, {
          correlationId,
          taskIdentifier: proposal.hub ? null : proposal.identifier,
          taskName: proposal.name,
          answer: outcome.text,
          usage: meter.total(),
        });
      }
    } catch (error: any) {
      const message = error.message ?? String(error);
      send({ phase: 'error', error: message });
      void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: message, usage: meter.total() });
    }
  }

  private async run(correlationId: string, payload: AgentRunPayload) {
    const send = (msg: Record<string, any>) => this.send(`agent:${correlationId}`, msg);
    const { identifier, name, variables, prompt } = payload;
    const meter = this.meter();

    try {
      const { mcpClient, provider, providerLabel } = this.connect(payload);
      send({ phase: 'task_running', identifier });
      void this.record(CORE.AGENT_RUN_MARK_TASK_RUNNING, { correlationId, taskIdentifier: identifier });

      const { text } = await mcpClient.callToolRaw('exec_task', { identifier, variables });
      const result = parseRunResult(text);
      if (result.pipelineIdentifier) {
        void this.record(CORE.AGENT_RUN_SET_PIPELINE, {
          correlationId,
          pipelineIdentifier: result.pipelineIdentifier,
        });
      }
      send({ phase: 'run_finished', result });

      // The run card already shows everything exact; a failed summary only costs the sentence above it.
      const answer = await summarizeRun(provider, { prompt, workflowName: name, result, providerLabel, onUsage: meter.onUsage }).catch((err) => {
        console.error('[AgentService] Summary failed:', err);
        return '';
      });
      send({ phase: 'done', answer, result });

      if (result.status === 'failed') {
        void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: result.error ?? 'Run failed', usage: meter.total() });
      } else {
        void this.record(CORE.AGENT_RUN_COMPLETE, { correlationId, answer: answer || result.status, usage: meter.total() });
      }
    } catch (error: any) {
      const message = error.message ?? String(error);
      send({ phase: 'error', error: message });
      void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: message, usage: meter.total() });
    }
  }

  /**
   * AGENT_DRAFT — after the user agrees to have a workflow written: the model
   * writes it and Core saves it as a draft (`draft_progress` → `drafted`). The
   * draft never runs from here; the user tests it in the builder.
   */
  private async draft(correlationId: string, payload: AgentDraftPayload) {
    const send = (msg: Record<string, any>) => this.send(`agent:${correlationId}`, msg);
    const meter = this.meter();
    try {
      const { mcpClient, provider, providerLabel } = this.connect(payload);
      send({ phase: 'draft_progress', step: 'writing' });
      const outcome = await draftWorkflow(
        {
          toolClient: mcpClient,
          provider,
          providerLabel,
          instructions: payload.instructions,
          onUsage: meter.onUsage,
          onProgress: (step) => send({ phase: 'draft_progress', step }),
        },
        payload.request,
        { reuse: payload.reuse ?? [], acceptMissing: payload.acceptMissing ?? [], schedule: payload.schedule }
      );
      if (outcome.kind === 'drafted') {
        send({ phase: 'drafted', draft: outcome });
        void this.record(CORE.AGENT_RUN_MARK_PROPOSED, {
          correlationId,
          taskIdentifier: outcome.identifier,
          taskName: outcome.name,
          answer: `Drafted "${outcome.name}"`,
        }).then(() =>
          this.record(CORE.AGENT_RUN_COMPLETE, { correlationId, answer: `Drafted "${outcome.name}"`, usage: meter.total() })
        );
      } else if (outcome.kind === 'gap') {
        // Nothing was saved: the user decides whether to have the rest drafted.
        send({ phase: 'draft_gap', missing: outcome.missing, possible: outcome.possible });
        void this.record(CORE.AGENT_RUN_COMPLETE, {
          correlationId,
          answer: `Can't draft all of it: ${outcome.missing.join('; ')}`,
          usage: meter.total(),
        });
      } else {
        send({ phase: 'draft_failed', text: outcome.text, errors: outcome.errors });
        void this.record(CORE.AGENT_RUN_FAIL, {
          correlationId,
          error: [outcome.text, ...outcome.errors].join('\n'),
          usage: meter.total(),
        });
      }
    } catch (error: any) {
      const message = error.message ?? String(error);
      send({ phase: 'error', error: message });
      void this.record(CORE.AGENT_RUN_FAIL, { correlationId, error: message, usage: meter.total() });
    }
  }

  private async record(coreEvent: string, payload: Record<string, any>) {
    try {
      await CoreService.localRequest(coreEvent, { correlationId: generateIdentifier(), payload });
    } catch (err) {
      console.error(`[AgentService] Failed to record ${coreEvent}:`, err);
    }
  }

  private send(channel: string, data: any) {
    if (!this.window.isDestroyed()) {
      this.window.webContents.send(channel, data);
    }
  }
}

interface AgentConnection {
  provider: ProviderName;
  apiKey: string;
  baseURL?: string;
  model?: string;
  mcpToken: string;
  mcpUrl: string;
}

interface AgentPromptPayload extends AgentConnection {
  prompt: string;
  /** What the user picked before per kind of request (settings `agent_choices`). */
  rememberedChoices?: ChoiceMemory;
  /** Global instructions plus those of the project the request was made from. */
  instructions?: AgentInstructions;
}

interface AgentDraftPayload extends AgentConnection {
  /** What the workflow should do; the no_match description, possibly edited by the user. */
  request: string;
  /** Workflows the draft should run as steps; ones still on a hub go on its to-do list. */
  reuse?: ReusedWorkflow[];
  /** Parts the user agreed to leave out after drafting stopped on them; the draft is marked incomplete. */
  acceptMissing?: string[];
  /** When it should run on its own ("every 30 seconds"); proposed with the draft, never built into it. */
  schedule?: string;
  /** The instructions the request was sent with. */
  instructions?: AgentInstructions;
}

interface AgentAskWorkflowPayload extends AgentConnection {
  prompt: string;
  /** What the page shows: the workflow (secrets masked), the picked step, the last run. */
  context: WorkflowContext;
  /** Earlier questions in this chat that had a context, with their answers. */
  history?: WorkflowAskTurn[];
  /** A change proposed earlier and not applied yet: a follow-up builds on it. */
  pending?: PendingChange;
  /** Global instructions plus those of the workflow's project. */
  instructions?: AgentInstructions;
}

interface AgentEditFieldPayload extends AgentConnection {
  /** The field, its step (credentials masked) and the names it can use. */
  request: FieldEditRequest;
  instructions?: AgentInstructions;
}

interface AgentRunPayload extends AgentConnection {
  /** The request the run answers; the model writes its summary for it. */
  prompt: string;
  identifier: string;
  name: string;
  variables: Record<string, unknown>;
}
