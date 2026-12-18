import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import path from 'path';
import knexFactory, { type Knex } from 'knex';
import { Model } from 'objection';
import { VaultStore, SECRET_VAULTS_SETTING } from '@/secrets/VaultStore';
import { SettingsService } from '@database/services/SettingsService';

// Real (in-memory) SQLite: what's in the settings row is what a copied database would reveal.
let knex: Knex;

beforeAll(async () => {
  knex = knexFactory({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
    migrations: { directory: path.resolve(__dirname, '../../src/database/migrations') },
  });
  await knex.migrate.latest();
  Model.knex(knex);
});
afterAll(() => knex.destroy());

beforeEach(async () => {
  await knex('settings').del();
});

const rawRow = async () =>
  (await knex('settings').where({ key: SECRET_VAULTS_SETTING }).first())?.value as
    string | undefined;

const vaultInput = (overrides: Record<string, unknown> = {}) => ({
  name: 'vault-prod',
  kind: 'hashicorp' as const,
  address: 'https://vault.example.com:8200/',
  auth: { method: 'approle' as const, roleId: 'role-1', secretId: 'very-secret-id' },
  ...overrides,
});

describe('VaultStore', () => {
  it('encrypts sign-in secrets at rest and never lists them', async () => {
    const saved = await VaultStore.save(vaultInput());

    expect(await rawRow()).not.toContain('very-secret-id');
    expect(await rawRow()).toContain('role-1');
    expect(saved.hasCredential).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('very-secret-id');
    expect(JSON.stringify(await VaultStore.list())).not.toContain('very-secret-id');
    // Core itself still reads it back.
    expect((await VaultStore.getByName('VAULT-PROD'))?.auth).toMatchObject({
      secretId: 'very-secret-id',
    });
  });

  it('fills in defaults and tidies the address', async () => {
    const saved = await VaultStore.save(vaultInput());
    expect(saved).toMatchObject({
      address: 'https://vault.example.com:8200',
      mount: 'secret',
      kvVersion: 2,
    });
  });

  it('keeps the saved credential when an edit leaves it empty, and clears it on null', async () => {
    const saved = await VaultStore.save(vaultInput());
    await VaultStore.save(
      vaultInput({ id: saved.id, auth: { method: 'approle', roleId: 'role-2', secretId: '' } })
    );
    expect((await VaultStore.getById(saved.id))?.auth).toMatchObject({
      roleId: 'role-2',
      secretId: 'very-secret-id',
    });

    await VaultStore.save(
      vaultInput({ id: saved.id, auth: { method: 'approle', roleId: 'role-2', secretId: null } })
    );
    expect((await VaultStore.getById(saved.id))?.auth).toMatchObject({ secretId: null });
    expect((await VaultStore.list())[0].hasCredential).toBe(false);
  });

  it("doesn't carry a credential over to another sign-in method", async () => {
    const saved = await VaultStore.save(vaultInput());
    await VaultStore.save(vaultInput({ id: saved.id, auth: { method: 'token', token: '' } }));
    expect((await VaultStore.getById(saved.id))?.auth).toEqual({ method: 'token', token: null });
  });

  it('refuses a name another vault has, ignoring case', async () => {
    await VaultStore.save(vaultInput());
    await expect(VaultStore.save(vaultInput({ name: 'Vault-Prod' }))).rejects.toThrow(
      'already exists'
    );
  });

  it('refuses names a workflow could not write', async () => {
    await expect(VaultStore.save(vaultInput({ name: 'my vault' }))).rejects.toThrow('no spaces');
  });

  it('counts AWS default credentials as signed in, with nothing saved', async () => {
    const saved = await VaultStore.save({
      name: 'aws-prod',
      kind: 'aws',
      region: 'us-east-1',
      endpoint: '',
      auth: { method: 'default', profile: 'tipeline' },
    });
    expect(saved.hasCredential).toBe(true);
    expect(saved).not.toHaveProperty('endpoint');
  });

  it('removes a vault', async () => {
    const saved = await VaultStore.save(vaultInput());
    await VaultStore.remove(saved.id);
    expect(await VaultStore.list()).toEqual([]);
    await expect(VaultStore.remove(saved.id)).rejects.toThrow('no longer exists');
  });

  it('stays out of the general settings list', async () => {
    await VaultStore.save(vaultInput());
    await SettingsService.set('timezone', 'UTC');
    expect(Object.keys(await SettingsService.getAll())).toEqual(['timezone']);
  });
});
