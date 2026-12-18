import crypto from 'node:crypto';
import { z } from 'zod';
import { SettingsService } from '@database/services/SettingsService';
import { openCredential, seal } from '@utils/secretBox';

/**
 * The secret vaults this Core reads from (Settings → Secret vaults). Kept as one settings row:
 * the fields that let Core sign in to a vault (a Vault token or AppRole secret ID, an AWS
 * secret access key) are encrypted one by one; nothing a vault returns is ever stored.
 */
export const SECRET_VAULTS_SETTING = 'secret_vaults';

/** A vault's name as workflows write it (`vault: vault-prod`). */
const vaultNameSchema = z
  .string()
  .trim()
  .min(1, 'Give the vault a name')
  .max(64, 'Keep the name under 64 characters')
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'Use letters, digits, dots, dashes or underscores, with no spaces'
  );

const hashicorpAuthSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('token'), token: z.string().optional().nullable() }),
  z.object({
    method: z.literal('approle'),
    roleId: z.string().trim().min(1, 'Role ID is needed for AppRole'),
    secretId: z.string().optional().nullable(),
    /** Where the AppRole method is mounted (`auth/<mountPath>`). */
    mountPath: z.string().trim().optional(),
  }),
]);

const awsAuthSchema = z.discriminatedUnion('method', [
  /** The AWS SDK's own chain: environment, shared profile, SSO, container or instance role. */
  z.object({ method: z.literal('default'), profile: z.string().trim().optional() }),
  z.object({
    method: z.literal('keys'),
    accessKeyId: z.string().trim().min(1, 'Access key ID is needed'),
    secretAccessKey: z.string().optional().nullable(),
  }),
]);

const hashicorpInputSchema = z.object({
  id: z.string().optional(),
  name: vaultNameSchema,
  kind: z.literal('hashicorp'),
  address: z
    .string()
    .trim()
    .regex(/^https?:\/\/\S+$/, 'The address starts with http:// or https://'),
  namespace: z.string().trim().optional(),
  /** Where the KV secrets engine is mounted (`secret` on a dev server). */
  mount: z.string().trim().min(1).default('secret'),
  kvVersion: z.union([z.literal(1), z.literal(2)]).default(2),
  auth: hashicorpAuthSchema,
});

const awsInputSchema = z.object({
  id: z.string().optional(),
  name: vaultNameSchema,
  kind: z.literal('aws'),
  region: z.string().trim().min(1, 'Choose a region'),
  /** Another endpoint than AWS's own, e.g. LocalStack on http://localhost:4566 for testing. */
  endpoint: z
    .string()
    .trim()
    .regex(/^https?:\/\/\S+$/, 'The endpoint starts with http:// or https://')
    .optional()
    .or(z.literal('')),
  auth: awsAuthSchema,
});

export const vaultInputSchema = z.discriminatedUnion('kind', [
  hashicorpInputSchema,
  awsInputSchema,
]);
export type VaultInput = z.input<typeof vaultInputSchema>;

export type HashicorpVaultConfig = z.output<typeof hashicorpInputSchema> & {
  id: string;
  updatedAt: string;
};
export type AwsVaultConfig = z.output<typeof awsInputSchema> & { id: string; updatedAt: string };
export type VaultConfig = HashicorpVaultConfig | AwsVaultConfig;

/** What clients see: everything but the credentials, which show only as saved or not. */
export type PublicVault = Omit<VaultConfig, 'auth'> & {
  auth: Record<string, unknown> & { method: string };
  hasCredential: boolean;
};

// The fields that are sealed at rest and never leave Core.
const CREDENTIAL_FIELDS = ['token', 'secretId', 'secretAccessKey'] as const;

function readAll(raw: string | null): VaultConfig[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    console.warn("[secrets] The saved secret vaults can't be read; treating as none.");
    return [];
  }
}

function openAuth<T extends { auth: any }>(vault: T): T {
  const auth = { ...vault.auth };
  for (const field of CREDENTIAL_FIELDS) {
    if (typeof auth[field] === 'string') auth[field] = openCredential(auth[field]);
  }
  return { ...vault, auth };
}

