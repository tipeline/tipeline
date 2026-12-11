import { describe, it, expect } from 'vitest';
import type { PluginParamDef, PluginFieldRule } from '@tipeline/types';
import { buildPluginSchema } from '../src/plugin/buildPluginSchema';
import { outcome } from './outcome';

// buildPluginSchema is a contract with every plugin on a hub: Core enforces it before each
// plugin step, and the catalog's `check` runs it on every docs example. These snapshots were
// taken on zod 3 (December 2026). A change to one is a change plugin authors and users see.

const fields: PluginParamDef[] = [
  { name: 'count', type: 'number', min: 1, max: 10, required: true },
  { name: 'price', type: 'number', precision: 2 },
  { name: 'flag', type: 'boolean' },
  { name: 'when', type: 'date' },
  { name: 'body', type: 'html' },
  { name: 'mode', type: 'string', enum: ['fast', 'slow'] },
  { name: 'code', type: 'string', min: 2, max: 5, pattern: '^[A-Z]+$' },
  { name: 'note', type: 'string' },
  { name: 'limit', type: 'number', default: '5' },
  { name: 'label', type: 'string', default: 'x' },
  { name: 'session', type: 'variable' },
];

const inputs: Record<string, unknown> = {
  'all literals': {
    count: 3,
    price: 1.25,
    flag: true,
    when: '2026-01-01',
    body: '<p>hi</p>',
    mode: 'fast',
    code: 'AB',
    note: 'free text',
    limit: 7,
    label: 'y',
    session: { live: true },
  },
  'number and boolean as text': { count: '7', price: '2.5', flag: 'false', limit: '3' },
  'scalar templates everywhere': {
    count: '{{ a.b.c }}',
    price: '{{ p }}',
    flag: '{{ f }}',
    when: '{{ d }}',
    body: '{{ html }}',
    mode: '{{ m }}',
    code: '{{ c }}',
    note: '{{ n }}',
    limit: '{{ l }}',
    session: '{= s =}',
  },
  'object templates everywhere': {
    count: '{= a.b =}',
    price: '{= p =}',
    flag: '{= f =}',
    when: '{= d =}',
    mode: '{= m =}',
    code: '{= c =}',
    session: '{{ s }}',
  },
  'templates with spacing': { count: '{{a}}', price: '{=  p  =}' },
  'embedded template in a string field': {
    count: 1,
    code: 'X{{ y }}',
    note: 'Hi {{ name }}!',
    mode: 'f{{ m }}',
  },
  'embedded template in typed fields': {
    count: 'n={{ a }}',
    price: '{{ a }} {{ b }}',
    flag: 'yes {{ f }}',
    when: 'on {{ d }}',
  },
  'not quite templates': {
    count: '{{ a b }}',
    price: '{ p }',
    flag: '{{}}',
    code: '{{ ',
    note: '{= x',
  },
  'nothing at all': {},
  'count too small': { count: 0 },
  'count too big': { count: 11 },
  'count not a number': { count: 'abc' },
  'count is an object': { count: { n: 1 } },
  'count is null': { count: null },
  'count is an array': { count: [1] },
  'price has three decimals': { count: 1, price: 1.234 },
  'bad date': { count: 1, when: 'not a date' },
  'date as number': { count: 1, when: 20260101 },
  'mode outside the enum': { count: 1, mode: 'medium' },
  'mode is a number': { count: 1, mode: 1 },
  'code too short': { count: 1, code: 'A' },
  'code too long': { count: 1, code: 'ABCDEF' },
  'code fails pattern': { count: 1, code: 'ab' },
  'code too short and fails pattern': { count: 1, code: 'a' },
  'code is a number': { count: 1, code: 5 },
  'note is an object': { count: 1, note: { a: 1 } },
  'optional fields null': { count: 1, mode: null, note: null, flag: null, when: null },
  'unknown keys': { count: 1, extra: true, other: 'x' },
  'session missing': { count: 1 },
  'boolean from odd values': { count: 1, flag: 0 },
  'whole input not an object': 'just text',
};

function runAll(schema: { safeParse: (input: unknown) => any }) {
  return Object.fromEntries(
    Object.entries(inputs).map(([name, input]) => [name, outcome(schema, input)])
  );
}

describe('buildPluginSchema', () => {
  it('accepts and reports the same as on zod 3 (no rules)', () => {
    expect(runAll(buildPluginSchema(fields))).toMatchSnapshot();
  });

  it('treats a required variable field the same as on zod 3', () => {
    const schema = buildPluginSchema([
      { name: 'session', type: 'variable', required: true },
      { name: 'url', type: 'string', required: true },
    ]);
    expect({
      missing: outcome(schema, {}),
      onlyUrl: outcome(schema, { url: 'https://example.com' }),
      both: outcome(schema, { session: '{= browser =}', url: 'https://{{ host }}/x' }),
    }).toMatchSnapshot();
  });

  it('applies defaults the same as on zod 3', () => {
    const schema = buildPluginSchema([
      { name: 'retries', type: 'number', default: '3', required: true },
      { name: 'verbose', type: 'boolean', default: false, required: true },
      { name: 'format', type: 'string', enum: ['json', 'csv'], default: 'json', required: true },
      { name: 'limit', type: 'number', default: 10 },
      { name: 'title', type: 'string', default: 'Report' },
    ]);
    expect({
      empty: outcome(schema, {}),
      given: outcome(schema, {
        retries: 5,
        verbose: 'true',
        format: 'csv',
        limit: '20',
        title: 'T',
      }),
      templates: outcome(schema, { retries: '{{ r }}', limit: '{{ l }}' }),
    }).toMatchSnapshot();
  });

  it('applies cross-field rules the same as on zod 3', () => {
    const rules: PluginFieldRule[] = [
      { when: { field: 'kind', equals: 'email' }, require: ['to', 'subject'] },
      { when: { field: 'urgent', equals: true }, require: ['pager'] },
    ];
    const schema = buildPluginSchema(
      [
        { name: 'kind', type: 'string', enum: ['email', 'sms'], required: true },
        { name: 'to', type: 'string' },
        { name: 'subject', type: 'string', min: 3 },
        { name: 'urgent', type: 'boolean' },
        { name: 'pager', type: 'string' },
        { name: 'count', type: 'number', max: 5 },
      ],
      rules
    );
    expect({
      ruleQuiet: outcome(schema, { kind: 'sms' }),
      ruleFires: outcome(schema, { kind: 'email' }),
      ruleFiresEmptyStrings: outcome(schema, { kind: 'email', to: '', subject: '' }),
      ruleSatisfied: outcome(schema, { kind: 'email', to: 'a@b.co', subject: 'Hello' }),
      ruleWithFieldError: outcome(schema, { kind: 'email', to: 'a@b.co', subject: 'Hi' }),
      ruleWithOtherFieldError: outcome(schema, { kind: 'email', count: 9 }),
      ruleOnTemplateDoesNotFire: outcome(schema, { kind: '{{ k }}' }),
      booleanRule: outcome(schema, { kind: 'sms', urgent: true }),
      booleanRuleAsText: outcome(schema, { kind: 'sms', urgent: 'true' }),
      wrongTypeBlocksRule: outcome(schema, { kind: 5 }),
    }).toMatchSnapshot();
  });

  it('builds an empty schema from no declarations', () => {
    const schema = buildPluginSchema();
    expect({ empty: outcome(schema, {}), extra: outcome(schema, { a: 1 }) }).toMatchSnapshot();
  });
});
