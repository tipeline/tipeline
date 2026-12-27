/**
 * What the Assistant sees of the page the user is on: the workflow open in the builder
 * (or the run on the run page), the step they picked and the workflow's last run. The page
 * builds it, this file masks and caps it, and the ask loop adds it to the system prompt.
 * No AI SDK imports here: the renderer loads this file.
 */

/** A step as the context names it: where it is and what it does. */
export interface WorkflowContextStep {
  identifier: string;
  /** `group.name` of its action, e.g. `http.request`. */
  action: string;
  /** Its row in the builder, counted from 1 through nested steps. */
  row?: number;
  description?: string;
}

/** A row of the builder's step list: its number and title as the user sees them. */
export interface WorkflowContextOutlineStep {
  /** Counted from 1 through nested steps, as the builder numbers its rows. */
  row: number;
  /** What the row shows: the step's own name, or its action ("System · Message"). */
  title: string;
  /** `group.name` of its action. */
  action: string;
  /** The row of the step it is inside (an If, a loop), when it is nested. */
  parentRow?: number;
  disabled?: boolean;
}

/** One step of a run: how it ended. */
export interface WorkflowContextRunStep {
  identifier: string;
  action?: string;
  status: string;
  error?: string;
  durationMs?: number | null;
}

/** A run of the workflow, with secret values already masked by Core. */
export interface WorkflowContextRun {
  pipelineIdentifier: string;
  status: string;
  startedAt?: string | null;
  durationMs?: number | null;
  /** The step that failed, when one did. */
  failedStep?: WorkflowContextRunStep | null;
  /** The run's own error, when it has one apart from the step's. */
  error?: string | null;
  steps?: WorkflowContextRunStep[];
  /** Final values; a hidden one (secret, env) keeps its name only. */
  variables?: Array<{ name: string; value: unknown; hidden?: boolean }>;
}

export interface WorkflowContext {
  /** The page it came from: the builder, or a run's page. */
  kind: 'workflow' | 'run';
  workflow: {
    identifier: string;
    name: string;
    /** The whole workflow as YAML, secrets masked (see maskWorkflowSource). */
    yaml: string;
    /** The builder holds edits that aren't saved yet; the YAML has them. */
    unsaved?: boolean;
    /** Set by capWorkflowContext when the YAML itself was cut: it can be read, not edited. */
    cut?: boolean;
  };
  /** Every step as the builder lists it, so "step 9" means the same to the model and the user. */
  outline?: WorkflowContextOutlineStep[];
  selectedStep?: WorkflowContextStep | null;
  /** The last run (builder), or the run the page shows (run page). */
  run?: WorkflowContextRun | null;
  /** Set by capWorkflowContext when long values were cut to fit. */
  trimmed?: boolean;
}

/** Above this the context costs more than it helps; long values are cut first. */
export const WORKFLOW_CONTEXT_MAX_CHARS = 20_000;
/** What one run variable's value is cut to when the context is too big. */
const VALUE_TRIM_CHARS = 500;
/** What a step error is cut to when the context is too big. */
const ERROR_TRIM_CHARS = 1_000;

export const MASKED = '[hidden]';

/** Param names that hold a credential when written out literally. */
const SECRET_PARAM = /pass(word|phrase)?$|secret|token|api[-_]?key|private[-_]?key|credential/i;
/** Variable types whose value is a connection or a token, never shown. */
const SECRET_TYPES = new Set(['dbConnection', 'sshConnection', 'oauthToken']);

