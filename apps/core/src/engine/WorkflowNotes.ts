import { TaskService } from '@database/services/TaskService';
import { TrashService } from '@database/services/TrashService';
import {
  subworkflowContract,
  subworkflowSteps,
  variableTypes,
  type ContractIssueKind,
} from '@engine/SubworkflowContract';

/**
 * Things to know about a workflow's sub-workflow steps, shown on its Overview, on the step in
 * the builder and as a badge in the workflows list. None stops anything by itself; each says
 * why a run may not do what it used to.
 */
export type WorkflowNote =
  /** It calls a workflow installed from a hub that was changed here since. */
  | {
      kind: 'modified_child';
      step: string;
      stepIdentifier?: string;
      child: { identifier: string; name: string };
    }
  /** The workflow it calls isn't installed (any more). */
  | {
      kind: 'missing_child';
      step: string;
      stepIdentifier?: string;
      name: string;
      hub?: string;
      inTrash?: true;
    }
  /** Its call no longer fits the workflow it calls (an input or output went away...). */
  | {
      kind: 'child_contract';
      step: string;
      stepIdentifier?: string;
      child: { identifier: string; name: string };
      issues: { kind: ContractIssueKind; name: string }[];
    };

const TEMPLATED = /\{\{|\{=/;

const parse = (source: unknown): any => {
  if (!source) return null;
  if (typeof source === 'object') return source;
  try {
    return JSON.parse(String(source));
  } catch {
    return null;
  }
};

/** The notes for one workflow source. `hubId`: the hub it was installed from, if any. */
export async function notesForSource(
  source: unknown,
  hubId?: string | null
): Promise<WorkflowNote[]> {
  const parsed = parse(source);
  if (!parsed) return [];
  const types = variableTypes(parsed);
  const notes: WorkflowNote[] = [];
  const modifiedSeen = new Set<string>();

  for (const { action, at } of subworkflowSteps(parsed)) {
    const params = action?.params ?? {};
    // The step's label, else its position: Desktop words it.
    const step =
      typeof action?.label === 'string' && action.label.trim() ? action.label.trim() : at;
    const stepIdentifier = typeof action?.identifier === 'string' ? action.identifier : undefined;
    const ref = typeof params.hub === 'string' && params.hub.trim() ? params.hub.trim() : undefined;
    const identifier =
      typeof params.identifier === 'string' && !TEMPLATED.test(params.identifier)
        ? params.identifier
        : undefined;
    if (!identifier && !ref) continue;

    let child: any = identifier ? await TaskService.getByIdentifier(identifier) : null;
    if (!child && ref) {
      // Installed again from its hub: a run finds it the same way.
      const copy = await TaskService.findHubCopy(ref, hubId);
      if (copy) child = await TaskService.getByIdentifier(copy.identifier);
    }
    if (!child) {
      const trashed = identifier ? await TrashService.findByIdentifier('task', identifier) : null;
      notes.push({
        kind: 'missing_child',
        step,
        ...(stepIdentifier ? { stepIdentifier } : {}),
        name: trashed?.name ?? ref ?? identifier!,
        ...(ref ? { hub: ref } : {}),
        ...(trashed ? { inTrash: true as const } : {}),
      });
      continue;
    }

    const childRef = { identifier: child.identifier, name: child.name };
    if (
      child.source_type === 'hub' &&
      TaskService.hubEdited(child) &&
      !modifiedSeen.has(child.identifier)
    ) {
      modifiedSeen.add(child.identifier);
      notes.push({
        kind: 'modified_child',
        step,
        ...(stepIdentifier ? { stepIdentifier } : {}),
        child: childRef,
      });
    }
    const { issues } = subworkflowContract(params, child.source, `"${child.name}"`, types);
    if (issues.length) {
      notes.push({
        kind: 'child_contract',
        step,
        ...(stepIdentifier ? { stepIdentifier } : {}),
        child: childRef,
        issues: issues.map(({ kind, name }) => ({ kind, name })),
      });
    }
  }
  return notes;
}

/** The notes for an installed workflow. */
export async function workflowNotes(identifier: string): Promise<WorkflowNote[]> {
  const record: any = await TaskService.getByIdentifier(identifier);
  if (!record) return [];
  return await notesForSource(record.source, record.hub_id ?? null);
}

/** How many notes each workflow with sub-workflow steps has, for the workflows list (none: left out). */
export async function workflowNoteCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const task of await TaskService.getAllWithSource()) {
    if (!task.source || !task.source.includes('"subtask"')) continue;
    const notes = await workflowNotes(task.identifier);
    if (notes.length) counts[task.identifier] = notes.length;
  }
  return counts;
}
