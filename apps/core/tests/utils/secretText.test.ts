import { describe, expect, it } from 'vitest';
import {
  containsSecretText,
  envKeysIn,
  envSecretValues,
  envValuesFromTemplate,
  redactSecretTexts,
  secretStrings,
  secretStringsOf,
} from '@utils/secretText';

describe('secret texts', () => {
  it('a string secret is looked for whole; an object one by its longer texts', () => {
    expect(secretStrings('pw')).toEqual(['pw']);
    expect(secretStrings('')).toEqual([]);
    expect(secretStrings({ access_token: 'ya29.a0AfH6SMB', token_type: 'Bearer', expires_in: 3600 })).toEqual(['ya29.a0AfH6SMB']);
    expect(secretStrings([{ password: 'correct-horse' }])).toEqual(['correct-horse']);
  });

  it('replaces the longest first, at any depth, and leaves other values alone', () => {
    const secrets = secretStringsOf(['abc', 'abcdef123']);
    expect(secrets).toEqual(['abcdef123', 'abc']);
    expect(redactSecretTexts({ a: ['x abcdef123 y'], n: 5, b: 'abc!' }, secrets)).toEqual({ a: ['x [REDACTED] y'], n: 5, b: '[REDACTED]!' });
  });

  it('finds a secret inside longer text, also when it needs JSON escaping', () => {
    expect(containsSecretText({ h: 'Bearer s"q' }, ['s"q'])).toBe(true);
    expect(containsSecretText('nothing here', ['s"q'])).toBe(false);
    expect(containsSecretText('anything', [])).toBe(false);
  });
});

describe('environment values', () => {
  it('lists the _env keys a source uses, once each', () => {
    expect(envKeysIn({ a: '{{ _env.TOKEN }}', b: ['x {= _env.URL =}', '{{ _env.TOKEN }}'] })).toEqual(['TOKEN', 'URL']);
    expect(envKeysIn('no env here')).toEqual([]);
  });

  it('keeps only values long enough to hide', () => {
    expect(envSecretValues(['1', 'dev', 'abcdefgh', undefined, 12345678])).toEqual(['abcdefgh']);
  });

  it('reads back the env values a text was filled with', () => {
    expect(envValuesFromTemplate('{{ _env.TOKEN }}', 'MTU3.abc-def')).toEqual(['MTU3.abc-def']);
    expect(envValuesFromTemplate('{= _env.TOKEN =}', 'MTU3.abc-def')).toEqual(['MTU3.abc-def']);
    expect(envValuesFromTemplate('Bot {{_env.TOKEN}} for {{ who }}!', 'Bot sk-123456 for Ana!')).toEqual(['sk-123456']);
    expect(envValuesFromTemplate('a {{ _env.A }} b {{ _env.B }}', 'a one-1111 b two-2222')).toEqual(['one-1111', 'two-2222']);
    // Regex characters in the literal parts are literal.
    expect(envValuesFromTemplate('(x) {{ _env.T }}?', '(x) tok.en*?')).toEqual(['tok.en*']);
  });

  it('gives nothing when the text does not fit, has no env tag, or was stored unfilled', () => {
    expect(envValuesFromTemplate('Bot {{ _env.TOKEN }}', 'Token abc')).toEqual([]);
    expect(envValuesFromTemplate('{{ name }}', 'Ana')).toEqual([]);
    expect(envValuesFromTemplate('{{ _env.TOKEN }}', '{{ _env.TOKEN }}')).toEqual([]);
    expect(envValuesFromTemplate('{{ _env.TOKEN }}', '[REDACTED]')).toEqual([]);
  });
});
