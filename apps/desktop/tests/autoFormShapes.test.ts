import { describe, it, expect } from 'vitest';
import { getGroupActionsMap, getValidation } from '@tipeline/schemas';
import { DEFAULT_ZOD_HANDLERS } from '@/components/ui/auto-form/constant';
import {
  arrayItemShape,
  fieldShapes,
  getBaseSchema,
  getObjectFormSchema,
  recordValueKind,
} from '@/components/ui/auto-form/utils';

// What the step editor shows for every built-in action's fields: which input, its choices,
// default and required marker, and for lists, records and objects what is inside. These come
// from reading the zod schemas, so a zod upgrade can change them without any error.
// Snapshot taken on zod 3 (December 2026).

function describeFields(objectSchema: any, depth = 0): Record<string, unknown> {
  const shapes = fieldShapes(objectSchema, { keepWrapped: depth > 0 });
  return Object.fromEntries(
    Object.entries(shapes).map(([name, shape]) => {
      const field: Record<string, unknown> = {
        type: shape.type,
        input: DEFAULT_ZOD_HANDLERS[shape.type] ?? null,
        required: shape.required,
      };
      if (shape.default !== undefined) field.default = shape.default;
      if (shape.options) field.options = shape.options;
      if (shape.type === 'ZodArray') {
        const item = arrayItemShape(shape.schema);
        field.item = item ? { type: item.type, options: item.options } : null;
      }
      if (shape.type === 'ZodRecord')
        field.values = recordValueKind(shape.schema);
      if (shape.type === 'ZodObject' && depth < 2) {
        const base: any = getBaseSchema(shape.schema);
        if (base?.shape) field.fields = describeFields(base, depth + 1);
      }
      return [name, field];
    })
  );
}

const actions = Object.entries(getGroupActionsMap()).flatMap(([group, names]) =>
  names.map((name) => [group, name] as const)
);

describe('step editor fields', () => {
  for (const [group, name] of actions) {
    it(`${group}.${name}`, () => {
      const validator = getValidation(group as any, name, 'creation');
      const fields = describeFields(
        getObjectFormSchema(validator.schema as any)
      );
      // Editing a saved step wraps the schema to fill in its saved values; the fields must not change.
      expect(
        describeFields(
          getObjectFormSchema(validator.withDefaults({ __saved: 1 }) as any)
        )
      ).toEqual(fields);
      expect(fields).toMatchSnapshot();
    });
  }
});
