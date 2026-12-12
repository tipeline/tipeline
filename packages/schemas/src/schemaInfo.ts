// What a schema is, for code that builds forms or descriptions from it (Desktop's AutoForm,
// the Assistant's describe_actions). The only place outside zod that reads its definitions,
// so the next zod change is this one file.
//
// Kinds use zod 3's names (ZodString, ZodOptional, ZodEffects…) because that is what
// AutoForm's input table and its callers were written against.
import type { z } from 'zod';
import { isShownAsRequired } from './anyValue';

type Schema = z.ZodType | null | undefined;

const def = (schema: Schema): any => (schema as any)?._zod?.def;

/** zod 4 definition types → zod 3 type names. */
const KINDS: Record<string, string> = {
  string: 'ZodString',
  number: 'ZodNumber',
  bigint: 'ZodBigInt',
  boolean: 'ZodBoolean',
  date: 'ZodDate',
  symbol: 'ZodSymbol',
  undefined: 'ZodUndefined',
  null: 'ZodNull',
  any: 'ZodAny',
  unknown: 'ZodUnknown',
  never: 'ZodNever',
  void: 'ZodVoid',
  nan: 'ZodNaN',
  literal: 'ZodLiteral',
  enum: 'ZodEnum',
  array: 'ZodArray',
  tuple: 'ZodTuple',
  object: 'ZodObject',
  record: 'ZodRecord',
  map: 'ZodMap',
  set: 'ZodSet',
  union: 'ZodUnion',
  intersection: 'ZodIntersection',
  optional: 'ZodOptional',
  nullable: 'ZodNullable',
  // .prefault() is what zod 3's .default() did (the default is parsed), so it reads as one.
  default: 'ZodDefault',
  prefault: 'ZodDefault',
  catch: 'ZodCatch',
  lazy: 'ZodLazy',
  promise: 'ZodPromise',
  readonly: 'ZodReadonly',
  // z.custom() was a refined z.any() in zod 3.
  custom: 'ZodAny',
};

/** How a pipe came about: z.preprocess (runs a function first), .transform() (after), or .pipe(). */
export function pipeKind(schema: Schema): 'preprocess' | 'transform' | 'pipeline' | null {
  const d = def(schema);
  if (d?.type !== 'pipe') return null;
  if (def(d.in)?.type === 'transform') return 'preprocess';
  if (def(d.out)?.type === 'transform') return 'transform';
  return 'pipeline';
}

/**
 * zod 3's type name for this schema node: ZodString, ZodOptional, ZodEffects (a preprocess or
 * a transform), ZodPipeline (.pipe()). '' when unknown.
 */
export function schemaKind(schema: Schema): string {
  const d = def(schema);
  if (!d) return '';
  if (d.type === 'pipe') return pipeKind(schema) === 'pipeline' ? 'ZodPipeline' : 'ZodEffects';
  return KINDS[d.type] ?? '';
}

/**
 * The schema one wrapper in: optional, nullable, default, catch, readonly and lazy give their
 * inner schema, a preprocess the schema it feeds, a transform the schema it reads. A
 * `.pipe()` gives its input only when `pipelines` is set (zod 3's AutoForm stopped there).
 * null when there is nothing to unwrap.
 */
export function innerSchema(
  schema: Schema,
  { pipelines = false }: { pipelines?: boolean } = {}
): z.ZodType | null {
  const d = def(schema);
  if (!d) return null;
  switch (d.type) {
    case 'optional':
    case 'nullable':
    case 'nonoptional':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
      return d.innerType ?? null;
    case 'lazy':
      return d.getter?.() ?? null;
    case 'pipe': {
      const kind = pipeKind(schema);
      if (kind === 'preprocess') return d.out;
      if (kind === 'transform') return d.in;
      return pipelines ? d.in : null;
    }
    default:
      return null;
  }
}

/** Whether a field may be left out (optional or nullable). anyValue() and coercedWhenMissing() fields count as required, as in zod 3. */
export function isOptionalField(schema: Schema): boolean {
  if (isShownAsRequired(schema)) return false;
  return ['optional', 'nullable'].includes(def(schema)?.type);
}

/** The default value found while unwrapping (zod 3's `_def.defaultValue()`), or undefined. */
export function defaultValueOf(schema: Schema): unknown {
  let current: any = schema;
  for (let i = 0; i < 10 && def(current); i++) {
    const d = def(current);
    if (d.type === 'default' || d.type === 'prefault') {
      const value = d.defaultValue;
      return typeof value === 'function' ? value() : value;
    }
    current = innerSchema(current);
  }
  return undefined;
}

/** An enum's choices, or undefined. */
export function enumValues(schema: Schema): string[] | undefined {
  const d = def(schema);
  if (d?.type !== 'enum') return undefined;
  return Object.values(d.entries ?? {}) as string[];
}

/** A literal's value (the first, if it has several). */
export function literalValue(schema: Schema): unknown {
  const d = def(schema);
  return d?.type === 'literal' ? d.values?.[0] : undefined;
}

/** A list's element schema. */
export function arrayElement(schema: Schema): z.ZodType | null {
  const d = def(schema);
  return d?.type === 'array' ? d.element : null;
}

/** A record's value schema. */
export function recordValue(schema: Schema): z.ZodType | null {
  const d = def(schema);
  return d?.type === 'record' ? d.valueType : null;
}

/** A union's options. */
export function unionOptions(schema: Schema): z.ZodType[] {
  const d = def(schema);
  return d?.type === 'union' ? [...(d.options ?? [])] : [];
}

/** An object's fields. */
export function objectShape(schema: Schema): Record<string, z.ZodType> | null {
  const d = def(schema);
  return d?.type === 'object' ? d.shape : null;
}

/** Whether a string schema has a refinement of its own (z.string().refine(...)). */
export function isRefinedString(schema: Schema): boolean {
  const d = def(schema);
  if (d?.type !== 'string') return false;
  return (d.checks ?? []).some((check: any) => check?._zod?.def?.check === 'custom');
}
