<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { CheckCircle2, ChevronLeft, FileKey2, Folder, FolderSearch, Loader2, Lock, XCircle } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useSecretVaults, type SecretReadSummary } from '@/composables/useSecretVaults';
import type { VariableSource } from '@/utils/variableSource';

const source = defineModel<VariableSource>({ required: true });

const { t } = useI18n();
const { vaults, loaded, load, testRead, browse } = useSecretVaults();

onMounted(() => {
  if (!loaded.value) load().catch(() => {});
});

const kind = computed({
  get: () => source.value.kind,
  set: (next: VariableSource['kind']) => {
    if (next === source.value.kind) return;
    if (next === 'value') source.value = { kind: 'value' };
    else if (next === 'vault') source.value = { kind: 'vault', vault: vaults.value[0]?.name ?? '', path: '', key: '' };
    else source.value = { kind: next, name: '' };
  },
});

const vaultSource = computed(() => (source.value.kind === 'vault' ? source.value : null));
const chosenVault = computed(() => vaults.value.find((v) => v.name === vaultSource.value?.vault) ?? null);
const vaultMissing = computed(() => !!vaultSource.value?.vault && loaded.value && !chosenVault.value);

function setVaultField(field: 'vault' | 'path' | 'key', value: string) {
  if (source.value.kind !== 'vault') return;
  source.value = { ...source.value, [field]: value };
}

function setName(value: string) {
  if (source.value.kind === 'env' || source.value.kind === 'global') source.value = { ...source.value, name: value };
}

// Test read: what the secret is like, never its value.
const reading = ref(false);
const read = ref<SecretReadSummary | null>(null);
const readError = ref('');
watch(
  () => (source.value.kind === 'vault' ? `${source.value.vault}|${source.value.path}|${source.value.key}` : ''),
  () => {
    read.value = null;
    readError.value = '';
  }
);

async function runTestRead() {
  const ref = vaultSource.value;
  if (!ref?.vault || !ref.path) return;
  reading.value = true;
  read.value = null;
  readError.value = '';
  try {
    read.value = await testRead({ vault: ref.vault, path: ref.path.trim(), key: ref.key.trim() || undefined });
  } catch (error: any) {
    readError.value = error?.message ?? String(error);
  } finally {
    reading.value = false;
  }
}

const readLine = computed(() => {
  const summary = read.value;
  if (!summary) return '';
  let line: string;
  if (summary.kind === 'text') line = t('variable.source.readText', { length: summary.length ?? 0 });
  else if (summary.kind === 'object') line = t('variable.source.readObject', { keys: (summary.keys ?? []).join(', ') });
  else if (summary.kind === 'empty') line = t('variable.source.readEmpty');
  else line = t('variable.source.readOther', { kind: summary.kind });
  if (summary.version) line += ` · ${t('variable.source.readVersion', { version: summary.version })}`;
  return line;
});

// Key suggestions come from the last Test read (key names only).
const keyOptions = computed(() => read.value?.secretKeys ?? []);

// Browse: Vault lists the folder of the typed path (entries relative to it, folders end in /);
// AWS lists the secret names that start with what's typed.
const browseOpen = ref(false);
const browsing = ref(false);
const browseFolder = ref('');
const browseEntries = ref<string[]>([]);
const browseError = ref('');

async function browseAt(folder: string) {
  const ref = vaultSource.value;
  if (!ref?.vault) return;
  browsing.value = true;
  browseError.value = '';
  browseFolder.value = folder;
  try {
    browseEntries.value = await browse(ref.vault, folder);
  } catch (error: any) {
    browseEntries.value = [];
    browseError.value = error?.message ?? String(error);
  } finally {
    browsing.value = false;
  }
}

watch(browseOpen, (isOpen) => {
  if (!isOpen) return;
  const path = vaultSource.value?.path.trim() ?? '';
  if (chosenVault.value?.kind === 'aws') void browseAt(path);
  else void browseAt(path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '');
});

function pick(entry: string) {
  if (chosenVault.value?.kind === 'aws') {
    setVaultField('path', entry);
    browseOpen.value = false;
    return;
  }
  const full = `${browseFolder.value}${entry}`;
  if (entry.endsWith('/')) {
    void browseAt(full);
  } else {
    setVaultField('path', full);
    browseOpen.value = false;
  }
}

function browseUp() {
  const trimmed = browseFolder.value.replace(/\/$/, '');
  void browseAt(trimmed.includes('/') ? trimmed.slice(0, trimmed.lastIndexOf('/') + 1) : '');
}

const pathPlaceholder = computed(() => (chosenVault.value?.kind === 'aws' ? 'prod/billing/db' : 'secret/billing/db'));
</script>

