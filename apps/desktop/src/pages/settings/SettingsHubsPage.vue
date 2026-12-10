<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { Plus, Globe, FolderOpen, Trash2, RefreshCw, Pencil, KeyRound, ShieldCheck, PauseCircle } from 'lucide-vue-next';
import type { z } from 'zod';
import { coreValidations } from '@tipeline/schemas';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import AutoForm from '@/components/ui/auto-form/AutoForm.vue';
import { DependencyType, type Dependency } from '@/components/ui/auto-form/interface';
import { toast } from '@/components/ui/sonner';
import { useErrorT } from '@/composables/useErrorT';
import { useHubStore, type Hub } from '@/store/hubStore';
import { useAutoSave } from '@/composables/useAutoSave';
import SaveStatus from '@/components/SaveStatus.vue';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useSettingsStore } from '@/store/settingsStore';

const { t } = useI18n();
const { translateError } = useErrorT();
const store = useHubStore();
const autoSave = useAutoSave();

const schema = coreValidations.hubObject.hubSchema;
const fieldConfig = {
  type: {
    optionLabels: {
      remote: t('hub.manage.typeRemote'),
      local_folder: t('hub.manage.typeLocalFolder'),
    },
  },
  target: {
    description: `${t('hub.manage.targetPlaceholderRemote')} or ${t('hub.manage.targetPlaceholderLocalFolder')}`,
  },
  token: {
    label: t('hub.manage.tokenLabel'),
    description: t('hub.manage.tokenDescription'),
    inputProps: { type: 'password', autocomplete: 'off' },
  },
  signingKeys: {
    label: t('hub.manage.signingKeysLabel'),
    description: t('hub.manage.signingKeysDescription'),
    component: 'textarea' as const,
  },
  autoUpdate: {
    label: t('hub.manage.autoUpdateLabel'),
    description: t('hub.manage.autoUpdateDescription'),
    component: 'switch' as const,
  },
  namespace: {
    label: t('hub.manage.namespaceLabel'),
    description: t('hub.manage.namespaceDescription'),
  },
};
// A token only means something for a remote hub.
const dependencies: Dependency<z.infer<typeof schema>>[] = [
  { sourceField: 'type', targetField: 'token', type: DependencyType.HIDES, when: (type) => type !== 'remote' },
];

const showAddDialog = ref(false);
const isSubmitting = ref(false);
const checkingId = ref<string | null>(null);
const removeTarget = ref<Hub | null>(null);
const removing = ref(false);

// Mirrors HUB_CHECK_INTERVAL_SETTING / HUB_CHECK_INTERVALS in core's HubPoller.
const INTERVAL_SETTING = 'hubs.checkInterval';
const INTERVALS = ['15m', '1h', '6h', '24h', 'manual'] as const;
const DEFAULT_INTERVAL = '1h';

const settingsStore = useSettingsStore();
const interval = ref<string>(DEFAULT_INTERVAL);

function chooseInterval(value: string) {
  interval.value = value;
  void autoSave.save('interval', () => settingsStore.set(INTERVAL_SETTING, value));
}

onMounted(async () => {
  void store.load();
  await settingsStore.load();
  const saved = settingsStore.get(INTERVAL_SETTING, DEFAULT_INTERVAL);
  interval.value = (INTERVALS as readonly string[]).includes(saved) ? saved : DEFAULT_INTERVAL;
});

async function submitAdd(data: any) {
  isSubmitting.value = true;
  try {
    await store.add({
      ...data,
      token: data.type === 'remote' ? data.token : undefined,
      namespace: data.namespace?.trim() || undefined,
    });
    showAddDialog.value = false;
  } catch (e: any) {
    toast.error(t('hub.manage.addFailed'), { description: translateError(e?.message ?? String(e)) });
  } finally {
    isSubmitting.value = false;
  }
}

