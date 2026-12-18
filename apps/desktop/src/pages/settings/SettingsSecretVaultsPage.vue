<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Cloud, KeyRound, Loader2, Lock, Plus, Vault } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/components/ui/sonner';
import SecretVaultDialog from '@/components/settings/SecretVaultDialog.vue';
import { useSecretVaults, type SecretVault } from '@/composables/useSecretVaults';

const { t } = useI18n();
const { vaults, loaded, load, remove, test } = useSecretVaults();

const dialogOpen = ref(false);
const editing = ref<SecretVault | null>(null);
const testingId = ref<string | null>(null);
const removeTarget = ref<SecretVault | null>(null);
const example = 'vault-prod · secret/billing/db#password';

onMounted(() => {
  load().catch((error) => toast.error(String(error?.message ?? error)));
});

function openAdd() {
  editing.value = null;
  dialogOpen.value = true;
}

function openEdit(vault: SecretVault) {
  editing.value = vault;
  dialogOpen.value = true;
}

function where(vault: SecretVault): string {
  return vault.kind === 'aws' ? (vault.endpoint ? `${vault.region} · ${vault.endpoint}` : vault.region ?? '') : vault.address ?? '';
}

function signIn(vault: SecretVault): string {
  const key = `settings.secretVaults.method${vault.auth.method[0].toUpperCase()}${vault.auth.method.slice(1)}`;
  if (vault.kind === 'aws' && vault.auth.method === 'default' && vault.auth.profile) {
    return t('settings.secretVaults.methodDefaultProfile', { profile: vault.auth.profile });
  }
  return t(key);
}

async function runTest(vault: SecretVault) {
  testingId.value = vault.id;
  try {
    const result = await test({ id: vault.id });
    toast.success(t('settings.secretVaults.connected', { identity: result.identity }), {
      description: result.details.join(' · ') || undefined,
    });
  } catch (error: any) {
    toast.error(t('settings.secretVaults.testFailed'), { description: error?.message ?? String(error) });
  } finally {
    testingId.value = null;
  }
}

async function confirmRemove() {
  const target = removeTarget.value;
  if (!target) return;
  try {
    await remove(target.id);
    toast.success(t('settings.secretVaults.removed'));
  } catch (error: any) {
    toast.error(t('settings.secretVaults.removeFailed'), { description: error?.message ?? String(error) });
  } finally {
    removeTarget.value = null;
  }
}
</script>

<template>
  <section class="space-y-6">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div class="max-w-2xl space-y-1">
        <div class="text-sm font-medium">{{ t('settings.secretVaults.title') }}</div>
        <p class="text-sm text-muted-foreground">{{ t('settings.secretVaults.description') }}</p>
      </div>
      <Button @click="openAdd">
        <Plus class="size-4" />
        {{ t('settings.secretVaults.add') }}
      </Button>
    </div>

    <div v-if="!loaded" class="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 class="size-4 animate-spin" />
    </div>

    <p v-else-if="!vaults.length" class="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
      {{ t('settings.secretVaults.empty') }}
    </p>

    <div v-else class="divide-y rounded-lg border bg-card">
      <div v-for="vault in vaults" :key="vault.id" class="flex flex-wrap items-center gap-4 p-4">
        <div class="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
          <Cloud v-if="vault.kind === 'aws'" class="size-5" />
          <Vault v-else class="size-5" />
        </div>
        <div class="min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-sm font-medium">{{ vault.name }}</span>
            <Badge variant="outline">
              {{ vault.kind === 'aws' ? t('settings.secretVaults.kindAws') : t('settings.secretVaults.kindHashicorp') }}
            </Badge>
          </div>
          <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span class="font-mono break-all">{{ where(vault) }}</span>
            <span>{{ t('settings.secretVaults.signIn', { method: signIn(vault) }) }}</span>
          </div>
          <p v-if="!vault.hasCredential" class="text-xs text-amber-700 dark:text-amber-400">
            {{ t('settings.secretVaults.noCredential') }}
          </p>
        </div>
        <div class="flex gap-2">
          <Button variant="outline" size="sm" :disabled="testingId === vault.id" @click="runTest(vault)">
            <Loader2 v-if="testingId === vault.id" class="size-4 animate-spin" />
            {{ t('settings.secretVaults.test') }}
          </Button>
          <Button variant="outline" size="sm" @click="openEdit(vault)">{{ t('settings.secretVaults.edit') }}</Button>
          <Button variant="outline" size="sm" class="text-destructive hover:text-destructive" @click="removeTarget = vault">
            {{ t('settings.secretVaults.remove') }}
          </Button>
        </div>
      </div>
    </div>

    <div class="flex items-start gap-3 rounded-md border p-3 text-sm">
      <Lock class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p class="text-muted-foreground">{{ t('settings.secretVaults.referenceHint', { example }) }}</p>
    </div>

    <div class="flex items-start gap-3 rounded-md border p-3 text-sm">
      <KeyRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p class="text-muted-foreground">{{ t('variable.source.alwaysSecret') }}</p>
    </div>

    <SecretVaultDialog v-model:open="dialogOpen" :vault="editing" />

    <AlertDialog :open="!!removeTarget" @update:open="(value: boolean) => { if (!value) removeTarget = null; }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t('settings.secretVaults.removeTitle', { name: removeTarget?.name }) }}</AlertDialogTitle>
          <AlertDialogDescription>
            {{ t('settings.secretVaults.removeDescription', { name: removeTarget?.name }) }}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{{ t('common.cancel') }}</AlertDialogCancel>
          <AlertDialogAction class="bg-destructive text-white hover:bg-destructive/90" @click="confirmRemove">
            {{ t('settings.secretVaults.remove') }}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>
