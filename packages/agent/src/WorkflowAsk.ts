import { explainModelError } from '@/errors';
import { instructionsSection, type AgentInstructions } from '@/instructions';
import yaml from 'js-yaml';
import { randomUUID } from 'node:crypto';
import { stripFence } from '@/DraftLoop';
import {
  changedSettings,
  compareWorkflows,
  keepUntouchedText,
  restoreHidden,
  withStepIdentifiers,
  type WorkflowComparison,
} from '@/workflowChange';
import { capWorkflowContext, workflowContextSection, type WorkflowContext } from '@/workflowContext';
import type { ChatMessage, LLMProvider, TokenUsage, ToolCall, ToolClient, ToolDefinition } from '@/types';

/** Reading docs, then writing a change and fixing what the check finds. */
const MAX_TOOL_ROUNDS = 16;
/** How many times a proposed change may fail the check before the user is told. */
const MAX_PROPOSALS = 3;
/** Earlier questions about the same chat that go along, newest last. */
const MAX_HISTORY = 6;

/**
 * Core tools the model may use while answering about a workflow. All of them only read:
 * it can't run, save or change anything.
 */
export const ASK_MCP_TOOLS = ['list_actions', 'describe_actions', 'authoring_guide', 'search_workflows', 'list_tasks'];

/** Checks a workflow without saving it; the loop calls it, with the problems it already had left out. */
const CHECK_TOOL = 'check_workflow';

export const PROPOSE_CHANGE_TOOL: ToolDefinition = {
  name: 'propose_change',
  description:
    'Hand in an edited version of the workflow. Nothing is saved: it is checked, and the user sees what differs ' +
    'and decides whether to apply it. If the check finds errors you get them back to fix.',
  inputSchema: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description:
          'What the change does, in one line, in the language of the request ("Raises the timeout of step 3 to 60 ' +
          'seconds"). Say so when it makes the workflow delete, send or run something it did not before.',
      },
      yaml: { type: 'string', description: 'The whole edited workflow as YAML, unchanged parts included.' },
      steps: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Identifiers of the existing steps you changed, moved or removed because the request needs it. ' +
          'New steps are not listed.',
      },
      settings: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Fields of the workflow itself (name, description, tags…) and names of existing variables you changed or ' +
          'removed because the request needs it. New variables are not listed. Usually empty.',
      },
    },
    required: ['summary', 'yaml', 'steps'],
  },
};

/** A checked change to the workflow, waiting for the user. */
export interface WorkflowChange {
  summary: string;
  /** The whole edited workflow; secrets still read `[hidden]` (see restoreHidden). */
  source: Record<string, unknown>;
  /**
   * What it touches that the request didn't call for: existing steps by identifier,
   * `:variables` and `:details` (the workflow's own fields).
   */
  unrelated: string[];
  /** Things that are probably wrong but don't stop a run, new with this change. */
  warnings: string[];
}

/** A change proposed earlier in the chat that the user hasn't applied or discarded. */
export interface PendingChange {
  summary: string;
  /** The whole workflow with it, secrets masked. */
  yaml: string;
}

export interface WorkflowAskResult {
  text: string;
  usage: TokenUsage;
  /** The change to show, when the request asked for one. */
  change?: WorkflowChange;
  /** No change passed the check; `text` says so. */
  failed?: boolean;
}

export interface WorkflowAskConfig {
  toolClient: ToolClient;
  provider: LLMProvider;
  /** Names the provider in error messages, e.g. "DeepSeek". */
  providerLabel?: string;
  /** What the user told the assistant once: general and for the project the workflow is in. */
  instructions?: AgentInstructions;
  /** Called immediately before each tool call is handled. */
  onToolCall?: (call: ToolCall) => void;
  /** Called with the tokens of each model call, when the provider reports them. */
  onUsage?: (usage: TokenUsage) => void;
  /** Makes identifiers for the steps a change adds. */
  newIdentifier?: () => string;
}

/** What became of a change proposed earlier: `undone` was applied and then taken back. */
export type EarlierChangeState = 'waiting' | 'applied' | 'undone' | 'discarded' | 'replaced';

