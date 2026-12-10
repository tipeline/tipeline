<script setup lang="ts">
import { ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import Page from '@/components/Page.vue';
import { useHubUpdatesStore } from '@/store/hubUpdatesStore';
import { storeToRefs } from 'pinia';

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const tab = ref('HubTasks');
// The same count as the sidebar's Hub badge (updates not seen yet), on the tab where they are:
// opening the tab marks them seen, which clears both.
const { unread } = storeToRefs(useHubUpdatesStore());

watch(
  () => route.name,
  (newName) => {
    if (typeof newName === 'string' && tab.value !== newName) {
      tab.value = newName;
    }
  },
  { immediate: true }
);

watch(tab, (newTab) => {
  if (newTab !== route.name) {
    router.push({ name: newTab });
  }
});
</script>

<template>
  <Page>
    <template #title>{{ t('hub.title') }}</template>
    <template #content>
      <Tabs v-model="tab" class="mb-4">
        <TabsList>
          <TabsTrigger value="HubTasks">{{ t('hub.tabs.tasks') }}</TabsTrigger>
          <TabsTrigger value="HubApps">{{ t('hub.tabs.apps') }}</TabsTrigger>
          <TabsTrigger value="HubPlugins">{{ t('hub.tabs.plugins') }}</TabsTrigger>
          <TabsTrigger value="HubUpdates" class="gap-1.5">
            {{ t('hub.tabs.updates') }}
            <span
              v-if="unread"
              class="min-w-4 h-4 px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] leading-4 text-center"
              data-testid="hub-updates-tab-count"
            >
              {{ unread }}
            </span>
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div class="flex-1 min-h-0 overflow-y-hidden">
        <RouterView />
      </div>
    </template>
  </Page>
</template>
