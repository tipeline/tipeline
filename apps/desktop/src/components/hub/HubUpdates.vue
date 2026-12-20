<script setup lang="ts">
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import { formatDistanceToNow } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Loader2Icon } from 'lucide-vue-next';
import HubUpdateDialog from '@/components/hub/HubUpdateDialog.vue';
import { capabilityKey } from '@/utils/capabilities';
import { useHubUpdatesStore, type HubUpdateEvent } from '@/store/hubUpdatesStore';
import { storeToRefs } from 'pinia';

const { t } = useI18n();
const store = useHubUpdatesStore();
const { needsYou, history, loaded } = storeToRefs(store);

const reviewing = ref<HubUpdateEvent | null>(null);
const reviewOpen = computed({
  get: () => !!reviewing.value,
  set: (open: boolean) => {
    if (!open) reviewing.value = null;
  },
});

const ITEM_ROUTE = { task: '/tasks', app: '/apps', plugin: '/plugins' };
const itemLink = (event: HubUpdateEvent) => `${ITEM_ROUTE[event.item_type]}/${event.item_identifier}`;
const typeLabel = (event: HubUpdateEvent) => t(`hub.updates.type.${event.item_type}`);
const canInstall = (event: HubUpdateEvent) =>
  event.kind === 'major_waiting' ||
  event.kind === 'update_available' ||
  event.kind === 'breaks_workflows' ||
  event.kind === 'permissions_waiting';

// What a held version adds beyond the installed one, stored with the event as JSON: a
// plugin's wider permissions, or a workflow's new capabilities ({ kind: 'capability' }).
const heldAdditions = (event: HubUpdateEvent): any[] => {
  if (event.kind !== 'permissions_waiting' || !event.message) return [];
  try {
    return JSON.parse(event.message);
  } catch {
    return [];
  }
};
const addedPermissions = (event: HubUpdateEvent) => heldAdditions(event).filter((item) => item?.kind !== 'capability');
const addedCapabilities = (event: HubUpdateEvent) =>
  heldAdditions(event)
    .filter((item) => item?.kind === 'capability')
    .map((item) => item.capability);

// The steps a held-back plugin version would break, stored with the event as JSON.
const brokenSteps = (event: HubUpdateEvent): any[] => {
  if (event.kind !== 'breaks_workflows' || !event.message) return [];
  try {
    return JSON.parse(event.message);
  } catch {
    return [];
  }
};
// A plugin's broken steps name a workflow; a workflow update's problems name a caller (workflow or app).
const brokenWorkflows = (event: HubUpdateEvent) => [
  ...new Set(brokenSteps(event).map((p) => p.workflow?.name ?? p.caller?.name).filter(Boolean)),
];
const ago = (value: string) => {
  const date = new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  return formatDistanceToNow(date, { addSuffix: true });
};

// One block per hub, so updates from several hubs don't mix. Hubs keep the order of their
// newest event; what needs you comes first inside each.
const byHub = computed(() => {
  const groups = new Map<string, { name: string | null; needsYou: HubUpdateEvent[]; history: HubUpdateEvent[] }>();
  const add = (event: HubUpdateEvent, list: 'needsYou' | 'history') => {
    const key = event.hub_name ?? '';
    if (!groups.has(key)) groups.set(key, { name: event.hub_name, needsYou: [], history: [] });
    groups.get(key)![list].push(event);
  };
  const newest = (e: HubUpdateEvent) => e.created_at;
  [...needsYou.value, ...history.value]
    .sort((a, b) => newest(b).localeCompare(newest(a)))
    .forEach((event) => add(event, event.kind === 'updated' ? 'history' : 'needsYou'));
  return [...groups.values()];
});

const describe = (event: HubUpdateEvent) =>
  t(`hub.updates.kind.${event.kind}`, { from: event.from_version ?? '—', to: event.to_version ?? '—' });

onMounted(async () => {
  await store.refresh();
  await store.markAllRead();
});
</script>

<template>
  <div class="h-full overflow-y-auto scroll-fade space-y-8 pb-4">
    <div v-if="!loaded" class="flex justify-center py-12">
      <Loader2Icon class="size-5 animate-spin text-muted-foreground" />
    </div>

    <p v-else-if="!needsYou.length && !history.length" class="text-sm text-muted-foreground py-12 text-center m-0">
      {{ t('hub.updates.empty') }}
    </p>

    <template v-else>
      <section v-for="group in byHub" :key="group.name ?? ''" class="space-y-4" data-testid="hub-updates-group">
        <h2 class="text-base font-semibold m-0 pb-2 border-b">{{ group.name ?? t('hub.updates.noHub') }}</h2>

        <div v-if="group.needsYou.length" class="space-y-2">
          <h3 class="text-sm font-medium text-muted-foreground m-0">{{ t('hub.updates.needsYou') }}</h3>
          <div
            v-for="event in group.needsYou"
            :key="event.id"
            class="flex items-center gap-3 rounded-md border p-3"
            :class="['failed', 'blocked', 'not_bumped', 'breaks_workflows'].includes(event.kind) ? 'border-destructive/40' : ''"
          >
            <div class="min-w-0 flex-1 space-y-0.5">
              <p class="text-sm m-0 truncate">
                <RouterLink :to="itemLink(event)" class="font-medium hover:underline">
                  {{ event.item_name ?? event.item_identifier }}
                </RouterLink>
                <span class="text-xs text-muted-foreground"> · {{ typeLabel(event) }}</span>
              </p>
              <p class="text-sm text-muted-foreground m-0">{{ describe(event) }}</p>
              <p v-if="event.kind === 'failed' && event.message" class="text-xs text-destructive m-0 break-words">
                {{ event.message }}
              </p>
              <p v-if="brokenWorkflows(event).length" class="text-xs text-destructive m-0 break-words">
                {{ t('hub.review.wouldBreak', { names: brokenWorkflows(event).join(', ') }) }}
              </p>
              <PluginPermissionsList v-if="addedPermissions(event).length" :added="addedPermissions(event)" compact />
              <ul v-if="addedCapabilities(event).length" class="text-xs text-muted-foreground m-0 pl-4 list-disc">
                <li v-for="capability in addedCapabilities(event)" :key="capability">
                  {{ t(`capabilities.can.${capabilityKey(capability)}`) }}
                </li>
              </ul>
            </div>
            <Button v-if="canInstall(event)" variant="outline" size="sm" @click="reviewing = event">
              {{ t('hub.reviewUpdate') }}
            </Button>
          </div>
        </div>

        <div v-if="group.history.length" class="space-y-2">
          <h3 class="text-sm font-medium text-muted-foreground m-0">{{ t('hub.updates.history') }}</h3>
          <div class="rounded-md border divide-y">
            <div v-for="event in group.history" :key="event.id" class="flex items-baseline gap-3 px-3 py-2 text-sm">
              <RouterLink :to="itemLink(event)" class="font-medium hover:underline truncate">
                {{ event.item_name ?? event.item_identifier }}
              </RouterLink>
              <span class="text-xs text-muted-foreground shrink-0">{{ typeLabel(event) }}</span>
              <span class="text-muted-foreground truncate">{{ describe(event) }}</span>
              <span class="ml-auto text-xs text-muted-foreground shrink-0">{{ ago(event.created_at) }}</span>
            </div>
          </div>
        </div>
      </section>
    </template>

    <HubUpdateDialog
      v-if="reviewing"
      v-model="reviewOpen"
      :type="reviewing.item_type"
      :identifier="reviewing.item_identifier"
    />
  </div>
</template>