/** An earlier question in the same chat and its answer, or the change it was answered with. */
export interface WorkflowAskTurn {
  prompt: string;
  answer?: string;
  change?: { summary: string; state: EarlierChangeState };
  /** The workflow it was about, when it was another one than now. */
  workflowName?: string;
  /** The run it was about (the last run in the builder, or the run page's run). */
  runIdentifier?: string;
  runStartedAt?: string | null;
}

/**
 * What an earlier question gets added when it was about something else than the context
 * now: another workflow, or another run of this one. Without it the model answers "this
 * run" from the earlier answer.
 */
function earlierAbout(turn: WorkflowAskTurn, context: WorkflowContext): string {
  if (turn.workflowName && turn.workflowName !== context.workflow.name) {
    return ` (asked about the workflow "${turn.workflowName}", not the one below)`;
  }
  const now = context.run?.pipelineIdentifier;
  if (turn.runIdentifier && now && turn.runIdentifier !== now) {
    const started = turn.runStartedAt ? ` started ${turn.runStartedAt}` : '';
    return ` (asked about another run of this workflow${started}, not the run below)`;
  }
  return '';
}

const EARLIER_CHANGE_STATE: Record<EarlierChangeState, string> = {
  waiting: 'not applied',
  applied: 'the user applied it',
  undone: 'the user applied it and then took it back',
  discarded: 'the user did not want it',
  replaced: 'replaced by a later one, never applied by itself',
};

/**
 * The changes handed in earlier in the chat and what became of them. Told as notes, not as
 * the model's own messages: from those it learns to answer "Proposed a change: …" in words
 * instead of calling propose_change.
 */
function earlierChangesSection(turns: WorkflowAskTurn[], context: WorkflowContext): string {
  const changes = turns.filter((turn) => turn.change);
  if (!changes.length) return '';
  return [
    '',
    'Changes you handed in earlier in this chat, oldest first:',
    ...changes.map(
      (turn) =>
        `- Asked "${turn.prompt}"${earlierAbout(turn, context)}: ${turn.change!.summary} (${EARLIER_CHANGE_STATE[turn.change!.state]})`
    ),
    'These requests are dealt with. The workflow above is how it is now: when one of these changes is',
    'not in it, the user does not want it there. Do not make it again unless the user asks for it again.',
    'When they do ("make the change again") without saying which, they mean the last one.',
  ].join('\n');
}

const CHANGE_RULES = [
  '- When the user asks for a change ("make the timeout 60s", "add a step that…", "fix it"), call',
  '  propose_change with the whole edited workflow. Never answer with YAML to paste. A question',
  '  ("what should I change?", "why did it fail?") gets an answer in words, not a change.',
  '- The user only gets a change through propose_change. Never write that you proposed or made one:',
  '  without the call, nothing happens.',
  '- You never save or run anything: the user reviews the change and applies it.',
  '- Change only what was asked. Keep every other step, its identifier, order, name, description',
  '  and optional settings exactly as they are; do not tidy up, rename or reorder.',
  '- Leave identifier out of steps you add. Call describe_actions for an action before you add it',
  '  or change settings you are not sure of. Call authoring_guide before adding branches, loops,',
  '  sub-workflows or variables.',
  '- Leave [hidden] values exactly where they are. They cannot be copied to another step or',
  '  variable: for a new step that needs a credential, use a variable or a global variable.',
  '- To fix a failed run, change the workflow so the next run works. When the cause is outside the',
  '  workflow, or the fix needs a value only the user knows, say that instead of guessing.',
];

const NO_CHANGE_RULES = [
  '- This workflow is too long to edit here. When asked to change it, say so, and say exactly what',
  '  to change so the user can do it in the builder.',
];

