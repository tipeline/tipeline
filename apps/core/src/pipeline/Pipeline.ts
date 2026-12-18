import { Action } from '@action/Action';
import { Variable } from '@/variable/Variable';
import { Block } from '@pipeline/Block';
import { Task } from '@task/Task';
import { PipelineRunnerService } from '@database/services/PipelineRunnerService';
import { PipelineBlockService } from '@database/services/PipelineBlockService';
import { PipelineService } from '@database/services/PipelineService';
import { coreEvents } from '@engine/CoreEvents';
import { DebugController } from '@engine/DebugController';
import { coreInfo } from '@utils/runInfo';
import { isNonSerializableVariableType } from '@utils/nonSerializableTypes';
import { containsSecretText, envKeysIn, envSecretValues, isEnvSecretValue, secretFieldValues, secretStringsOf } from '@utils/secretText';
import { GlobalVariableService } from '@database/services/GlobalVariableService';
import {
  ApprovalPendingSignal,
  ApprovalRejectedSignal,
  RunCanceledSignal,
  RunStoppedSignal,
} from '@utils/errors';

export class Pipeline {
  private actions: Array<Action>;
  private variables: Array<Variable>;
  private id: number;
  private identifier: string;
  private task: Task;
  private currentBlockId: number;
  // How a run ended other than completed/failed: waiting for an approval, or canceled
  // (an approval was rejected, or someone canceled the run). Reported on taskEnd as
  // `status`.
  private endStatus: 'paused' | 'canceled' | 'failed' | null = null;
  private currentActionPosition: number;

  constructor(task: Task) {
    this.task = task;
    this.actions = [];
    this.variables = [];
    this.id = 0;
    this.identifier = '';
    this.currentBlockId = 0;
    this.currentActionPosition = 0;
  }

  public addAction(action: Action) {
    this.actions.push(action);
  }

  public setActions(actions: Action[]) {
    this.actions = actions;
  }

  public setVariables(variables: Variable[]) {
    this.variables = variables;
  }

  public addVariables(newVars: Variable[]) {
    this.variables = [...this.variables, ...newVars];
  }

  public getVariables() {
    return this.variables;
  }

  public getIdentifier() {
    return this.identifier;
  }

  public getId() {
    return this.id;
  }

  // The values of the global secrets, which a step can read without a workflow variable
  // ({{ _global.NAME }}): as secret here as the workflow's own. See secretTexts.
  private secretGlobalValues: unknown[] = [];

  /** Takes the global secrets' current values (Block calls it whenever it reads the globals). */
  public setSecretGlobals(values: unknown[]) {
    this.secretGlobalValues = values;
  }

  private async loadSecretGlobals() {
    const records = await GlobalVariableService.getAll().catch(() => []);
    this.setSecretGlobals(records.filter((r: any) => r.secret).map((r: any) => r.value));
  }

  // The values of the `_env.KEY`s this run's steps read ({{ _env.NAME }}): Core can't tell a
  // token from a channel ID, so each one is kept out of what's shown and stored. See secretTexts.
  private envValues = new Set<string>();

  /**
   * Takes the values of every `_env.KEY` the workflow's steps read, nested ones included, before
   * any runs. A run resumed after an approval is a new Pipeline whose earlier steps don't run
   * again, so without this the values only they read were shown in the clear after the resume.
   */
  public noteWorkflowEnvReferences() {
    this.noteEnvReferences(this.actions.map((action: any) => action.getRawParams?.() ?? action.params));
  }

  /** Takes the values of the `_env.KEY`s in a step's params (Block calls it before filling them in). */
  public noteEnvReferences(params: unknown) {
    for (const key of envKeysIn(params)) {
      const value = process.env[key];
      if (isEnvSecretValue(key, value)) this.envValues.add(value);
    }
  }

  // Credentials a step was given under a passphrase/password/privateKey key (an SSH connection's
  // config), however they were filled in: kept out of everything this run shows and stores.
  private fieldSecrets = new Set<string>();

