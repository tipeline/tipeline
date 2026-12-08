<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Puzzle } from 'lucide-vue-next';
import type { PluginUse } from '@/components/hub/PluginOfferPicker.vue';

/**
 * The installed plugins a hub workflow will use, each with where it came from. A plugin
 * from another hub than the workflow's (or added by hand) is marked, since it may not be
 * the plugin the workflow was written for; the workflow is pinned to exactly this one.
 */
defineProps<{ uses: PluginUse[] }>();
const { t } = useI18n();
</script>

<template>
  <div v-if="uses.length" class="space-y-1" data-testid="plugin-uses">
    <p class="text-xs font-medium text-muted-foreground">{{ t('hub.plugins.usesTitle') }}</p>
    <div
      v-for="use in uses"
      :key="use.key"
      class="flex items-start gap-2 rounded border px-2 py-1.5 text-xs"
      data-testid="plugin-use"
    >
      <Puzzle class="w-3.5 h-3.5 mt-0.5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 flex-1">
        <span class="font-medium">{{ use.pluginName }}</span>
        <span class="text-muted-foreground">
          · {{ use.sourceHubName ?? t('hub.plugins.addedByHand') }}</span
        >
        <span
          class="block"
          :class="use.sameHub ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400'"
        >
          {{ use.sameHub ? t('hub.plugins.offerSameHub') : t('hub.plugins.useOtherSource') }}
        </span>
      </span>
    </div>
  </div>
</template>
