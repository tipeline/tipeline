<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Loader2, Puzzle, Workflow } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import HubAppPluginPlan from '@/components/hub/HubAppPluginPlan.vue';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';
import { useAppPluginPlan, type AppPlan, type PlanPlugin } from '@/composables/useAppPluginPlan';
import { hasNeeds, type AppNeeds } from '@/composables/useAppNeeds';
import { invokeCore } from '@/utils/invoke';
import { SEND } from '@/ipc-channels';

/**
 * What an installed app can't run without, on top of the app: each plugin that's off (turn
 * it on, after seeing its permissions) or not installed (install it from a hub that has
 * it), and workflows that are gone (install them again from the app's hub). Each fix asks
 * first, in a dialog that shows what the plugin can do; then the app's pages load again.
 */
const props = defineProps<{ appIdentifier: string; needs: AppNeeds }>();
const emit = defineEmits<{ fixed: [] }>();
const { t } = useI18n();

const plan = computed(() => props.needs.needs.value);
const shown = computed(() => hasNeeds(plan.value));
const missingWorkflows = computed(() => plan.value?.workflows.filter((w) => w.state === 'install') ?? []);
const lostWorkflows = computed(
  () => plan.value?.workflows.filter((w) => w.state === 'missing' || w.state === 'notOnHub') ?? []
);

// The fix being confirmed: one plugin, or the missing workflows (with every plugin).
const fixing = ref<{ kind: 'plugin'; plugin: PlanPlugin } | { kind: 'workflows' } | null>(null);
const busy = ref(false);
const error = ref('');

const dialogPlan = computed<AppPlan | null>(() => {
  if (!plan.value || !fixing.value) return null;
  if (fixing.value.kind === 'workflows') return plan.value;
  return { ...plan.value, plugins: [fixing.value.plugin] };
});
const planner = useAppPluginPlan(dialogPlan, () => t('hub.plugins.addedByHand'));

const label = (plugin: PlanPlugin) => plugin.pluginName ?? plugin.hubPlugin?.name ?? plugin.group;
const pluginText = (plugin: PlanPlugin) =>
  plugin.state === 'notInstalled' && !plugin.hubPlugins?.length
    ? t('apps.needs.plugin.notOnHub', { name: label(plugin) })
    : t(`apps.needs.plugin.${plugin.state}`, { name: label(plugin) });
const canFix = (plugin: PlanPlugin) =>
  (plugin.state === 'disabled' && !plugin.blockedByPolicy) || (plugin.state === 'notInstalled' && !!plugin.hubPlugins?.length);

function open(fix: NonNullable<typeof fixing.value>) {
  planner.reset();
  error.value = '';
  fixing.value = fix;
}

const dialogTitle = computed(() => {
  const fix = fixing.value;
  if (!fix) return '';
  if (fix.kind === 'workflows') return t('apps.needs.installWorkflowsTitle');
  return fix.plugin.state === 'disabled'
    ? t('apps.needs.turnOnTitle', { name: label(fix.plugin) })
    : t('apps.needs.installTitle', { name: label(fix.plugin) });
});

/**
 * Carries the fix out. A plugin: installed from the hub picked (it starts off), then turned
 * on if the person agreed. The workflows: Core installs them with the plugins picked
 * (appRepair), undoing everything if any of it fails.
 */
