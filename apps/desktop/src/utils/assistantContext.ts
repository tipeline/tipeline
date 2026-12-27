import yaml from 'js-yaml';
import {
  capWorkflowContext,
  maskWorkflowSource,
  type WorkflowContext,
  type WorkflowContextOutlineStep,
  type WorkflowContextRun,
  type WorkflowContextRunStep,
  type WorkflowContextStep,
} from '@tipeline/agent/workflow-context';
import { compareWorkflows, workflowDetails, type StepChange } from '@tipeline/agent/workflow-change';
import { countWithDescendants } from '@/utils/rowNumbering';
import { stepName } from '@/utils/stepName';

/**
 * Builds what the Assistant sees of the builder or a run page (see
 * @tipeline/agent/workflow-context). Pure: the pages fetch, this shapes.
 */

/** What the context bar shows; kept up to date by the page, cheap to compute. */
export interface AssistantContextSummary {
  kind: 'workflow' | 'run';
  identifier: string;
  /** The workflow's name: the bar's title and each answer's label. */
  name: string;
  step?: { identifier: string; row?: number; action: string } | null;
  /** The last run's (builder) or the run's (run page) status. */
  runStatus?: string | null;
  /** Which run that is (run page). */
  runIdentifier?: string | null;
  /** The step the run failed on, as `group.name`. */
  failedStep?: string | null;
  unsaved?: boolean;
}

/** A page that gives the Assistant its context. */
export interface AssistantContextSource {
  summary: () => AssistantContextSummary | null;
  /** The whole context, built when a question is sent. */
  build: () => Promise<WorkflowContext | null>;
  /** Forgets the picked step: the bar's × on it. */
  clearStep?: () => void;
  /** The workflow the context is about, with its real values: what a change is compared with. */
  snapshot?: () => any;
  /** Puts an edited workflow in the builder; `code` when its YAML editor is open instead. */
  apply?: (source: any) => 'applied' | 'code';
}

function childrenOf(item: any): any[] | null {
  const children = item?.params?.actions ?? item?.params?.steps;
  return Array.isArray(children) ? children : null;
}

/** A step of the workflow by identifier, with its row as the builder numbers it (from 1, nested steps counted). */
export function findStep(actions: any[] | undefined, identifier: string | null | undefined, start = 1): { step: any; row: number } | null {
  if (!identifier || !Array.isArray(actions)) return null;
  let row = start;
  for (const item of actions) {
    if (item?.identifier === identifier) return { step: item, row };
    const children = childrenOf(item);
    if (children) {
      const found = findStep(children, identifier, row + 1);
      if (found) return found;
    }
    row += countWithDescendants(item);
  }
  return null;
}

function actionName(step: any): string {
  if (!step) return '';
  return step.group ? `${step.group}.${step.name}` : String(step.name ?? '');
}

/** The picked step as the context names it, or null when it's gone from the workflow. */
export function contextStep(source: any, identifier: string | null | undefined): WorkflowContextStep | null {
  const found = findStep(source?.pipeline?.actions, identifier);
  if (!found) return null;
  const description = typeof found.step.description === 'string' ? found.step.description.trim() : '';
  return {
    identifier: found.step.identifier,
    action: actionName(found.step),
    row: found.row,
    ...(description ? { description } : {}),
  };
}

/** How the builder names an action on its rows: group "System", action "Message". */
export type ActionTitle = (group: string, name: string) => { group: string; action: string };

/**
 * Every step as the builder lists it: numbered through nested steps, titled by the step's
 * own name or else its action. The model uses it so "step 9" is the row the user sees.
 */
export function workflowOutline(actions: any[] | undefined, actionTitle?: ActionTitle): WorkflowContextOutlineStep[] {
  const rows: WorkflowContextOutlineStep[] = [];
  const visit = (list: any[], start: number, parentRow?: number) => {
    let row = start;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const action = actionName(item);
      const names = actionTitle && item.group ? actionTitle(item.group, item.name) : null;
      const shown = names ? [names.group, names.action].filter(Boolean).join(' · ') : action;
      rows.push({
        row,
        title: stepName(item, names?.action) || shown,
        action,
        ...(parentRow ? { parentRow } : {}),
        ...(item.disabled ? { disabled: true } : {}),
      });
      const children = childrenOf(item);
      if (children) visit(children, row + 1, row);
      row += countWithDescendants(item);
    }
  };
  if (Array.isArray(actions)) visit(actions, 1);
  return rows;
}