<template>
  <div class="space-y-3">
    <div class="space-y-1.5">
      <Label>{{ t('variable.source.label') }}</Label>
      <Tabs v-model="kind">
        <TabsList class="grid w-full grid-cols-4">
          <TabsTrigger value="value">{{ t('variable.source.value') }}</TabsTrigger>
          <TabsTrigger value="env">{{ t('variable.source.env') }}</TabsTrigger>
          <TabsTrigger value="global">{{ t('variable.source.global') }}</TabsTrigger>
          <TabsTrigger value="vault">{{ t('variable.source.vault') }}</TabsTrigger>
        </TabsList>
      </Tabs>
    </div>

    <div v-if="source.kind === 'env' || source.kind === 'global'" class="space-y-1.5" data-source-focus>
      <Label class="flex items-center gap-1.5">
        <Lock class="size-3 text-muted-foreground" />
        {{ source.kind === 'env' ? t('variable.source.envName') : t('variable.source.globalName') }}
      </Label>
      <Input
        :model-value="source.name"
        class="font-mono"
        :placeholder="source.kind === 'env' ? 'API_URL' : 'apiUrl'"
        autocomplete="off"
        required
        @update:model-value="(v) => setName(String(v))"
      />
    </div>

    <div v-else-if="vaultSource" class="space-y-3 rounded-lg border p-3" data-source-focus>
      <p v-if="loaded && !vaults.length" class="text-sm text-muted-foreground">
        {{ t('variable.source.noVaults') }}
        <RouterLink :to="{ name: 'SettingsSecretVaults' }" class="text-foreground underline underline-offset-2">
          {{ t('variable.source.addVault') }}
        </RouterLink>
      </p>

      <div class="space-y-1.5">
        <Label>{{ t('variable.source.vault') }}</Label>
        <Select :model-value="vaultSource.vault" @update:model-value="(v) => setVaultField('vault', String(v ?? ''))">
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="v in vaults" :key="v.id" :value="v.name">
              <span class="font-mono">{{ v.name }}</span>
              <!-- The trigger copies this text without the item's spacing: the dot keeps it readable there. -->
              <span class="text-xs text-muted-foreground">{{
                ' · ' + (v.kind === 'aws' ? t('settings.secretVaults.kindAws') : t('settings.secretVaults.kindHashicorp'))
              }}</span>
            </SelectItem>
            <SelectItem v-if="vaultMissing" :value="vaultSource.vault">
              <span class="font-mono">{{ vaultSource.vault }}</span>
            </SelectItem>
          </SelectContent>
        </Select>
        <p v-if="vaultMissing" class="text-xs text-amber-700 dark:text-amber-400">
          {{ t('variable.source.vaultMissing', { name: vaultSource.vault }) }}
        </p>
      </div>

      <div class="space-y-1.5">
        <Label for="variable-vault-path">{{ t('variable.source.path') }}</Label>
        <div class="flex gap-2">
          <Input
            id="variable-vault-path"
            :model-value="vaultSource.path"
            class="min-w-0 flex-1 font-mono"
            :placeholder="pathPlaceholder"
            autocomplete="off"
            required
            @update:model-value="(v) => setVaultField('path', String(v))"
          />
          <Popover v-model:open="browseOpen">
            <PopoverTrigger as-child>
              <Button type="button" variant="outline" :disabled="!chosenVault">
                <FolderSearch class="size-4" />
                {{ t('variable.source.browse') }}
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" class="w-72 p-1">
              <div class="flex items-center gap-1 px-2 py-1.5 text-xs text-muted-foreground">
                <Button
                  v-if="chosenVault?.kind !== 'aws' && browseFolder"
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="size-6"
                  :aria-label="t('variable.source.browseUp')"
                  @click="browseUp"
                >
                  <ChevronLeft class="size-4" />
                </Button>
                <span class="truncate font-mono">{{ browseFolder || '/' }}</span>
              </div>
              <div v-if="browsing" class="flex justify-center p-3"><Loader2 class="size-4 animate-spin" /></div>
              <p v-else-if="browseError" class="p-2 text-xs text-destructive">{{ browseError }}</p>
              <p v-else-if="!browseEntries.length" class="p-2 text-xs text-muted-foreground">{{ t('variable.source.browseEmpty') }}</p>
              <div v-else class="max-h-64 overflow-y-auto">
                <button
                  v-for="entry in browseEntries"
                  :key="entry"
                  type="button"
                  class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left font-mono text-sm hover:bg-accent"
                  @click="pick(entry)"
                >
                  <Folder v-if="entry.endsWith('/')" class="size-4 shrink-0 text-muted-foreground" />
                  <FileKey2 v-else class="size-4 shrink-0 text-muted-foreground" />
                  <span class="truncate">{{ entry }}</span>
                </button>
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      <div class="space-y-1.5">
        <Label for="variable-vault-key">
          {{ t('variable.source.key') }}
          <span class="text-xs font-normal text-muted-foreground">{{ t('common.optional') }}</span>
        </Label>
        <Input
          id="variable-vault-key"
          :model-value="vaultSource.key"
          class="font-mono"
          placeholder="password"
          list="variable-vault-keys"
          autocomplete="off"
          @update:model-value="(v) => setVaultField('key', String(v))"
        />
        <datalist id="variable-vault-keys">
          <option v-for="key in keyOptions" :key="key" :value="key" />
        </datalist>
        <div v-if="keyOptions.length" class="flex flex-wrap gap-1.5">
          <button
            v-for="key in keyOptions"
            :key="key"
            type="button"
            class="rounded-full border px-2.5 py-0.5 font-mono text-xs"
            :class="key === vaultSource.key ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent'"
            @click="setVaultField('key', key)"
          >
            {{ key }}
          </button>
        </div>
        <p class="text-xs text-muted-foreground">{{ t('variable.source.keyHint') }}</p>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          :disabled="reading || !vaultSource.vault || !vaultSource.path.trim()"
          @click="runTestRead"
        >
          <Loader2 v-if="reading" class="size-4 animate-spin" />
          {{ t('variable.source.testRead') }}
        </Button>
        <span v-if="read" class="flex items-center gap-1.5 text-xs text-green-700 dark:text-green-400">
          <CheckCircle2 class="size-4 shrink-0" />
          {{ readLine }}
        </span>
      </div>
      <div v-if="readError" class="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs">
        <XCircle class="mt-0.5 size-4 shrink-0 text-destructive" />
        <span class="break-words">{{ t('variable.source.readFailed') }}: {{ readError }}</span>
      </div>

      <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock class="size-3 shrink-0" />
        {{ t('variable.source.alwaysSecret') }}
      </p>
    </div>
  </div>
</template>
