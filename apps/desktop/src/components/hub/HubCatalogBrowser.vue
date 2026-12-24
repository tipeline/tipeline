<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import PanelCard from '@/components/Card.vue';
import { Card, CardFooter, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
import { AppWindow, Workflow, Boxes, Check, Loader2, Puzzle, Search, ShieldAlert, X } from 'lucide-vue-next';
import { storeToRefs } from 'pinia';
import { useHubStore } from '@/store/hubStore';
import { invokeCore } from '@/utils/invoke';
import { toAssetUrl } from '@/utils/assetUrl';
import { SEND } from '@/ipc-channels';
import { descriptionSummary } from '@tipeline/utils';
import CapabilityList from '@/components/task/CapabilityList.vue';
import HubItemDrawer from '@/components/hub/HubItemDrawer.vue';
import type { CapabilityReport } from '@/utils/capabilities';
import { isFeatured } from '@/utils/hubSuggestions';
import PluginOfferPicker, { type PluginUse } from '@/components/hub/PluginOfferPicker.vue';
import { useHubPluginChoices, type MissingPlugin, type PluginPreview } from '@/composables/useHubPluginChoices';
import PluginUsesList from '@/components/hub/PluginUsesList.vue';
import HubSubworkflowList, { type HubSubworkflow } from '@/components/hub/HubSubworkflowList.vue';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import type { AppInstallPayload, AppPlan } from '@/composables/useAppPluginPlan';
import { toast } from '@/components/ui/sonner';
import { parsePluginPermissions, type PluginPermissions } from '@tipeline/utils';

type HubCatalogItem = {
  /** Plugins: what it declares it needs, as the hub lists it (checked against the package on install). */
  permissions?: unknown;
  type: 'task' | 'app' | 'plugin';
  identifier: string;
  name: string;
  description?: string;
  author?: string;
  version: string;
  updatedAt?: string;
  image?: string;
  featured?: boolean | number;
};

type TaskPreview = PluginPreview & { capabilities: CapabilityReport; subworkflows?: HubSubworkflow[] };

const props = defineProps<{
  itemType: 'task' | 'app' | 'plugin';
  installChannel: string;
  localListChannel: string;
  hubIdentifierField: 'hub_task_identifier' | 'hub_app_identifier' | 'hub_plugin_identifier';
  emptyTextKey: string;
  confirmBeforeInstall?: boolean;
}>();

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const hubStore = useHubStore();

const PLACEHOLDER_ICON = { task: Workflow, app: AppWindow, plugin: Boxes } as const;
const brokenImages = ref<Set<string>>(new Set());

// Shared through the store so the choice stays when switching tabs.
const { selectedHubId } = storeToRefs(hubStore);
const catalogItems = ref<HubCatalogItem[]>([]);
const catalogLoading = ref(false);
// Hub identifier → the identifier of its copy here, which the Open button goes to.
const installedIdentifiers = ref<Map<string, string>>(new Map());
const installingIdentifier = ref<string | null>(null);
const confirmItem = ref<HubCatalogItem | null>(null);
// AlertDialogAction's own click handler closes the dialog (firing our
// @update:open, which clears confirmItem) *before* our @click handler runs —
// both are bound to the same click. Snapshotting into a plain variable here
// means confirmInstall() has its own copy that the dialog's auto-close can't
// race out from under it.
let pendingInstallItem: HubCatalogItem | null = null;

// Workflows: what the workflow can do, asked before installing (same snapshot
// pattern as above). A workflow that only works with data installs right away.
const checkingIdentifier = ref<string | null>(null);
const capabilityItem = ref<HubCatalogItem | null>(null);
const capabilityReport = ref<CapabilityReport | null>(null);
const capabilityError = ref('');
let pendingCapabilityItem: HubCatalogItem | null = null;

// Install failures open a dialog rather than a toast: a failed checksum names
// two full sha256 hashes, which a toast would cut off.
const installError = ref<{ name: string; message: string } | null>(null);

// The card opened in the detail drawer. Its Install button runs the same steps as the card's.
const detailItem = ref<HubCatalogItem | null>(null);
// A link here (Home's Hub suggestions) can name a hub and an item: that item's drawer opens
// once its catalog has loaded.
const queryText = (value: unknown) => (typeof value === 'string' && value ? value : null);
let pendingOpen = queryText(route?.query.item);

// Workflows whose plugins aren't installed or are turned off: listed before
// installing, each with a button that installs and/or turns it on. Once none is
// missing, the install carries on as usual (capabilities first).
const pluginNeeds = ref<{ item: HubCatalogItem; plugins: MissingPlugin[] } | null>(null);
// The picks about its plugins, sent with the install (see useHubPluginChoices).
const choices = useHubPluginChoices(() => t('hub.plugins.addedByHand'));
const { chosenOffer, rowOptions, pluginFix, pluginMessage, pluginLabel, stillMissing, usesWithChoices } = choices;
// The installed plugins the workflow will use, with where each came from; shown before installing.
const pluginUses = ref<PluginUse[]>([]);
// The workflows of the same hub the workflow calls, and the user's choice to install
// separate copies instead of linking identical ones already installed from a file.
const subworkflows = ref<HubSubworkflow[]>([]);
const separateCopies = ref(false);
const pluginBusy = ref<string | null>(null);
const pluginError = ref('');
const selectedHubName = computed(() => hubStore.enabledHubs.find((h) => h.id === selectedHubId.value)?.name ?? '—');
// Why the organization's policy doesn't allow the selected hub: shown instead of its items.
const selectedHubBlocked = computed(() => hubStore.enabledHubs.find((h) => h.id === selectedHubId.value)?.blockedByPolicy ?? '');

onMounted(async () => {
  await hubStore.load();
  // A link's hub first; else keep the hub picked on another tab, unless it was removed or turned off.
  const requested = hubStore.enabledHubs.find((h) => h.id === queryText(route?.query.hub));
  const current = requested ?? hubStore.enabledHubs.find((h) => h.id === selectedHubId.value);
  const next = current?.id ?? hubStore.enabledHubs[0]?.id ?? null;
  if (next === selectedHubId.value) {
    // Same hub as before: the watch won't fire, so load this tab's list here.
    loadCatalog();
    loadInstalled();
  } else {
    selectedHubId.value = next;
  }
});

// Why the selected hub's list couldn't be read, shown instead of its items. Each load
// starts empty and only the latest answer counts, so another hub's items never show up
// under this one (a slow answer from the hub picked before, or a hub that fails).
const catalogError = ref('');
let catalogRequest = 0;

async function loadCatalog() {
  const request = ++catalogRequest;
  catalogItems.value = [];
  catalogError.value = '';
  if (!selectedHubId.value || selectedHubBlocked.value) return;
  catalogLoading.value = true;
  try {
    const all = await invokeCore<HubCatalogItem[]>(SEND.HUB_CATALOG, { hubId: selectedHubId.value });
    if (request !== catalogRequest) return;
    catalogItems.value = all.filter((item) => item.type === props.itemType);
    brokenImages.value = new Set();
    if (pendingOpen) {
      detailItem.value = catalogItems.value.find((item) => item.identifier === pendingOpen) ?? null;
      pendingOpen = null;
    }
  } catch (e: any) {
    if (request === catalogRequest) catalogError.value = e?.message ?? String(e);
  } finally {
    if (request === catalogRequest) catalogLoading.value = false;
  }
}

async function loadInstalled() {
  if (!selectedHubId.value) {
    installedIdentifiers.value = new Map();
    return;
  }
  const all = await invokeCore<any[]>(props.localListChannel);
  const installed = new Map<string, string>();
  for (const row of all) {
    if (row.source_type !== 'hub' || row.hub_id !== selectedHubId.value) continue;
    // Separate copies of the same hub item: the first one listed is the one opened.
    if (!installed.has(row[props.hubIdentifierField])) installed.set(row[props.hubIdentifierField], row.identifier);
  }
  installedIdentifiers.value = installed;
}

const DETAIL_ROUTE = {
  task: (id: string) => ({ name: 'TaskOverview', params: { tid: id } }),
  app: (id: string) => ({ name: 'AppDetail', params: { aid: id } }),
  plugin: (id: string) => ({ name: 'PluginDetail', params: { pid: id } }),
} as const;

/** Goes to the copy of a hub item installed here: its Overview, the app, or the plugin's page. */
function openInstalled(item: HubCatalogItem) {
  const local = installedIdentifiers.value.get(item.identifier);
  if (!local) return;
  router?.push(DETAIL_ROUTE[item.type](local));
}

/** The toast an install ends with, with a button to go to what was installed. */
function openAction(item: HubCatalogItem) {
  return installedIdentifiers.value.has(item.identifier)
    ? { action: { label: t('hub.open'), onClick: () => openInstalled(item) } }
    : {};
}

watch(selectedHubId, () => {
  detailItem.value = null;
  loadCatalog();
  loadInstalled();
});

async function doInstall(item: HubCatalogItem, appOptions?: AppInstallPayload) {
  if (!selectedHubId.value) return;
  installingIdentifier.value = item.identifier;
  try {
    const result = await invokeCore<{ dependencies?: AppDependencies }>(props.installChannel, {
      hubId: selectedHubId.value,
      itemIdentifier: item.identifier,
      ...choices.choicesPayload(),
      ...(separateCopies.value ? { separateCopies: true } : {}),
      ...(appOptions ?? {}),
    });
    await loadInstalled();
    if (result?.dependencies) announceAppInstall(item, result.dependencies);
    else toast.success(t('hub.installDone', { name: item.name }), openAction(item));
  } catch (e: any) {
    installError.value = { name: item.name, message: e?.message ?? String(e) };
  } finally {
    installingIdentifier.value = null;
  }
}

/** What an app install brought along, said once it's done. */
type AppDependencies = {
  installedPlugins: { name: string; key: string }[];
  enabledPlugins: { name: string; key: string }[];
  installedWorkflows: { name: string }[];
};
function announceAppInstall(item: HubCatalogItem, deps: AppDependencies) {
  const off = deps.installedPlugins.filter((p) => !deps.enabledPlugins.some((e) => e.key === p.key));
  const lines = [
    deps.installedWorkflows.length && t('hub.appPlan.done.workflows', { names: deps.installedWorkflows.map((w) => w.name).join(', ') }),
    deps.installedPlugins.length && t('hub.appPlan.done.plugins', { names: deps.installedPlugins.map((p) => p.name).join(', ') }),
    deps.enabledPlugins.length && t('hub.appPlan.done.enabled', { names: deps.enabledPlugins.map((p) => p.name).join(', ') }),
    off.length && t('hub.appPlan.done.off', { names: off.map((p) => p.name).join(', ') }),
  ].filter(Boolean);
  toast.success(t('hub.appPlan.done.title', { name: item.name }), {
    ...(lines.length ? { description: lines.join('\n') } : {}),
    ...openAction(item),
  });
}

/**
 * Apps: Install from the drawer carries the person's plugin choices. From a card, an app
 * that needs plugins (or has a problem) opens its drawer, where they're chosen in one step.
 */
async function requestAppInstall(item: HubCatalogItem, options?: AppInstallPayload) {
  if (options || !selectedHubId.value) return doInstall(item, options);
  checkingIdentifier.value = item.identifier;
  try {
    const detail = await invokeCore<{ plan?: AppPlan }>(SEND.HUB_ITEM_DETAIL, {
      hubId: selectedHubId.value,
      type: 'app',
      itemIdentifier: item.identifier,
    });
    const plan = detail?.plan;
    if (plan && (plan.problems.length || plan.plugins.some((p) => p.state !== 'missing' && p.state !== 'notLoaded'))) {
      detailItem.value = item;
      return;
    }
  } catch {
    // The install says what's wrong.
  } finally {
    checkingIdentifier.value = null;
  }
  await doInstall(item);
}

function requestInstall(item: HubCatalogItem, appOptions?: AppInstallPayload) {
  if (props.itemType === 'app') {
    choices.reset();
    void requestAppInstall(item, appOptions);
    return;
  }
  if (props.confirmBeforeInstall) {
    confirmItem.value = item;
    pendingInstallItem = item;
    return;
  }
  choices.reset();
  if (props.itemType === 'task') {
    checkCapabilities(item);
    return;
  }
  doInstall(item);
}

async function checkCapabilities(item: HubCatalogItem) {
  if (!selectedHubId.value) return;
  checkingIdentifier.value = item.identifier;
  try {
    const preview = await invokeCore<TaskPreview>(SEND.HUB_PREVIEW_TASK, {
      hubId: selectedHubId.value,
      itemIdentifier: item.identifier,
    });
    const missing = stillMissing(preview.missingPlugins);
    if (missing.length) {
      pluginError.value = '';
      pluginNeeds.value = { item, plugins: missing };
      return;
    }
    pluginUses.value = usesWithChoices(preview);
    subworkflows.value = preview.subworkflows ?? [];
    separateCopies.value = false;
    const report = preview.capabilities;
    if (
      report.capabilities.length === 0 &&
      report.unknownWorkflows.length === 0 &&
      !pluginUses.value.length &&
      !subworkflows.value.length
    ) {
      checkingIdentifier.value = null;
      await doInstall(item);
      return;
    }
    capabilityReport.value = report;
    capabilityError.value = '';
  } catch (e: any) {
    capabilityReport.value = null;
    pluginUses.value = [];
    capabilityError.value = e?.message ?? String(e);
  } finally {
    checkingIdentifier.value = null;
  }
  capabilityItem.value = item;
  pendingCapabilityItem = item;
}

async function fixPlugin(plugin: MissingPlugin) {
  const needs = pluginNeeds.value;
  if (!needs || !selectedHubId.value) return;
  pluginBusy.value = plugin.group;
  pluginError.value = '';
  try {
    const fix = pluginFix(plugin);
    const identifier = await choices.applyFix(plugin, async (offer) => {
      const installed = await invokeCore<{ identifier: string }>(SEND.HUB_INSTALL_PLUGIN, {
        hubId: offer.hubId,
        itemIdentifier: offer.identifier,
      });
      return installed?.identifier;
    });
    if (fix !== 'pick') {
      if (!identifier) throw new Error(t('hub.plugins.failed'));
      // The click is the consent to run the plugin's code: plugins otherwise start off.
      await invokeCore(SEND.PLUGIN_SET_ENABLED, { identifier, enabled: true });
    }

    const preview = await invokeCore<TaskPreview>(SEND.HUB_PREVIEW_TASK, {
      hubId: selectedHubId.value,
      itemIdentifier: needs.item.identifier,
    });
    const missing = stillMissing(preview.missingPlugins);
    if (missing.length) {
      pluginNeeds.value = { item: needs.item, plugins: missing };
      return;
    }
    pluginNeeds.value = null;
    await checkCapabilities(needs.item);
  } catch (e: any) {
    pluginError.value = e?.message ?? String(e);
  } finally {
    pluginBusy.value = null;
  }
}

async function confirmCapabilityInstall() {
  const item = pendingCapabilityItem;
  pendingCapabilityItem = null;
  capabilityItem.value = null;
  if (item) await doInstall(item);
}

async function confirmInstall() {
  const item = pendingInstallItem;
  pendingInstallItem = null;
  confirmItem.value = null;
  if (!item) return;
  await doInstall(item);
}

/** What a plugin declares, as its hub lists it: undefined when the hub doesn't list it. */
function listedPermissions(item: HubCatalogItem): PluginPermissions | null | undefined {
  if (item.permissions === undefined) return undefined;
  if (item.permissions === null) return null;
  try {
    return parsePluginPermissions(item.permissions);
  } catch {
    return undefined;
  }
}

function imageSrc(item: HubCatalogItem): string | null {
  if (brokenImages.value.has(item.identifier)) return null;
  return toAssetUrl(item.image);
}

const placeholderIcon = computed(() => PLACEHOLDER_ICON[props.itemType]);

// Search: every typed word must appear in the name, description, author or identifier.
// Case and accents don't matter ("camara" finds "Cámara").
const search = ref('');
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const searchIndex = computed(
  () =>
    new Map(
      catalogItems.value.map((item) => [
        item.identifier,
        fold([item.name, item.description, item.author, item.identifier].filter(Boolean).join(' ')),
      ])
    )
);
const visibleItems = computed(() => {
  const words = fold(search.value).split(/\s+/).filter(Boolean);
  if (words.length === 0) return catalogItems.value;
  return catalogItems.value.filter((item) => {
    const text = searchIndex.value.get(item.identifier) ?? '';
    return words.every((word) => text.includes(word));
  });
});
</script>

<template>
  <PanelCard classContent="p-0 flex flex-col min-h-0" class="h-full">
    <template #content>
      <div v-if="hubStore.enabledHubs.length === 0" class="flex flex-col items-center justify-center gap-2 py-20 text-muted-foreground">
        <p class="text-sm">{{ t('hub.noHubs') }}</p>
        <p class="text-xs">{{ t('hub.noHubsHint') }}</p>
      </div>
      <template v-else>
        <div class="p-4 border-b flex flex-wrap items-center gap-2">
          <Select v-model="selectedHubId">
            <SelectTrigger class="w-64">
              <SelectValue :placeholder="t('hub.selectHub')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem v-for="hub in hubStore.enabledHubs" :key="hub.id" :value="hub.id">
                {{ hub.name }}
                <span v-if="hub.blockedByPolicy" class="text-xs text-destructive">· {{ t('hub.policy.notAllowed') }}</span>
              </SelectItem>
            </SelectContent>
          </Select>
          <div v-if="catalogItems.length > 0" class="relative w-64">
            <Search class="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
            <Input
              v-model="search"
              class="pl-8 pr-8"
              :placeholder="t(`hub.search.${itemType}`)"
              :aria-label="t(`hub.search.${itemType}`)"
              data-testid="hub-search"
              @keydown.esc="search = ''"
            />
            <button
              v-if="search"
              type="button"
              class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              :aria-label="t('hub.search.clear')"
              @click="search = ''"
            >
              <X class="size-4" />
            </button>
          </div>
        </div>

        <div
          v-if="selectedHubBlocked"
          class="mx-auto max-w-xl my-16 rounded-lg border border-destructive/50 bg-destructive/5 px-4 py-3 text-sm text-destructive flex items-start gap-2 select-text"
          data-testid="hub-blocked-by-policy"
        >
          <ShieldAlert class="size-4 mt-0.5 shrink-0" />
          <div class="min-w-0 wrap-anywhere">
            <div class="font-medium">{{ t('hub.policy.blockedTitle', { hub: selectedHubName }) }}</div>
            <div class="mt-1">{{ selectedHubBlocked }}</div>
          </div>
        </div>
        <div v-else-if="catalogLoading" class="flex items-center justify-center py-20 text-muted-foreground text-sm">
          {{ t('common.loading') }}
        </div>
        <div
          v-else-if="catalogError"
          class="mx-auto max-w-xl py-16 text-center text-sm text-destructive whitespace-pre-wrap wrap-anywhere select-text"
          data-testid="hub-catalog-error"
        >
          {{ t('hub.catalogFailed', { hub: selectedHubName, error: catalogError }) }}
        </div>
        <div v-else-if="catalogItems.length === 0" class="flex items-center justify-center py-20 text-muted-foreground text-sm">
          {{ t(emptyTextKey) }}
        </div>
        <div
          v-else-if="visibleItems.length === 0"
          class="flex flex-col items-center justify-center gap-2 py-20 text-muted-foreground text-sm"
          data-testid="hub-search-empty"
        >
          <p>{{ t('hub.search.noMatches', { query: search.trim() }) }}</p>
          <Button variant="outline" size="sm" @click="search = ''">{{ t('hub.search.clear') }}</Button>
        </div>
        <div v-else class="flex-1 min-h-0 overflow-y-auto scroll-fade">
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-4">
            <!-- The card itself isn't clickable: Details and Install / Open are its two buttons. -->
            <Card
              v-for="item in visibleItems"
              :key="item.identifier"
              class="flex flex-col overflow-hidden"
              data-testid="hub-card"
            >
              <!-- Featured sits on the image so every card's title starts on the same line. -->
              <div class="relative aspect-video w-full bg-muted flex items-center justify-center overflow-hidden">
                <span
                  v-if="isFeatured(item)"
                  class="absolute top-2 left-2 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-background/90 text-blue-700 dark:text-blue-300 shadow-sm"
                >
                  {{ t('dashboard.hub.featured') }}
                </span>
                <img
                  v-if="imageSrc(item)"
                  :src="imageSrc(item)!"
                  :alt="item.name"
                  class="w-full h-full object-contain p-4"
                  @error="brokenImages.add(item.identifier)"
                />
                <component :is="placeholderIcon" v-else class="size-10 text-muted-foreground/40" />
              </div>
              <CardHeader class="w-full flex-1 content-start">
                <CardTitle class="text-base leading-tight">{{ item.name }}</CardTitle>
                <CardDescription class="line-clamp-2">{{ descriptionSummary(item.description) || '—' }}</CardDescription>
                <div class="flex items-center gap-2 min-w-0 pt-1 text-xs text-muted-foreground">
                  <span class="truncate">{{ item.author ?? '—' }}</span>
                  <span aria-hidden="true">·</span>
                  <span class="font-mono shrink-0">{{ item.version }}</span>
                </div>
              </CardHeader>
              <CardFooter class="flex items-center justify-between gap-2 pt-0">
                <Button
                  size="sm"
                  variant="ghost"
                  class="-ml-2"
                  :aria-label="t('hub.detail.open', { name: item.name })"
                  data-testid="hub-card-details"
                  @click="detailItem = item"
                >
                  {{ t('hub.details') }}
                </Button>
                <div class="h-8 shrink-0 flex items-center" data-testid="hub-card-action">
                  <!-- Installed: the check says so, the click goes to it. -->
                  <Button
                    v-if="installedIdentifiers.has(item.identifier)"
                    size="sm"
                    variant="outline"
                    :aria-label="t('hub.openInstalled', { name: item.name })"
                    data-testid="hub-card-open-installed"
                    @click="openInstalled(item)"
                  >
                    <Check class="size-3.5" />
                    {{ t('hub.open') }}
                  </Button>
                  <Button
                    v-else
                    size="sm"
                    :disabled="installingIdentifier === item.identifier || checkingIdentifier === item.identifier"
                    @click="requestInstall(item)"
                  >
                    {{ installingIdentifier === item.identifier ? t('hub.installing') : t('hub.install') }}
                  </Button>
                </div>
              </CardFooter>
            </Card>
          </div>
        </div>
      </template>
    </template>
  </PanelCard>

  <HubItemDrawer
    :item="detailItem"
    :hub-id="selectedHubId"
    :hub-name="selectedHubName"
    :installed="!!detailItem && installedIdentifiers.has(detailItem.identifier)"
    :busy="!!detailItem && (installingIdentifier === detailItem.identifier || checkingIdentifier === detailItem.identifier)"
    @close="detailItem = null"
    @install="requestInstall"
    @open="openInstalled"
  />

  <AlertDialog :open="!!confirmItem" @update:open="(v: boolean) => !v && (confirmItem = null)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('hub.pluginInstallConfirm.title') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ t('hub.pluginInstallConfirm.description', { name: confirmItem?.name }) }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <PluginPermissionsList
        v-if="confirmItem && listedPermissions(confirmItem) !== undefined"
        :permissions="listedPermissions(confirmItem)"
        :title="t('plugins.permissions.title')"
      />
      <p v-else class="text-xs text-muted-foreground">{{ t('plugins.permissions.notListed') }}</p>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('common.cancel') }}</AlertDialogCancel>
        <AlertDialogAction @click="confirmInstall">
          {{ t('hub.pluginInstallConfirm.confirm') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <AlertDialog :open="!!capabilityItem" @update:open="(v: boolean) => !v && (capabilityItem = null)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('capabilities.installTitle', { name: capabilityItem?.name }) }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{
            t('capabilities.installFrom', {
              hub: selectedHubName,
              author: capabilityItem?.author ?? '—',
              version: capabilityItem?.version,
            })
          }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <PluginUsesList :uses="pluginUses" />
      <HubSubworkflowList v-model:separate-copies="separateCopies" :items="subworkflows" :hub-name="selectedHubName" />
      <CapabilityList
        v-if="capabilityReport && (capabilityReport.capabilities.length || capabilityReport.unknownWorkflows.length)"
        :report="capabilityReport"
      />
      <!-- Checksum errors carry two 64-character hashes: let them wrap anywhere. -->
      <p v-else class="text-sm text-red-600 dark:text-red-400 whitespace-pre-wrap wrap-anywhere select-text min-w-0">
        {{ t('capabilities.previewFailed', { error: capabilityError }) }}
      </p>
      <p class="text-xs text-muted-foreground">{{ t('capabilities.installNote') }}</p>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ t('common.cancel') }}</AlertDialogCancel>
        <AlertDialogAction v-if="capabilityReport" @click="confirmCapabilityInstall">
          {{ t('capabilities.install') }}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <AlertDialog :open="!!pluginNeeds" @update:open="(v: boolean) => !v && !pluginBusy && (pluginNeeds = null)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('hub.plugins.title', { name: pluginNeeds?.item.name }) }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t('hub.plugins.intro') }}</AlertDialogDescription>
      </AlertDialogHeader>
      <div class="space-y-2">
        <div
          v-for="plugin in pluginNeeds?.plugins ?? []"
          :key="plugin.group"
          data-testid="needed-plugin"
          class="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm"
        >
          <Puzzle class="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div class="min-w-0 flex-1 space-y-1.5">
            <p>{{ t(`agent.hub.plugin.${pluginMessage(plugin)}`, { name: pluginLabel(plugin), group: plugin.group }) }}</p>
            <PluginOfferPicker
              v-if="rowOptions(plugin).length"
              :offers="rowOptions(plugin)"
              :group="plugin.group"
              :disabled="pluginBusy !== null"
              :model-value="chosenOffer(plugin)?.key ?? ''"
              @update:model-value="(key: string) => choices.choose(plugin, key)"
            />
            <Button
              v-if="pluginFix(plugin)"
              size="sm"
              variant="outline"
              class="h-7 text-xs"
              :disabled="pluginBusy !== null"
              @click="fixPlugin(plugin)"
            >
              <Loader2 v-if="pluginBusy === plugin.group" class="w-3 h-3 mr-1 animate-spin" />
              {{
                pluginFix(plugin) === 'install'
                  ? t('hub.plugins.installAndTurnOn', { name: pluginLabel(plugin), hub: chosenOffer(plugin)?.hubName })
                  : pluginFix(plugin) === 'pick'
                    ? t('hub.plugins.useThis', { name: chosenOffer(plugin)?.name, source: chosenOffer(plugin)?.hubName })
                    : t('hub.plugins.turnOn', { name: pluginLabel(plugin) })
              }}
            </Button>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">{{ t('hub.plugins.runsCode') }}</p>
        <p v-if="pluginError" class="text-xs text-destructive whitespace-pre-wrap wrap-anywhere select-text">
          {{ pluginError }}
        </p>
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="pluginBusy !== null">{{ t('common.close') }}</AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>

  <AlertDialog :open="!!installError" @update:open="(v: boolean) => !v && (installError = null)">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('hub.installFailedTitle', { name: installError?.name }) }}</AlertDialogTitle>
        <AlertDialogDescription class="whitespace-pre-wrap wrap-anywhere select-text text-destructive">
          {{ installError?.message }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogAction>{{ t('common.close') }}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
