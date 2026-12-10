import type { ComputedRef, InjectionKey } from 'vue';

/**
 * Provided by the workflow builder (TaskEdit) to the step fields inside it, so a field can
 * warn about a `_global.x` that doesn't exist and create it in place. Fields outside the
 * builder get nothing and skip the check.
 */
export interface GlobalVariableCatalog {
  /** Globals that exist plus those the workflow's steps write; null while loading. */
  knownNames: ComputedRef<Set<string> | null>;
  /** Globals that exist, for the create form's duplicate-name check. */
  existingNames: ComputedRef<string[]>;
  /** Reload the list after creating one. */
  refresh: () => void;
}

export const GLOBAL_VARIABLE_CATALOG: InjectionKey<GlobalVariableCatalog> = Symbol('globalVariableCatalog');

/** The global names a text reads, from `_global.name` inside `{{ }}`/`{= =}` or a tag. */
const GLOBAL_REF_RE = /(?<![\w.])_global\.([a-zA-Z0-9][a-zA-Z0-9_]*)/g;

export interface GlobalReference {
  name: string;
  from: number;
  to: number;
}

export function findGlobalReferences(
  text: string,
  tokens: { from: number; to: number; match: string }[]
): GlobalReference[] {
  const out: GlobalReference[] = [];
  for (const token of tokens) {
    for (const m of token.match.matchAll(GLOBAL_REF_RE)) {
      const from = token.from + (m.index ?? 0);
      out.push({ name: m[1], from, to: from + m[0].length });
    }
  }
  return out;
}
