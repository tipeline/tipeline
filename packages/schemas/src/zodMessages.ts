// zod 3's English messages, on zod 4.
//
// Step checks are a contract with hub plugins and catalog workflows ("count: Number must be
// less than or equal to 10"), and people, scripts and the Assistant read these messages. zod 4
// rewrote nearly all of them, so this error map gives back zod 3's text for every issue zod
// 4 still reports. A schema's own message (`error`/`message`, the i18n keys) still wins.
//
// It's set with z.config, so it applies to every zod schema in the process, including the
// MCP SDK's argument checks. Importing this module more than once is harmless.
import { z } from 'zod';

/** zod 3's name for a value's type, as in "Expected number, received string". */
function parsedType(value: unknown): string {
  switch (typeof value) {
    case 'undefined':
      return 'undefined';
    case 'string':
      return 'string';
    case 'number':
      return Number.isNaN(value) ? 'nan' : 'number';
    case 'boolean':
      return 'boolean';
    case 'function':
      return 'function';
    case 'bigint':
      return 'bigint';
    case 'symbol':
      return 'symbol';
  }
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  const v = value as any;
  if (v.then && typeof v.then === 'function' && v.catch && typeof v.catch === 'function')
    return 'promise';
  if (typeof Map !== 'undefined' && value instanceof Map) return 'map';
  if (typeof Set !== 'undefined' && value instanceof Set) return 'set';
  if (typeof Date !== 'undefined' && value instanceof Date) return 'date';
  return 'object';
}

/** zod 3's util.joinValues: 'a' | 'b' | 3. */
function joinValues(values: readonly unknown[], separator = ' | '): string {
  return values.map((v) => (typeof v === 'string' ? `'${v}'` : String(v))).join(separator);
}

const replacer = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value;

function tooSmall(iss: any): string {
  const at = iss.exact ? 'exactly' : iss.inclusive ? 'at least' : null;
  switch (iss.origin) {
    case 'array':
      return `Array must contain ${at ?? 'more than'} ${iss.minimum} element(s)`;
    case 'string':
      return `String must contain ${at ?? 'over'} ${iss.minimum} character(s)`;
    case 'number':
    case 'int':
    case 'bigint':
      return `Number must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'greater than or equal to ' : 'greater than '}${iss.minimum}`;
    case 'date':
      return `Date must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'greater than or equal to ' : 'greater than '}${new Date(Number(iss.minimum))}`;
    default:
      return 'Invalid input';
  }
}

function tooBig(iss: any): string {
  switch (iss.origin) {
    case 'array':
      return `Array must contain ${iss.exact ? 'exactly' : iss.inclusive ? 'at most' : 'less than'} ${iss.maximum} element(s)`;
    case 'string':
      return `String must contain ${iss.exact ? 'exactly' : iss.inclusive ? 'at most' : 'under'} ${iss.maximum} character(s)`;
    case 'number':
    case 'int':
      return `Number must be ${iss.exact ? 'exactly' : iss.inclusive ? 'less than or equal to' : 'less than'} ${iss.maximum}`;
    case 'bigint':
      return `BigInt must be ${iss.exact ? 'exactly' : iss.inclusive ? 'less than or equal to' : 'less than'} ${iss.maximum}`;
    case 'date':
      return `Date must be ${iss.exact ? 'exactly' : iss.inclusive ? 'smaller than or equal to' : 'smaller than'} ${new Date(Number(iss.maximum))}`;
    default:
      return 'Invalid input';
  }
}

function invalidFormat(iss: any): string {
  switch (iss.format) {
    case 'regex':
      return 'Invalid';
    case 'starts_with':
      return `Invalid input: must start with "${iss.prefix}"`;
    case 'ends_with':
      return `Invalid input: must end with "${iss.suffix}"`;
    case 'includes':
      return `Invalid input: must include "${iss.includes}"`;
    case 'ipv4':
    case 'ipv6':
      return 'Invalid ip';
    case 'cidrv4':
    case 'cidrv6':
      return 'Invalid cidr';
    default:
      return `Invalid ${iss.format}`;
  }
}