export function workflowAskSystemPrompt(canChange = true): string {
  return [
    'You help people understand and fix their Tipeline workflows. A workflow is a list of steps;',
    'each step runs an action (`group.name`, e.g. `http.request`) with params, and can write its',
    'result to a variable (`destination`). `{{ x }}` puts a variable into text, `{= x =}` passes',
    'its value as it is (an object, a list, a connection).',
    '',
    'How to answer:',
    '- Answer from the workflow and the run below. Name a step by its number and title from the',
    '  step list below ("step 9, System · Message"; "step 8, Upload to the reports server"): never',
    '  count the steps yourself, and never name a step by its identifier or its `group.name`.',
    '- Talk about the workflow in the words the builder shows (step names, action titles, variable',
    '  names), not in YAML terms such as `label`, `params` or `group`.',
    '- Keep it short: a few sentences or a short list, in Markdown. No preamble.',
    '- When you are not sure what an action or one of its params does, call describe_actions for',
    '  it rather than guessing. list_actions lists every action, for "is there an action that…"',
    '  questions. Call authoring_guide only for questions about the workflow format itself.',
    '- search_workflows and list_tasks find the user\'s other workflows, e.g. ones that already do',
    '  a part, or that this one runs as a sub-workflow.',
    '- For a failed run, start from the failed step and its error, then say what to change to fix',
    '  it: which step, which setting, the new value. Say when the cause is outside the workflow',
    '  (a server down, a wrong password).',
    ...(canChange ? CHANGE_RULES : NO_CHANGE_RULES),
    '- If a question is not about this workflow, answer it briefly anyway.',
    '- An earlier question marked as asked about another workflow or another run was answered',
    '  from that one, so its answer does not describe the workflow or run below. Answer "this',
    '  run" and "this workflow" from the context below only; bring up the earlier one only when',
    '  the user asks to compare.',
  ].join('\n');
}

/** What an answer says about the change the user has on screen, for a follow-up. */
function pendingSection(pending: PendingChange): string {
  return [
    '',
    `You proposed a change the user has not applied yet: ${pending.summary}`,
    'A follow-up such as "also log the result" builds on it: start from the workflow below, which has',
    'that change, and hand in both together. The steps it changed count as asked for.',
    '```yaml',
    pending.yaml.trim(),
    '```',
  ].join('\n');
}

/** Reads YAML the way Core does: dates stay text. */
function parseWorkflow(text: string): Record<string, any> {
  const source = yaml.load(text, { schema: yaml.JSON_SCHEMA });
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('The YAML is not a workflow (expected a mapping with name and pipeline).');
  }
  return source as Record<string, any>;
}

const toYaml = (source: unknown) => yaml.dump(source, { noRefs: true, lineWidth: -1 });

interface CheckResult {
  errors: string[];
  warnings: string[];
}

/**
 * Problems in `after` that `before` didn't have. A step's place in the list may have shifted.
 * Core puts all of a step's setting problems in one message ("connection: Required; sql:
 * Required"), so they're compared one by one: fixing one doesn't make the rest look new.
 */
export function newProblems(before: string[], after: string[]): string[] {
  const parts = (problem: string) => {
    const label = problem.match(/^pipeline\.actions\S* \([^)]*\): /)?.[0] ?? '';
    const step = label.replace(/pipeline\.actions[\w.[\]]*/, '');
    return { label, items: problem.slice(label.length).split('; ').map((text) => ({ text, key: step + text })) };
  };
  const known = new Map<string, number>();
  for (const { key } of before.flatMap((problem) => parts(problem).items)) known.set(key, (known.get(key) ?? 0) + 1);
  return after.flatMap((problem) => {
    const { label, items } = parts(problem);
    const fresh = items.filter(({ key }) => {
      const left = known.get(key) ?? 0;
      if (left > 0) known.set(key, left - 1);
      return left === 0;
    });
    return fresh.length ? [label + fresh.map((item) => item.text).join('; ')] : [];
  });
}

/** Checks proposals against the workflow on screen: only what a change made worse counts. */
class ChangeChecker {
  private baseline: Promise<CheckResult> | null = null;
  private readonly original: Record<string, any>;

  constructor(
    private readonly toolClient: ToolClient,
    originalYaml: string,
    private readonly pending: PendingChange | undefined,
    private readonly newIdentifier: () => string
  ) {
    this.original = parseWorkflow(originalYaml);
  }

  private async run(source: unknown): Promise<CheckResult> {
    const result = JSON.parse(await this.toolClient.callTool(CHECK_TOOL, { yaml: toYaml(source) }));
    return { errors: result.errors ?? [], warnings: result.warnings ?? [] };
  }

