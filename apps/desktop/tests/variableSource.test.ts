import { describe, expect, it } from 'vitest';
import {
  externalSourceText,
  sourceComplete,
  sourceFields,
  sourceOf,
  withSource,
} from '@/utils/variableSource';

describe('variable source', () => {
  it('reads where a variable gets its value', () => {
    expect(sourceOf({ value: 'a' })).toEqual({ kind: 'value' });
    expect(sourceOf({ valueFromEnv: 'API_URL' })).toEqual({
      kind: 'env',
      name: 'API_URL',
    });
    expect(sourceOf({ valueFromGlobal: 'apiUrl' })).toEqual({
      kind: 'global',
      name: 'apiUrl',
    });
    expect(sourceOf({ valueFromSecret: { vault: 'v', path: 'p' } })).toEqual({
      kind: 'vault',
      vault: 'v',
      path: 'p',
      key: '',
    });
  });

  it('switching to a vault removes the old source and the written-in value', () => {
    const existing = {
      name: 'pw',
      type: 'string',
      value: 'old',
      valueFromEnv: 'PW',
      valueFromEnvFile: '.env',
      scope: 'task',
    };
    const edit = {
      ...sourceFields(
        { kind: 'vault', vault: ' vault-prod ', path: 'secret/db ', key: '' },
        existing
      ),
      value: undefined,
    };
    expect(withSource(existing, edit)).toEqual({
      name: 'pw',
      type: 'string',
      scope: 'task',
      valueFromSecret: { vault: 'vault-prod', path: 'secret/db' },
    });
  });

  it('switching back to a typed value clears every source', () => {
    const existing = {
      name: 'pw',
      valueFromSecret: { vault: 'v', path: 'p', key: 'k' },
    };
    expect(
      withSource(existing, {
        ...sourceFields({ kind: 'value' }),
        value: 'typed',
      })
    ).toEqual({
      name: 'pw',
      value: 'typed',
    });
  });

  it('keeps the env file only while the variable still reads the environment', () => {
    const existing = { valueFromEnv: 'PW', valueFromEnvFile: '.env' };
    expect(sourceFields({ kind: 'env', name: 'PW2' }, existing)).toMatchObject({
      valueFromEnv: 'PW2',
      valueFromEnvFile: '.env',
    });
    expect(
      sourceFields({ kind: 'global', name: 'pw' }, existing).valueFromEnvFile
    ).toBeUndefined();
  });

  it('needs a vault and a path, or a name', () => {
    expect(
      sourceComplete({ kind: 'vault', vault: 'v', path: ' ', key: '' })
    ).toBe(false);
    expect(
      sourceComplete({ kind: 'vault', vault: 'v', path: 'p', key: '' })
    ).toBe(true);
    expect(sourceComplete({ kind: 'env', name: '' })).toBe(false);
    expect(sourceComplete({ kind: 'value' })).toBe(true);
  });

  it('labels each source', () => {
    expect(
      externalSourceText({
        valueFromSecret: {
          vault: 'vault-prod',
          path: 'secret/db',
          key: 'password',
        },
      })
    ).toBe('vault: vault-prod · secret/db#password');
    expect(externalSourceText({ valueFromEnv: 'API_URL' })).toBe(
      'env: API_URL'
    );
    expect(externalSourceText({ valueFromGlobal: 'apiUrl' })).toBe(
      'global: apiUrl'
    );
  });
});
