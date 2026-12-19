import { coerceVariableValue } from '@utils/coerceVariableValue';
import { workflowInputs } from '@engine/WorkflowCatalog';

/**
 * What a call to another workflow relies on: a sub-workflow step's `props` and `outputs`, or
 * an app runnable's `inputs` and `outputs`, checked against the workflow it calls. Used by the
 * assistant's draft check (WorkflowAuthoring), by hub installs and updates (HubSubworkflows)
 * and by a workflow's notes. Reads sources only; nothing here touches the database.
 */

export const PLAIN_TYPES = new Set(['string', 'number', 'boolean', 'date', 'array', 'object']);
const A_TYPE: Record<string, string> = {
  string: 'text',
  number: 'a number',
  boolean: 'true or false',
  date: 'a date',
  array: 'a list',
  object: 'an object',
};
export const aType = (type: string) => A_TYPE[type] ?? `a ${type}`;

/**
 * Whether a value of one variable type can be set on a variable of another, as
 * Variable.setValue converts it (coerceVariableValue): always, only for some
 * values ("maybe": text must read as a number, a list must be JSON), or never.
 * Opened and loaded types (browser, connections, images) only take their own type.
 */
export function typeFit(from: string, to: string): 'ok' | 'maybe' | 'no' {
  if (from === to) return 'ok';
  if (!PLAIN_TYPES.has(from) || !PLAIN_TYPES.has(to)) return 'no';
  switch (to) {
    case 'string':
      return from === 'array' || from === 'object' ? 'no' : 'ok';
    case 'number':
      return from === 'string' || from === 'date' ? 'maybe' : 'no';
    case 'date':
      return from === 'string' || from === 'number' ? 'maybe' : 'no';
    default:
      // boolean, array, object: only from text that reads as one.
      return from === 'string' ? 'maybe' : 'no';
  }
}

const WHOLE_VALUE = /^\{=\s*(\w+)\s*=\}$/;
const WHOLE_TEXT = /^\{\{\s*(\w+)\s*\}\}$/;

/**
 * Checks one value passed between workflows against the type it lands in: a prop
 * (this workflow's value → the other one's input) or an output (back the other way).
 * A fixed value is converted the way a run would; a variable is judged by its
 * declared type. A path inside a variable ("order.id") or text mixing words and
 * variables can't be typed here, except that text never becomes a list, an object
 * or an opened type.
 */
