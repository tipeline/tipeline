import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { getGroupActionsMap, getValidation } from '@tipeline/schemas';
import { ACTION_EXAMPLES } from '@engine/actionExamples.generated';
import { describeActions } from '@engine/WorkflowAuthoring';
import { readableValidationError } from '@utils/readableError';

// What every built-in action's schemas accept and report, and what the Assistant is told
// about each action. Snapshots taken on zod 3 (December 2026): Core enforces the creation
// schema before each step (ActionFactory, shown through readableValidationError), and the
// action reads its params through the runtime schema's output (defaults included).

function outcome(schema: any, input: unknown) {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  // The same text ActionFactory puts in the run log: "path: message; path: message".
  return { ok: false, error: readableValidationError(result.error.message) };
}

/** The params of the first step in an example that runs this action (examples nest steps). */
function exampleParams(group: string, name: string): Record<string, unknown> | null {
  const source = ACTION_EXAMPLES[`${group}.${name}`];
  if (!source) return null;
  let steps: unknown;
  try {
    steps = yaml.load(source);
  } catch {
    return null;
  }
  const queue: any[] = Array.isArray(steps) ? [...steps] : [];
  while (queue.length) {
    const step = queue.shift();
    if (!step || typeof step !== 'object') continue;
    if (step.group === group && step.name === name) return step.params ?? {};
    for (const value of Object.values(step.params ?? {}))
      if (Array.isArray(value)) queue.push(...value);
  }
  return null;
}

const WRONG: Record<string, unknown> = {
  object: { wrong: true },
  text: 'not-a-template',
  number: 12345,
};

const actions = Object.entries(getGroupActionsMap()).flatMap(([group, names]) =>
  names.map((name) => [group, name] as const)
);

describe('built-in action schemas', () => {
  it('cover every action', () => {
    expect(actions.length).toBeGreaterThan(300);
  });

  for (const [group, name] of actions) {
    it(`${group}.${name}`, () => {
      const creation = getValidation(group as any, name, 'creation').schema;
      const runtime = getValidation(group as any, name, 'runtime').schema;
      const example = exampleParams(group, name);
      const result: Record<string, unknown> = {
        'creation {}': outcome(creation, {}),
        'runtime {}': outcome(runtime, {}),
      };
      if (example) {
        result['creation example'] = outcome(creation, example);
        result['runtime example'] = outcome(runtime, example);
        for (const key of Object.keys(example)) {
          const { [key]: _left, ...without } = example;
          result[`creation without ${key}`] = outcome(creation, without);
          for (const [kind, value] of Object.entries(WRONG)) {
            result[`creation ${key} as ${kind}`] = outcome(creation, { ...example, [key]: value });
          }
        }
      }
      expect(result).toMatchSnapshot();
    });
  }
});

describe('what the Assistant is told about each action', () => {
  it('describe_actions for every built-in action', () => {
    const { actions: described, unknown } = describeActions(actions.map(([g, n]) => `${g}.${n}`));
    expect(unknown).toEqual([]);
    // Examples are covered by actionExamples.test.ts; the fields are what zod drives.
    expect(described.map(({ example: _example, ...rest }: any) => rest)).toMatchSnapshot();
  });
});
