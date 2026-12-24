<script setup lang="ts">
import PluginUsesList from '@/components/hub/PluginUsesList.vue';
import HubSubworkflowList, { type HubSubworkflow } from '@/components/hub/HubSubworkflowList.vue';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import type { PluginPermissions } from '@tipeline/utils';
import PluginOfferPicker from '@/components/hub/PluginOfferPicker.vue';
import HubAppPluginPlan from '@/components/hub/HubAppPluginPlan.vue';
import { useAppPluginPlan, type AppInstallPayload, type AppPlan } from '@/composables/useAppPluginPlan';
import { useHubPluginChoices, type MissingPlugin as HubMissingPlugin } from '@/composables/useHubPluginChoices';
import type { PluginUse } from '@/components/hub/PluginOfferPicker.vue';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AppWindow,
  Boxes,
  Check,
  ExternalLink,
  FileText,
  Puzzle,
  Workflow,
} from 'lucide-vue-next';
import CapabilityList from '@/components/task/CapabilityList.vue';
import { invokeCore } from '@/utils/invoke';
import { renderMarkdown } from '@/utils/appMarkdown';
import { formatBytes } from '@/utils/appFiles';
import { toAssetUrl } from '@/utils/assetUrl';
import { SEND } from '@/ipc-channels';
import type { CapabilityReport } from '@/utils/capabilities';

export type HubDrawerItem = {
  type: 'task' | 'app' | 'plugin';
  identifier: string;
  name: string;
  description?: string;
  author?: string;
  version: string;
  updatedAt?: string;
  image?: string;
};

// What Core's hubItemDetail reads from the item's file (apps/core/src/hub/HubItemDetail.ts).
type Field = {
  name: string;
  type: string;
  label?: string;
  description?: string;
  required?: boolean;
};
type MissingPlugin = HubMissingPlugin;
type WorkflowDetail = {
  type: 'task';
  inputs: Field[];
  outputs?: Field[];
  helper?: true;
  steps: number;
  missingPlugins: MissingPlugin[];
  usesPlugins?: PluginUse[];
  capabilities: CapabilityReport;
  subworkflows?: HubSubworkflow[];
};
type AppDetail = {
  type: 'app';
  pages: { id: string; name: string }[];
  workflows: {
    alias: string;
    name: string;
    hubIdentifier?: string;
    notOnHub?: true;
  }[];
  capabilities: CapabilityReport;
  missingPlugins: MissingPlugin[];
  usesPlugins?: PluginUse[];
  /** Everything installing it needs, sub-workflows included (Core's HubAppPlan). */
  plan?: AppPlan;
};
type PluginDetail = {
  type: 'plugin';
  group?: string;
  license?: string;
  homepage?: string;
  dependencies: { name: string; version: string }[];
  files: { path: string; size: number }[];
  /** From its package.json, none of its code run: null when it declares nothing. */
  permissions?: PluginPermissions | null;
  permissionsError?: string;
};
type Detail = WorkflowDetail | AppDetail | PluginDetail;

const props = defineProps<{
  item: HubDrawerItem | null;
  hubId: string | null;
  hubName: string;
  installed: boolean;
  busy: boolean;
}>();
const emit = defineEmits<{
  close: [];
  install: [item: HubDrawerItem, options?: AppInstallPayload];
  /** Go to the copy installed here. */
  open: [item: HubDrawerItem];
}>();

const { t, locale } = useI18n();
const PLACEHOLDER_ICON = {
  task: Workflow,
  app: AppWindow,
  plugin: Boxes,
} as const;

const detail = ref<Detail | null>(null);
const loading = ref(false);
const error = ref('');
const brokenImage = ref(false);
let requested = '';

