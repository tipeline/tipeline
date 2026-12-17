/**
 * Finding a secret's value in text that's about to be shown or stored: a step's filled-in
 * input, its result, an error message. A secret that's a string is looked for as a whole; one
 * that's an object or a list (an OAuth token, a connection) by the texts inside it long enough
 * not to be common words ("Bearer" stays, the token itself goes).
 */

export const REDACTED = '[REDACTED]';

const MIN_INNER_LENGTH = 8;

/** The texts to look for when `value` is a secret, longest first. */
export function secretStrings(value: unknown): string[] {
  const found = new Set<string>();
  if (typeof value === 'string') {
    if (value.length > 0) found.add(value);
  } else if (typeof value === 'number' && String(value).length >= MIN_INNER_LENGTH) {
    found.add(String(value));
  } else if (value && typeof value === 'object') {
    const walk = (inner: unknown) => {
      if (typeof inner === 'string') {
        if (inner.length >= MIN_INNER_LENGTH) found.add(inner);
      } else if (Array.isArray(inner)) {
        inner.forEach(walk);
      } else if (inner && typeof inner === 'object') {
        Object.values(inner).forEach(walk);
      }
    };
    walk(value);
  }
  return [...found];
}

/** Every secret text in `values`, without repeats, longest first (so a longer one is replaced whole). */
export function secretStringsOf(values: unknown[]): string[] {
  const all = new Set<string>();
  for (const value of values) for (const text of secretStrings(value)) all.add(text);
  return [...all].sort((a, b) => b.length - a.length);
}

/** `data` with every occurrence of the given secret texts replaced, at any depth. */
export function redactSecretTexts<T>(data: T, secrets: string[]): T {
  if (secrets.length === 0) return data;
  const redactString = (text: string) => secrets.reduce((acc, secret) => acc.split(secret).join(REDACTED), text);
  const redactDeep = (value: any): any => {
    if (typeof value === 'string') return redactString(value);
    if (Array.isArray(value)) return value.map(redactDeep);
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)]));
    }
    return value;
  };
  return redactDeep(data);
}

/** Whether a secret text appears anywhere in `value`, even inside longer text. */
export function containsSecretText(value: unknown, secrets: string[]): boolean {
  if (secrets.length === 0) return false;
  const text = JSON.stringify(value);
  if (text === undefined) return false;
  return secrets.some((secret) => text.includes(JSON.stringify(secret).slice(1, -1)));
}

/**
 * Shortest `_env` value treated as a secret. Every value a workflow reads from the environment
 * is hidden (a token and a channel ID look alike from here), but shorter ones ("1", "dev",
 * "true") are too common: hiding them would blank out unrelated text everywhere. A value whose
 * name says it's a secret (see isSecretEnvName) is hidden at any length.
 */
export const MIN_ENV_SECRET_LENGTH = 8;

/** Environment names that say their value is a secret: PASS (PASSWORD, PASSPHRASE), SECRET, TOKEN, KEY. */
const SECRET_ENV_NAME = /PASS|SECRET|TOKEN|KEY/i;

/** Whether an environment variable's name says its value is a secret, so it's hidden at any length. */
export function isSecretEnvName(name: string | null | undefined): boolean {
  return !!name && SECRET_ENV_NAME.test(name);
}

/**
 * Variables the operating system sets, never hidden: they aren't secrets, and HOME (or
 * USERPROFILE) starts every path in the home folder, so hiding it blanks out paths everywhere.
 */
const SYSTEM_ENV_NAMES = new Set([
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USER', 'USERNAME', 'LOGNAME', 'PATH', 'PWD',
  'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'HOSTNAME', 'APPDATA', 'LOCALAPPDATA',
]);

/** Whether an environment variable is one the operating system sets (any case: Windows ignores it). */
export function isSystemEnvName(name: string | null | undefined): boolean {
  return !!name && SYSTEM_ENV_NAMES.has(name.toUpperCase());
}

/**
 * Whether an environment value is hidden: any non-empty one with a secret name, others from 8
 * characters, except the operating system's own variables (see isSystemEnvName).
 */