function parseSource(source: unknown): any {
  if (typeof source !== 'string') return source ?? null;
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
}

function ms(value: unknown): number | null {
  if (!value) return null;
  const time = new Date(value as string).getTime();
  return Number.isNaN(time) ? null : time;
}

function duration(start: unknown, end: unknown): number | null {
  const a = ms(start);
  const b = ms(end);
  return a !== null && b !== null && b >= a ? b - a : null;
}

/**
 * A run (Core's pipelineDetail) as the context carries it. Steps are named from the source the
 * run ran with; variable values come from Core with secrets already hidden.
 */
export function contextRun(pipeline: any): WorkflowContextRun | null {
  if (!pipeline?.identifier) return null;
  const source = parseSource(pipeline.source);
  const steps: WorkflowContextRunStep[] = (Array.isArray(pipeline.actions) ? pipeline.actions : []).map((action: any) => {
    const status = action.status === 'failed' || (!action.status && action.error) ? 'failed' : String(action.status ?? 'pending');
    const action_ = action.group ? actionName(action) : actionName(findStep(source?.pipeline?.actions, action.identifier)?.step);
    return {
      identifier: action.identifier,
      ...(action_ ? { action: action_ } : {}),
      status,
      ...(action.error ? { error: String(action.error) } : {}),
      durationMs: duration(action.started_at, action.finished_at),
    };
  });
  const failedStep = steps.find((step) => step.status === 'failed') ?? null;
  const runError = pipeline.metadata?.error ?? pipeline.error ?? null;
  return {
    pipelineIdentifier: pipeline.identifier,
    status: String(pipeline.status ?? 'unknown'),
    startedAt: pipeline.started_at ?? null,
    durationMs: duration(pipeline.started_at, pipeline.finished_at),
    failedStep,
    ...(runError && runError !== failedStep?.error ? { error: String(runError) } : {}),
    steps,
    variables: (Array.isArray(pipeline.variables) ? pipeline.variables : []).map((variable: any) =>
      variable.hidden ? { name: variable.name, value: null, hidden: true } : { name: variable.name, value: variable.value ?? null }
    ),
  };
}

export interface WorkflowContextInput {
  kind: 'workflow' | 'run';
  identifier: string;
  name: string;
  /** The workflow as an object (the builder's, or the run page's saved one). */
  source: unknown;
  unsaved?: boolean;
  selectedStep?: string | null;
  /** Core's pipelineDetail of the last run (builder) or the run on screen. */
  pipeline?: any;
  /** Titles steps the way the builder rows do; without it they're titled `group.name`. */
  actionTitle?: ActionTitle;
}

/** The whole context, secrets masked and capped to size. */
export function buildWorkflowContext(input: WorkflowContextInput): WorkflowContext {
  const source = parseSource(input.source) ?? {};
  const masked = maskWorkflowSource(source);
  return capWorkflowContext({
    kind: input.kind,
    workflow: {
      identifier: input.identifier,
      name: input.name,
      yaml: sourceYaml(masked),
      ...(input.unsaved ? { unsaved: true } : {}),
    },
    outline: workflowOutline(source?.pipeline?.actions, input.actionTitle),
    selectedStep: contextStep(source, input.selectedStep),
    run: contextRun(input.pipeline),
  });
}

/** One part of a proposed change as its card lists it: a step, the variables or the details. */
export interface ChangePart {
  key: string;
  kind: StepChange['kind'];
  /** Its row in the builder: in the new workflow, or the old one for a removed step. */
  row?: number;
  /** The step's title as the builder shows it; none for variables and details. */
  title?: string;
  section: 'step' | 'variables' | 'details';
  /** YAML to compare; the same on both sides for a step that only moved. */
  before: string;
  after: string;
}