watch(
  () =>
    [
      props.item?.type,
      props.item?.identifier,
      props.item?.version,
      props.hubId,
    ] as const,
  async () => {
    const item = props.item;
    detail.value = null;
    error.value = '';
    brokenImage.value = false;
    if (!item || !props.hubId) return;
    const key = `${props.hubId}:${item.type}:${item.identifier}:${item.version}`;
    requested = key;
    loading.value = true;
    try {
      const result = await invokeCore<Detail>(SEND.HUB_ITEM_DETAIL, {
        hubId: props.hubId,
        type: item.type,
        itemIdentifier: item.identifier,
      });
      if (requested === key) detail.value = result;
    } catch (e: any) {
      if (requested === key) error.value = e?.message ?? String(e);
    } finally {
      if (requested === key) loading.value = false;
    }
  },
  { immediate: true }
);

const open = computed({
  get: () => !!props.item,
  set: (value: boolean) => {
    if (!value) emit('close');
  },
});

const descriptionHtml = computed(() =>
  renderMarkdown(props.item?.description ?? '')
);
const imageSrc = computed(() =>
  brokenImage.value ? null : toAssetUrl(props.item?.image)
);
// The day in UTC, labelled so (like the hub site): the same date for everyone.
const updated = computed(() => {
  if (!props.item?.updatedAt) return '';
  const date = new Date(props.item.updatedAt);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString(locale.value, { timeZone: 'UTC' });
});

const workflow = computed(() =>
  detail.value?.type === 'task' ? detail.value : null
);
const app = computed(() =>
  detail.value?.type === 'app' ? detail.value : null
);
const plugin = computed(() =>
  detail.value?.type === 'plugin' ? detail.value : null
);
const report = computed(
  () => workflow.value?.capabilities ?? app.value?.capabilities ?? null
);
const onlyData = computed(
  () =>
    !!report.value &&
    report.value.capabilities.length === 0 &&
    report.value.unknownWorkflows.length === 0
);
// An app lists its plugins with the choices to make (HubAppPluginPlan); a workflow, read-only.
const missingPlugins = computed(() => workflow.value?.missingPlugins ?? (app.value && !app.value.plan ? app.value.missingPlugins : []));
const appPlan = computed<AppPlan | null>(() => app.value?.plan ?? null);
const planner = useAppPluginPlan(appPlan, () => t('hub.plugins.addedByHand'));
// Another app (or a fresh read of this one) starts from the defaults again.
watch(appPlan, () => planner.reset());
// Every workflow the app brings, the ones its workflows call included.
const appWorkflows = computed(() => appPlan.value?.workflows ?? []);
const cantInstall = computed(
  () => !!appPlan.value && (appPlan.value.problems.length > 0 || planner.blocking.value.length > 0)
);
function install() {
  if (!props.item) return;
  if (app.value?.plan) emit('install', props.item, planner.payload());
  else emit('install', props.item);
}
const usesPlugins = computed(() => workflow.value?.usesPlugins ?? app.value?.usesPlugins ?? []);

const fieldLabel = (field: Field) => field.label || field.name;
// Lists each missing plugin's options (hubs that offer it, plugins already installed).
const drawerChoices = useHubPluginChoices(() => t('hub.plugins.addedByHand'));
const pluginLabel = (plugin: MissingPlugin) =>
  plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;

// Not installed and no hub offers it: its own message.
const pluginMessage = (plugin: MissingPlugin) =>
  plugin.state === 'notInstalled' && !plugin.hubPlugin ? 'notOnHub' : plugin.state;
</script>

