<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Puzzle, ShieldAlert } from 'lucide-vue-next';
import PluginOfferPicker from '@/components/hub/PluginOfferPicker.vue';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import type { PlanPlugin, useAppPluginPlan } from '@/composables/useAppPluginPlan';

/**
 * Every plugin an app's workflows need, in one list, each with what the person decides:
 * which hub to install it from (with that version's permissions), whether to turn it on,
 * or, for one that's installed but off, its permissions and whether to turn it on. What
 * the organization forbids says so and can't be picked. The install sends it all at once.
 */
const props = defineProps<{
  planner: ReturnType<typeof useAppPluginPlan>;
  disabled?: boolean;
  /** The app's own wording ("this app's hub") isn't needed when fixing an installed app. */
  heading?: string;
}>();
const { t } = useI18n();

const p = props.planner;

/** The row's sentence: what's wrong with the plugin, by state. */
function stateText(plugin: PlanPlugin): string {
  const name = p.label(plugin);
  if (plugin.state === 'notInstalled' && !plugin.hubPlugins?.length) return t('hub.appPlan.state.notOnHub', { name, group: plugin.group });
  return t(`hub.appPlan.state.${plugin.state}`, { name, group: plugin.group });
}
</script>

<template>
  <section v-if="p.rows.value.length" class="space-y-2" data-testid="hub-app-plugin-plan">
    <h3 v-if="heading !== ''" class="font-medium text-sm">{{ heading ?? t('hub.appPlan.title') }}</h3>
    <div
      v-for="plugin in p.rows.value"
      :key="plugin.group"
      class="flex items-start gap-2 rounded-md border px-3 py-2 text-sm"
      :class="
        p.blocking.value.includes(plugin) || plugin.blockedByPolicy
          ? 'border-destructive/40 bg-destructive/5'
          : 'border-amber-500/30 bg-amber-500/5'
      "
      data-testid="app-plan-plugin"
    >
      <Puzzle class="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <div class="min-w-0 flex-1 space-y-1.5">
        <p>{{ stateText(plugin) }}</p>
        <p v-if="plugin.usedBy?.length" class="text-xs text-muted-foreground">
          {{ t('hub.appPlan.usedBy', { workflows: plugin.usedBy.join(', ') }) }}
        </p>

        <!-- Install from a hub, or pick between hubs and installed ones. -->
        <template v-if="p.rowKind(plugin) === 'install' || p.rowKind(plugin) === 'pick'">
          <PluginOfferPicker
            :offers="p.options(plugin)"
            :group="plugin.group"
            :disabled="disabled"
            :model-value="p.chosen(plugin)?.key ?? ''"
            @update:model-value="(key: string) => p.pick(plugin, key)"
          />
          <p
            v-if="p.chosen(plugin)?.blockedByPolicy"
            class="flex items-start gap-1.5 text-xs text-destructive wrap-anywhere"
            data-testid="app-plan-policy"
          >
            <ShieldAlert class="w-3.5 h-3.5 mt-px shrink-0" />{{ p.chosen(plugin)?.blockedByPolicy }}
          </p>
        </template>

        <!-- Installed but off: what it can do, before it's turned on. -->
        <template v-else-if="p.rowKind(plugin) === 'turnOn'">
          <PluginPermissionsList
            v-if="plugin.permissions !== undefined"
            :permissions="plugin.permissions"
            compact
          />
          <p
            v-if="plugin.blockedByPolicy"
            class="flex items-start gap-1.5 text-xs text-destructive wrap-anywhere"
            data-testid="app-plan-policy"
          >
            <ShieldAlert class="w-3.5 h-3.5 mt-px shrink-0" />{{ plugin.blockedByPolicy }}
          </p>
        </template>

        <label
          v-if="
            (p.rowKind(plugin) === 'turnOn' && !plugin.blockedByPolicy) ||
            ((p.rowKind(plugin) === 'install' || p.rowKind(plugin) === 'pick') &&
              p.chosen(plugin) &&
              !p.chosen(plugin)?.installed &&
              !p.chosen(plugin)?.blockedByPolicy)
          "
          class="flex items-center gap-2 text-xs cursor-pointer"
          data-testid="app-plan-turn-on"
        >
          <input
            type="checkbox"
            :checked="p.willTurnOn(plugin)"
            :disabled="disabled"
            @change="(e: Event) => p.setTurnOn(plugin, (e.target as HTMLInputElement).checked)"
          />
          {{ p.rowKind(plugin) === 'turnOn' ? t('hub.appPlan.turnOn') : t('hub.appPlan.turnOnAfterInstall') }}
        </label>
      </div>
    </div>
    <p class="text-xs text-muted-foreground">{{ t('hub.appPlan.note') }}</p>
  </section>
</template>
