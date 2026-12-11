import { describe, it, expect } from 'vitest';
import {
  coreValidations,
  taskSchema,
  actionShapeSchema,
  hubCreationSchema,
  hubUpdateSchema,
  projectCreationSchema,
  projectUpdateSchema,
  tagCreationSchema,
  tagRenameSchema,
  createFormSchema,
} from '../src/index';
import { createSchema, createGlobalSchema, typeOptions, globalTypeOptions } from '../src/Var';
import { appMetaSchema, appSourceSchema, createEmptyAppSource, parseAppSource } from '../src/App';
import { compareAsSchema, conditionOperatorSchema } from '../src/condition';
import { outcome } from './outcome';

// Workflow, app, variable, project, tag, hub and form schemas. Many of their messages are
// i18n keys (task.name.required) that Desktop translates and Core turns into sentences, so a
// key turning into zod's own English text is a visible change. Snapshots taken on zod 3.

const WRONG = { number: 42, boolean: true, array: ['x'], object: { a: 1 }, null: null };

/** The input itself, then each field left out and each field given each wrong type. */
function sweep(schema: { safeParse: (i: unknown) => any }, valid: Record<string, unknown>) {
  const out: Record<string, unknown> = {
    valid: outcome(schema, valid),
    empty: outcome(schema, {}),
  };
  for (const key of Object.keys(valid)) {
    const { [key]: _dropped, ...rest } = valid;
    out[`without ${key}`] = outcome(schema, rest);
    for (const [kind, value] of Object.entries(WRONG)) {
      out[`${key} as ${kind}`] = outcome(schema, { ...valid, [key]: value });
    }
  }
  return out;
}

const workflow = {
  name: 'Daily report',
  description: 'Sends the **daily** report',
  author: 'tipeline',
  version: '1.0.0',
  platform: ['darwin', 'linux'],
  tags: ['Reports', ' daily '],
  pipeline: {
    variables: [{ name: 'total', type: 'number', value: 0 }],
    actions: [{ group: 'math', name: 'add', params: { addends: [1, 2] } }],
  },
};

