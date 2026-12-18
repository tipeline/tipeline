import { ref } from 'vue';
import { SEND } from '@/ipc-channels';
import { invokeCore } from '@/utils/invoke';

/** A secret vault as Core lists it: never with its saved credentials, only whether there is one. */
export interface SecretVault {
  id: string;
  name: string;
  kind: 'hashicorp' | 'aws';
  updatedAt: string;
  hasCredential: boolean;
  // HashiCorp Vault
  address?: string;
  namespace?: string;
  mount?: string;
  kvVersion?: 1 | 2;
  // AWS Secrets Manager
  region?: string;
  endpoint?: string;
  auth: {
    method: string;
    roleId?: string;
    mountPath?: string;
    profile?: string;
    accessKeyId?: string;
  };
}

export interface SecretRef {
  vault: string;
  path: string;
  key?: string;
}

export interface VaultCheck {
  identity: string;
  details: string[];
}

/** What Test read tells about a secret: never its value. */
export interface SecretReadSummary {
  kind: 'text' | 'number' | 'boolean' | 'object' | 'list' | 'empty';
  length?: number;
  keys?: string[];
  secretKeys?: string[];
  version?: string;
  updatedAt?: string;
}

// Shared by every caller, so the variable form sees a vault just added in Settings.
const vaults = ref<SecretVault[]>([]);
const loaded = ref(false);

export function useSecretVaults() {
  async function load(): Promise<SecretVault[]> {
    vaults.value = await invokeCore<SecretVault[]>(SEND.SECRET_VAULT_LIST);
    loaded.value = true;
    return vaults.value;
  }

  async function save(input: Record<string, unknown>): Promise<SecretVault> {
    const saved = await invokeCore<SecretVault>(SEND.SECRET_VAULT_SAVE, input);
    await load();
    return saved;
  }

  async function remove(id: string): Promise<void> {
    await invokeCore(SEND.SECRET_VAULT_REMOVE, { id });
    await load();
  }

  /** A saved vault by id, or the dialog's unsaved fields. */
  const test = (input: Record<string, unknown>) =>
    invokeCore<VaultCheck>(SEND.SECRET_VAULT_TEST, input);

  const testRead = (ref: SecretRef) =>
    invokeCore<SecretReadSummary>(SEND.SECRET_VAULT_TEST_READ, ref);

  const browse = async (vault: string, path: string) =>
    (
      await invokeCore<{ entries: string[] }>(SEND.SECRET_VAULT_BROWSE, {
        vault,
        path,
      })
    ).entries;

  return { vaults, loaded, load, save, remove, test, testRead, browse };
}