export function isEnvSecretValue(name: string | null | undefined, value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (isSystemEnvName(name)) return false;
  return value.length >= MIN_ENV_SECRET_LENGTH || isSecretEnvName(name);
}

/** The `_env.KEY` names used anywhere in `source` (a step's params, a workflow), as parseParams reads them. */
export function envKeysIn(source: unknown): string[] {
  const text = typeof source === 'string' ? source : JSON.stringify(source ?? '');
  if (!text) return [];
  return [...new Set([...text.matchAll(/_env\.(\w+)/g)].map((match) => match[1]))];
}

/** The environment values to hide among `entries`, each with the name it was read by (see isEnvSecretValue). */
export function envSecretValues(entries: Array<{ name?: string | null; value: unknown }>): string[] {
  return entries.filter((entry) => isEnvSecretValue(entry.name, entry.value)).map((entry) => entry.value as string);
}

/**
 * Keys whose value is a credential wherever they appear in a step's input: an SSH connection's
 * passphrase, password or private key (also a database connection's password). Hidden whatever
 * gave them (typed in, a plain variable, an object, the environment).
 */
const SECRET_FIELD = /^(passphrase|password|privateKey)$/i;

/** The non-empty string values under credential keys (SECRET_FIELD), at any depth. */
export function secretFieldValues(data: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown, seen: Set<unknown>) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const [key, inner] of Object.entries(value)) {
      if (SECRET_FIELD.test(key) && typeof inner === 'string' && inner.length > 0) found.push(inner);
      else walk(inner, seen);
    }
  };
  walk(data, new Set());
  return found;
}

/** `data` (plain) with every credential key's string value (SECRET_FIELD) replaced, at any depth. */
export function redactSecretFields<T>(data: T): T {
  const redact = (value: any): any => {
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [
          key,
          SECRET_FIELD.test(key) && typeof inner === 'string' && inner.length > 0 ? REDACTED : redact(inner),
        ])
      );
    }
    return value;
  };
  return redact(data);
}

const TEMPLATE_TAG = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\{=[\s\S]*?=\}/g;
const ENV_TAG = /^\{(?:\{\s*_env\.(\w+)\s*\}|=\s*_env\.(\w+)\s*=)\}$/;

/**
 * The `_env` values a filled-in text was made with, read back by matching it against its
 * template: "Bot {{ _env.TOKEN }}" filled as "Bot abc123" gives ["abc123"]. For run history
 * written before environment values were hidden; it finds a value even after it was changed
 * in .env. Gives nothing when the text doesn't fit the template (a {% if %} that changed it).
 */
export function envValuesFromTemplate(template: string, filled: string): string[] {
  return envEntriesFromTemplate(template, filled).map((entry) => entry.value);
}

/** Like envValuesFromTemplate, with the `_env` key each value was filled from (to tell a passphrase from a port). */
export function envEntriesFromTemplate(template: string, filled: string): Array<{ key: string; value: string }> {
  if (!template.includes('_env.')) return [];
  const keys: string[] = [];
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pattern = '^';
  let last = 0;
  let groups = 0;
  for (const match of template.matchAll(TEMPLATE_TAG)) {
    pattern += escape(template.slice(last, match.index));
    const envTag = ENV_TAG.exec(match[0]);
    if (envTag) {
      pattern += '([\\s\\S]*?)';
      keys.push(envTag[1] ?? envTag[2]);
      groups++;
    } else {
      pattern += '[\\s\\S]*?';
    }
    last = match.index! + match[0].length;
  }
  if (groups === 0) return [];
  pattern += `${escape(template.slice(last))}$`;
  const found = new RegExp(pattern).exec(filled);
  if (!found) return [];
  // A text that was stored unfilled (a flow step's nested steps) gives back its own tags.
  return found
    .slice(1)
    .map((value, i) => ({ key: keys[i], value }))
    .filter(({ value }) => !/\{\{|\{=|\[REDACTED\]/.test(value));
}