  /**
   * Takes the credentials in a step's filled-in params (Block calls it once they're filled in).
   * Returns the ones it didn't know yet.
   */
  public noteSecretFields(params: unknown): string[] {
    const added: string[] = [];
    for (const value of secretFieldValues(params)) {
      if (this.fieldSecrets.has(value)) continue;
      this.fieldSecrets.add(value);
      added.push(value);
    }
    return added;
  }

  /**
   * The values this run must not show or store in the clear that no secret variable holds: the
   * `_env.KEY`s its steps read, its variables that take their value from the environment, and
   * the credentials its steps were given (noteSecretFields), longest first. Replaced by value.
   */
  public envTexts(): string[] {
    const fromEnv = this.variables
      .filter((variable) => !variable.isSecret() && variable.getScope() === 'env')
      .map((variable) => ({ name: variable.getEnvKey() ?? variable.getName(), value: variable.getValue() }));
    const noted = [...this.envValues, ...this.fieldSecrets].map((value) => ({ name: 'SECRET', value }));
    return secretStringsOf(envSecretValues([...fromEnv, ...noted]));
  }

  /**
   * The texts this run must never show or store in the clear: its secret variables' values,
   * the global secrets' and the environment values it reads (see envTexts), longest first.
   */
  public secretTexts(): string[] {
    const own = this.variables.filter((variable) => variable.isSecret()).map((variable) => variable.getValue());
    return secretStringsOf([...own, ...this.secretGlobalValues, ...this.envTexts()]);
  }

  /** Whether a value holds a secret's value (a variable's, a global's or an environment value), even inside longer text. */
  public containsSecret(value: unknown): boolean {
    return containsSecretText(value, this.secretTexts());
  }

  public getVariableByName(name: string) {
    return this.variables.find((variable) => variable.getName() === name);
  }

  /**
   * Called by Block before each action executes so that flow actions
   * (if/else, loops, etc.) know their parent context when creating child blocks.
   */
  public setCurrentContext(blockId: number, actionPosition: number) {
    this.currentBlockId = blockId;
    this.currentActionPosition = actionPosition;
  }

  public getCurrentContext(): [number, number] {
    return [this.currentBlockId, this.currentActionPosition];
  }

  /**
   * Creates a child pipeline_block for the current action (e.g. a loop iteration
   * or a conditional branch) and returns a ready-to-run Block instance.
   *
   * Pass iteration = null for one-shot branches (if/else/switch).
   * Pass iteration = i for loops so each iteration gets its own DB row.
   *
   * No-ops (returns a plain Block with blockId=0) when shouldSave is false.
   */
  public async createChildBlock(
    actions: Action[],
    iteration: number | null = null,
    metadata?: any
  ): Promise<Block> {
    if (!this.task.getShouldSave()) {
      return new Block(actions, this.task, 0);
    }

    const childBlockRecord = await PipelineBlockService.startBlock(
      this.id,
      actions.filter((a) => !a.disabled).map((a) => a.identifier),
      this.currentBlockId,
      this.currentActionPosition,
      iteration,
      metadata
    );

    return new Block(actions, this.task, childBlockRecord.id);
  }

  /**
   * Final values of the variables the caller asked for (Task.getRequestedOutputs),
   * or undefined when none were requested. Private and secret variables are never
   * reported — the same rule subtask.exec applies to `outputs` read by a parent —
   * and values are JSON-cloned since they cross a worker thread and IPC (live
   * handles such as browser sessions come back as null).
   */
  private collectOutputs(): Record<string, unknown> | undefined {
    const names = this.task.getRequestedOutputs();
    if (!names) return undefined;
    const outputs: Record<string, unknown> = {};
    for (const name of names) {
      const variable = this.getVariableByName(name);
      if (!variable || variable.isSecret() || variable.getVisibility() === 'private') continue;
      try {
        const json = JSON.stringify(variable.getValue());
        outputs[name] = json === undefined ? null : JSON.parse(json);
      } catch {
        outputs[name] = null;
      }
    }
    return outputs;
  }