export function checkPassedType(
  value: unknown,
  to: string | undefined,
  types: Map<string, string>,
  where: string,
  errors: string[],
  warnings: string[]
) {
  if (!to || to === 'any') return;

  const fit = (from: string, name: string) => {
    const result = typeFit(from, to);
    if (result === 'no') {
      errors.push(`${where}: "${name}" holds ${aType(from)}, but it needs ${aType(to)}.`);
    } else if (result === 'maybe') {
      warnings.push(
        `${where}: "${name}" holds ${aType(from)}; the run stops unless it reads as ${aType(to)}.`
      );
    }
  };

  if (typeof value === 'string' && /\{\{|\{=/.test(value)) {
    const whole = WHOLE_VALUE.exec(value.trim());
    if (whole) {
      const from = types.get(whole[1]);
      if (from) fit(from, whole[1]);
      return;
    }
    const text = WHOLE_TEXT.exec(value.trim());
    if (text) {
      const from = types.get(text[1]);
      if (!from) return;
      if (to === 'array' || to === 'object' || !PLAIN_TYPES.has(to)) {
        errors.push(
          `${where}: needs ${aType(to)}; pass it as it is with '{= ${text[1]} =}', not as text.`
        );
      } else if (to !== 'string') {
        // '{{ }}' writes the value out as text, so a text input takes any variable.
        fit(from, text[1]);
      }
      return;
    }
    // Words mixed with variables always make text.
    if (
      to === 'number' ||
      to === 'boolean' ||
      to === 'array' ||
      to === 'object' ||
      !PLAIN_TYPES.has(to)
    ) {
      errors.push(`${where}: text mixing words and variables can't become ${aType(to)}.`);
    }
    return;
  }

  if (!PLAIN_TYPES.has(to)) {
    errors.push(
      `${where}: needs ${aType(to)}, which only a variable can hold. Pass one with '{= name =}'.`
    );
    return;
  }
  try {
    coerceVariableValue(value, to as any, 'value');
  } catch {
    errors.push(`${where}: ${JSON.stringify(value)} can't be used as ${aType(to)}.`);
  }
}

/** Every subtask.exec step, at any depth, with where it sits. */
export function collectSubworkflowSteps(
  actions: any[],
  path: string,
  found: Array<{ action: any; at: string }>
) {
  if (!Array.isArray(actions)) return;
  actions.forEach((action, index) => {
    const at = `${path}[${index}]`;
    if (action?.group === 'subtask' && action?.name === 'exec') found.push({ action, at });
    collectSubworkflowSteps(action?.params?.actions, `${at}.params.actions`, found);
    if (Array.isArray(action?.params?.statements)) {
      action.params.statements.forEach((statement: any, s: number) =>
        collectSubworkflowSteps(statement?.actions, `${at}.params.statements[${s}].actions`, found)
      );
    }
  });
}

export type ContractIssueKind =
  /** A `props` / `inputs` key that names no variable of the called workflow. */
  | 'no_input'
  /** A `props` / `inputs` key that names a private variable. */
  | 'private_input'
  /** A `props` key that names an output (`output: true`), which a caller can't set. */
  | 'output_as_input'
  /** A required input without a default that the call doesn't set. */
  | 'required_input'
  /** An `outputs` name that is no variable of the called workflow. */
  | 'no_output'
  /** An `outputs` name that is private. */
  | 'private_output'
  /** An app runnable output that is secret: an app never gets one (Pipeline.collectOutputs). */
  | 'secret_output'
  /** A value that can never fit the type it lands in. */
  | 'type';

export interface ContractIssue {
  kind: ContractIssueKind;
  /** The variable the issue is about. */
  name: string;
  /** A sentence without the step's label, e.g. `"Summary" (abc) has no input "site". Its inputs: none.` */
  message: string;
}

export interface ContractResult {
  issues: ContractIssue[];
  /** Values that may not fit their type, depending on what they hold at run time. */
  warnings: string[];
}

const parse = (source: unknown): any => {
  if (!source) return {};
  if (typeof source === 'object') return source;
  try {
    return JSON.parse(String(source));
  } catch {
    return {};
  }
};

const isPrivate = (variable: any) => (variable?.visibility ?? 'private') === 'private';

function variablesByName(source: any): Map<string, any> {
  const variables: any[] = Array.isArray(source?.pipeline?.variables)
    ? source.pipeline.variables
    : [];
  return new Map(variables.filter((v) => typeof v?.name === 'string').map((v) => [v.name, v]));
}

/** A workflow's declared variable types by name, for checking values passed in and out. */
export function variableTypes(source: unknown): Map<string, string> {
  const variables: any[] = Array.isArray(parse(source)?.pipeline?.variables)
    ? parse(source).pipeline.variables
    : [];
  return new Map(
    variables
      .filter((v) => typeof v?.name === 'string' && typeof v?.type === 'string')
      .map((v) => [v.name, v.type])
  );
}

/**
 * Checks a `subtask.exec` step's `props` and `outputs` against the workflow it calls. `what`
 * names that workflow in messages (`"Summary" (abc123)`); `parentTypes` are the calling
 * workflow's variable types. Outputs may be secret: the parent gets them marked sensitive.
 */
export function subworkflowContract(
  params: any,
  childSource: unknown,
  what: string,
  parentTypes: Map<string, string> = new Map()
): ContractResult {
  const issues: ContractIssue[] = [];
  const warnings: string[] = [];
  const source = parse(childSource);
  const byName = variablesByName(source);
  const props: Record<string, unknown> =
    params?.props && typeof params.props === 'object' ? params.props : {};
  const outputs: Record<string, unknown> =
    params?.outputs && typeof params.outputs === 'object' ? params.outputs : {};
  const inputs = workflowInputs(source);
  const inputNames = inputs.map((input) => input.name).join(', ') || 'none';
  const readable =
    [...byName.values()]
      .filter((v) => !isPrivate(v))
      .map((v) => v.name)
      .join(', ') || 'none';

  for (const key of Object.keys(props)) {
    const variable = byName.get(key);
    if (!variable) {
      issues.push({
        kind: 'no_input',
        name: key,
        message: `${what} has no input "${key}". Its inputs: ${inputNames}.`,
      });
    } else if (isPrivate(variable)) {
      issues.push({
        kind: 'private_input',
        name: key,
        message: `"${key}" is private in ${what}, so it can't be set from here. Its inputs: ${inputNames}.`,
      });
    } else if (variable.output) {
      issues.push({
        kind: 'output_as_input',
        name: key,
        message: `"${key}" is an output of ${what}, not an input. Read it with "outputs" instead.`,
      });
    } else {
      const errors: string[] = [];
      checkPassedType(
        props[key],
        variable.type ?? 'string',
        parentTypes,
        `input "${key}" of ${what}`,
        errors,
        warnings
      );
      for (const message of errors) issues.push({ kind: 'type', name: key, message });
    }
  }

  // A run doesn't stop for a missing input: the other workflow would carry on with it empty.
  for (const input of inputs) {
    if (input.required && input.default === undefined && !(input.name in props)) {
      issues.push({
        kind: 'required_input',
        name: input.name,
        message:
          `${what} needs the input "${input.name}" (${aType(input.type)}). Set it in props: a value, ` +
          `an input of this workflow, or an output of an earlier step.`,
      });
    }
  }

  for (const [target, from] of Object.entries(outputs)) {
    if (typeof from !== 'string') continue;
    const variable = byName.get(from);
    if (!variable) {
      issues.push({
        kind: 'no_output',
        name: from,
        message: `${what} has no variable "${from}" to read into "${target}". It returns: ${readable}.`,
      });
    } else if (isPrivate(variable)) {
      issues.push({
        kind: 'private_output',
        name: from,
        message: `"${from}" is private in ${what}, so it can't be read from here. It returns: ${readable}.`,
      });
    } else {
      const to = parentTypes.get(target);
      const result = to ? typeFit(variable.type ?? 'string', to) : 'ok';
      if (result === 'no') {
        issues.push({
          kind: 'type',
          name: from,
          message: `"${from}" of ${what} is ${aType(variable.type ?? 'string')}, but "${target}" is declared as ${aType(to!)}.`,
        });
      } else if (result === 'maybe') {
        warnings.push(
          `"${from}" of ${what} is ${aType(variable.type ?? 'string')}; the run stops unless it reads as ${aType(to!)}, the type of "${target}".`
        );
      }
    }
  }
  return { issues, warnings };
}

/**
 * Checks an app's run runnable (`inputs`, `outputs`) against the workflow it runs. Same input
 * rule as a sub-workflow step; outputs also can't be secret, since an app never gets one.
 * Values are bindings with no declared type, so types aren't checked.
 */
export function runnableContract(
  runnable: any,
  childSource: unknown,
  what: string
): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const source = parse(childSource);
  const byName = variablesByName(source);
  const inputs: Record<string, unknown> =
    runnable?.inputs && typeof runnable.inputs === 'object' ? runnable.inputs : {};
  const outputs: unknown[] = Array.isArray(runnable?.outputs) ? runnable.outputs : [];

  for (const key of Object.keys(inputs)) {
    const variable = byName.get(key);
    if (!variable)
      issues.push({ kind: 'no_input', name: key, message: `${what} has no input "${key}".` });
    else if (isPrivate(variable))
      issues.push({ kind: 'private_input', name: key, message: `"${key}" is private in ${what}.` });
    else if (variable.output)
      issues.push({
        kind: 'output_as_input',
        name: key,
        message: `"${key}" is an output of ${what}.`,
      });
  }
  for (const input of workflowInputs(source)) {
    if (input.required && input.default === undefined && !(input.name in inputs)) {
      issues.push({
        kind: 'required_input',
        name: input.name,
        message: `${what} needs the input "${input.name}".`,
      });
    }
  }
  for (const name of outputs) {
    if (typeof name !== 'string') continue;
    const variable = byName.get(name);
    if (!variable)
      issues.push({ kind: 'no_output', name, message: `${what} has no output "${name}".` });
    else if (isPrivate(variable))
      issues.push({ kind: 'private_output', name, message: `"${name}" is private in ${what}.` });
    else if (variable.secret)
      issues.push({ kind: 'secret_output', name, message: `"${name}" is secret in ${what}.` });
  }
  return issues;
}

/** Every `subtask.exec` step in a workflow source, at any depth. */
export function subworkflowSteps(source: unknown): Array<{ action: any; at: string }> {
  const found: Array<{ action: any; at: string }> = [];
  collectSubworkflowSteps(parse(source)?.pipeline?.actions ?? [], 'pipeline.actions', found);
  return found;
}

/** A step as the builder names it: its label, else its position. */
export function subworkflowStepLabel(action: any, at: string): string {
  return typeof action?.label === 'string' && action.label.trim()
    ? `step "${action.label.trim()}"`
    : `step ${at}`;
}
