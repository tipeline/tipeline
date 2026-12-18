<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { CheckCircle2, Loader2, XCircle } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { useSecretVaults, type SecretVault, type VaultCheck } from '@/composables/useSecretVaults';

const props = defineProps<{ vault: SecretVault | null }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ saved: [vault: SecretVault] }>();

const { t } = useI18n();
const { save, test } = useSecretVaults();

// Regions Secrets Manager is offered in most; any other can still be typed into Region.
const REGIONS = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'ca-central-1', 'sa-east-1',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-central-1', 'eu-north-1', 'eu-south-1',
  'ap-south-1', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'ap-northeast-2',
];

const kind = ref<'hashicorp' | 'aws'>('hashicorp');
const name = ref('');
// HashiCorp Vault
const address = ref('');
const namespace = ref('');
const mount = ref('secret');
const kvVersion = ref<'1' | '2'>('2');
const vaultMethod = ref<'token' | 'approle'>('approle');
const token = ref('');
const roleId = ref('');
const secretId = ref('');
const approleMount = ref('');
// AWS
const region = ref('us-east-1');
const awsMethod = ref<'default' | 'keys'>('default');
const profile = ref('');
const accessKeyId = ref('');
const secretAccessKey = ref('');
const endpoint = ref('');

const saving = ref(false);
const testing = ref(false);
const checked = ref<VaultCheck | null>(null);
const checkError = ref('');

const editing = computed(() => !!props.vault);
// A saved credential is kept when its field is left empty (only if the method didn't change).
const keepsCredential = computed(
  () =>
    !!props.vault?.hasCredential &&
    props.vault.kind === kind.value &&
    props.vault.auth.method === (kind.value === 'aws' ? awsMethod.value : vaultMethod.value)
);

function fill(vault: SecretVault | null) {
  kind.value = vault?.kind ?? 'hashicorp';
  name.value = vault?.name ?? '';
  address.value = vault?.address ?? '';
  namespace.value = vault?.namespace ?? '';
  mount.value = vault?.mount ?? 'secret';
  kvVersion.value = String(vault?.kvVersion ?? 2) as '1' | '2';
  vaultMethod.value = vault?.kind === 'hashicorp' && vault.auth.method === 'token' ? 'token' : 'approle';
  roleId.value = vault?.auth.roleId ?? '';
  approleMount.value = vault?.auth.mountPath ?? '';
  region.value = vault?.region ?? 'us-east-1';
  awsMethod.value = vault?.kind === 'aws' && vault.auth.method === 'keys' ? 'keys' : 'default';
  profile.value = vault?.auth.profile ?? '';
  accessKeyId.value = vault?.auth.accessKeyId ?? '';
  endpoint.value = vault?.endpoint ?? '';
  token.value = '';
  secretId.value = '';
  secretAccessKey.value = '';
  checked.value = null;
  checkError.value = '';
}

watch(open, (isOpen) => {
  if (isOpen) fill(props.vault);
});

// A changed field means the last test result no longer says anything.
watch(
  [kind, address, namespace, mount, kvVersion, vaultMethod, token, roleId, secretId, approleMount, region, awsMethod, profile, accessKeyId, secretAccessKey, endpoint],
  () => {
    checked.value = null;
    checkError.value = '';
  }
);

function input(): Record<string, unknown> {
  const base = { id: props.vault?.id, name: name.value.trim() };
  if (kind.value === 'hashicorp') {
    return {
      ...base,
      kind: 'hashicorp',
      address: address.value.trim(),
      namespace: namespace.value.trim() || undefined,
      mount: mount.value.trim() || 'secret',
      kvVersion: Number(kvVersion.value),
      auth:
        vaultMethod.value === 'token'
          ? { method: 'token', token: token.value }
          : {
              method: 'approle',
              roleId: roleId.value.trim(),
              secretId: secretId.value,
              mountPath: approleMount.value.trim() || undefined,
            },
    };
  }
  return {
    ...base,
    kind: 'aws',
    region: region.value.trim(),
    endpoint: endpoint.value.trim() || undefined,
    auth:
      awsMethod.value === 'keys'
        ? { method: 'keys', accessKeyId: accessKeyId.value.trim(), secretAccessKey: secretAccessKey.value }
        : { method: 'default', profile: profile.value.trim() || undefined },
  };
}

