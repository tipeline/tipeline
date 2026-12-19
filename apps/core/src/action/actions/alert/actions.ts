import { validations } from '@tipeline/schemas';
import { Task as TaskModel } from '@database/models/Task';
import { AlertService } from '@database/services/AlertService';
import { PipelineService } from '@database/services/PipelineService';
import { isDraft } from '@task/Draft';
import type { Task } from '@task/Task';

export interface AlertRaised {
  /** The alert's identifier; null when nothing was saved (a draft's test run, a file that isn't installed). */
  id: string | null;
  key: string;
  count: number;
  isNew: boolean;
  /** Not raised: a parent workflow muted alerts (subtask.exec muteAlerts). Its name. */
  mutedBy?: string;
}

/** What a run page shows: the alerts this run raised (kept on the run's metadata). */
export interface RunAlertNote {
  id: string;
  title: string;
  level: string;
}

/**
 * Runs that keep no alerts:
 * - a draft (a workflow the assistant wrote that nobody has checked yet): a person testing
 *   it in the builder mustn't fill Needs you with real alerts;
 * - a workflow that isn't installed (`tipeline workflow run <file>`): it gets a new
 *   identifier every run, so its alert would link to no workflow, never count up and never
 *   be resolved.
 */
async function keepsNoAlerts(task: Task): Promise<boolean> {
  const identifier = task.getIdentifier();
  if (!identifier) return true;
  const record = await TaskModel.query().findOne({ identifier }).select('metadata');
  return !record || isDraft(record);
}

/** An alert a run didn't raise because a parent workflow muted its alerts (subtask.exec muteAlerts). */
export interface MutedAlertNote {
  title: string;
  level: string;
  mutedBy: string;
}

/**
 * Notes a muted alert on the run and on the run that called it, so it isn't invisible: both
 * run pages list it.
 */
async function noteMutedOnRun(task: Task, note: MutedAlertNote) {
  if (!task.getShouldSave()) return;
  const add = async (id: number | undefined, record: any) => {
    if (!id || !record) return;
    const notes = ((record.metadata as any)?.mutedAlerts ?? []) as MutedAlertNote[];
    if (notes.some((n) => n.title === note.title)) return;
    await PipelineService.mergeMetadata(id, { mutedAlerts: [...notes, note] });
  };
  const pipeline = task.getPipeline();
  if (pipeline.getId()) await add(pipeline.getId(), await PipelineService.getById(pipeline.getId()));
  const parentIdentifier = task.getParentRun?.()?.pipelineIdentifier;
  const parent: any = parentIdentifier ? await PipelineService.getByIdentifier(parentIdentifier) : null;
  if (parent) await add(parent.id, parent);
}

/** Notes the alert on the run and on the run that called it, so both pages say it was raised. */
async function noteOnRun(task: Task, note: RunAlertNote) {
  if (!task.getShouldSave()) return;
  const add = async (id: number | undefined, record: any) => {
    if (!id || !record) return;
    const notes = ((record.metadata as any)?.alerts ?? []) as RunAlertNote[];
    if (notes.some((n) => n.id === note.id)) return;
    await PipelineService.mergeMetadata(id, { alerts: [...notes, note] });
  };
  const pipeline = task.getPipeline();
  if (pipeline.getId()) await add(pipeline.getId(), await PipelineService.getById(pipeline.getId()));
  const parentIdentifier = task.getParentRun?.()?.pipelineIdentifier;
  const parent: any = parentIdentifier ? await PipelineService.getByIdentifier(parentIdentifier) : null;
  if (parent) await add(parent.id, parent);
}

/**
 * @group Actions
 */
export class GroupAlert {
  // --------------------------------------------------
  // Raise
  // --------------------------------------------------

