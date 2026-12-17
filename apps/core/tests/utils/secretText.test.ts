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
    expect(envSecretValues(['1', 'dev', 'abcdefgh', undefined, 12345678].map((value) => ({ name: 'SETTING', value })))).toEqual(['abcdefgh']);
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

// A passphrase or token is hidden at any length when its name says what it is; other short
// values (a port, a user name) stay readable.
describe('environment values by name', () => {
  it('knows secret-looking names, in any case', async () => {
    const { isSecretEnvName } = await import('@utils/secretText');
    for (const name of ['DRUSH_SSH_PASSPHRASE', 'DB_PASSWORD', 'db_pass', 'API_SECRET', 'GitHubToken', 'STRIPE_KEY', 'ssh_key_path']) {
      expect(isSecretEnvName(name), name).toBe(true);
    }
    for (const name of ['SSH_PORT', 'SSH_USER', 'SITE_URL', 'ENVIRONMENT']) expect(isSecretEnvName(name), name).toBe(false);
  });

  it('hides a secret-named value at any length, and keeps the 8-character rule for the rest', () => {
    expect(
      envSecretValues([
        { name: 'DRUSH_SSH_PASSPHRASE', value: 'pw1234' },
        { name: 'API_TOKEN', value: 't1' },
        { name: 'SSH_PORT', value: '22' },
        { name: 'SSH_USER', value: 'root' },
        { name: 'SITE_URL', value: 'https://example.com' },
        { name: 'EMPTY_PASSWORD', value: '' },
      ]).sort()
    ).toEqual(['https://example.com', 'pw1234', 't1']);
  });

  // HOME is the start of every path in the home folder: hiding it blanked out paths everywhere.
  it('never hides the variables the system sets, like HOME, in any case', () => {
    expect(
      envSecretValues([
        { name: 'HOME', value: '/Users/someone' },
        { name: 'USERPROFILE', value: 'C:\\Users\\someone' },
        { name: 'tmpdir', value: '/var/folders/xy/T/' },
        { name: 'PATH', value: '/usr/local/bin:/usr/bin' },
        { name: 'SITE_URL', value: 'https://example.com' },
      ])
    ).toEqual(['https://example.com']);
  });

  it('reads back which key each value was filled from', async () => {
    const { envEntriesFromTemplate } = await import('@utils/secretText');
    expect(envEntriesFromTemplate('{{ _env.SSH_USER }}:{{ _env.SSH_PASS }}@host', 'root:pw@host')).toEqual([
      { key: 'SSH_USER', value: 'root' },
      { key: 'SSH_PASS', value: 'pw' },
    ]);
  });
});
