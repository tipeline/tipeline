import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HashicorpReader, clearHashicorpTokens, vaultSaid } from '@/secrets/HashicorpReader';
import type { HashicorpVaultConfig } from '@/secrets/VaultStore';

const base: HashicorpVaultConfig = {
  id: 'v1',
  updatedAt: '2026-12-17T00:00:00Z',
  name: 'vault-prod',
  kind: 'hashicorp',
  address: 'https://vault.example.com',
  mount: 'secret',
  kvVersion: 2,
  auth: { method: 'token', token: 'root-token' },
};

type Call = { url: string; method: string; headers: Record<string, string>; body?: any };
let calls: Call[];

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockVault(handler: (call: Call) => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any = {}) => {
      const call = {
        url,
        method: init.method ?? 'GET',
        headers: init.headers ?? {},
        body: init.body ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return handler(call);
    })
  );
}

beforeEach(() => {
  calls = [];
  clearHashicorpTokens();
});
afterEach(() => vi.unstubAllGlobals());

describe('HashicorpReader', () => {
  it('reads a KV v2 secret with its version, sending the token and namespace', async () => {
    mockVault(() =>
      answer(200, {
        data: {
          data: { user: 'billing', password: 'pw' },
          metadata: { version: 7, created_time: '2026-12-01T00:00:00Z' },
        },
      })
    );
    const reader = new HashicorpReader({ ...base, namespace: 'admin/finance' });
    const read = await reader.read('secret/billing/db');

    expect(read).toEqual({
      data: { user: 'billing', password: 'pw' },
      version: '7',
      updatedAt: '2026-12-01T00:00:00Z',
    });
    expect(calls[0].url).toBe('https://vault.example.com/v1/secret/data/billing/db');
    expect(calls[0].headers).toMatchObject({
      'X-Vault-Token': 'root-token',
      'X-Vault-Namespace': 'admin/finance',
    });
  });

  it('accepts the path with or without the mount, or as the API writes it', () => {
    const reader = new HashicorpReader(base);
    expect(reader.relativePath('secret/billing/db')).toBe('billing/db');
    expect(reader.relativePath('/billing/db/')).toBe('billing/db');
    expect(reader.relativePath('secret/data/billing/db')).toBe('billing/db');
    expect(new HashicorpReader({ ...base, kvVersion: 1 }).relativePath('secret/data/x')).toBe(
      'data/x'
    );
  });

  it('reads KV v1 without the data/ segment', async () => {
    mockVault(() => answer(200, { data: { apiKey: 'k' } }));
    const read = await new HashicorpReader({ ...base, mount: 'kv', kvVersion: 1 }).read('kv/app');
    expect(calls[0].url).toBe('https://vault.example.com/v1/kv/app');
    expect(read.data).toEqual({ apiKey: 'k' });
  });

  it('signs in with AppRole once and reuses the token', async () => {
    mockVault((call) => {
      if (call.url.endsWith('/auth/approle/login'))
        return answer(200, { auth: { client_token: 'role-token', lease_duration: 3600 } });
      return answer(200, { data: { data: { a: 1 }, metadata: { version: 1 } } });
    });
    const reader = new HashicorpReader({
      ...base,
      auth: { method: 'approle', roleId: 'r', secretId: 's' },
    });
    await reader.read('a');
    await reader.read('b');

    const logins = calls.filter((c) => c.url.endsWith('/login'));
    expect(logins).toHaveLength(1);
    expect(logins[0].body).toEqual({ role_id: 'r', secret_id: 's' });
    expect(
      calls
        .filter((c) => !c.url.endsWith('/login'))
        .every((c) => c.headers['X-Vault-Token'] === 'role-token')
    ).toBe(true);
  });

  it('explains a refused AppRole sign-in', async () => {
    mockVault(() => answer(400, { errors: ['invalid role or secret ID'] }));
    const reader = new HashicorpReader({
      ...base,
      auth: { method: 'approle', roleId: 'r', secretId: 'bad' },
    });
    await expect(reader.read('a')).rejects.toThrow('refused the AppRole sign-in');
  });

  it('names the vault and path when a policy refuses, without the token', async () => {
    mockVault(() => answer(403, { errors: ['1 error occurred:\n\t* permission denied\n\n'] }));
    const error = await new HashicorpReader(base).read('secret/billing/db').catch((e) => e);
    expect(error.message).toContain(
      'vault-prod refused to read secret/billing/db: permission denied'
    );
    expect(error.message).not.toContain('root-token');
    expect(error.reason).toBe('denied');
  });

  it('says when there is no secret at the path', async () => {
    mockVault(() => answer(404, { errors: [] }));
    await expect(new HashicorpReader(base).read('nope')).rejects.toThrow(
      'vault-prod has no secret at nope'
    );
  });

  it('says when the vault cannot be reached', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      })
    );
    await expect(new HashicorpReader(base).read('a')).rejects.toThrow(
      "Can't reach vault-prod at https://vault.example.com (ECONNREFUSED)"
    );
  });

  it('refuses to read without a saved token', async () => {
    await expect(
      new HashicorpReader({ ...base, auth: { method: 'token', token: null } }).read('a')
    ).rejects.toThrow('has no token saved');
  });

  it('lists the secrets under a path, and an empty folder as none', async () => {
    mockVault((call) =>
      call.url.includes('/metadata/billing/')
        ? answer(200, { data: { keys: ['db', 'stripe/'] } })
        : answer(404, {})
    );
    const reader = new HashicorpReader(base);
    expect(await reader.list('secret/billing')).toEqual(['db', 'stripe/']);
    expect(calls[0].url).toBe('https://vault.example.com/v1/secret/metadata/billing/?list=true');
    expect(await reader.list('empty')).toEqual([]);
  });

  it('tests the connection: version, policies and how long the token lasts', async () => {
    mockVault((call) =>
      call.url.endsWith('/sys/health')
        ? answer(200, { version: '1.18.2', sealed: false })
        : answer(200, {
            data: { display_name: 'token-ci', policies: ['default', 'billing-read'], ttl: 7200 },
          })
    );
    expect(await new HashicorpReader(base).check()).toEqual({
      identity: 'token-ci',
      details: ['Vault 1.18.2', 'policies: billing-read', 'token valid for 2 h'],
    });
  });

  it('says when the vault is sealed', async () => {
    mockVault(() => answer(503, { sealed: true }));
    await expect(new HashicorpReader(base).check()).rejects.toThrow('vault-prod is sealed');
  });

  it("puts Vault's wrapped error text on one line", () => {
    expect(vaultSaid({ errors: ['1 error occurred:\n\t* permission denied\n\n'] })).toBe(
      'permission denied'
    );
    expect(vaultSaid({ errors: ['2 errors occurred:\n\t* a\n\t* b\n\n'] })).toBe('a; b');
    expect(vaultSaid({ errors: ['invalid role or secret ID'] })).toBe('invalid role or secret ID');
    expect(vaultSaid({ errors: [] })).toBe('');
  });

  it('reads a TTL just under an hour as 1 h', async () => {
    mockVault((call) =>
      call.url.endsWith('/sys/health')
        ? answer(200, { version: '1.18.5' })
        : answer(200, {
            data: {
              display_name: 'approle',
              policies: ['billing-read'],
              ttl: 3599,
              meta: { role_name: 'tipeline-core' },
            },
          })
    );
    const check = await new HashicorpReader({
      ...base,
      auth: { method: 'token', token: 't' },
    }).check();
    expect(check.details).toContain('token valid for 1 h');
  });
});