async function confirm() {
  const fix = fixing.value;
  if (!fix) return;
  busy.value = true;
  error.value = '';
  try {
    const payload = planner.payload();
    if (fix.kind === 'workflows') {
      await invokeCore(SEND.APP_REPAIR, { appIdentifier: props.appIdentifier, ...payload });
    } else {
      const enable = new Set(payload.plugins?.enable ?? []);
      for (const offer of payload.plugins?.install ?? []) {
        const installed = await invokeCore<{ identifier: string; group: string }>(SEND.HUB_INSTALL_PLUGIN, offer);
        if (installed && enable.has(installed.group)) {
          await invokeCore(SEND.PLUGIN_SET_ENABLED, { identifier: installed.identifier, enabled: true });
          enable.delete(installed.group);
        }
      }
      // The button is the consent: it shows what the plugin can do.
      if (fix.plugin.state === 'disabled' && fix.plugin.pluginIdentifier) {
        await invokeCore(SEND.PLUGIN_SET_ENABLED, { identifier: fix.plugin.pluginIdentifier, enabled: true });
      }
    }
    fixing.value = null;
    await props.needs.refresh();
    emit('fixed');
  } catch (e: any) {
    error.value = e?.message ?? String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div
    v-if="shown && plan"
    class="mb-3 shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-sm space-y-2"
    role="status"
    data-testid="app-needs"
  >
    <p class="font-medium">{{ t('apps.needs.title') }}</p>

    <div v-for="plugin in plan.plugins" :key="plugin.group" class="flex flex-wrap items-center gap-2" data-testid="app-needs-plugin">
      <Puzzle class="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <span class="min-w-0 flex-1">
        {{ pluginText(plugin) }}
        <span v-if="plugin.blockedByPolicy" class="block text-xs text-destructive">{{ plugin.blockedByPolicy }}</span>
      </span>
      <Button
        v-if="canFix(plugin)"
        size="sm"
        variant="outline"
        class="h-7 text-xs"
        data-testid="app-needs-fix"
        @click="open({ kind: 'plugin', plugin })"
      >
        {{ plugin.state === 'disabled' ? t('apps.needs.turnOn', { name: label(plugin) }) : t('apps.needs.install', { name: label(plugin) }) }}
      </Button>
    </div>

    <div v-if="missingWorkflows.length" class="flex flex-wrap items-center gap-2" data-testid="app-needs-workflows">
      <Workflow class="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <span class="min-w-0 flex-1">
        {{ t('apps.needs.workflowsGone', { names: missingWorkflows.map((w) => w.name).join(', '), hub: plan.hubName ?? '' }) }}
      </span>
      <Button size="sm" variant="outline" class="h-7 text-xs" @click="open({ kind: 'workflows' })">
        {{ t('apps.needs.installWorkflows', missingWorkflows.length) }}
      </Button>
    </div>
    <div v-for="wf in lostWorkflows" :key="wf.alias ?? wf.name" class="flex items-center gap-2">
      <Workflow class="w-4 h-4 shrink-0 text-destructive" />
      <span>{{ t('apps.needs.workflowLost', { name: wf.name }) }}</span>
    </div>
  </div>

  <AlertDialog :open="!!fixing" @update:open="(v: boolean) => !v && !busy && (fixing = null)">
    <AlertDialogContent class="max-h-[85vh] overflow-y-auto">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ dialogTitle }}</AlertDialogTitle>
        <AlertDialogDescription>{{ t('hub.plugins.runsCode') }}</AlertDialogDescription>
      </AlertDialogHeader>
      <ul v-if="fixing?.kind === 'workflows'" class="text-sm list-disc pl-5">
        <li v-for="wf in missingWorkflows" :key="wf.hubIdentifier">{{ wf.name }}</li>
      </ul>
      <!-- Turning one on: what it can do. Installing: where from, and whether to turn it on. -->
      <template v-if="fixing?.kind === 'plugin' && fixing.plugin.state === 'disabled'">
        <PluginPermissionsList
          v-if="fixing.plugin.permissions !== undefined"
          :permissions="fixing.plugin.permissions"
          :title="t('plugins.permissions.title')"
        />
        <p v-if="fixing.plugin.usedBy?.length" class="text-xs text-muted-foreground">
          {{ t('hub.appPlan.usedBy', { workflows: fixing.plugin.usedBy.join(', ') }) }}
        </p>
      </template>
      <HubAppPluginPlan v-else :planner="planner" :disabled="busy" :heading="fixing?.kind === 'workflows' ? undefined : ''" />
      <p v-if="error" class="text-xs text-destructive whitespace-pre-wrap wrap-anywhere select-text">{{ error }}</p>
      <AlertDialogFooter>
        <AlertDialogCancel :disabled="busy">{{ t('common.cancel') }}</AlertDialogCancel>
        <Button :disabled="busy || planner.blocking.value.length > 0" data-testid="app-needs-confirm" @click="confirm">
          <Loader2 v-if="busy" class="w-3.5 h-3.5 mr-1 animate-spin" />
          {{
            fixing?.kind === 'plugin' && fixing.plugin.state === 'disabled'
              ? t('apps.needs.turnOn', { name: label(fixing.plugin) })
              : t('apps.needs.confirmInstall')
          }}
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
