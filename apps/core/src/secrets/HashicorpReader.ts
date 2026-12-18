import type { HashicorpVaultConfig } from './VaultStore';
import {
  VAULT_TIMEOUT_MS,
  VaultError,
  type SecretRead,
  type VaultCheck,
  type VaultReader,
} from './VaultReader';

// AppRole sign-ins, kept until shortly before they expire. Per process (each run's worker
// signs in once), keyed by the vault's version so an edited vault signs in again.
const roleTokens = new Map<string, { token: string; expiresAt: number }>();

/** Forgets the AppRole sign-ins (tests, or a vault that was just edited). */
export function clearHashicorpTokens() {
  roleTokens.clear();
}

/**
 * HashiCorp Vault (and OpenBao, which has the same API): the KV secrets engine, version 1 or 2,
 * through Vault's HTTP API. Signs in with a token or AppRole.
 */
export class HashicorpReader implements VaultReader {
  constructor(private readonly vault: HashicorpVaultConfig) {}

  /**
   * The path inside the KV mount. Accepts the path as the Vault CLI shows it (`secret/billing/db`),
   * as the API does (`secret/data/billing/db`) or relative to the mount (`billing/db`).
   */
  relativePath(path: string): string {
    let rel = path.trim().replace(/^\/+|\/+$/g, '');
    const mount = this.vault.mount;
    if (rel === mount) return '';
    if (rel.startsWith(`${mount}/`)) rel = rel.slice(mount.length + 1);
    if (this.vault.kvVersion === 2 && /^(data|metadata)\//.test(rel))
      rel = rel.replace(/^(data|metadata)\//, '');
    return rel;
  }

  async read(path: string): Promise<SecretRead> {
    const rel = this.relativePath(path);
    if (!rel) throw new VaultError('Give the path of a secret, not just the mount', 'invalid');
    const token = await this.signIn();
    if (this.vault.kvVersion === 2) {
      const json = await this.request('GET', `${this.vault.mount}/data/${rel}`, { token, path });
      const data = json?.data?.data;
      if (data == null) {
        throw new VaultError(
          `${this.vault.name}: the latest version of ${path} was deleted`,
          'not_found'
        );
      }
      const metadata = json?.data?.metadata ?? {};
      return {
        data,
        version: metadata.version != null ? String(metadata.version) : undefined,
        updatedAt: metadata.created_time || undefined,
      };
    }
    const json = await this.request('GET', `${this.vault.mount}/${rel}`, { token, path });
    return { data: json?.data ?? {} };
  }

  async list(prefix: string): Promise<string[]> {
    const rel = this.relativePath(prefix);
    const token = await this.signIn();
    const base = this.vault.kvVersion === 2 ? `${this.vault.mount}/metadata` : this.vault.mount;
    try {
      const json = await this.request('GET', `${base}/${rel}${rel ? '/' : ''}?list=true`, {
        token,
        path: prefix || '/',
      });
      return Array.isArray(json?.data?.keys) ? json.data.keys.map(String) : [];
    } catch (error) {
      // Vault answers an empty folder with 404.
      if (error instanceof VaultError && error.reason === 'not_found') return [];
      throw error;
    }
  }

  async check(): Promise<VaultCheck> {
    const details: string[] = [];
    // Unauthenticated, and answers with a non-200 status on a standby or sealed server.
    try {
      const response = await fetch(`${this.vault.address}/v1/sys/health`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(VAULT_TIMEOUT_MS),
      });
      const health = await response.json().catch(() => null);
      if (health?.sealed)
        throw new VaultError(`${this.vault.name} is sealed: unseal it first`, 'unreachable');
      if (health?.version) details.push(`Vault ${health.version}`);
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw this.unreachable(error);
    }
    if (this.vault.namespace) details.push(`namespace ${this.vault.namespace}`);

    const token = await this.signIn();
    const json = await this.request('GET', 'auth/token/lookup-self', {
      token,
      path: 'auth/token/lookup-self',
    });
    const data = json?.data ?? {};
    const policies: string[] = (data.policies ?? []).filter(
      (policy: string) => policy !== 'default'
    );
    if (policies.length) details.push(`policies: ${policies.join(', ')}`);
    if (typeof data.ttl === 'number' && data.ttl > 0)
      details.push(`token valid for ${formatSeconds(data.ttl)}`);
    if (data.ttl === 0) details.push('token never expires');
    const identity =
      this.vault.auth.method === 'approle'
        ? `role ${data.meta?.role_name ?? data.display_name ?? 'approle'}`
        : String(data.display_name || 'token');
    return { identity, details };
  }

  private async signIn(): Promise<string> {
    const auth = this.vault.auth;
    if (auth.method === 'token') {
      if (!auth.token) throw new VaultError(`${this.vault.name} has no token saved`, 'sign_in');
      return auth.token;
    }
    const cacheKey = `${this.vault.id}:${this.vault.updatedAt}`;
    const cached = roleTokens.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
    if (!auth.secretId)
      throw new VaultError(`${this.vault.name} has no AppRole secret ID saved`, 'sign_in');

    const mountPath = (auth.mountPath || 'approle').replace(/^\/+|\/+$/g, '');
    let json: any;
    try {
      json = await this.request('POST', `auth/${mountPath}/login`, {
        body: { role_id: auth.roleId, secret_id: auth.secretId },
        path: `auth/${mountPath}/login`,
      });
    } catch (error) {
      if (
        error instanceof VaultError &&
        (error.reason === 'invalid' || error.reason === 'denied')
      ) {
        throw new VaultError(
          `${this.vault.name} refused the AppRole sign-in: check the role ID and secret ID`,
          'sign_in'
        );
      }
      throw error;
    }
    const token = json?.auth?.client_token;
    if (!token)
      throw new VaultError(
        `${this.vault.name} didn't return a token for the AppRole sign-in`,
        'sign_in'
      );
    const lease = Number(json.auth.lease_duration) || 0;
    // A token that never expires (lease 0) is still signed in again after an hour.
    const seconds = lease > 0 ? Math.max(lease - 30, lease / 2) : 3600;
    roleTokens.set(cacheKey, { token, expiresAt: Date.now() + seconds * 1000 });
    return token;
  }

  private headers(token?: string): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) headers['X-Vault-Token'] = token;
    if (this.vault.namespace) headers['X-Vault-Namespace'] = this.vault.namespace;
    return headers;
  }

  private async request(
    method: 'GET' | 'POST',
    apiPath: string,
    options: { token?: string; body?: unknown; path: string }
  ): Promise<any> {
    const headers = this.headers(options.token);
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await fetch(`${this.vault.address}/v1/${apiPath}`, {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(VAULT_TIMEOUT_MS),
      });
    } catch (error) {
      throw this.unreachable(error);
    }
    const text = await response.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (response.ok) return json;

    const said = vaultSaid(json) || `HTTP ${response.status}`;
    const name = this.vault.name;
    switch (response.status) {
      case 403:
        throw new VaultError(
          `${name} refused to read ${options.path}: permission denied. The token or role needs a policy that allows it (Vault said: ${said})`,
          'denied'
        );
      case 404:
        throw new VaultError(`${name} has no secret at ${options.path}`, 'not_found');
      case 400:
        throw new VaultError(
          `${name} didn't accept the request for ${options.path} (Vault said: ${said})`,
          'invalid'
        );
      case 503:
        throw new VaultError(
          `${name} is sealed or unavailable (Vault said: ${said})`,
          'unreachable'
        );
      default:
        throw new VaultError(
          `${name} couldn't answer for ${options.path} (Vault said: ${said})`,
          'other'
        );
    }
  }

  private unreachable(error: unknown): VaultError {
    const cause = (error as any)?.cause?.code ?? (error as any)?.name ?? '';
    const why =
      cause === 'TimeoutError'
        ? `no answer in ${VAULT_TIMEOUT_MS / 1000} s`
        : String(cause || (error as Error)?.message || error);
    return new VaultError(
      `Can't reach ${this.vault.name} at ${this.vault.address} (${why})`,
      'unreachable'
    );
  }
}

/**
 * Vault's own words, on one line. It wraps them as "1 error occurred:\n\t* permission denied\n\n";
 * only the listed errors are kept.
 */
export function vaultSaid(json: any): string {
  if (!Array.isArray(json?.errors)) return '';
  const lines = json.errors
    .flatMap((error: unknown) => String(error).split('\n'))
    .map((line: string) => line.replace(/^\s*\*\s*/, '').trim())
    .filter((line: string) => line && !/^\d+ errors? occurred:?$/.test(line));
  return [...new Set(lines)].join('; ');
}

function formatSeconds(seconds: number): string {
  // A token's TTL is a few seconds under what was set by the time it's read: 3599 s is 1 h.
  const near = (unit: number) => seconds >= unit - 60;
  if (near(86400)) return `${Math.round(seconds / 86400)} d`;
  if (near(3600)) return `${Math.round(seconds / 3600)} h`;
  if (seconds >= 60) return `${Math.round(seconds / 60)} min`;
  return `${seconds} s`;
}