<template>
  <Sheet v-model:open="open">
    <SheetContent
      side="right"
      class="w-full gap-0 sm:max-w-lg"
      data-testid="hub-item-drawer"
    >
      <template v-if="item">
        <SheetHeader class="shrink-0 border-b pr-12">
          <SheetTitle class="leading-tight">{{ item.name }}</SheetTitle>
          <SheetDescription
            class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
          >
            <span>{{ item.author ?? '—' }}</span>
            <span class="font-mono">v{{ item.version }}</span>
            <span v-if="updated"
              >· {{ t('hub.detail.updated', { date: updated }) }}</span
            >
            <span>· {{ t('hub.detail.from', { hub: hubName }) }}</span>
          </SheetDescription>
        </SheetHeader>

        <div
          class="flex-1 min-h-0 overflow-y-auto scroll-fade p-4 space-y-5 text-sm"
        >
          <div
            class="aspect-video w-full rounded-md bg-muted flex items-center justify-center overflow-hidden"
          >
            <img
              v-if="imageSrc"
              :src="imageSrc"
              :alt="item.name"
              class="w-full h-full object-contain p-6"
              @error="brokenImage = true"
            />
            <component
              :is="PLACEHOLDER_ICON[item.type]"
              v-else
              class="size-12 text-muted-foreground/40"
            />
          </div>

          <!-- eslint-disable-next-line vue/no-v-html -- sanitized in renderMarkdown -->
          <div
            v-if="item.description?.trim()"
            class="app-markdown"
            v-html="descriptionHtml"
          />
          <p v-else class="text-muted-foreground">
            {{ t('hub.detail.noDescription') }}
          </p>

          <div
            v-if="loading"
            class="space-y-3"
            :aria-label="t('hub.detail.loading')"
          >
            <Skeleton class="h-4 w-1/3" />
            <Skeleton class="h-16 w-full" />
            <Skeleton class="h-4 w-1/4" />
            <Skeleton class="h-10 w-full" />
          </div>
          <p
            v-else-if="error"
            class="text-red-600 dark:text-red-400 whitespace-pre-wrap wrap-anywhere select-text"
          >
            {{ t('hub.detail.readFailed', { error }) }}
          </p>

          <template v-else-if="detail">
            <!-- Workflow -->
            <template v-if="workflow">
              <div
                class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
              >
                <Badge variant="secondary">{{
                  t('hub.detail.steps', workflow.steps)
                }}</Badge>
                <span v-if="workflow.helper">{{ t('hub.detail.helper') }}</span>
              </div>

              <section class="space-y-2" data-testid="hub-detail-inputs">
                <h3 class="font-medium">{{ t('hub.detail.inputs') }}</h3>
                <div
                  v-if="workflow.inputs.length"
                  class="rounded-md border divide-y"
                >
                  <div
                    v-for="field in workflow.inputs"
                    :key="field.name"
                    class="px-3 py-2"
                  >
                    <div class="flex items-center gap-2">
                      <span class="font-medium">{{ fieldLabel(field) }}</span>
                      <span class="font-mono text-xs text-muted-foreground">{{
                        field.type
                      }}</span>
                      <span
                        v-if="field.required"
                        class="text-xs text-muted-foreground"
                        >· {{ t('hub.detail.required') }}</span
                      >
                    </div>
                    <p
                      v-if="field.description"
                      class="text-xs text-muted-foreground mt-0.5"
                    >
                      {{ field.description }}
                    </p>
                  </div>
                </div>
                <p v-else class="text-muted-foreground">
                  {{ t('hub.detail.noInputs') }}
                </p>
              </section>

              <section
                v-if="workflow.outputs?.length"
                class="space-y-2"
                data-testid="hub-detail-outputs"
              >
                <h3 class="font-medium">{{ t('hub.detail.outputs') }}</h3>
                <div class="rounded-md border divide-y">
                  <div
                    v-for="field in workflow.outputs"
                    :key="field.name"
                    class="px-3 py-2"
                  >
                    <div class="flex items-center gap-2">
                      <span class="font-medium">{{ fieldLabel(field) }}</span>
                      <span class="font-mono text-xs text-muted-foreground">{{
                        field.type
                      }}</span>
                    </div>
                    <p
                      v-if="field.description"
                      class="text-xs text-muted-foreground mt-0.5"
                    >
                      {{ field.description }}
                    </p>
                  </div>
                </div>
              </section>
              <HubSubworkflowList v-if="workflow.subworkflows?.length" :items="workflow.subworkflows" readonly />
            </template>

            <!-- App -->
            <template v-if="app">
              <section
                v-if="app.pages.length"
                class="space-y-2"
                data-testid="hub-detail-pages"
              >
                <h3 class="font-medium">{{ t('hub.detail.pages') }}</h3>
                <div class="flex flex-wrap gap-1.5">
                  <Badge
                    v-for="page in app.pages"
                    :key="page.id"
                    variant="outline"
                    >{{ page.name }}</Badge
                  >
                </div>
              </section>
              <section
                v-if="appWorkflows.length || app.workflows.length"
                class="space-y-2"
                data-testid="hub-detail-app-workflows"
              >
                <h3 class="font-medium">{{ t('hub.detail.appWorkflows') }}</h3>
                <div class="rounded-md border divide-y">
                  <div
                    v-for="(wf, index) in appWorkflows.length ? appWorkflows : app.workflows"
                    :key="`${index}:${wf.alias ?? ''}:${wf.name}`"
                    class="flex items-center gap-2 px-3 py-2"
                    :class="'calledBy' in wf && wf.calledBy ? 'pl-7' : ''"
                  >
                    <Workflow class="size-4 shrink-0 text-muted-foreground" />
                    <span class="min-w-0">
                      <span class="block truncate">{{ wf.name }}</span>
                      <span v-if="'calledBy' in wf && wf.calledBy" class="block text-xs text-muted-foreground truncate">
                        {{ t('hub.appPlan.calledBy', { name: wf.calledBy }) }}
                      </span>
                    </span>
                    <span
                      v-if="'state' in wf && wf.state"
                      class="ml-auto shrink-0 text-xs"
                      :class="wf.state === 'notOnHub' || wf.state === 'missing' ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground'"
                    >
                      {{ t(`hub.appPlan.workflow.${wf.state}`) }}
                    </span>
                    <span
                      v-else-if="'notOnHub' in wf && wf.notOnHub"
                      class="ml-auto shrink-0 text-xs text-red-600 dark:text-red-400"
                    >
                      {{ t('hub.detail.notOnHub') }}
                    </span>
                  </div>
                </div>
              </section>
              <p
                v-for="problem in appPlan?.problems ?? []"
                :key="problem"
                class="text-xs text-destructive whitespace-pre-wrap wrap-anywhere select-text"
                data-testid="hub-detail-app-problem"
              >
                {{ problem }}
              </p>
              <HubAppPluginPlan v-if="appPlan" :planner="planner" :disabled="busy || installed" />
            </template>

            <!-- Workflow or app: plugins it needs and what it can do -->
            <section
              v-if="missingPlugins.length"
              class="space-y-2"
              data-testid="hub-detail-plugins"
            >
              <h3 class="font-medium">{{ t('hub.detail.needsPlugins') }}</h3>
              <div
                v-for="needed in missingPlugins"
                :key="needed.group"
                class="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2"
              >
                <Puzzle
                  class="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                />
                <div class="min-w-0 flex-1 space-y-1.5">
                  <span>{{
                    t(`agent.hub.plugin.${pluginMessage(needed)}`, {
                      name: pluginLabel(needed),
                      group: needed.group,
                    })
                  }}</span>
                  <!-- The options, read-only here: Install asks which one. -->
                  <PluginOfferPicker
                    v-if="drawerChoices.rowOptions(needed).length"
                    :offers="drawerChoices.rowOptions(needed)"
                    :group="needed.group"
                    readonly
                    :model-value="drawerChoices.chosenOffer(needed)?.key ?? ''"
                  />
                </div>
              </div>
              <p class="text-xs text-muted-foreground">
                {{ t('hub.detail.pluginsFixedOnInstall') }}
              </p>
            </section>
            <section v-if="usesPlugins.length" data-testid="hub-detail-uses-plugins">
              <PluginUsesList :uses="usesPlugins" />
            </section>
            <section
              v-if="report"
              class="space-y-2"
              data-testid="hub-detail-capabilities"
            >
              <template v-if="onlyData">
                <h3 class="font-medium">{{ t('capabilities.canAccess') }}</h3>
                <p class="text-muted-foreground">
                  {{ t('capabilities.onlyData') }}
                </p>
              </template>
              <CapabilityList
                v-else
                :report="report"
                :heading="app ? t('hub.detail.appCan') : undefined"
              />
            </section>

            <!-- Plugin -->
            <template v-if="plugin">
              <section class="space-y-2" data-testid="hub-detail-permissions">
                <h3 class="font-medium">{{ t('plugins.permissions.title') }}</h3>
                <p v-if="plugin.permissionsError" class="text-xs text-destructive wrap-anywhere">
                  {{ plugin.permissionsError }}
                </p>
                <PluginPermissionsList v-else :permissions="plugin.permissions ?? null" />
              </section>
              <div
                class="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2"
              >
                <Puzzle
                  class="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                />
                <span>{{ t('hub.detail.pluginRunsCode') }}</span>
              </div>
              <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                <template v-if="plugin.group">
                  <dt class="text-muted-foreground">
                    {{ t('hub.detail.group') }}
                  </dt>
                  <dd class="font-mono">{{ plugin.group }}</dd>
                </template>
                <template v-if="plugin.license">
                  <dt class="text-muted-foreground">
                    {{ t('hub.detail.license') }}
                  </dt>
                  <dd>{{ plugin.license }}</dd>
                </template>
                <template v-if="plugin.homepage">
                  <dt class="text-muted-foreground">
                    {{ t('hub.detail.homepage') }}
                  </dt>
                  <dd class="min-w-0">
                    <a
                      :href="plugin.homepage"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-1 underline underline-offset-2 break-all"
                    >
                      {{ plugin.homepage
                      }}<ExternalLink class="size-3 shrink-0" />
                    </a>
                  </dd>
                </template>
              </dl>
              <section class="space-y-2" data-testid="hub-detail-dependencies">
                <h3 class="font-medium">{{ t('hub.detail.dependencies') }}</h3>
                <div
                  v-if="plugin.dependencies.length"
                  class="rounded-md border divide-y"
                >
                  <div
                    v-for="dep in plugin.dependencies"
                    :key="dep.name"
                    class="flex items-center gap-2 px-3 py-1.5 font-mono text-xs"
                  >
                    <span class="truncate">{{ dep.name }}</span>
                    <span class="ml-auto shrink-0 text-muted-foreground">{{
                      dep.version
                    }}</span>
                  </div>
                </div>
                <p v-else class="text-muted-foreground">
                  {{ t('hub.detail.noDependencies') }}
                </p>
              </section>
              <section class="space-y-2" data-testid="hub-detail-files">
                <h3 class="font-medium">{{ t('hub.detail.files') }}</h3>
                <div class="rounded-md border divide-y">
                  <div
                    v-for="file in plugin.files"
                    :key="file.path"
                    class="flex items-center gap-2 px-3 py-1.5 text-xs"
                  >
                    <FileText class="size-3.5 shrink-0 text-muted-foreground" />
                    <span class="font-mono truncate">{{ file.path }}</span>
                    <span class="ml-auto shrink-0 text-muted-foreground">{{
                      formatBytes(file.size)
                    }}</span>
                  </div>
                </div>
              </section>
            </template>

            <p class="text-xs text-muted-foreground">
              {{ t('hub.detail.readNote') }}
            </p>
          </template>
        </div>

        <SheetFooter class="shrink-0 border-t flex-row justify-end">
          <Button
            v-if="installed"
            variant="outline"
            :aria-label="t('hub.openInstalled', { name: item.name })"
            data-testid="hub-drawer-open-installed"
            @click="emit('open', item)"
          >
            <Check class="size-4" />
            {{ t('hub.open') }}
          </Button>
          <Button
            v-else
            :disabled="busy || cantInstall || (item.type === 'app' && (loading || !!error))"
            data-testid="hub-drawer-install"
            @click="install"
          >
            {{
              busy
                ? t('hub.installing')
                : appPlan && planner.payload().plugins?.install.length
                  ? t('hub.appPlan.installWithPlugins', planner.payload().plugins!.install.length)
                  : t('hub.install')
            }}
          </Button>
        </SheetFooter>
      </template>
    </SheetContent>
  </Sheet>
</template>
