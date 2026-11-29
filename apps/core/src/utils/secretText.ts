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