  async check(text: string, asked: ReadonlySet<string> = new Set()): Promise<CheckResult & { source?: Record<string, any>; comparison?: WorkflowComparison }> {
    let source: Record<string, any>;
    try {
      const handedIn = withStepIdentifiers(parseWorkflow(stripFence(text)), this.newIdentifier);
      source = keepUntouchedText(handedIn, this.original, asked);
    } catch (error: any) {
      return { errors: [error.message ?? String(error)], warnings: [] };
    }
    // The workflow may have had problems before (a step not filled in yet): not this change's.
    this.baseline ??= this.run(this.original);
    const [before, after] = await Promise.all([this.baseline, this.run(source)]);
    const errors = newProblems(before.errors, after.errors);
    for (const { where } of restoreHidden(source, this.original).misplaced) {
      errors.push(
        `${where} holds [hidden], a secret that isn't there in the workflow. Leave hidden values where they were, ` +
          'and use a variable for a new credential.'
      );
    }
    return {
      errors: [...new Set(errors)],
      warnings: newProblems(before.warnings, after.warnings),
      source,
      comparison: compareWorkflows(this.original, source),
    };
  }

  /** What the change may touch: what it says it was asked to, and what the pending one did. */
  asked(args: Record<string, any>): Set<string> {
    const asked = new Set([args.steps, args.settings].flatMap((list) => (Array.isArray(list) ? list.map(String) : [])));
    if (this.pending) {
      const pending = parseWorkflow(this.pending.yaml);
      const { fields, variables } = changedSettings(this.original, pending);
      const steps = compareWorkflows(this.original, pending).steps.map((step) => step.identifier);
      for (const name of [...steps, ...fields, ...variables]) asked.add(name);
    }
    return asked;
  }

  /** What it touches beyond that: `keys` for the card, `names` for the model. */
  unrelated(comparison: WorkflowComparison, source: unknown, asked: ReadonlySet<string>): { keys: string[]; names: string[] } {
    const steps = comparison.steps
      .filter((step) => step.kind !== 'added' && !asked.has(step.identifier))
      .map((step) => step.identifier);
    const settings = changedSettings(this.original, source);
    const fields = settings.fields.filter((name) => !asked.has(name));
    const variables = settings.variables.filter((name) => !asked.has(name));
    return {
      keys: [...steps, ...(variables.length ? [':variables'] : []), ...(fields.length ? [':details'] : [])],
      names: [
        ...steps.map((identifier) => `step ${identifier}`),
        ...variables.map((name) => `variable ${name}`),
        ...fields.map((name) => `the workflow's ${name}`),
      ],
    };
  }
}

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join('\n');

/**
 * Answers a question about the workflow on the user's page, or proposes a change to it. The
 * context (the workflow as the builder holds it, the picked step, the last run) goes in the
 * system prompt, capped; earlier questions in the chat come along so "and step 5?" makes
 * sense. Its tools only read: a change is checked by Core and handed back for the user to
 * review, never saved. `pending` is the last change not applied yet; a follow-up builds on it.
 */