  /**
   * taskStart's payload; a sub-workflow's also names the run and step that started it.
   * In the debugger a sub-workflow also sends the values it starts with (the props it
   * was given), for the variables column — later changes come with each step's event.
   */
  private startEvent() {
    const parent = this.task.getParentRun();
    const debugged =
      this.task.getCallStack().length > 0 && DebugController.isDebugging(this.task.getCorrelationId());
    return {
      name: this.task.getName(),
      description: this.task.getDescription(),
      pipelineIdentifier: this.getIdentifier(),
      taskIdentifier: this.task.getIdentifier(),
      ...(parent ? { parent } : {}),
      ...(debugged
        ? {
            variables: this.variables.map((v) => ({
              name: v.getName(),
              value: v.isSecret() || isNonSerializableVariableType(v.getType()) ? null : v.getValue(),
            })),
          }
        : {}),
    };
  }

  private async cleanup(): Promise<void> {
    await Promise.all(this.variables.map((variable) => variable.cleanup()));
  }

  private async executeBlock(blockId: number): Promise<void> {
    await this.loadSecretGlobals();
    this.noteWorkflowEnvReferences();
    const block = new Block(this.actions, this.task, blockId);
    await block.run();
  }

  /**
   * Resumes an interrupted pipeline. Reuses the existing pipeline record (by ID),
   * flips its status back to 'running', then re-executes all blocks — Block.run()
   * skips actions that are already 'completed' in the DB.
   */
  /** An approval was rejected (onReject: stop): the run ends as canceled, saying why. */
  private async cancelForRejection(pipelineId: number, rejection: ApprovalRejectedSignal) {
    this.endStatus = 'canceled';
    await PipelineService.updateStatus(pipelineId, 'canceled', {
      finishedAt: new Date(),
      metadata: { reason: 'approval_rejected', message: rejection.message },
    });
  }

  /**
   * Someone canceled the run (or pressed Stop while debugging): it ends as canceled,
   * saying who. A sub-workflow passes the signal up so its parent stops as well; a
   * top-level run ends normally — canceling isn't a failure.
   */
  private async cancelForRequest(pipelineId: number, signal: RunCanceledSignal) {
    this.endStatus = 'canceled';
    if (pipelineId) {
      await PipelineService.updateStatus(pipelineId, 'canceled', {
        finishedAt: new Date(),
        metadata: {
          reason: 'user_canceled',
          message: signal.message,
          canceledBy: signal.canceledBy,
        },
      });
    }
    if (this.task.isAwaitedByParent()) throw signal;
  }

  /**
   * A flow.stop step ended the run early: it completed, with the stop's message. In a
   * sub-workflow only that sub-workflow ends — the parent goes on with its outputs.
   */
  private async completeStopped(pipelineId: number, signal: RunStoppedSignal) {
    await PipelineService.updateStatus(pipelineId, 'completed', {
      finishedAt: new Date(),
      metadata: { reason: 'stopped', ...(signal.reason ? { message: signal.reason } : {}) },
    });
  }

  async resume(pipelineId: number, pipelineIdentifier: string) {
    this.id = pipelineId;
    this.identifier = pipelineIdentifier;

    await PipelineService.updateStatus(pipelineId, 'running');

    const correlationId = this.task.getCorrelationId();

    coreEvents.emit(`taskStart:${correlationId}`, this.startEvent());

    try {
      const rootBlock = await PipelineBlockService.startBlock(
        pipelineId,
        this.actions.filter((a) => !a.disabled).map((a) => a.identifier),
        null,
        null
      );

      await this.executeBlock(rootBlock.id);
      await PipelineService.updateStatus(pipelineId, 'completed', { finishedAt: new Date() });
    } catch (error: any) {
      if (error instanceof ApprovalPendingSignal) {
        this.endStatus = 'paused';
        await PipelineService.updateStatus(pipelineId, 'paused');
        return;
      }
      if (error instanceof ApprovalRejectedSignal) {
        await this.cancelForRejection(pipelineId, error);
        return;
      }
      if (error instanceof RunStoppedSignal) {
        await this.completeStopped(pipelineId, error);
        return;
      }
      if (error instanceof RunCanceledSignal) {
        await this.cancelForRequest(pipelineId, error);
        return;
      }
      this.endStatus = 'failed';
      await PipelineService.updateStatus(pipelineId, 'failed', {
        finishedAt: new Date(),
        metadata: { reason: 'action_error', message: error?.message ?? String(error) },
      });
      throw error;
    } finally {
      const outputs = this.collectOutputs();
      await this.cleanup();
      coreEvents.emit(`taskEnd:${correlationId}`, {
        name: this.task.getName(),
        pipelineIdentifier: this.getIdentifier(),
        taskIdentifier: this.task.getIdentifier(),
        ...(outputs ? { outputs } : {}),
        ...(this.endStatus ? { status: this.endStatus } : {}),
      });
    }
  }

