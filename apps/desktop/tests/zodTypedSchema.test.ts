import { describe, it, expect } from 'vitest';
import {
  getValidation,
  projectCreationSchema,
  tagCreationSchema,
  coreValidations,
} from '@tipeline/schemas';
import { toTypedSchema } from '@/utils/zodTypedSchema';

// How Desktop forms get their errors and starting values from a zod schema (vee-validate's
// typed schema). Messages that are i18n keys must reach FormMessage as keys, so they get
// translated. Snapshot taken on zod 3 with @vee-validate/zod (December 2026).

async function run(schema: any, values: unknown) {
  const typed = toTypedSchema(schema);
  const result = await typed.parse(values as any);
  return {
    errors: result.errors.map((e: any) => ({
      path: e.path ?? '',
      errors: e.errors,
    })),
    value: result.errors.length ? undefined : result.value,
  };
}

describe('typed schemas for Desktop forms', () => {
  it('keeps i18n keys and per-field paths', async () => {
    const taskMeta =
      coreValidations.taskObject.validations.taskMeta.creation.schema;
    expect({
      projectEmpty: await run(projectCreationSchema, {}),
      projectWrong: await run(projectCreationSchema, { name: 5, color: 1 }),
      projectOk: await run(projectCreationSchema, { name: 'Ops' }),
      tagBlank: await run(tagCreationSchema, { label: '  ' }),
      tagOk: await run(tagCreationSchema, { label: ' Weekly  Report ' }),
      taskMetaEmpty: await run(taskMeta, {}),
      taskMetaWrong: await run(taskMeta, {
        name: '',
        description: 3,
        tags: 'x',
      }),
    }).toMatchSnapshot();
  });

  it('reports union (value or template) fields by path', async () => {
    const add = getValidation('math', 'add', 'creation').schema;
    const request = getValidation('http', 'request', 'creation').schema;
    expect({
      addEmpty: await run(add, {}),
      addBad: await run(add, { addends: ['x', '{{ y }}'] }),
      addOk: await run(add, { addends: [1, '{{ y }}'] }),
      requestBadUrl: await run(request, { url: 'not a url', method: 'GET' }),
      requestTemplateUrl: await run(request, {
        url: '{{ host }}/x',
        method: 'GET',
      }),
    }).toMatchSnapshot();
  });

  it('fills in starting values from defaults', () => {
    const fill = (schema: any) => toTypedSchema(schema).cast?.({} as any);
    expect({
      launch: fill(getValidation('browser', 'launch', 'creation').schema),
      stringify: fill(getValidation('string', 'stringify', 'creation').schema),
      xmlParse: fill(getValidation('xml', 'parse', 'creation').schema),
    }).toMatchSnapshot();
  });
});