/** Long text isn't folded into shorter lines: a model copying those out moves the line breaks. */
export function sourceYaml(source: unknown): string {
  return yaml.dump(source, { noRefs: true, lineWidth: -1 });
}

const partYaml = (value: any): string => {
  if (value === undefined) return '';
  if (Array.isArray(value)) return value.length ? sourceYaml(value).trimEnd() : '';
  // The identifier only ties the step to its row; it says nothing to the reader.
  const { identifier: _identifier, ...rest } = value;
  return sourceYaml(rest).trimEnd();
};

/** What a proposed change touches, secrets masked on both sides. */
export function changeParts(base: any, proposed: any, actionTitle?: ActionTitle): ChangePart[] {
  const before = maskWorkflowSource(base);
  // Masked again: the model may have written a credential out from the request.
  const after = maskWorkflowSource(proposed);
  const comparison = compareWorkflows(before, after);
  const parts: ChangePart[] = comparison.steps.map((change) => {
    const found = findStep((change.kind === 'removed' ? before : after)?.pipeline?.actions, change.identifier);
    const step = change.after ?? change.before;
    const names = actionTitle && step?.group ? actionTitle(step.group, step.name) : null;
    return {
      key: change.identifier,
      kind: change.kind,
      section: 'step',
      row: found?.row,
      title:
        stepName(step, names?.action) ||
        (names ? [names.group, names.action].filter(Boolean).join(' · ') : actionName(step)),
      before: partYaml(change.before),
      after: partYaml(change.after),
    };
  });
  if (comparison.variables) {
    parts.push({
      key: ':variables',
      kind: 'changed',
      section: 'variables',
      before: partYaml(before?.pipeline?.variables ?? []),
      after: partYaml(after?.pipeline?.variables ?? []),
    });
  }
  if (comparison.details) {
    parts.push({
      key: ':details',
      kind: 'changed',
      section: 'details',
      before: partYaml(workflowDetails(before)),
      after: partYaml(workflowDetails(after)),
    });
  }
  return parts;
}

/**
 * Whether an applied change was taken back (undone, or edited back by hand): everything it
 * touched is in the workflow now as it was before it.
 */
export function changeTakenBack(base: any, proposed: any, now: any): boolean {
  const touched = compareWorkflows(maskWorkflowSource(base), maskWorkflowSource(proposed));
  const since = compareWorkflows(base, now);
  const differs = new Set(since.steps.map((step) => step.identifier));
  // A step the change added is in neither, so it doesn't differ once it's gone.
  return (
    !touched.steps.some((step) => differs.has(step.identifier)) &&
    !(touched.variables && since.variables) &&
    !(touched.details && since.details)
  );
}

/** What a chat message or the page is about, enough to tell two apart. */
export interface ContextLabel {
  kind: 'workflow' | 'run';
  identifier: string;
  name: string;
}

function sameContext(a: ContextLabel, b: ContextLabel): boolean {
  return a.kind === b.kind && a.identifier === b.identifier;
}

/**
 * Where the chat gets a "Now looking at …" line: before a message about another workflow (or
 * run) than the message about one before it, and at the end when the page now shows something
 * the chat hasn't been about yet. Messages sent without a workflow don't change what came before.
 */
export function contextBreaks(
  turns: ReadonlyArray<{ id: string; context?: ContextLabel }>,
  current: ContextLabel | null
): { before: Map<string, ContextLabel>; after: ContextLabel | null } {
  const before = new Map<string, ContextLabel>();
  let last: ContextLabel | null = null;
  turns.forEach((turn, index) => {
    if (!turn.context) return;
    if (last ? !sameContext(last, turn.context) : index > 0) before.set(turn.id, turn.context);
    last = turn.context;
  });
  const lastSeen = last as ContextLabel | null;
  const after = current && turns.length > 0 && !(lastSeen && sameContext(lastSeen, current)) ? current : null;
  return { before, after };
}
