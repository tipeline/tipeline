import { AgentRun as AgentRunModel } from '@database/models/AgentRun';
import { TaskService } from '@database/services/TaskService';

const HISTORY_LIMIT = 100;

interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
}

/** Whole, non-negative token counts, or nothing when none were reported. */
function usageColumns(usage?: TokenUsage | null): { input_tokens?: number; output_tokens?: number } {
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
  const input = count(usage?.inputTokens);
  const output = count(usage?.outputTokens);
  return {
    ...(input !== undefined ? { input_tokens: input } : {}),
    ...(output !== undefined ? { output_tokens: output } : {}),
  };
}

export class AgentRunService {
  static async create(correlationId: string, prompt: string) {
    return await AgentRunModel.query().insert({
      correlation_id: correlationId,
      prompt,
      status: 'running',
    });
  }

  /**
   * The agent picked a workflow and is waiting for the user to confirm the run.
   * A hub workflow isn't installed yet, so it's recorded by name only: there's
   * no local identifier to link to until the user installs it.
   */
  static async markProposed(
    correlationId: string,
    taskIdentifier: string | null,
    answer: string,
    taskName?: string | null,
    usage?: TokenUsage | null
  ) {
    const task = taskIdentifier ? await TaskService.getByIdentifier(taskIdentifier) : null;
    await AgentRunModel.query()
      .patch({
        status: 'proposed',
        task_identifier: task ? taskIdentifier : null,
        task_name: task?.name ?? taskName ?? null,
        answer,
      })
      .where({ correlation_id: correlationId });
    await AgentRunService.addUsage(correlationId, usage);
  }

  static async markTaskRunning(correlationId: string, taskIdentifier: string) {
    const task = await TaskService.getByIdentifier(taskIdentifier);
    await AgentRunModel.query()
      .patch({ status: 'running', task_identifier: taskIdentifier, task_name: task?.name ?? null })
      .where({ correlation_id: correlationId });
  }

  /**
   * Core never persists a pipeline's own correlationId anywhere (it only exists as an
   * ephemeral event-emission key), so exec_task can't hand back which pipeline it just
   * started. The desktop renderer is the only place that can match the two up (by
   * watching the live stream for a matching taskIdentifier) — this lets it write the
   * result back once it resolves.
   */
  static async setPipeline(correlationId: string, pipelineIdentifier: string) {
    await AgentRunModel.query()
      .patch({ pipeline_identifier: pipelineIdentifier })
      .where({ correlation_id: correlationId });
  }

  static async complete(correlationId: string, answer: string, usage?: TokenUsage | null) {
    const patchData: Record<string, any> = { status: 'done', answer, finished_at: new Date().toISOString() };
    await AgentRunModel.query().patch(patchData).where({ correlation_id: correlationId });
    await AgentRunService.addUsage(correlationId, usage);
  }

  static async fail(correlationId: string, error: string, usage?: TokenUsage | null) {
    const patchData: Record<string, any> = { status: 'error', error, finished_at: new Date().toISOString() };
    await AgentRunModel.query().patch(patchData).where({ correlation_id: correlationId });
    await AgentRunService.addUsage(correlationId, usage);
  }

  /**
   * Adds tokens to a request: one request can be recorded in steps (a proposal, then its
   * run's summary; a "nothing fits", then its draft), and each step adds what it used.
   */
  static async addUsage(correlationId: string, usage?: TokenUsage | null) {
    const add = usageColumns(usage);
    if (!add.input_tokens && !add.output_tokens) return;
    const row = await AgentRunModel.query().findOne({ correlation_id: correlationId });
    if (!row) return;
    await AgentRunModel.query()
      .patch({
        input_tokens: (row.input_tokens ?? 0) + (add.input_tokens ?? 0),
        output_tokens: (row.output_tokens ?? 0) + (add.output_tokens ?? 0),
      })
      .where({ correlation_id: correlationId });
  }

  static async list() {
    return await AgentRunModel.query().orderBy('created_at', 'desc').limit(HISTORY_LIMIT);
  }
}
