import { beforeEach, describe, expect, it, vi } from 'vitest';

const reads: string[] = [];
let secrets: Record<string, unknown>;

vi.mock('@/secrets/VaultStore', () => ({
  VaultStore: {
    getByName: vi.fn(async (name: string) =>
      name === 'vault-prod' ? { id: 'v1', name: 'vault-prod', kind: 'hashicorp' } : null
    ),
  },
}));

vi.mock('@/secrets/HashicorpReader', () => ({
  HashicorpReader: class {
    async read(path: string) {
      reads.push(path);
      if (!(path in secrets)) throw new Error(`vault-prod has no secret at ${path}`);
      return { data: secrets[path], version: '3', updatedAt: '2026-12-01T00:00:00Z' };
    }
    async list() {
      return ['db', 'stripe/'];
    }
  },
}));

import { SecretSession, browse, testRead } from '@/secrets/SecretResolver';

beforeEach(() => {
  reads.length = 0;
  secrets = {
    'billing/db': { user: 'billing', password: 'pw-123', port: 5432 },
    'plain/token': 'just-text',
  };
});

describe('SecretSession', () => {
  it('picks one key, or hands back the whole secret', async () => {
    const session = new SecretSession();
    expect(
      await session.resolve({ vault: 'vault-prod', path: 'billing/db', key: 'password' })
    ).toBe('pw-123');
    expect(await session.resolve({ vault: 'vault-prod', path: 'billing/db' })).toEqual(
      secrets['billing/db']
    );
    expect(await session.resolve({ vault: 'vault-prod', path: 'plain/token' })).toBe('just-text');
  });

  it('reads each secret once per run', async () => {
    const session = new SecretSession();
    await session.resolve({ vault: 'vault-prod', path: 'billing/db', key: 'user' });
    await session.resolve({ vault: 'vault-prod', path: 'billing/db', key: 'password' });
    expect(reads).toEqual(['billing/db']);
    // Another run reads it again.
    await new SecretSession().resolve({ vault: 'vault-prod', path: 'billing/db', key: 'user' });
    expect(reads).toHaveLength(2);
  });

  it('tries a failed read again rather than remembering the failure', async () => {
    const session = new SecretSession();
    await expect(session.resolve({ vault: 'vault-prod', path: 'later' })).rejects.toThrow(
      'no secret at later'
    );
    secrets.later = { a: 1 };
    expect(await session.resolve({ vault: 'vault-prod', path: 'later', key: 'a' })).toBe(1);
  });

  it('lists the keys a secret has when the one asked for is missing, never the values', async () => {
    const error = await new SecretSession()
      .resolve({ vault: 'vault-prod', path: 'billing/db', key: 'pass' })
      .catch((e) => e);
    expect(error.message).toBe(
      'vault-prod · billing/db#pass: the secret has no key "pass". Its keys: user, password, port'
    );
    expect(error.message).not.toContain('pw-123');
  });

  it('asks for no key on a plain-text secret', async () => {
    await expect(
      new SecretSession().resolve({ vault: 'vault-prod', path: 'plain/token', key: 'x' })
    ).rejects.toThrow('the secret is plain text, not a set of keys');
  });

  it('points to Settings when the vault is not set up on this Core', async () => {
    await expect(new SecretSession().resolve({ vault: 'vault-dev', path: 'x' })).rejects.toThrow(
      'No secret vault named "vault-dev" on this Core. Add it in Settings → Secret vaults'
    );
  });
});

describe('testRead', () => {
  it('describes the value without returning it', async () => {
    const summary = await testRead({ vault: 'vault-prod', path: 'billing/db', key: 'password' });
    expect(summary).toEqual({
      kind: 'text',
      length: 6,
      secretKeys: ['user', 'password', 'port'],
      version: '3',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    expect(JSON.stringify(summary)).not.toContain('pw-123');
  });

  it('lists the key names of a whole secret', async () => {
    expect(await testRead({ vault: 'vault-prod', path: 'billing/db' })).toMatchObject({
      kind: 'object',
      keys: ['user', 'password', 'port'],
    });
  });
});

describe('browse', () => {
  it('lists what is under a path', async () => {
    expect(await browse('vault-prod', 'billing')).toEqual(['db', 'stripe/']);
  });
});
