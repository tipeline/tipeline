import { MASKED, maskWorkflowSource } from '@/workflowContext';

/**
 * What a proposed change does to a workflow, and how it is put back into the real one. Pure
 * and without AI SDK imports: the ask loop checks a proposal with it, and the renderer shows
 * and applies it.
 */

type Json = any;

/** One step a change touches. `before` / `after` are the step without the steps inside it. */
export interface StepChange {
  identifier: string;
  kind: 'added' | 'removed' | 'changed' | 'moved';
  before?: Json;
  after?: Json;
}

export interface WorkflowComparison {
  /** In the order of the new workflow; removed steps come last. */
  steps: StepChange[];
  /** The workflow's variables differ. */
  variables: boolean;
  /** Anything else differs: name, description, tags, cache… */
  details: boolean;
}

const isObject = (value: unknown): value is Record<string, Json> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** The same text for the same content, whatever order its keys are in. */
function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_key, inner) =>
      isObject(inner) ? Object.fromEntries(Object.keys(inner).sort().map((key) => [key, inner[key]])) : inner
    ) ?? 'null'
  );
}

/** Whether two workflow sources hold the same workflow (key order doesn't matter). */
export function sameWorkflow(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

/** The lists of steps directly inside a step (a loop's, a branch's). */
function childLists(step: Json): Json[][] {
  const params = step?.params;
  if (!isObject(params)) return [];
  const statements = Array.isArray(params.statements) ? params.statements.map((s: Json) => s?.actions) : [];
  return [params.actions, params.steps, ...statements].filter(Array.isArray);
}

/** A step without the steps inside it: those are compared on their own. */
function ownContent(step: Json): Json {
  if (!isObject(step?.params)) return step;
  const params: Json = { ...step.params };
  if (Array.isArray(params.actions)) delete params.actions;
  if (Array.isArray(params.steps)) delete params.steps;
  if (Array.isArray(params.statements)) {
    params.statements = params.statements.map((s: Json) => {
      if (!isObject(s)) return s;
      const { actions: _actions, ...rest } = s;
      return rest;
    });
  }
  return { ...step, params };
}

interface FlatStep {
  identifier: string;
  step: Json;
  /** The list it is in: its parent step and which of that step's lists. */
  list: string;
}

function flatten(actions: Json, list = 'root'): FlatStep[] {
  if (!Array.isArray(actions)) return [];
  return actions.filter(isObject).flatMap((step) => [
    { identifier: String(step.identifier ?? ''), step, list },
    ...childLists(step).flatMap((children, i) => flatten(children, `${step.identifier}/${i}`)),
  ]);
}

/** Members of `after` that are out of order compared with `before` (the fewest that explain it). */
function reordered(before: string[], after: string[]): Set<string> {
  const rows = before.length + 1;
  const cols = after.length + 1;
  const lcs = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const moved = new Set(after);
  for (let i = 0, j = 0; i < before.length && j < after.length; ) {
    if (before[i] === after[j]) {
      moved.delete(after[j]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  return moved;
}

/** Compares two versions of a workflow step by step; steps are matched by identifier. */
export function compareWorkflows(before: Json, after: Json): WorkflowComparison {
  const old = flatten(before?.pipeline?.actions);
  const next = flatten(after?.pipeline?.actions);
  const oldById = new Map(old.map((entry) => [entry.identifier, entry]));
  const nextIds = new Set(next.map((entry) => entry.identifier));

  const moved = new Set<string>();
  for (const list of new Set(next.map((entry) => entry.list))) {
    const stays = (entry: FlatStep, other: FlatStep | undefined) => entry.list === list && other?.list === list;
    const nextById = new Map(next.map((entry) => [entry.identifier, entry]));
    const was = old.filter((entry) => stays(entry, nextById.get(entry.identifier))).map((entry) => entry.identifier);
    const is = next.filter((entry) => stays(entry, oldById.get(entry.identifier))).map((entry) => entry.identifier);
    reordered(was, is).forEach((identifier) => moved.add(identifier));
  }

  const steps: StepChange[] = [];
  for (const { identifier, step, list } of next) {
    const was = oldById.get(identifier);
    const own = ownContent(step);
    if (!was) {
      steps.push({ identifier, kind: 'added', after: own });
      continue;
    }
    const ownBefore = ownContent(was.step);
    if (canonical(ownBefore) !== canonical(own)) steps.push({ identifier, kind: 'changed', before: ownBefore, after: own });
    else if (was.list !== list || moved.has(identifier)) steps.push({ identifier, kind: 'moved', before: ownBefore, after: own });
  }
  for (const { identifier, step } of old) {
    if (!nextIds.has(identifier)) steps.push({ identifier, kind: 'removed', before: ownContent(step) });
  }

  return {
    steps,
    variables: canonical(before?.pipeline?.variables ?? []) !== canonical(after?.pipeline?.variables ?? []),
    details: canonical(workflowDetails(before)) !== canonical(workflowDetails(after)),
  };
}

/** Everything of a workflow but its steps and variables. */
export function workflowDetails(source: Json): Json {
  const { pipeline, ...details } = source ?? {};
  const { actions: _actions, variables: _variables, ...rest } = pipeline ?? {};
  return Object.keys(rest).length ? { ...details, pipeline: rest } : details;
}

/** Names of the workflow's own fields (name, description…) and of its existing variables that differ. */
export interface SettingChanges {
  fields: string[];
  variables: string[];
}

const byName = (variables: Json): Map<string, Json> =>
  new Map((Array.isArray(variables) ? variables : []).filter(isObject).map((variable) => [String(variable.name), variable]));

/** Which fields and existing variables differ between two versions. New variables don't count. */
export function changedSettings(before: Json, after: Json): SettingChanges {
  const flat = (source: Json): Json => {
    const { pipeline, ...details } = workflowDetails(source);
    return { ...pipeline, ...details };
  };
  const [was, is] = [flat(before), flat(after)];
  const next = byName(after?.pipeline?.variables);
  return {
    fields: [...new Set([...Object.keys(was), ...Object.keys(is)])].filter((key) => canonical(was[key]) !== canonical(is[key])),
    variables: [...byName(before?.pipeline?.variables)]
      .filter(([name, variable]) => canonical(variable) !== canonical(next.get(name)))
      .map(([name]) => name),
  };
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');

/**
 * Puts back text that only differs in spaces and line breaks: a model that copies a whole
 * workflow out moves those in long text nobody asked it to touch. `asked` holds the step
 * identifiers, fields and variable names the change is about, which are left as handed in.
 * Returns a copy.
 */
export function keepUntouchedText(proposed: Json, original: Json, asked: ReadonlySet<string>): Json {
  const put = (value: Json, was: Json): Json => {
    if (typeof value === 'string') return typeof was === 'string' && words(value) === words(was) ? was : value;
    if (Array.isArray(value)) {
      return Array.isArray(was) && was.length === value.length ? value.map((item, i) => put(item, was[i])) : value;
    }
    if (!isObject(value) || !isObject(was)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, STEP_LISTS.has(key) && isStepList(inner) ? inner : put(inner, was[key])])
    );
  };
  const steps = new Map(flatten(original?.pipeline?.actions).map((entry) => [entry.identifier, entry.step]));
  const putStep = (step: Json): Json => {
    if (!isObject(step)) return step;
    const was = steps.get(String(step.identifier));
    const next = was && !asked.has(String(step.identifier)) ? put(step, was) : { ...step };
    if (isObject(next.params)) {
      next.params = { ...next.params };
      for (const key of STEP_LISTS) if (isStepList(next.params[key])) next.params[key] = next.params[key].map(putStep);
    }
    return next;
  };
  const fields = (value: Json, was: Json): Json =>
    Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, asked.has(key) ? inner : put(inner, was?.[key])]));

  const { pipeline, ...details } = proposed ?? {};
  const source: Json = fields(details, original);
  if (!isObject(pipeline)) return pipeline === undefined ? source : { ...source, pipeline };
  const { actions, variables, ...rest } = pipeline;
  const variablesWere = byName(original?.pipeline?.variables);
  source.pipeline = {
    ...fields(rest, original?.pipeline),
    ...(variables === undefined
      ? {}
      : {
          variables: Array.isArray(variables)
            ? variables.map((variable) => (asked.has(variable?.name) ? variable : put(variable, variablesWere.get(String(variable?.name)))))
            : variables,
        }),
    ...(actions === undefined ? {} : { actions: Array.isArray(actions) ? actions.map(putStep) : actions }),
  };
  return source;
}

