import { z } from 'zod';
import './zodMessages';
import { isRefinedString } from './schemaInfo';

const TEMPLATE_TOKEN = /\{\{\s*[\w.]+\s*\}\}|\{=\s*[\w.]+\s*=\}/;

// LiquidJS template string schema — the whole value must be exactly one
// {{ var }} (scalars) or {= var =} (objects/arrays) token. Used for fields
// that must resolve to a typed, non-string value.
export const templateString = z
  .string()
  .refine(
    (val) => /^\{\{\s*[\w.]+\s*\}\}$/.test(val) || /^\{=\s*[\w.]+\s*=\}$/.test(val),
    // abort: see firstRealFailure below.
    { message: 'Must be a valid template string (e.g., {{ var }}, {= var =})', abort: true }
  );

// A string containing one or more template tokens embedded anywhere within
// literal text, e.g. '{{ host }}/rest-of-the-path' or 'output-{{ name }}.pdf'.
// Used for plain-string fields, where mixing literal text and variables is valid.
export const embeddedTemplateString = z
  .string()
  .refine((val) => TEMPLATE_TOKEN.test(val), {
    message: 'Must contain a template token (e.g., {{ var }}, {= var =})',
    abort: true,
  });

// Helper to create a schema that accepts either the actual type OR a LiquidJS
// template string. String schemas (url, path, prompt, etc.) also accept a
// template token embedded within literal text; other typed schemas (objects,
// arrays, enums, numbers, booleans) require the value to be exactly one token.
export function orTemplateString<T extends z.ZodType>(schema: T) {
  const templateSchema = isPlainString(schema) ? embeddedTemplateString : templateString;
  return z.union([schema, templateSchema], { error: firstRealFailure });
}

/**
 * A string field with no refinement of its own: it may mix text and templates. A refined
 * string (a date, a cron expression) must be exactly one template, as in zod 3, where
 * `.refine()` made it a ZodEffects rather than a ZodString. Length, pattern, URL and email
 * checks were ZodString in zod 3 too, so they still allow embedded templates.
 */
function isPlainString(schema: z.ZodType): boolean {
  return schema instanceof z.ZodString && !isRefinedString(schema);
}

/**
 * Reports a value that fits neither the field nor a template the way zod 3 did, which is what
 * plugin authors and the catalog's checks have always seen: the first option that failed
 * only on a check ("String must contain at least 2 character(s)", "must be a valid date")
 * rather than on its type, with all of that option's issues.
 *
 * zod 4 does that by itself when exactly one option got past its type, and the template
 * checks above abort so that the field's own option is that one whenever it can be. What's
 * left is a field option that failed on its type (a number field given "n={{ a }}") next to
 * a failed template, where zod 3 reported the template's one message.
 */
const CHECK_ISSUES = new Set(['too_small', 'too_big', 'invalid_format', 'not_multiple_of', 'custom', 'unrecognized_keys']);

function firstRealFailure(iss: any): string | undefined {
  if (iss.code !== 'invalid_union' || !Array.isArray(iss.errors)) return undefined;
  const failed = (iss.errors as any[][]).find(
    (issues) => issues.length > 0 && issues.every((i) => CHECK_ISSUES.has(i.code))
  );
  return failed ? failed[0].message : 'Invalid input';
}