describe('document schemas', () => {
  it('workflow (taskSchema)', () => {
    expect(sweep(taskSchema, workflow)).toMatchSnapshot();
  });

  it('workflow pipeline', () => {
    expect({
      pipelineEmpty: outcome(taskSchema, { ...workflow, pipeline: {} }),
      actionsNotArray: outcome(taskSchema, { ...workflow, pipeline: { actions: 'x' } }),
      actionItemNotObject: outcome(taskSchema, { ...workflow, pipeline: { actions: ['x'] } }),
      helperNotBoolean: outcome(taskSchema, { ...workflow, helper: 'yes' }),
      tagItemNotString: outcome(taskSchema, { ...workflow, tags: [1] }),
      tagsNormalised: outcome(taskSchema, { ...workflow, tags: ['  Big   Report ', 'REPORTS'] }),
    }).toMatchSnapshot();
  });

  it('step shape', () => {
    expect(
      sweep(actionShapeSchema, { group: 'math', name: 'add', params: { a: 1 } })
    ).toMatchSnapshot();
  });

  it('core validation pairs (variable, task, app, hub)', () => {
    const out: Record<string, unknown> = {};
    for (const [objectName, object] of Object.entries(coreValidations) as [string, any][]) {
      for (const [name, pair] of Object.entries(object.validations ?? {}) as [string, any][]) {
        for (const side of ['creation', 'runtime'] as const) {
          const schema = pair?.[side]?.schema;
          if (!schema) continue;
          out[`${objectName}.${name}.${side} {}`] = outcome(schema, {});
          out[`${objectName}.${name}.${side} wrong types`] = outcome(schema, {
            name: 5,
            value: undefined,
            type: 'nope',
            description: 1,
          });
        }
      }
    }
    expect(out).toMatchSnapshot();
  });

  it('variable values by type (Var.createSchema)', () => {
    const samples: Record<string, unknown[]> = {
      string: ['text', 5, ''],
      number: [5, '5', 'abc', ''],
      boolean: [true, 'true', 1],
      array: [[1], '[1]', 'x'],
      date: ['2026-01-01', 'nope', 5],
      object: [{ a: 1 }, '{"a":1}', 'x'],
    };
    const out: Record<string, unknown> = {};
    for (const type of typeOptions) {
      for (const value of samples[type] ?? ['{= x =}', 5]) {
        out[`${type} ${JSON.stringify(value)}`] = outcome(createSchema(type), {
          name: 'myVar',
          value,
        });
      }
      out[`${type} bad name`] = outcome(createSchema(type), {
        name: '_hidden',
        value: samples[type]?.[0],
      });
      out[`${type} no name`] = outcome(createSchema(type), { value: samples[type]?.[0] });
    }
    for (const type of globalTypeOptions) {
      out[`global ${type} {}`] = outcome(createGlobalSchema(type), {});
      out[`global ${type} sample`] = outcome(createGlobalSchema(type), {
        name: 'g1',
        value: samples[type]?.[0] ?? 'x',
      });
    }
    expect(out).toMatchSnapshot();
  });

  it('project, tag and hub', () => {
    expect({
      project: sweep(projectCreationSchema, {
        name: 'Ops',
        description: 'd',
        color: '#fff',
        instructions: 'i',
      }),
      projectUpdateEmpty: outcome(projectUpdateSchema, {}),
      tag: sweep(tagCreationSchema, { label: 'Reports' }),
      tagBlank: outcome(tagCreationSchema, { label: '   ' }),
      tagLong: outcome(tagCreationSchema, { label: 'x'.repeat(60) }),
      tagRename: outcome(tagRenameSchema, { id: '1', label: 'a' }),
      hub: sweep(hubCreationSchema, {
        name: 'Official',
        type: 'remote',
        target: 'https://hub.tipeline.com',
      }),
      hubBadType: outcome(hubCreationSchema, { name: 'x', type: 'ftp', target: 'y' }),
      hubUpdateEmpty: outcome(hubUpdateSchema, {}),
    }).toMatchSnapshot();
  });

  it('form fields (createFormSchema)', () => {
    const types = [
      'text',
      'number',
      'email',
      'password',
      'boolean',
      'array',
      'string',
      'object',
      'date',
    ] as const;
    const out: Record<string, unknown> = {};
    for (const type of types) {
      for (const required of [true, false]) {
        const schema = createFormSchema([{ type, name: 'field', label: 'Field', required } as any]);
        out[`${type} required=${required} {}`] = outcome(schema, {});
        out[`${type} required=${required} ''`] = outcome(schema, { field: '' });
        out[`${type} required=${required} wrong`] = outcome(schema, {
          field: type === 'number' ? 'abc' : 42,
        });
        out[`${type} required=${required} not-an-email`] = outcome(schema, {
          field: 'not-an-email',
        });
      }
    }
    expect(out).toMatchSnapshot();
  });

  it('conditions', () => {
    expect({
      compareAsMissing: outcome(compareAsSchema, undefined),
      compareAsWrong: outcome(compareAsSchema, 'colour'),
      compareAsNumber: outcome(compareAsSchema, 1),
      operatorMissing: outcome(conditionOperatorSchema, undefined),
      operatorWrong: outcome(conditionOperatorSchema, 'roughly'),
    }).toMatchSnapshot();
  });

  it('app meta and source', () => {
    const app = createEmptyAppSource() as any;
    const page = app.pages[0];
    const withComponent = (component: unknown) => ({
      ...app,
      pages: [{ ...page, components: [component] }],
    });
    const button = {
      id: 'go',
      name: 'Go',
      type: 'button',
      layout: { x: 0, y: 0, w: 2, h: 7 },
      props: { label: 'Go' },
    };
    const parsed = (raw: unknown) => {
      try {
        parseAppSource(raw);
        return 'ok';
      } catch (error: any) {
        return error.message;
      }
    };
    expect({
      meta: sweep(appMetaSchema, { name: 'App', description: 'd', author: 'a', version: '1.0.0' }),
      empty: outcome(appSourceSchema, app),
      button: outcome(appSourceSchema, withComponent(button)),
      buttonSomeEvents: outcome(
        appSourceSchema,
        withComponent({ ...button, events: { click: [] } })
      ),
      buttonUnknownEvent: outcome(
        appSourceSchema,
        withComponent({ ...button, events: { hover: [] } })
      ),
      buttonExtraProp: outcome(
        appSourceSchema,
        withComponent({ ...button, props: { label: 'Go', size: 9 } })
      ),
      unknownType: outcome(appSourceSchema, withComponent({ ...button, type: 'hologram' })),
      badBadgeColors: outcome(
        appSourceSchema,
        withComponent({
          id: 'b',
          name: 'B',
          type: 'badge',
          layout: button.layout,
          props: { value: 'x', colors: { ok: 'plaid' } },
        })
      ),
      duplicateIds: outcome(appSourceSchema, {
        ...app,
        pages: [{ ...page, components: [button, button] }],
      }),
      unknownWorkflowShape: outcome(appSourceSchema, {
        ...app,
        workflows: { list: { file: './x.yml' } },
      }),
      stateBadName: outcome(appSourceSchema, { ...app, state: { '1bad': 1 } }),
      parseNotObject: parsed('[]'),
      parseBadJson: parsed('{'),
      parseIssues: parsed(withComponent({ ...button, id: '' })),
    }).toMatchSnapshot();
  });
});