/** Gives steps without an identifier, or with one already used, a new one. Returns a copy. */
export function withStepIdentifiers(source: Json, newIdentifier: () => string): Json {
  const copy = JSON.parse(JSON.stringify(source ?? {}));
  const seen = new Set<string>();
  const visit = (steps: Json) => {
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!isObject(step) || !('name' in step)) continue;
      if (typeof step.identifier !== 'string' || !step.identifier || seen.has(step.identifier)) {
        step.identifier = newIdentifier();
      }
      seen.add(step.identifier);
      childLists(step).forEach(visit);
    }
  };
  visit(copy?.pipeline?.actions);
  return copy;
}

/** A hidden value in a proposal that isn't where it was in the workflow. */
export interface MisplacedSecret {
  /** Where: a step's or a variable's setting, e.g. `ssh.exec: password`. */
  where: string;
}

/**
 * A proposal with its `[hidden]` values replaced by the real ones from `original`. A hidden
 * value is only given back to the same setting of the same step (or the same variable, still
 * secret): anywhere else it is reported in `misplaced`, because the real value would end up
 * somewhere it wasn't, or the text "[hidden]" would be saved as a password. `original` may be
 * masked itself, to check a proposal without the real values.
 */
export function restoreHidden(proposed: Json, original: Json): { source: Json; misplaced: MisplacedSecret[] } {
  const masked = maskWorkflowSource(original);
  const misplaced: MisplacedSecret[] = [];
  const realSteps = new Map(flatten(original?.pipeline?.actions).map((entry) => [entry.identifier, entry.step]));
  const maskedSteps = new Map(flatten(masked?.pipeline?.actions).map((entry) => [entry.identifier, entry.step]));

  const walk = (value: Json, real: Json, hidden: Json, where: string): Json => {
    if (typeof value === 'string') {
      if (!value.includes(MASKED) || value === real) return value;
      if (value === MASKED && hidden === MASKED && real !== undefined) return real;
      misplaced.push({ where });
      return value;
    }
    if (Array.isArray(value)) {
      return value.map((item, i) => {
        const [realItem, hiddenItem] = counterpart(value, item, i, real, hidden);
        return walk(item, realItem, hiddenItem, where);
      });
    }
    if (!isObject(value)) return value;
    const out: Json = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = STEP_LISTS.has(key) && isStepList(inner)
        ? inner.map(restoreStep)
        : walk(inner, isObject(real) ? real[key] : undefined, isObject(hidden) ? hidden[key] : undefined, `${where}${where.endsWith(': ') ? '' : '.'}${key}`);
    }
    return out;
  };

  const restoreStep = (step: Json): Json => {
    const real = realSteps.get(step?.identifier);
    const label = [step?.group, step?.name].filter(Boolean).join('.') || 'step';
    // Another action under the same identifier: its settings are not the ones that were hidden.
    const same = real && real.group === step.group && real.name === step.name;
    return walk(step, same ? real : undefined, same ? maskedSteps.get(step.identifier) : undefined, `${label}: `);
  };

  const { pipeline, ...details } = proposed ?? {};
  const source: Json = walk(details, original, masked, 'workflow: ');
  if (isObject(pipeline)) {
    const { actions, variables, ...rest } = pipeline;
    const named = (list: Json, name: string) => (Array.isArray(list) ? list.find((v: Json) => v?.name === name) : undefined);
    source.pipeline = {
      ...walk(rest, original?.pipeline, masked?.pipeline, 'pipeline: '),
      ...(variables === undefined
        ? {}
        : {
            variables: Array.isArray(variables)
              ? variables.map((variable: Json) => {
                  const real = named(original?.pipeline?.variables, variable?.name);
                  // No longer secret, or another type: its value would show where it didn't.
                  const same = real && real.type === variable.type && (real.secret !== true || variable.secret === true);
                  return walk(
                    variable,
                    same ? real : undefined,
                    same ? named(masked?.pipeline?.variables, variable.name) : undefined,
                    `variable ${variable?.name}: `
                  );
                })
              : variables,
          }),
      ...(actions === undefined ? {} : { actions: Array.isArray(actions) ? actions.map(restoreStep) : actions }),
    };
  }
  return { source, misplaced };
}

const STEP_LISTS = new Set(['actions', 'steps']);
const isStepList = (value: Json): value is Json[] =>
  Array.isArray(value) && value.some((item) => isObject(item) && typeof item.identifier === 'string' && 'name' in item);

/**
 * The item of the original list a proposed item stands for: the only one that looks the same,
 * or the one at its place when the list kept its length. Otherwise none, so a password never
 * moves to the item that took another one's place.
 */
function counterpart(list: Json[], item: Json, index: number, real: Json, hidden: Json): [Json, Json] {
  if (!Array.isArray(real) || !Array.isArray(hidden)) return [undefined, undefined];
  const text = canonical(item);
  const matches = hidden.flatMap((other, i) => (canonical(other) === text ? [i] : []));
  if (matches.length === 1) return [real[matches[0]], hidden[matches[0]]];
  if (matches.includes(index) && list.length === real.length) return [real[index], hidden[index]];
  // Changed in place: only when no other item could have moved here.
  const othersKept = list.every((other, i) => i === index || canonical(other) === canonical(hidden[i]));
  return list.length === real.length && othersKept ? [real[index], hidden[index]] : [undefined, undefined];
}
