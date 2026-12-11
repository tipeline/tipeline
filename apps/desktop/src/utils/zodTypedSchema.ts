// The one place Desktop forms turn a zod schema into vee-validate's typed schema.
//
// vee-validate 4 reads schemas through its TypedSchema interface; its @vee-validate/zod
// adapter only supports zod 3. This is that adapter (4.15.1) on zod 4, with the same
// behaviour: errors grouped by field path (a union's errors under their own fields), starting
// values from the schema's defaults, and `describe` for required markers. When vee-validate
// 5 is stable it takes zod 4 schemas directly and this file can go.
import type { TypedSchema, TypedSchemaError } from 'vee-validate';
import { cleanupNonNestedPath, isNotNestedPath } from 'vee-validate';
import type { z } from 'zod';
import {
  arrayElement,
  defaultValueOf,
  objectShape,
  schemaKind,
} from '@tipeline/schemas';

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.prototype.toString.call(value) !== '[object Object]'
  ) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

function merge(target: Record<string, any>, source: Record<string, any>) {
  for (const key of Object.keys(source)) {
    if (isPlainObject(source[key]) && isPlainObject(target[key])) {
      merge(target[key], source[key]);
      continue;
    }
    target[key] = source[key];
  }
  return target;
}

const isIndex = (value: unknown) => Number(value) >= 0;

/** "items.0.name" → "items[0].name", vee-validate's path syntax. */
function normalizeFormPath(path: string): string {
  const parts = path.split('.');
  if (!parts.length) return '';
  let full = String(parts[0]);
  for (let i = 1; i < parts.length; i++)
    full += isIndex(parts[i]) ? `[${parts[i]}]` : `.${parts[i]}`;
  return full;
}

function processIssues(
  issues: any[],
  errors: Record<string, TypedSchemaError>,
  prefix: PropertyKey[] = []
) {
  for (const issue of issues) {
    const fullPath = [...prefix, ...(issue.path ?? [])];
    const path = normalizeFormPath(fullPath.map(String).join('.'));
    if (issue.code === 'invalid_union') {
      // zod 4 keeps each option's issues relative to the union.
      processIssues((issue.errors ?? []).flat(), errors, fullPath);
      if (!path) continue;
    }
    if (!errors[path]) errors[path] = { errors: [], path };
    errors[path].errors.push(issue.message);
  }
}

/** The defaults of an object's fields, as far as the schema says (zod can't produce them on its own). */
function getDefaults(schema: z.ZodType): Record<string, unknown> | undefined {
  const shape = schemaKind(schema) === 'ZodObject' ? objectShape(schema) : null;
  if (!shape) return undefined;
  return Object.fromEntries(
    Object.entries(shape).map(([key, value]) => {
      if (schemaKind(value) === 'ZodDefault')
        return [key, defaultValueOf(value)];
      if (schemaKind(value) === 'ZodObject') return [key, getDefaults(value)];
      return [key, undefined];
    })
  );
}

function getSchemaForPath(path: string, schema: z.ZodType): z.ZodType | null {
  if (schemaKind(schema) !== 'ZodObject') return null;
  if (isNotNestedPath(path))
    return objectShape(schema)?.[cleanupNonNestedPath(path)] ?? null;
  const parts = (path || '').split(/\.|\[(\d+)\]/).filter(Boolean);
  let current: z.ZodType | null = schema;
  for (let i = 0; i <= parts.length; i++) {
    const part = parts[i];
    if (!part || !current) return current;
    if (schemaKind(current) === 'ZodObject') {
      current = objectShape(current)?.[part] ?? null;
      continue;
    }
    if (isIndex(part) && schemaKind(current) === 'ZodArray')
      current = arrayElement(current);
  }
  return null;
}

export function toTypedSchema<TSchema extends z.ZodType>(
  zodSchema: TSchema
): TypedSchema<z.input<TSchema>, z.output<TSchema>> {
  return {
    __type: 'VVTypedSchema',
    async parse(value) {
      const result = await zodSchema.safeParseAsync(value);
      if (result.success)
        return { value: result.data as z.output<TSchema>, errors: [] };
      const errors: Record<string, TypedSchemaError> = {};
      processIssues(result.error.issues, errors);
      return { errors: Object.values(errors) };
    },
    cast(values) {
      try {
        return zodSchema.parse(values) as any;
      } catch {
        // zod can't fill in values without checking them, so merge the defaults instead.
        const defaults = getDefaults(zodSchema);
        if (isObject(defaults) && isObject(values))
          return merge(defaults, values) as any;
        return values as any;
      }
    },
    describe(path) {
      try {
        if (!path) return { required: !zodSchema.isOptional(), exists: true };
        const description = getSchemaForPath(path as string, zodSchema);
        if (!description) return { required: false, exists: false };
        return { required: !description.isOptional(), exists: true };
      } catch {
        return { required: false, exists: false };
      }
    },
  };
}
