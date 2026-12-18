/** One secret as a vault returned it. Never stored, logged or sent to a client. */
export interface SecretRead {
  /** A JSON object's keys and values, or the text itself for a plain-text AWS secret. */
  data: unknown;
  version?: string;
  updatedAt?: string;
}

/** Who Core signed in as, for Test connection. Nothing secret. */
export interface VaultCheck {
  identity: string;
  details: string[];
}

export interface VaultReader {
  read(path: string): Promise<SecretRead>;
  /** Secret names (and, for Vault, folders ending in `/`) under a path: for Browse. */
  list(prefix: string): Promise<string[]>;
  check(): Promise<VaultCheck>;
}

/** A vault said no, or couldn't be reached. Its message names the vault and path, never a value. */
export class VaultError extends Error {
  constructor(
    message: string,
    readonly reason:
      'unreachable' | 'denied' | 'not_found' | 'sign_in' | 'invalid' | 'other' = 'other'
  ) {
    super(message);
    this.name = 'VaultError';
  }
}

export const VAULT_TIMEOUT_MS = 10_000;