const editTarget = ref<Hub | null>(null);
const editName = ref('');
const editAddress = ref('');
// Empty keeps the saved token; typing replaces it.
const editToken = ref('');
const editRemoveToken = ref(false);
// One public key per line; emptying it means the hub no longer signs.
const editSigningKeys = ref('');
const editAutoUpdate = ref(true);
// Can change only until a plugin is installed from the hub (Core says so if not).
const editNamespace = ref('');
const editSaving = ref(false);

function openEdit(hub: Hub) {
  editTarget.value = hub;
  editName.value = hub.name;
  editAddress.value = hub.target;
  editToken.value = '';
  editRemoveToken.value = false;
  editSigningKeys.value = hub.signingKeys.map((key) => key.publicKey).join('\n');
  editAutoUpdate.value = hub.auto_update !== false;
  editNamespace.value = hub.namespace ?? '';
}

async function saveEdit() {
  const hub = editTarget.value;
  if (!hub || !editName.value.trim() || !editAddress.value.trim()) return;
  editSaving.value = true;
  try {
    // Tipeline Hub's address and keys ship with Tipeline: only its update switch changes.
    if (!hub.builtIn) {
      const data: Partial<{ name: string; target: string; token: string | null; signingKeys: string[] | null; namespace: string }> = {
        name: editName.value.trim(),
        target: editAddress.value.trim(),
      };
      if (editRemoveToken.value) data.token = null;
      else if (editToken.value.trim()) data.token = editToken.value.trim();
      const keys = editSigningKeys.value.split(/\s+/).filter(Boolean);
      const savedKeys = hub.signingKeys.map((key) => key.publicKey);
      if (keys.join('\n') !== savedKeys.join('\n')) data.signingKeys = keys.length ? keys : null;
      const namespace = editNamespace.value.trim().toLowerCase();
      if (namespace && namespace !== hub.namespace) data.namespace = namespace;
      await store.update(hub.id, data);
    }
    if (editAutoUpdate.value !== (hub.auto_update !== false)) {
      await store.setAutoUpdate(hub.id, editAutoUpdate.value);
    }
    editTarget.value = null;
  } catch (e: any) {
    toast.error(t('hub.manage.saveFailed'), { description: translateError(e?.message ?? String(e)) });
  } finally {
    editSaving.value = false;
  }
}

function toggleEnabled(hub: Hub, enabled: boolean) {
  void autoSave.save(`enabled:${hub.id}`, () => store.setEnabled(hub.id, enabled));
}

async function checkNow(hub: Hub) {
  checkingId.value = hub.id;
  try {
    await store.checkOne(hub.id);
  } finally {
    checkingId.value = null;
  }
}

// The dialog's action button closes it (clearing `removeTarget`) before our click handler
// runs, so the handler works from this copy taken when the dialog opened.
let pendingRemove: Hub | null = null;
function askRemove(hub: Hub) {
  pendingRemove = hub;
  removeTarget.value = hub;
}

async function confirmRemove() {
  const hub = pendingRemove;
  pendingRemove = null;
  if (!hub) return;
  removing.value = true;
  try {
    await store.remove(hub.id);
    removeTarget.value = null;
  } catch (e: any) {
    toast.error(t('hub.manage.deleteFailed'), { description: translateError(e?.message ?? String(e)) });
  } finally {
    removing.value = false;
  }
}
</script>

