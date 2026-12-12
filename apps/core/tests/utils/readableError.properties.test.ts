import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { readableValidationError } from '@utils/readableError';

// Property-based tests (fast-check): readableValidationError turns a step check's issue list
// into the one line shown in the run log, the CLI and the Assistant. Error messages can carry
// anything, so it must never throw and must keep messages it doesn't recognise.

const issue = fc.record({
  path: fc.array(fc.oneof(fc.string({ maxLength: 8 }), fc.nat(20)), { maxLength: 3 }),
  message: fc.string({ maxLength: 40 }),
  code: fc.constantFrom('invalid_type', 'too_small', 'custom', 'invalid_union'),
});

describe('readableValidationError (property-based)', () => {
  it('never throws, whatever the message', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.json(),
          fc.string().map((s) => `[${s}`)
        ),
        (message) => {
          expect(typeof readableValidationError(message)).toBe('string');
        }
      ),
      { numRuns: 2000 }
    );
  });

  it('keeps messages that are not an issue list', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !s.trim().startsWith('[')),
        (message) => {
          expect(readableValidationError(message)).toBe(message);
        }
      )
    );
  });

  it('lists every issue as "path: message", in order', () => {
    fc.assert(
      fc.property(fc.array(issue, { minLength: 1, maxLength: 5 }), (issues) => {
        const expected = issues
          .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
          .join('; ');
        expect(readableValidationError(JSON.stringify(issues, null, 2))).toBe(expected);
      })
    );
  });
});