function isTemplate(value: unknown): boolean {
  return typeof value === 'string' && /\{\{|\{=/.test(value);
}

function maskParams(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskParams);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    // A reference to a variable ({{ x }}, {= x =}) is fine: it names the secret, it isn't one.
    if (SECRET_PARAM.test(key) && inner != null && inner !== '' && typeof inner !== 'object' && !isTemplate(inner)) {
      out[key] = MASKED;
    } else {
      out[key] = maskParams(inner);
    }
  }
  return out;
}

/**
 * A copy of a workflow source with what would leak a secret replaced by `[hidden]`: the
 * values of secret variables and of connection or token variables, and credential params
 * (password, token, apiKey…) written out literally in a step. References to variables stay.
 */
export function maskWorkflowSource<T>(source: T): T {
  const copy = JSON.parse(JSON.stringify(source ?? {}));
  const pipeline = copy?.pipeline;
  if (pipeline && Array.isArray(pipeline.variables)) {
    pipeline.variables = pipeline.variables.map((variable: Record<string, unknown>) => {
      if (!variable || typeof variable !== 'object') return variable;
      const hide = variable.secret === true || SECRET_TYPES.has(String(variable.type));
      return hide && variable.value !== undefined ? { ...variable, value: MASKED } : variable;
    });
  }
  if (pipeline && Array.isArray(pipeline.actions)) pipeline.actions = maskParams(pipeline.actions);
  return copy;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}… [cut]` : text;
}

function sizeOf(context: WorkflowContext): number {
  return JSON.stringify(context).length;
}

/**
 * The context made to fit WORKFLOW_CONTEXT_MAX_CHARS, cutting the least useful parts first:
 * long run values, then step errors, then the run's step list, then the YAML itself.
 * `trimmed` says something was cut, so the context bar can say so.
 */
export function capWorkflowContext(context: WorkflowContext, max = WORKFLOW_CONTEXT_MAX_CHARS): WorkflowContext {
  const next: WorkflowContext = JSON.parse(JSON.stringify(context));
  delete next.trimmed;
  if (sizeOf(next) <= max) return next;

  if (next.run?.variables) {
    next.run.variables = next.run.variables.map((variable) => {
      if (variable.hidden || variable.value == null) return variable;
      const text = typeof variable.value === 'string' ? variable.value : JSON.stringify(variable.value);
      return text.length > VALUE_TRIM_CHARS ? { ...variable, value: cut(text, VALUE_TRIM_CHARS) } : variable;
    });
  }
  if (sizeOf(next) > max && next.run) {
    const trimError = (step?: WorkflowContextRunStep | null) =>
      step?.error ? { ...step, error: cut(step.error, ERROR_TRIM_CHARS) } : step;
    next.run.failedStep = trimError(next.run.failedStep) ?? next.run.failedStep;
    next.run.steps = next.run.steps?.map((step) => trimError(step)!);
    if (next.run.error) next.run.error = cut(next.run.error, ERROR_TRIM_CHARS);
  }
  if (sizeOf(next) > max && next.run?.steps) {
    // The failed step is kept on its own; the others only say they ran.
    delete next.run.steps;
  }
  next.trimmed = true;
  const over = sizeOf(next) - max;
  // The cut marker adds a few characters back; JSON escaping of the YAML can add more.
  if (over > 0) next.workflow.cut = true;
  if (over > 0) next.workflow.yaml = cut(next.workflow.yaml, Math.max(0, next.workflow.yaml.length - over - 20));
  while (sizeOf(next) > max && next.workflow.yaml.length > 0) {
    next.workflow.yaml = cut(next.workflow.yaml.replace(/… \[cut\]$/, ''), Math.floor(next.workflow.yaml.length * 0.9));
  }
  return next;
}

/** The system prompt section that hands the model the context. */
export function workflowContextSection(context: WorkflowContext): string {
  const parts = [
    '',
    context.kind === 'run'
      ? 'The user is looking at a run of the workflow below. Answer about this workflow and this run.'
      : 'The user has the workflow below open in the builder. Answer about this workflow.',
    'The YAML is the workflow as it is now' + (context.workflow.unsaved ? ', including edits not saved yet.' : '.'),
    'Values shown as [hidden] are secrets: never guess them or ask for them.',
  ];
  if (context.trimmed) parts.push('Some long values were cut to fit ("… [cut]").');
  parts.push('', `Workflow "${context.workflow.name}" (${context.workflow.identifier}):`, '```yaml', context.workflow.yaml.trim(), '```');

  if (context.outline?.length) {
    parts.push(
      '',
      'The steps as the builder lists them. Its rows are numbered through nested steps, so a step inside an If or a loop has its own number. Use these numbers and titles:'
    );
    for (const step of context.outline) {
      const notes = [step.action, step.parentRow ? `inside step ${step.parentRow}` : '', step.disabled ? 'disabled' : '']
        .filter(Boolean)
        .join(', ');
      parts.push(`${step.row}. ${step.title} (${notes})`);
    }
  }

  const step = context.selectedStep;
  if (step) {
    const where = step.row ? `step ${step.row}, ` : '';
    parts.push('', `The user has picked ${where}${step.action} (identifier ${step.identifier}). "This step" means it.`);
  }

  const run = context.run;
  if (run) {
    parts.push('', context.kind === 'run' ? 'The run on screen:' : 'The last run:', '```json', JSON.stringify(run, null, 2), '```');
  } else if (context.kind === 'workflow') {
    parts.push('', 'The workflow has not run yet.');
  }
  return parts.join('\n');
}