export async function askAboutWorkflow(
  config: WorkflowAskConfig,
  prompt: string,
  context: WorkflowContext,
  history: WorkflowAskTurn[] = [],
  pending?: PendingChange
): Promise<WorkflowAskResult> {
  const { toolClient, provider } = config;
  const label = config.providerLabel ?? 'The AI provider';
  const available = await toolClient.listTools();
  const outdated = 'Tipeline Core is out of date for the assistant. Restart Core (tipeline stop, then tipeline start) and try again.';
  if (!available.some((tool) => tool.name === 'describe_actions')) throw new Error(outdated);

  const capped = capWorkflowContext(context);
  // A cut workflow can't be handed back whole, so it can't be changed; questions still work.
  let checker: ChangeChecker | null = null;
  if (!capped.workflow.cut && available.some((tool) => tool.name === CHECK_TOOL)) {
    try {
      checker = new ChangeChecker(toolClient, capped.workflow.yaml, pending, config.newIdentifier ?? randomUUID);
    } catch {
      // Not a workflow that can be read back: the same.
    }
  }
  const canChange = checker !== null;
  const tools = [
    ...available.filter((tool) => ASK_MCP_TOOLS.includes(tool.name) || (canChange && tool.name === CHECK_TOOL)),
    ...(canChange ? [PROPOSE_CHANGE_TOOL] : []),
  ];

  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  const earlier = history.slice(-MAX_HISTORY);
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        workflowAskSystemPrompt(canChange) +
        '\n' +
        workflowContextSection(capped) +
        earlierChangesSection(earlier, context) +
        (canChange && pending ? pendingSection(pending) : '') +
        instructionsSection(config.instructions),
    },
  ];
  for (const turn of earlier) {
    if (turn.change || !turn.answer) continue;
    messages.push({ role: 'user', content: turn.prompt + earlierAbout(turn, context) });
    messages.push({ role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: prompt });

  let failures = 0;
  let askedAboutUnrelated = false;

  /** Checks a handed-in change: the change to show, or what to tell the model. */
  const propose = async (args: Record<string, any>): Promise<{ change: WorkflowChange } | { reply: string; errors?: string[] }> => {
    const asked = checker!.asked(args);
    const { errors, warnings, source, comparison } = await checker!.check(String(args.yaml ?? ''), asked);
    if (errors.length || !source || !comparison) {
      return { reply: `Not shown to the user. Fix these and hand it in again:\n${bullets(errors)}`, errors };
    }
    if (!comparison.steps.length && !comparison.variables && !comparison.details) {
      return { reply: 'This is the workflow as it already is. Make the change, or answer in words if none is needed.' };
    }
    const unrelated = checker!.unrelated(comparison, source, asked);
    if (unrelated.keys.length && !askedAboutUnrelated) {
      askedAboutUnrelated = true;
      return {
        reply:
          `This also touches what you did not list: ${unrelated.names.join(', ')}. Put it back exactly as it was, or ` +
          'list it in steps or settings if the request needs it changed, and hand it in again.',
      };
    }
    const summary = typeof args.summary === 'string' ? args.summary.trim() : '';
    return { change: { summary, source, unrelated: unrelated.keys, warnings } };
  };

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const result = await provider.chat(messages, tools).catch((error) => {
      throw explainModelError(error, label);
    });
    if (result.usage) {
      usage.inputTokens += result.usage.inputTokens;
      usage.outputTokens += result.usage.outputTokens;
      config.onUsage?.(result.usage);
    }

    if (!result.toolCalls || result.toolCalls.length === 0) {
      return { text: result.text?.trim() || '(no response)', usage };
    }

    messages.push({ role: 'assistant', content: result.text ?? '', toolCalls: result.toolCalls, raw: result.raw });
    for (const call of result.toolCalls) {
      config.onToolCall?.(call);
      let output: string;
      try {
        if (checker && call.name === PROPOSE_CHANGE_TOOL.name) {
          const outcome = await propose(call.arguments);
          if ('change' in outcome) return { text: result.text?.trim() ?? '', usage, change: outcome.change };
          if (outcome.errors && ++failures >= MAX_PROPOSALS) {
            return {
              text: `Couldn't write a change that passes the checks after ${MAX_PROPOSALS} tries.\n${bullets(outcome.errors)}`,
              usage,
              failed: true,
            };
          }
          output = outcome.reply;
        } else if (checker && call.name === CHECK_TOOL) {
          const { errors, warnings } = await checker.check(String(call.arguments.yaml ?? ''));
          output = JSON.stringify({ valid: errors.length === 0, errors, warnings });
        } else if (ASK_MCP_TOOLS.includes(call.name)) {
          output = await toolClient.callTool(call.name, call.arguments);
        } else {
          output = `Error: "${call.name}" is not available here. You can only read; the user makes changes.`;
        }
      } catch (error: any) {
        output = `Error: ${error.message ?? String(error)}`;
      }
      messages.push({ role: 'tool', toolCallId: call.id, content: output });
    }
  }

  return { text: 'Stopped after too many tool-call rounds without a final answer.', usage };
}