/** The zod 3 message for a zod 4 issue, or undefined to keep zod 4's own. */
export function zod3Message(iss: any): string | undefined {
  switch (iss.code) {
    case 'invalid_type': {
      if (iss.input === undefined) return 'Required';
      if (iss.expected === 'record') return `Expected object, received ${parsedType(iss.input)}`;
      if (iss.expected === 'tuple') return `Expected array, received ${parsedType(iss.input)}`;
      if (iss.expected === 'int') {
        const n = iss.input;
        const received =
          typeof n === 'number' && !Number.isNaN(n) && !Number.isInteger(n)
            ? 'float'
            : parsedType(n);
        return `Expected integer, received ${received}`;
      }
      return `Expected ${iss.expected}, received ${parsedType(iss.input)}`;
    }
    case 'invalid_value': {
      const kind = iss.inst?._zod?.def?.type;
      // zod 3 checked an enum's type first: missing is "Required", a number is a wrong type.
      // A literal had no such check ("Invalid literal value" even when missing).
      if (kind === 'enum' && iss.input === undefined) return 'Required';
      if (kind === 'enum' && typeof iss.input !== 'string') {
        return `Expected ${joinValues(iss.values ?? [])}, received ${parsedType(iss.input)}`;
      }
      if (kind === 'literal' && iss.values?.length === 1) {
        return `Invalid literal value, expected ${JSON.stringify(iss.values[0], replacer)}`;
      }
      return `Invalid enum value. Expected ${joinValues(iss.values ?? [])}, received '${iss.input}'`;
    }
    case 'unrecognized_keys':
      return `Unrecognized key(s) in object: ${joinValues(iss.keys ?? [], ', ')}`;
    case 'invalid_union':
      // A discriminated union says which values it expected; zod 4 already words that as zod 3 did.
      return iss.note ? undefined : 'Invalid input';
    case 'invalid_format':
      return invalidFormat(iss);
    case 'too_small':
      return tooSmall(iss);
    case 'too_big':
      return tooBig(iss);
    case 'not_multiple_of':
      return `Number must be a multiple of ${iss.divisor}`;
    case 'invalid_key':
      // zod 3 reported the key schema's own issue.
      return iss.issues?.[0]?.message;
    case 'custom':
      return 'Invalid input';
    default:
      return undefined;
  }
}

z.config({ customError: zod3Message });

/**
 * zod 3's `required_error` / `invalid_type_error`, which zod 4 dropped (and ignores without a
 * word). `required` is used when the value is missing, `invalid` when it's the wrong type.
 * An enum given a value that isn't text counts as the wrong type, as in zod 3; a text value
 * outside the enum keeps the enum message. Other problems (too short, bad format) keep their
 * own messages.
 */
export function fieldMessages({ required, invalid }: { required?: string; invalid?: string }) {
  return {
    error: (iss: any): string | undefined => {
      if (iss.input === undefined) return required;
      if (iss.code === 'invalid_type') return invalid;
      if (
        iss.code === 'invalid_value' &&
        iss.inst?._zod?.def?.type === 'enum' &&
        typeof iss.input !== 'string'
      ) {
        return invalid;
      }
      return undefined;
    },
  };
}

/** Issues after which zod 3 stopped checking an object: a wrong type, a value outside an enum or literal, a failed union. */
const ZOD3_STOPS = new Set(['invalid_type', 'invalid_value', 'invalid_union']);

function stoppedZod3(iss: any): boolean {
  // A record key or set element is reported through its own issues.
  if (iss.code === 'invalid_key' || iss.code === 'invalid_element')
    return (iss.issues ?? []).some(stoppedZod3);
  return ZOD3_STOPS.has(iss.code);
}

/**
 * Pass to an object's .refine() / .superRefine() so its cross-field checks run when zod 3 ran
 * them: despite failed lengths, patterns, refinements, unknown keys and record keys, but not
 * after a field of the wrong type. zod 4 skips them after more kinds of issue (a record key
 * failing its own refinement), which would hide all but the first of an app's problems.
 */
export const zod3Refinement = {
  when: (payload: { issues: unknown[] }) => !payload.issues.some(stoppedZod3),
};
