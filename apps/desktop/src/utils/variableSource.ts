import { secretRefLabel } from '@tipeline/schemas';

/** Where a workflow variable's value comes from, as the variable forms edit it. */
export type VariableSource =
  | { kind: 'value' }
  | { kind: 'env'; name: string }
  | { kind: 'global'; name: string }
  | { kind: 'vault'; vault: string; path: string; key: string };

/** The fields of a variable that say where its value comes from. */
export const SOURCE_KEYS = [
  'valueFromEnv',
  'valueFromEnvFile',
  'valueFromGlobal',
  'valueFromSecret',
] as const;

export function sourceOf(variable: any): VariableSource {
  if (variable?.valueFromSecret) {
    const ref = variable.valueFromSecret;
    return {
      kind: 'vault',
      vault: ref.vault ?? '',
      path: ref.path ?? '',
      key: ref.key ?? '',
    };
  }
  if (variable?.valueFromEnv)
    return { kind: 'env', name: variable.valueFromEnv };
  if (variable?.valueFromGlobal)
    return { kind: 'global', name: variable.valueFromGlobal };
  return { kind: 'value' };
}

/**
 * The source fields to save for a variable. Every key is present, the ones not used as
 * undefined, so merging onto the saved variable clears an old source (see withSource).
 * The env file stays only while the variable still reads the environment.
 */
export function sourceFields(
  source: VariableSource,
  previous?: any
): Record<(typeof SOURCE_KEYS)[number], unknown> {
  return {
    valueFromEnv: source.kind === 'env' ? source.name.trim() : undefined,
    valueFromEnvFile:
      source.kind === 'env' ? previous?.valueFromEnvFile : undefined,
    valueFromGlobal: source.kind === 'global' ? source.name.trim() : undefined,
    valueFromSecret:
      source.kind === 'vault'
        ? {
            vault: source.vault.trim(),
            path: source.path.trim(),
            ...(source.key.trim() ? { key: source.key.trim() } : {}),
          }
        : undefined,
  };
}

/**
 * A variable with an edit merged in. Keys the edit sets to undefined are removed rather than
 * kept as undefined, so switching source leaves no trace of the old one, and a variable that
 * reads its value from elsewhere keeps no written-in value that would be used instead.
 */
export function withSource(existing: any, edit: Record<string, unknown>): any {
  const merged: Record<string, unknown> = { ...existing, ...edit };
  for (const [key, value] of Object.entries(edit)) {
    if (value === undefined) delete merged[key];
  }
  return merged;
}

/** Whether the source is filled in enough to save. */
export function sourceComplete(source: VariableSource): boolean {
  if (source.kind === 'value') return true;
  if (source.kind === 'vault')
    return !!source.vault.trim() && !!source.path.trim();
  return !!source.name.trim();
}

/** A short label for a value read from elsewhere: `env: API_URL`, `global: apiUrl`, `vault: vault-prod · secret/db#password`. */
export function externalSourceText(variable: {
  valueFromEnv?: string;
  valueFromGlobal?: string;
  valueFromSecret?: { vault: string; path: string; key?: string };
}): string {
  if (variable.valueFromSecret)
    return `vault: ${secretRefLabel(variable.valueFromSecret)}`;
  if (variable.valueFromEnv) return `env: ${variable.valueFromEnv}`;
  return `global: ${variable.valueFromGlobal ?? ''}`;
}
