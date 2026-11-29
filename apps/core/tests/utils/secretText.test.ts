import { describe, expect, it } from 'vitest';
import { containsSecretText, redactSecretTexts, secretStrings, secretStringsOf } from '@utils/secretText';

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
