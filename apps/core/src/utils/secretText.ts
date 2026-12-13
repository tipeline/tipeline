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
 * "true") are too common: hiding them would blank out unrelated text everywhere.
 */
export const MIN_ENV_SECRET_LENGTH = 8;

/** The `_env.KEY` names used anywhere in `source` (a step's params, a workflow), as parseParams reads them. */
export function envKeysIn(source: unknown): string[] {
  const text = typeof source === 'string' ? source : JSON.stringify(source ?? '');
  if (!text) return [];
  return [...new Set([...text.matchAll(/_env\.(\w+)/g)].map((match) => match[1]))];
}

/** The environment values among `values` long enough to hide (see MIN_ENV_SECRET_LENGTH). */
export function envSecretValues(values: unknown[]): string[] {
  return values.filter((value): value is string => typeof value === 'string' && value.length >= MIN_ENV_SECRET_LENGTH);
}

const TEMPLATE_TAG = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\{=[\s\S]*?=\}/g;
const ENV_TAG = /^\{(?:\{\s*_env\.\w+\s*\}|=\s*_env\.\w+\s*=)\}$/;

/**
 * The `_env` values a filled-in text was made with, read back by matching it against its
 * template: "Bot {{ _env.TOKEN }}" filled as "Bot abc123" gives ["abc123"]. For run history
 * written before environment values were hidden; it finds a value even after it was changed
 * in .env. Gives nothing when the text doesn't fit the template (a {% if %} that changed it).
 */
export function envValuesFromTemplate(template: string, filled: string): string[] {
  if (!template.includes('_env.')) return [];
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pattern = '^';
  let last = 0;
  let groups = 0;
  for (const match of template.matchAll(TEMPLATE_TAG)) {
    pattern += escape(template.slice(last, match.index));
    if (ENV_TAG.test(match[0])) {
      pattern += '([\\s\\S]*?)';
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
  return found.slice(1).filter((value) => !/\{\{|\{=|\[REDACTED\]/.test(value));
}
