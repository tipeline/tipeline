// A field that takes any value (a step's `value`, a browser or workbook handle).
//
// zod 3 let an object leave out a key typed z.any() or z.unknown(); zod 4 (from 4.4) rejects
// the missing key. Steps that leave one out have always passed their check (they fail when
// they run, if at all), so these keep zod 3's rule. Forms, the docs and the Assistant still show such a
// field as required, as they did: `isShownAsRequired` tells them apart from fields declared
// optional.
import { z } from 'zod';

const shownAsRequired = new WeakSet<object>();

/** z.any() that may be left out of an object, shown as required. */
export function anyValue() {
  const schema = z.any().optional();
  shownAsRequired.add(schema);
  return schema;
}

/** z.unknown() that may be left out of an object, shown as required. */
export function unknownValue() {
  const schema = z.unknown().optional();
  shownAsRequired.add(schema);
  return schema;
}

/**
 * Whether a field came from anyValue(), unknownValue() or coercedWhenMissing(): zod may be
 * given it missing, but people see it as required, as zod 3 showed it.
 */
export function isShownAsRequired(schema: unknown): boolean {
  return typeof schema === 'object' && schema !== null && shownAsRequired.has(schema);
}

/**
 * A field zod 3 let an object leave out because it turns a missing value into one
 * (z.coerce.string() gives "undefined", z.coerce.boolean() false). zod 4 requires the key;
 * this keeps zod 3's rule and its result. Found by scanning every action schema for keys that
 * accept undefined but that zod 4 would require.
 */
export function coercedWhenMissing<T extends z.ZodType>(schema: T) {
  const wrapped = schema.prefault(undefined as never);
  shownAsRequired.add(wrapped);
  return wrapped;
}