function sealAuth<T extends { auth: any }>(vault: T): T {
  const auth = { ...vault.auth };
  for (const field of CREDENTIAL_FIELDS) {
    if (typeof auth[field] === 'string' && auth[field]) auth[field] = seal(auth[field]);
  }
  return { ...vault, auth };
}

export function toPublicVault(vault: VaultConfig): PublicVault {
  const auth: Record<string, unknown> = { ...vault.auth };
  let hasCredential = false;
  for (const field of CREDENTIAL_FIELDS) {
    if (field in auth) {
      if (auth[field]) hasCredential = true;
      delete auth[field];
    }
  }
  // Signing in through the AWS chain needs nothing saved here.
  if (vault.kind === 'aws' && vault.auth.method === 'default') hasCredential = true;
  return { ...vault, auth: auth as PublicVault['auth'], hasCredential };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export class VaultStore {
  /** Every vault, credentials opened: for Core's own use only. */
  static async all(): Promise<VaultConfig[]> {
    return readAll(await SettingsService.get(SECRET_VAULTS_SETTING)).map(openAuth);
  }

  static async list(): Promise<PublicVault[]> {
    return (await this.all()).map(toPublicVault);
  }

  static async getByName(name: string): Promise<VaultConfig | null> {
    return (await this.all()).find((vault) => sameName(vault.name, name)) ?? null;
  }

  static async getById(id: string): Promise<VaultConfig | null> {
    return (await this.all()).find((vault) => vault.id === id) ?? null;
  }

  /**
   * The vault as it would be saved, without saving it: for Test connection in the dialog.
   * A credential left empty on an existing vault keeps the saved one.
   */
  static async prepare(input: VaultInput): Promise<VaultConfig> {
    const parsed = vaultInputSchema.parse(input);
    const vaults = await this.all();
    const existing = parsed.id ? vaults.find((vault) => vault.id === parsed.id) : undefined;
    if (parsed.id && !existing) throw new Error('That secret vault no longer exists');

    const auth: any = { ...parsed.auth };
    for (const field of CREDENTIAL_FIELDS) {
      if (!(field in auth)) continue;
      const typed = auth[field];
      if (typed === null) {
        auth[field] = null; // cleared on purpose
      } else if (!typed) {
        const kept =
          existing && existing.auth.method === parsed.auth.method
            ? (existing.auth as any)[field]
            : undefined;
        auth[field] = kept ?? null;
      }
    }

    const vault = {
      ...parsed,
      auth,
      id: existing?.id ?? crypto.randomUUID(),
      updatedAt: new Date().toISOString(),
    } as VaultConfig;
    if (vault.kind === 'hashicorp') {
      vault.address = vault.address.replace(/\/+$/, '');
      vault.mount = vault.mount.replace(/^\/+|\/+$/g, '');
      if (!vault.namespace) delete vault.namespace;
    }
    if (vault.kind === 'aws' && !vault.endpoint) delete vault.endpoint;
    return vault;
  }

  static async save(input: VaultInput): Promise<PublicVault> {
    const vault = await this.prepare(input);
    const vaults = await this.all();
    const clash = vaults.find((other) => other.id !== vault.id && sameName(other.name, vault.name));
    if (clash) throw new Error(`A secret vault named "${clash.name}" already exists`);

    const next = vaults.some((other) => other.id === vault.id)
      ? vaults.map((other) => (other.id === vault.id ? vault : other))
      : [...vaults, vault];
    await SettingsService.set(SECRET_VAULTS_SETTING, JSON.stringify(next.map(sealAuth)));
    return toPublicVault(vault);
  }

  static async remove(id: string): Promise<void> {
    const vaults = await this.all();
    if (!vaults.some((vault) => vault.id === id))
      throw new Error('That secret vault no longer exists');
    await SettingsService.set(
      SECRET_VAULTS_SETTING,
      JSON.stringify(vaults.filter((vault) => vault.id !== id).map(sealAuth))
    );
  }
}
