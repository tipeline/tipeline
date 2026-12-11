import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { checkCron, describeCron, describeInterval, parseSchedule } from '../src/schedule';

// Property-based tests for schedules typed by people and proposed by the Assistant: any text
// gets an answer (a schedule or a reason), and every schedule it accepts is usable.

const NOW = new Date('2026-06-15T10:30:00Z');

/** Text built from the words schedules use, so the parser's paths get exercised, not just rejections. */
const scheduleWords = fc
  .array(
    fc.constantFrom(
      'every',
      'each',
      'cada',
      'day',
      'días',
      'weekday',
      'monday',
      'friday',
      'and',
      'at',
      'a las',
      'on',
      'the',
      '1st',
      '15th',
      'of',
      'month',
      'minutes',
      'minute',
      'hours',
      'seconds',
      'between',
      'in',
      'tomorrow',
      'mañana',
      'next',
      'week',
      '9am',
      '5pm',
      '17:30',
      '8',
      '0',
      '30',
      '40',
      '99',
      '-1',
      '*',
      '*/5',
      '1-5',
      ',',
      'noon',
      'midnight'
    ),
    { minLength: 1, maxLength: 8 }
  )
  .map((words) => words.join(' '));

/** Well-formed phrases with random numbers: intervals, times of day, days of the month. */
const schedulePhrases = fc.oneof(
  fc
    .tuple(
      fc.integer({ min: -5, max: 200 }),
      fc.constantFrom('seconds', 'minutes', 'hours', 'days', 'segundos', 'minutos')
    )
    .map(([n, unit]) => `every ${n} ${unit}`),
  fc
    .tuple(
      fc.constantFrom(
        'every day',
        'every weekday',
        'every monday',
        'cada día',
        'every monday and friday'
      ),
      fc.integer({ min: -1, max: 25 }),
      fc.integer({ min: -1, max: 61 })
    )
    .map(([days, h, m]) => `${days} at ${h}:${String(m).padStart(2, '0')}`),
  fc
    .tuple(fc.integer({ min: 0, max: 32 }), fc.integer({ min: 0, max: 24 }))
    .map(([day, h]) => `on the ${day} of every month at ${h}`),
  fc
    .tuple(fc.integer({ min: -2, max: 100 }), fc.constantFrom('minutes', 'hours', 'days'))
    .map(([n, unit]) => `in ${n} ${unit}`)
);

const anyText = fc.oneof(fc.string({ maxLength: 40 }), scheduleWords, schedulePhrases);

// Valid crons are checked for their next runs (~15 ms each), so these runs are slower than most.
describe('schedules (property-based)', { timeout: 30_000 }, () => {
  it('answer any text with a schedule or a reason, never a crash', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const result = parseSchedule(text, NOW);
        if (!result.ok) {
          expect(typeof result.error).toBe('string');
          expect(result.message.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 500 }
    );
  });

  it('only accept schedules that can run', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        const result = parseSchedule(text, NOW);
        if (!result.ok) return;
        if (result.kind === 'cron') {
          expect(checkCron(result.cron, NOW).ok).toBe(true);
          expect(describeCron(result.cron).length).toBeGreaterThan(0);
        } else if (result.kind === 'once') {
          expect(result.runAt.getTime()).toBeGreaterThan(NOW.getTime());
        } else {
          expect(Number.isInteger(result.seconds)).toBe(true);
          expect(result.seconds).toBeGreaterThan(0);
        }
      }),
      { numRuns: 500 }
    );
  });

  it('read the same text the same way every time', () => {
    fc.assert(
      fc.property(anyText, (text) => {
        expect(parseSchedule(text, NOW)).toEqual(parseSchedule(text, NOW));
      })
    );
  });

  it('describe any positive interval', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.constantFrom('en', 'es'),
        (seconds, locale) => {
          expect(describeInterval(seconds, locale).length).toBeGreaterThan(0);
        }
      )
    );
  });
});
