/**
 * The kinds of field the Assistant can rewrite, and how a field's text and its value turn into
 * each other. No AI SDK imports here: the renderer loads this file.
 */

/** What a field holds, which decides the rules it's written by and how the result is checked. */
export type FieldEditKind = 'script' | 'template' | 'sql' | 'json' | 'text' | 'regex' | 'expression';

/** Past this a field is too long to be written out again whole. */
export const FIELD_EDIT_MAX_CHARS = 20_000;

/** `{= name =}` alone: the variable's own value, whatever its type. */
export const isWholeReference = (value: string): boolean => /^\{=[^{}]*=\}$/.test(value.trim());

/** What the setting becomes with this text: a JSON field holds the value, not its text. */
export function fieldEditValue(kind: FieldEditKind, text: string): unknown {
  return kind === 'json' && !isWholeReference(text) ? JSON.parse(text) : text;
}

/** The text of a setting's value, as the user and the model read it. */
export function fieldEditText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/**
 * A script step's Context with these entries added; what it already has stays. Null when it
 * holds a variable instead of a list of entries, so nothing can be added to it.
 */
export function withContext(current: unknown, entries: Record<string, string>): Record<string, unknown> | null {
  if (current === undefined || current === null || current === '') return { ...entries };
  if (typeof current !== 'object' || Array.isArray(current)) return null;
  const added = Object.entries(entries).filter(([key]) => !(key in current));
  return { ...current, ...Object.fromEntries(added) };
}