<template>
  <section class="space-y-6">
    <p class="text-sm text-muted-foreground">{{ t('hub.manage.description') }}</p>

    <div class="flex items-center justify-between gap-4">
      <div>
        <div class="text-sm font-medium">{{ t('hub.manage.intervalLabel') }}</div>
        <div class="text-xs text-muted-foreground mt-0.5">{{ t('hub.manage.intervalHint') }}</div>
      </div>
      <div class="flex items-center gap-3 shrink-0">
        <SaveStatus v-bind="autoSave.status('interval')" />
        <Select :model-value="interval" @update:model-value="chooseInterval($event as string)">
          <SelectTrigger class="w-44 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="option in INTERVALS" :key="option" :value="option">
              {{ t(`hub.manage.interval.${option}`) }}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>

    <div class="space-y-2">
      <div
        v-for="hub in store.hubs"
        :key="hub.id"
        class="w-full flex items-center gap-3 p-3 border rounded-lg"
      >
        <Globe v-if="hub.type === 'remote'" class="h-5 w-5 shrink-0 text-blue-500" />
        <FolderOpen v-else class="h-5 w-5 shrink-0 text-amber-500" />
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-1.5 font-medium text-sm">
            {{ hub.name }}
            <span
              v-if="hub.builtIn"
              class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground"
              :title="t('hub.manage.builtInHint')"
            >
              {{ t('hub.manage.builtIn') }}
            </span>
            <span v-if="hub.hasToken" :title="t('hub.manage.hasToken')">
              <KeyRound class="h-3.5 w-3.5 text-muted-foreground" />
            </span>
            <span
              v-if="hub.namespace"
              class="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-normal text-muted-foreground"
              :title="t('hub.manage.namespaceHint', { namespace: hub.namespace })"
              data-testid="hub-namespace"
            >
              {{ hub.namespace }}/…
            </span>
            <span
              v-if="hub.signed"
              :title="hub.builtIn ? t('hub.manage.signedByTipeline') : t('hub.manage.signedHint', { count: hub.signingKeys.length })"
            >
              <ShieldCheck class="h-3.5 w-3.5 text-emerald-600" />
            </span>
            <span v-if="hub.auto_update === false" :title="t('hub.manage.autoUpdateOffHint')">
              <PauseCircle class="h-3.5 w-3.5 text-muted-foreground" />
            </span>
          </div>
          <div class="text-xs text-muted-foreground truncate">{{ hub.target }}</div>
          <div v-if="hub.blockedByPolicy" class="text-xs text-destructive wrap-anywhere" data-testid="hub-blocked-by-policy">
            {{ hub.blockedByPolicy }}
          </div>
          <div class="text-xs text-muted-foreground">
            {{ t('hub.manage.lastChecked') }}:
            {{ hub.last_checked_at ?? t('hub.manage.never') }}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          :disabled="checkingId === hub.id"
          :title="t('hub.manage.checkNow')"
          @click="checkNow(hub)"
        >
          <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': checkingId === hub.id }" />
        </Button>
        <Button variant="ghost" size="icon" :title="t('hub.manage.edit')" @click="openEdit(hub)">
          <Pencil class="h-4 w-4" />
        </Button>
        <SaveStatus v-bind="autoSave.status(`enabled:${hub.id}`)" />
        <Switch :model-value="!!hub.enabled" @update:model-value="(v: boolean) => toggleEnabled(hub, v)" />
        <Button v-if="!hub.builtIn" variant="ghost" size="icon" @click="askRemove(hub)">
          <Trash2 class="h-4 w-4 text-destructive" />
        </Button>
        <!-- Keeps the switches lined up with the user's own hubs. -->
        <span v-else class="w-9 shrink-0" aria-hidden="true" />
      </div>

      <p v-if="store.hubs.length === 0" class="text-sm text-muted-foreground py-4 text-center">
        {{ t('hub.manage.empty') }}
      </p>
    </div>

    <Button variant="outline" @click="showAddDialog = true">
      <Plus class="h-4 w-4" />
      {{ t('hub.manage.add') }}
    </Button>
  </section>

  <Dialog :open="showAddDialog" @update:open="showAddDialog = $event">
    <DialogContent class="max-w-sm">
      <DialogHeader>
        <DialogTitle>{{ t('hub.manage.add') }}</DialogTitle>
      </DialogHeader>
      <AutoForm
        :schema="schema"
        :field-config="fieldConfig"
        :dependencies="dependencies"
        @submit="submitAdd"
        class="space-y-4"
      >
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="isSubmitting" @click="showAddDialog = false">
            {{ t('common.cancel') }}
          </Button>
          <Button type="submit" :disabled="isSubmitting">
            {{ t('hub.manage.add') }}
          </Button>
        </DialogFooter>
      </AutoForm>
    </DialogContent>
  </Dialog>

  <Dialog :open="!!editTarget" @update:open="(v: boolean) => !v && (editTarget = null)">
    <DialogContent class="max-w-sm">
      <DialogHeader>
        <DialogTitle>{{ t('hub.manage.editTitle') }}</DialogTitle>
        <DialogDescription>{{ t('hub.manage.editDescription') }}</DialogDescription>
      </DialogHeader>
      <form class="space-y-4" @submit.prevent="saveEdit">
        <div class="space-y-2">
          <Label for="hub-edit-name">{{ t('hub.manage.nameLabel') }}</Label>
          <Input id="hub-edit-name" v-model="editName" :disabled="editTarget?.builtIn" />
        </div>
        <div class="space-y-2">
          <Label for="hub-edit-target">{{ t('hub.manage.targetLabel') }}</Label>
          <Input id="hub-edit-target" v-model="editAddress" :disabled="editTarget?.builtIn" />
        </div>
        <div v-if="editTarget?.type === 'remote' && !editTarget?.builtIn" class="space-y-2">
          <Label for="hub-edit-token">{{ t('hub.manage.tokenLabel') }}</Label>
          <Input
            id="hub-edit-token"
            v-model="editToken"
            type="password"
            autocomplete="off"
            :disabled="editRemoveToken"
            :placeholder="editTarget?.hasToken ? t('hub.manage.tokenSavedPlaceholder') : ''"
          />
          <p class="text-xs text-muted-foreground">{{ t('hub.manage.tokenDescription') }}</p>
          <div v-if="editTarget?.hasToken" class="flex items-center gap-2">
            <Checkbox id="hub-edit-remove-token" v-model="editRemoveToken" />
            <Label for="hub-edit-remove-token" class="font-normal">{{ t('hub.manage.removeToken') }}</Label>
          </div>
        </div>
        <div v-if="editTarget?.builtIn" class="flex items-start gap-2 text-xs text-muted-foreground">
          <ShieldCheck class="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{{ t('hub.manage.signedByTipeline') }}</span>
        </div>
        <div v-if="!editTarget?.builtIn" class="space-y-2">
          <Label for="hub-edit-namespace">{{ t('hub.manage.namespaceLabel') }}</Label>
          <Input id="hub-edit-namespace" v-model="editNamespace" class="font-mono text-xs" autocomplete="off" />
          <p class="text-xs text-muted-foreground">{{ t('hub.manage.namespaceDescription') }}</p>
        </div>
        <div v-if="!editTarget?.builtIn" class="space-y-2">
          <Label for="hub-edit-keys">{{ t('hub.manage.signingKeysLabel') }}</Label>
          <Textarea id="hub-edit-keys" v-model="editSigningKeys" rows="2" class="font-mono text-xs" />
          <p class="text-xs text-muted-foreground">{{ t('hub.manage.signingKeysDescription') }}</p>
          <p v-for="key in editTarget?.signingKeys ?? []" :key="key.id" class="text-xs text-muted-foreground">
            {{ t('hub.manage.signingKeyId', { id: key.id }) }}
          </p>
        </div>
        <div class="flex items-start justify-between gap-4">
          <div>
            <Label for="hub-edit-auto-update">{{ t('hub.manage.autoUpdateLabel') }}</Label>
            <p class="text-xs text-muted-foreground mt-0.5">{{ t('hub.manage.autoUpdateDescription') }}</p>
          </div>
          <Switch id="hub-edit-auto-update" v-model="editAutoUpdate" />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="editSaving" @click="editTarget = null">
            {{ t('common.cancel') }}
          </Button>
          <Button type="submit" :disabled="editSaving || !editName.trim() || !editAddress.trim()">
            {{ t('common.save') }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <AlertDialog :open="!!removeTarget" @update:open="(v: boolean) => !v && (removeTarget = null)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('hub.manage.removeConfirmTitle') }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t('hub.manage.removeConfirmDescription') }}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="removing">{{ t('common.cancel') }}</AlertDialogCancel>
        <AlertDialogAction :disabled="removing" @click="confirmRemove">
          {{ t('hub.manage.remove') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