  async runClean() {
    this.id = 0;
    this.identifier = '';

    const correlationId = this.task.getCorrelationId();

    coreEvents.emit(`taskStart:${correlationId}`, this.startEvent());

    try {
      // No DB persistence — blockId 0 is a sentinel for shouldSave=false paths
      await this.executeBlock(0);
    } catch (error: any) {
      if (error instanceof RunStoppedSignal) return;
      if (error instanceof RunCanceledSignal) {
        await this.cancelForRequest(0, error);
        return;
      }
      this.endStatus = 'failed';
      throw error;
    } finally {
      const outputs = this.collectOutputs();
      await this.cleanup();
      coreEvents.emit(`taskEnd:${correlationId}`, {
        name: this.task.getName(),
        pipelineIdentifier: this.getIdentifier(),
        taskIdentifier: this.task.getIdentifier(),
        ...(outputs ? { outputs } : {}),
        ...(this.endStatus ? { status: this.endStatus } : {}),
      });
    }
  }

  async run() {
    const trigger = this.task.getTrigger();
    const parent = this.task.getParentRun();
    const startedBy = this.task.getStartedBy();
    const pipelineRecord = await PipelineRunnerService.startPipeline(
      this.task.getIdentifier(),
      this.variables,
      {
        ...(trigger ? { trigger } : {}),
        ...(parent ? { parent } : {}),
        ...(startedBy ? { startedBy } : {}),
        // The Core (worker) that ran it, for Run details — the same as `_core`.
        core: coreInfo(),
      }
    );

    this.id = pipelineRecord.id;
    this.identifier = pipelineRecord.identifier;

    const rootBlock = await PipelineBlockService.startBlock(
      pipelineRecord.id,
      this.actions.filter((a) => !a.disabled).map((a) => a.identifier),
      null,
      null
    );

    const correlationId = this.task.getCorrelationId();

    coreEvents.emit(`taskStart:${correlationId}`, this.startEvent());

    try {
      await this.executeBlock(rootBlock.id);
      await PipelineService.updateStatus(pipelineRecord.id, 'completed', {
        finishedAt: new Date(),
      });
    } catch (error: any) {
      // Waiting for an approval isn't a failure: the run pauses and the job ends
      // normally; deciding resumes it (Core.approvalDecide).
      if (error instanceof ApprovalPendingSignal) {
        this.endStatus = 'paused';
        await PipelineService.updateStatus(pipelineRecord.id, 'paused');
        return;
      }
      if (error instanceof ApprovalRejectedSignal) {
        await this.cancelForRejection(pipelineRecord.id, error);
        return;
      }
      if (error instanceof RunStoppedSignal) {
        await this.completeStopped(pipelineRecord.id, error);
        return;
      }
      if (error instanceof RunCanceledSignal) {
        await this.cancelForRequest(pipelineRecord.id, error);
        return;
      }
      this.endStatus = 'failed';
      await PipelineService.updateStatus(pipelineRecord.id, 'failed', {
        finishedAt: new Date(),
        metadata: { reason: 'action_error', message: error?.message ?? String(error) },
      });
      throw error;
    } finally {
      const outputs = this.collectOutputs();
      await this.cleanup();
      coreEvents.emit(`taskEnd:${correlationId}`, {
        name: this.task.getName(),
        pipelineIdentifier: this.getIdentifier(),
        taskIdentifier: this.task.getIdentifier(),
        ...(outputs ? { outputs } : {}),
        ...(this.endStatus ? { status: this.endStatus } : {}),
      });
    }
  }
}