async function runTest() {
  testing.value = true;
  checked.value = null;
  checkError.value = '';
  try {
    checked.value = await test(input());
  } catch (error: any) {
    checkError.value = error?.message ?? String(error);
  } finally {
    testing.value = false;
  }
}

async function submit() {
  saving.value = true;
  try {
    const saved = await save(input());
    toast.success(t('settings.secretVaults.saved'));
    emit('saved', saved);
    open.value = false;
  } catch (error: any) {
    toast.error(t('settings.secretVaults.saveFailed'), { description: error?.message ?? String(error) });
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-[560px] max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>
          {{ editing ? t('settings.secretVaults.dialog.editTitle', { name: vault?.name }) : t('settings.secretVaults.dialog.addTitle') }}
        </DialogTitle>
        <DialogDescription>{{ t('settings.secretVaults.dialog.description') }}</DialogDescription>
      </DialogHeader>

      <form id="secret-vault-form" class="space-y-4" @submit.prevent="submit">
        <Tabs v-if="!editing" v-model="kind">
          <TabsList class="grid w-full grid-cols-2">
            <TabsTrigger value="hashicorp">{{ t('settings.secretVaults.kindHashicorp') }}</TabsTrigger>
            <TabsTrigger value="aws">{{ t('settings.secretVaults.kindAws') }}</TabsTrigger>
          </TabsList>
        </Tabs>

        <div class="space-y-1.5">
          <Label for="vault-name">{{ t('settings.secretVaults.dialog.name') }}</Label>
          <Input
            id="vault-name"
            v-model="name"
            class="font-mono"
            :placeholder="kind === 'aws' ? 'aws-prod' : 'vault-prod'"
            autocomplete="off"
            required
          />
        </div>

        <template v-if="kind === 'hashicorp'">
          <div class="space-y-1.5">
            <Label for="vault-address">{{ t('settings.secretVaults.dialog.address') }}</Label>
            <Input id="vault-address" v-model="address" class="font-mono" placeholder="https://vault.example.com:8200" autocomplete="off" required />
          </div>
          <div class="grid grid-cols-2 gap-3">
            <div class="space-y-1.5">
              <Label for="vault-mount">{{ t('settings.secretVaults.dialog.mount') }}</Label>
              <Input id="vault-mount" v-model="mount" class="font-mono" placeholder="secret" autocomplete="off" />
            </div>
            <div class="space-y-1.5">
              <Label>{{ t('settings.secretVaults.dialog.kvVersion') }}</Label>
              <Select v-model="kvVersion">
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="2">2</SelectItem>
                  <SelectItem value="1">1</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <p class="-mt-2 text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.mountDescription') }}</p>
          <div class="space-y-1.5">
            <Label for="vault-namespace">
              {{ t('settings.secretVaults.dialog.namespace') }}
              <span class="text-xs font-normal text-muted-foreground">{{ t('common.optional') }}</span>
            </Label>
            <Input id="vault-namespace" v-model="namespace" class="font-mono" placeholder="admin/finance" autocomplete="off" />
          </div>
          <div class="space-y-1.5">
            <Label>{{ t('settings.secretVaults.dialog.signInWith') }}</Label>
            <Select v-model="vaultMethod">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="approle">{{ t('settings.secretVaults.dialog.methodApprole') }}</SelectItem>
                <SelectItem value="token">{{ t('settings.secretVaults.dialog.methodToken') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="vaultMethod === 'token'" class="space-y-1.5">
            <Label for="vault-token">{{ t('settings.secretVaults.dialog.token') }}</Label>
            <Input id="vault-token" v-model="token" type="password" autocomplete="off" :required="!keepsCredential" />
            <p v-if="keepsCredential" class="text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.savedKeepHint') }}</p>
          </div>
          <template v-else>
            <div class="grid grid-cols-2 gap-3">
              <div class="space-y-1.5">
                <Label for="vault-role">{{ t('settings.secretVaults.dialog.roleId') }}</Label>
                <Input id="vault-role" v-model="roleId" class="font-mono" autocomplete="off" required />
              </div>
              <div class="space-y-1.5">
                <Label for="vault-secret-id">{{ t('settings.secretVaults.dialog.secretId') }}</Label>
                <Input id="vault-secret-id" v-model="secretId" type="password" autocomplete="off" :required="!keepsCredential" />
              </div>
            </div>
            <p v-if="keepsCredential" class="-mt-2 text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.savedKeepHint') }}</p>
            <div class="space-y-1.5">
              <Label for="vault-approle-mount">
                {{ t('settings.secretVaults.dialog.approleMount') }}
                <span class="text-xs font-normal text-muted-foreground">{{ t('common.optional') }}</span>
              </Label>
              <Input id="vault-approle-mount" v-model="approleMount" class="font-mono" placeholder="approle" autocomplete="off" />
            </div>
          </template>
        </template>

        <template v-else>
          <div class="space-y-1.5">
            <Label for="vault-region">{{ t('settings.secretVaults.dialog.region') }}</Label>
            <Input id="vault-region" v-model="region" class="font-mono" list="vault-regions" autocomplete="off" required />
            <datalist id="vault-regions">
              <option v-for="r in REGIONS" :key="r" :value="r" />
            </datalist>
          </div>
          <div class="space-y-1.5">
            <Label>{{ t('settings.secretVaults.dialog.signInWith') }}</Label>
            <Select v-model="awsMethod">
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{{ t('settings.secretVaults.dialog.methodDefault') }}</SelectItem>
                <SelectItem value="keys">{{ t('settings.secretVaults.dialog.methodKeys') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div v-if="awsMethod === 'default'" class="space-y-1.5">
            <Label for="vault-profile">
              {{ t('settings.secretVaults.dialog.profile') }}
              <span class="text-xs font-normal text-muted-foreground">{{ t('common.optional') }}</span>
            </Label>
            <Input id="vault-profile" v-model="profile" class="font-mono" autocomplete="off" />
            <p class="text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.profileDescription') }}</p>
          </div>
          <template v-else>
            <div class="grid grid-cols-2 gap-3">
              <div class="space-y-1.5">
                <Label for="vault-access-key">{{ t('settings.secretVaults.dialog.accessKeyId') }}</Label>
                <Input id="vault-access-key" v-model="accessKeyId" class="font-mono" autocomplete="off" required />
              </div>
              <div class="space-y-1.5">
                <Label for="vault-secret-key">{{ t('settings.secretVaults.dialog.secretAccessKey') }}</Label>
                <Input id="vault-secret-key" v-model="secretAccessKey" type="password" autocomplete="off" :required="!keepsCredential" />
              </div>
            </div>
            <p v-if="keepsCredential" class="-mt-2 text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.savedKeepHint') }}</p>
          </template>
          <div class="space-y-1.5">
            <Label for="vault-endpoint">
              {{ t('settings.secretVaults.dialog.endpoint') }}
              <span class="text-xs font-normal text-muted-foreground">{{ t('common.optional') }}</span>
            </Label>
            <Input id="vault-endpoint" v-model="endpoint" class="font-mono" placeholder="http://localhost:4566" autocomplete="off" />
            <p class="text-xs text-muted-foreground">{{ t('settings.secretVaults.dialog.endpointDescription') }}</p>
          </div>
        </template>

        <div class="space-y-2">
          <Button type="button" variant="outline" size="sm" :disabled="testing" @click="runTest">
            <Loader2 v-if="testing" class="size-4 animate-spin" />
            {{ t('settings.secretVaults.dialog.testConnection') }}
          </Button>
          <div v-if="checked" class="flex items-start gap-2 rounded-md bg-muted/60 p-3 text-sm">
            <CheckCircle2 class="mt-0.5 size-4 shrink-0 text-green-600 dark:text-green-400" />
            <div class="min-w-0 space-y-0.5">
              <div class="break-all">{{ t('settings.secretVaults.connected', { identity: checked.identity }) }}</div>
              <div v-if="checked.details.length" class="text-xs text-muted-foreground">{{ checked.details.join(' · ') }}</div>
            </div>
          </div>
          <div v-else-if="checkError" class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
            <XCircle class="mt-0.5 size-4 shrink-0 text-destructive" />
            <span class="break-words">{{ checkError }}</span>
          </div>
        </div>
      </form>

      <DialogFooter>
        <Button variant="outline" @click="open = false">{{ t('common.cancel') }}</Button>
        <Button type="submit" form="secret-vault-form" :disabled="saving">
          <Loader2 v-if="saving" class="size-4 animate-spin" />
          {{ t('settings.secretVaults.dialog.save') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