  /**
   * Tells the user something happened: the alert shows in **Needs you** on the
   * dashboard, next to approvals and failed runs. The run doesn't wait; it carries on.
   * `warning` (the default) also counts in the Needs you badge and shows a toast while
   * Tipeline is in front; `critical` also sends a system notification; `info` is only
   * listed. Raising the same `key` again from the same workflow updates the alert that
   * is still open instead of adding one: the count goes up (×2, ×3…), the message and
   * level are refreshed and it points to the latest run. Without a `key`, the title is
   * the key. Dismissing an alert acknowledges it: later raises keep it quiet until
   * `alert.resolve` closes it, unless one is louder than before (a dismissed warning
   * raised as critical), which puts it back in Needs you. Runs that aren't saved still raise it (with no run link);
   * a draft's test run, or a run of a workflow file that isn't installed, doesn't save one.
   * Neither does a sub-workflow whose parent set `muteAlerts`: its run and the parent's run list
   * the alert as not raised, and the step returns `isNew: false` with `mutedBy` (the parent's name).
   *
   * @param params - The input parameters.
   * @returns `{ id, key, count, isNew }`, plus `mutedBy` when alerts were muted.
   * @example
   * ```yaml
   * # Alert on a traffic spike; clear it once traffic is back to normal
   * - group: flow
   *   name: ifConditional
   *   params:
   *     firstOperand: '{{ visits }}'
   *     compareAs: number
   *     operator: gt
   *     secondOperand: '{{ threshold }}'
   *     actions:
   *       - group: alert
   *         name: raise
   *         params:
   *           title: 'Traffic spike: {{ site }}'
   *           message: '{{ visits }} visits in the last hour (usual {{ baseline }})'
   *           level: warning
   *           key: 'spike-{{ site }}'
   * - group: flow
   *   name: elseConditional
   *   params:
   *     actions:
   *       - group: alert
   *         name: resolve
   *         params:
   *           key: 'spike-{{ site }}'
   * ```
   */
  static async raise(params: unknown, task: Task): Promise<AlertRaised> {
    const parsed = validations.alert.raise.runtime.validate(params);
    const key = parsed.key?.trim() || parsed.title.trim();

    const mutedBy = task.getAlertsMutedBy();
    if (mutedBy) {
      await noteMutedOnRun(task, { title: parsed.title.trim(), level: parsed.level ?? 'warning', mutedBy });
      return { id: null, key, count: 0, isNew: false, mutedBy };
    }
    if (await keepsNoAlerts(task)) {
      return { id: null, key, count: 1, isNew: true };
    }

    const pipeline = task.getPipeline();
    const saved = task.getShouldSave() && !!pipeline.getId();
    const { alert, isNew } = await AlertService.raise({
      taskIdentifier: task.getIdentifier(),
      pipelineIdentifier: saved ? pipeline.getIdentifier() : null,
      key,
      title: parsed.title.trim(),
      message: parsed.message ?? null,
      level: parsed.level ?? 'warning',
    });
    await noteOnRun(task, { id: alert.id, title: alert.title, level: alert.level });
    return { id: alert.id, key: alert.key, count: alert.count, isNew };
  }

  // --------------------------------------------------
  // Resolve
  // --------------------------------------------------

  /**
   * Closes this workflow's alert with this `key` because the problem went away. Open
   * or acknowledged, it leaves Needs you. Does nothing when there is none, so it can
   * run every time things are normal (typically in the other branch of the If that
   * raises it). A later raise with the same key opens a new alert. Without a `key` on
   * the raise step, use its title.
   *
   * @param params - The input parameters.
   * @returns `{ resolved }`: whether there was an alert to close.
   * @example
   * ```yaml
   * - group: alert
   *   name: resolve
   *   params:
   *     key: 'spike-{{ site }}'
   * ```
   */
  static async resolve(params: unknown, task: Task): Promise<{ resolved: boolean }> {
    const parsed = validations.alert.resolve.runtime.validate(params);
    if (task.getAlertsMutedBy() || (await keepsNoAlerts(task))) return { resolved: false };
    const resolved = await AlertService.resolve(
      task.getIdentifier(),
      parsed.key.trim(),
      'workflow'
    );
    return { resolved };
  }
}
