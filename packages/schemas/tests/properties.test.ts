import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { z } from 'zod';
import type { PluginParamDef } from '@tipeline/types';
import { buildPluginSchema } from '../src/plugin/buildPluginSchema';
import {
  orTemplateString,
  templateString,
  embeddedTemplateString,
} from '../src/templateValidation';
import { normalizeTagLabel } from '../src/Tag';

// Property-based tests (fast-check): plugin declarations come from hub plugins and their
// params from workflows, so both are generated here instead of hand-picked.

const fieldName = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,8}$/);

const paramDef: fc.Arbitrary<PluginParamDef> = fc
  .record({
    name: fieldName,
    type: fc.constantFrom('string', 'number', 'boolean', 'date', 'html', 'variable'),
    required: fc.boolean(),
    min: fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined }),
    max: fc.option(fc.integer({ min: 10, max: 50 }), { nil: undefined }),
    precision: fc.option(fc.integer({ min: 0, max: 4 }), { nil: undefined }),
    useEnum: fc.boolean(),
    pattern: fc.option(fc.constantFrom('^[a-z]+$', '^\\d{3}$', '.*'), { nil: undefined }),
  })
  .map(({ useEnum, ...def }) => {
    const out: any = { name: def.name, type: def.type, required: def.required };
    if (def.type === 'number')
      Object.assign(out, { min: def.min, max: def.max, precision: def.precision });
    if (def.type === 'string') {
      if (useEnum) out.enum = ['alpha', 'beta', 'gamma'];
      else Object.assign(out, { min: def.min, max: def.max, pattern: def.pattern });
    }
    return out as PluginParamDef;
  });

const paramDefs = fc.uniqueArray(paramDef, { selector: (d) => d.name, minLength: 1, maxLength: 6 });

/** A variable path as workflows write it: a.b.c */
const varPath = fc
  .array(fc.stringMatching(/^[A-Za-z_][\w]{0,6}$/), { minLength: 1, maxLength: 3 })
  .map((p) => p.join('.'));
const scalarTemplate = fc
  .tuple(varPath, fc.constantFrom('', ' ', '  '))
  .map(([p, s]) => `{{${s}${p}${s}}}`);
const objectTemplate = fc
  .tuple(varPath, fc.constantFrom('', ' ', '  '))
  .map(([p, s]) => `{=${s}${p}${s}=}`);
const anyTemplate = fc.oneof(scalarTemplate, objectTemplate);

describe('buildPluginSchema (property-based)', () => {
  it('checks any params against any declaration without throwing', () => {
    fc.assert(
      fc.property(
        paramDefs,
        fc.dictionary(fieldName, fc.jsonValue(), { maxKeys: 8 }),
        (defs, params) => {
          const result = buildPluginSchema(defs).safeParse(params);
          if (!result.success) {
            for (const issue of result.error.issues) {
              expect(typeof issue.message).toBe('string');
              expect(issue.message.length).toBeGreaterThan(0);
            }
          }
        }
      ),
      { numRuns: 1000 }
    );
  });

  it('accepts a template in every field, whatever its type', () => {
    fc.assert(
      fc.property(paramDefs, anyTemplate, (defs, template) => {
        const params = Object.fromEntries(defs.map((d) => [d.name, template]));
        expect(buildPluginSchema(defs).safeParse(params).success).toBe(true);
      }),
      { numRuns: 1000 }
    );
  });

  it('reports every missing required field by name', () => {
    fc.assert(
      fc.property(paramDefs, (defs) => {
        const result = buildPluginSchema(defs).safeParse({});
        const missing = defs.filter((d) => d.required && d.type !== 'variable').map((d) => d.name);
        const reported = result.success ? [] : result.error.issues.map((i) => String(i.path[0]));
        expect(new Set(reported)).toEqual(new Set(missing));
      }),
      { numRuns: 500 }
    );
  });

  it('gives the same answer for the same input', () => {
    fc.assert(
      fc.property(
        paramDefs,
        fc.dictionary(fieldName, fc.jsonValue(), { maxKeys: 8 }),
        (defs, params) => {
          expect(buildPluginSchema(defs).safeParse(params)).toEqual(
            buildPluginSchema(defs).safeParse(params)
          );
        }
      ),
      { numRuns: 300 }
    );
  });
});

describe('template rules (property-based)', () => {
  it('a typed field takes exactly one template, nothing around it', () => {
    fc.assert(
      fc.property(
        anyTemplate,
        fc.string({ maxLength: 10 }),
        fc.string({ maxLength: 10 }),
        (t, before, after) => {
          expect(templateString.safeParse(t).success).toBe(true);
          const padded = `${before}${t}${after}`;
          const exact =
            /^\{\{\s*[\w.]+\s*\}\}$/.test(padded) || /^\{=\s*[\w.]+\s*=\}$/.test(padded);
          expect(templateString.safeParse(padded).success).toBe(exact);
        }
      )
    );
  });

  it('a text field takes templates anywhere in the text', () => {
    fc.assert(
      fc.property(
        anyTemplate,
        fc.string({ maxLength: 20 }),
        fc.string({ maxLength: 20 }),
        (t, before, after) => {
          expect(embeddedTemplateString.safeParse(`${before}${t}${after}`).success).toBe(true);
          expect(orTemplateString(z.string()).safeParse(`${before}${t}${after}`).success).toBe(
            true
          );
        }
      )
    );
  });

  it('a number field takes any finite number or numeric text', () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), (n) => {
        expect(orTemplateString(z.coerce.number()).safeParse(n).success).toBe(true);
        expect(orTemplateString(z.coerce.number()).safeParse(String(n)).success).toBe(true);
      })
    );
  });
});

describe('tag labels (property-based)', () => {
  it('normalising twice changes nothing', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), (raw) => {
        const once = normalizeTagLabel(raw);
        expect(normalizeTagLabel(once)).toBe(once);
      }),
      { numRuns: 2000 }
    );
  });

  it('labels that differ only in case or spacing normalise the same', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{1,8}( [A-Za-z]{1,8}){0,2}$/), (label) => {
        const messy = `  ${label.toUpperCase().replace(/ /g, '   ')} `;
        expect(normalizeTagLabel(messy)).toBe(normalizeTagLabel(label));
      })
    );
  });
});
