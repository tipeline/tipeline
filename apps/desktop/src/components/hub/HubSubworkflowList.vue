<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Workflow } from 'lucide-vue-next';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

/** A workflow of the same hub that a hub workflow calls, and what installing it does with it. */
export type HubSubworkflow = {
  hubIdentifier: string;
  name: string;
  state: 'installed' | 'link' | 'install' | 'notOnHub';
  identifier?: string;
};

/**
 * The workflows that come along when a hub workflow is installed: installed with it, linked
 * (an identical copy installed from a file starts updating from the hub), or already there.
 * `separateCopies` (v-model): install the hub's own copy instead of linking.
 */
const props = defineProps<{
  items: HubSubworkflow[];
  hubName?: string;
  /** A preview only: no choice to make here. */ readonly?: boolean;
}>();
const separateCopies = defineModel<boolean>('separateCopies', {
  default: false,
});

const { t } = useI18n();
const canLink = computed(() =>
  props.items.some((item) => item.state === 'link')
);

const stateText = (item: HubSubworkflow) => {
  if (item.state === 'link') {
    return separateCopies.value
      ? t('hub.subworkflows.install')
      : t('hub.subworkflows.link');
  }
  return t(`hub.subworkflows.${item.state}`);
};
</script>

<template>
  <section
    v-if="items.length"
    class="space-y-2 text-sm"
    data-testid="hub-subworkflows"
  >
    <h3 class="font-medium m-0">{{ t('hub.subworkflows.title') }}</h3>
    <div class="rounded-md border divide-y">
      <div
        v-for="item in items"
        :key="item.hubIdentifier"
        class="flex items-center gap-2 px-3 py-2"
      >
        <Workflow class="size-4 shrink-0 text-muted-foreground" />
        <span class="truncate">{{ item.name }}</span>
        <span
          class="ml-auto shrink-0 text-xs"
          :class="
            item.state === 'notOnHub'
              ? 'text-red-600 dark:text-red-400'
              : 'text-muted-foreground'
          "
        >
          {{ stateText(item) }}
        </span>
      </div>
    </div>
    <div v-if="canLink && !readonly" class="flex items-start gap-2">
      <Checkbox
        id="hub-separate-copies"
        v-model="separateCopies"
        class="mt-0.5"
      />
      <Label
        for="hub-separate-copies"
        class="font-normal text-xs text-muted-foreground"
      >
        {{ t('hub.subworkflows.separateCopies') }}
      </Label>
    </div>
  </section>
</template>
