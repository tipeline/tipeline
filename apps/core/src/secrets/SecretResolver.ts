import { secretRefLabel, type SecretRef } from '@tipeline/schemas';
import { AwsReader } from './AwsReader';
import { HashicorpReader } from './HashicorpReader';
import { VaultError, type SecretRead, type VaultReader } from './VaultReader';
import { VaultStore, type VaultConfig } from './VaultStore';

export function readerFor(vault: VaultConfig): VaultReader {
  return vault.kind === 'aws' ? new AwsReader(vault) : new HashicorpReader(vault);
}

async function vaultNamed(name: string): Promise<VaultConfig> {
  const vault = await VaultStore.getByName(name);
  if (!vault) {
    throw new VaultError(
      `No secret vault named "${name}" on this Core. Add it in Settings → Secret vaults, with the same name.`,
      'not_found'
    );
  }
  return vault;
}

/** One key of a secret, or the whole secret when no key is asked for. */
export function pickKey(read: SecretRead, ref: SecretRef): unknown {
  if (!ref.key) return read.data;
  const data = read.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new VaultError(
      `${secretRefLabel(ref)}: the secret is plain text, not a set of keys. Leave Key empty to use it as it is.`,
      'invalid'
    );
  }
  if (!Object.prototype.hasOwnProperty.call(data, ref.key)) {
    const keys = Object.keys(data);
    throw new VaultError(
      `${secretRefLabel(ref)}: the secret has no key "${ref.key}"${keys.length ? `. Its keys: ${keys.join(', ')}` : ''}`,
      'not_found'
    );
  }
  return (data as Record<string, unknown>)[ref.key];
}

/**
 * Reads secrets for one run: each secret is fetched once (a run that uses two keys of the same
 * secret calls the vault once), kept in memory for the run only and never written anywhere.
 */
export class SecretSession {
  private reads = new Map<string, Promise<SecretRead>>();

  async resolve(ref: SecretRef): Promise<unknown> {
    const vault = await vaultNamed(ref.vault);
    const cacheKey = `${vault.id}\u0000${ref.path}`;
    let read = this.reads.get(cacheKey);
    if (!read) {
      read = readerFor(vault).read(ref.path);
      this.reads.set(cacheKey, read);
      // A failed read is tried again by the next variable that asks, not remembered.
      read.catch(() => this.reads.delete(cacheKey));
    }
    return pickKey(await read, ref);
  }
}

/** What Test read shows: what the value is like, never the value. */
export interface SecretReadSummary {
  kind: 'text' | 'number' | 'boolean' | 'object' | 'list' | 'empty';
  /** Characters, for text. */
  length?: number;
  /** Key names, for a set of keys (the whole secret, or the key picked when it's an object). */
  keys?: string[];
  /** The secret's keys, so the form can offer them. */
  secretKeys?: string[];
  version?: string;
  updatedAt?: string;
}

function summarize(value: unknown): Pick<SecretReadSummary, 'kind' | 'length' | 'keys'> {
  if (value === null || value === undefined || value === '') return { kind: 'empty' };
  if (typeof value === 'string') return { kind: 'text', length: value.length };
  if (typeof value === 'number') return { kind: 'number' };
  if (typeof value === 'boolean') return { kind: 'boolean' };
  if (Array.isArray(value)) return { kind: 'list', length: value.length };
  return { kind: 'object', keys: Object.keys(value as object) };
}

export async function testRead(ref: SecretRef): Promise<SecretReadSummary> {
  const vault = await vaultNamed(ref.vault);
  const read = await readerFor(vault).read(ref.path);
  const secretKeys =
    read.data && typeof read.data === 'object' && !Array.isArray(read.data)
      ? Object.keys(read.data)
      : undefined;
  return {
    ...summarize(pickKey(read, ref)),
    secretKeys,
    version: read.version,
    updatedAt: read.updatedAt,
  };
}

export async function browse(vaultName: string, prefix: string): Promise<string[]> {
  return await readerFor(await vaultNamed(vaultName)).list(prefix ?? '');
}
