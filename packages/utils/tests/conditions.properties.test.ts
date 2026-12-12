import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  COMPARE_AS,
  CONDITION_OPERATORS,
  ConditionError,
  evaluateCondition,
  type CompareAs,
  type Condition,
} from '../src/conditions';

// Property-based tests: fast-check generates many inputs per run and shrinks any failure to a
// small example. Conditions read values that workflows and app tables control, so whatever
// arrives must give an answer or a ConditionError, never a crash.

const anyValue = fc.oneof(
  fc.string({ maxLength: 20 }),
  fc.integer(),
  fc.double({ noNaN: false }),
  fc.boolean(),
  fc.constant(null),
  fc.constant(undefined),
  fc.date({ noInvalidDate: false }),
  fc.array(fc.oneof(fc.string({ maxLength: 5 }), fc.integer()), { maxLength: 4 }),
  fc.dictionary(fc.string({ maxLength: 5 }), fc.integer(), { maxKeys: 3 })
);

const conditionArb = fc.constantFrom(...COMPARE_AS).chain((compareAs) =>
  fc.record({
    compareAs: fc.constant(compareAs),
    operator: fc.constantFrom(...(CONDITION_OPERATORS[compareAs] as readonly string[])),
    value: anyValue,
    compareTo: anyValue,
    ignoreCase: fc.boolean(),
  })
) as fc.Arbitrary<Condition>;

/** The answer, or 'error' when the values can't be read as the type. */
function outcome(condition: Condition): boolean | 'error' {
  try {
    return evaluateCondition(condition);
  } catch (error) {
    if (error instanceof ConditionError) return 'error';
    throw error;
  }
}

const OPPOSITES: Array<[CompareAs, string, string]> = [
  ['string', 'eq', 'neq'],
  ['string', 'contains', 'notContains'],
  ['string', 'startsWith', 'notStartsWith'],
  ['string', 'endsWith', 'notEndsWith'],
  ['string', 'lengthEq', 'lengthNeq'],
  ['number', 'eq', 'neq'],
  ['date', 'eq', 'neq'],
  ['boolean', 'eq', 'neq'],
  ['boolean', 'isTrue', 'isFalse'],
  ['array', 'contains', 'notContains'],
  ['array', 'lengthEq', 'lengthNeq'],
  ['object', 'hasKey', 'notHasKey'],
];

describe('conditions (property-based)', () => {
  it('answer true or false, or throw a ConditionError, for any values', () => {
    fc.assert(
      fc.property(conditionArb, (condition) => {
        const result = outcome(condition);
        expect(result === true || result === false || result === 'error').toBe(true);
      }),
      { numRuns: 2000 }
    );
  });

  it('give opposite answers for opposite operators', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...OPPOSITES),
        anyValue,
        anyValue,
        fc.boolean(),
        ([compareAs, yes, no], value, compareTo, ignoreCase) => {
          const a = outcome({ compareAs, operator: yes as any, value, compareTo, ignoreCase });
          const b = outcome({ compareAs, operator: no as any, value, compareTo, ignoreCase });
          if (a === 'error' || b === 'error') return a === b;
          return a === !b;
        }
      ),
      { numRuns: 2000 }
    );
  });

  it('treat presence operators as opposites for every type', () => {
    fc.assert(
      fc.property(fc.constantFrom(...COMPARE_AS), anyValue, (compareAs, value) => {
        const exists = outcome({ compareAs, operator: 'exists', value });
        const missing = outcome({ compareAs, operator: 'notExists', value });
        const empty = outcome({ compareAs, operator: 'empty', value });
        const notEmpty = outcome({ compareAs, operator: 'notEmpty', value });
        return exists === !missing && empty === !notEmpty;
      })
    );
  });

  it('order numbers consistently', () => {
    const num = fc.oneof(fc.integer(), fc.double({ noNaN: true, noDefaultInfinity: true }));
    fc.assert(
      fc.property(num, num, (a, b) => {
        const is = (operator: string, x: number, y: number) =>
          outcome({ compareAs: 'number', operator: operator as any, value: x, compareTo: y });
        expect(is('gt', a, b)).toBe(is('lt', b, a));
        expect(is('gte', a, b)).toBe(!is('lt', a, b));
        expect(is('eq', a, a)).toBe(true);
      })
    );
  });

  it('compare text the same way after ignoring case', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (text) => {
        return (
          outcome({
            compareAs: 'string',
            operator: 'eq',
            value: text,
            compareTo: text.toUpperCase(),
            ignoreCase: true,
          }) ===
          outcome({
            compareAs: 'string',
            operator: 'eq',
            value: text.toLowerCase(),
            compareTo: text.toUpperCase().toLowerCase(),
          })
        );
      })
    );
  });
});
