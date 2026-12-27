import { explainModelError } from '@/errors';
import { instructionsSection, type AgentInstructions } from '@/instructions';
import { capWorkflowContext, workflowContextSection, type WorkflowContext } from '@/workflowContext';
import type { ChatMessage, LLMProvider, TokenUsage, ToolCall, ToolClient } from '@/types';

const MAX_TOOL_ROUNDS = 8;
/** Earlier questions about the same chat that go along, newest last. */
const MAX_HISTORY = 6;

/**
 * Core tools the model may use while answering about a workflow. All of them only read:
 * it can't run, save or change anything.
 */
export const ASK_MCP_TOOLS = ['list_actions', 'describe_actions', 'authoring_guide', 'search_workflows', 'list_tasks'];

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
}

/** An earlier question in the same chat and its answer. */
export interface WorkflowAskTurn {
  prompt: string;
  answer: string;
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

export function workflowAskSystemPrompt(): string {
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
    '- You cannot change, save or run the workflow. When asked to change it, say exactly what to',
    '  change so the user can do it in the builder.',
    '- If a question is not about this workflow, answer it briefly anyway.',
    '- An earlier question marked as asked about another workflow or another run was answered',
    '  from that one, so its answer does not describe the workflow or run below. Answer "this',
    '  run" and "this workflow" from the context below only; bring up the earlier one only when',
    '  the user asks to compare.',
  ].join('\n');
}

/**
 * Answers a question about the workflow on the user's page. The context (the workflow as
 * the builder holds it, the picked step, the last run) goes in the system prompt, capped;
 * earlier questions in the chat come along so "and step 5?" makes sense. Read-only tools.
 */
export async function askAboutWorkflow(
  config: WorkflowAskConfig,
  prompt: string,
  context: WorkflowContext,
  history: WorkflowAskTurn[] = []
): Promise<{ text: string; usage: TokenUsage }> {
  const { toolClient, provider } = config;
  const label = config.providerLabel ?? 'The AI provider';
  const tools = (await toolClient.listTools()).filter((tool) => ASK_MCP_TOOLS.includes(tool.name));
  if (!tools.some((tool) => tool.name === 'describe_actions')) {
    throw new Error('Tipeline Core is out of date for the assistant. Restart Core (tipeline stop, then tipeline start) and try again.');
  }

  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        workflowAskSystemPrompt() + '\n' + workflowContextSection(capWorkflowContext(context)) + instructionsSection(config.instructions),
    },
  ];
  for (const turn of history.slice(-MAX_HISTORY)) {
    messages.push({ role: 'user', content: turn.prompt + earlierAbout(turn, context) });
    messages.push({ role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: prompt });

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
      if (ASK_MCP_TOOLS.includes(call.name)) {
        try {
          output = await toolClient.callTool(call.name, call.arguments);
        } catch (error: any) {
          output = `Error: ${error.message ?? String(error)}`;
        }
      } else {
        output = `Error: "${call.name}" is not available here. You can only read; the user makes changes.`;
      }
      messages.push({ role: 'tool', toolCallId: call.id, content: output });
    }
  }

  return { text: 'Stopped after too many tool-call rounds without a final answer.', usage };
}
