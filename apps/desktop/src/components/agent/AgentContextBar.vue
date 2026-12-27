<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { CheckCircle2Icon, DiamondIcon, EyeOffIcon, Loader2Icon, XCircleIcon, XIcon } from 'lucide-vue-next';
import { useActionT } from '@/composables/useActionT';
import { useAgentStore } from '@/store/agentStore';

/**
 * What the Assistant can see of the page: the workflow (or run), the picked step and the
 * last run. "Don't use" sends the next question without it.
 */
const { t } = useI18n();
const { tAction } = useActionT();
const agentStore = useAgentStore();

const context = computed(() => agentStore.context);

/** "http.request" → "Request", plugin actions by their name. */
function actionLabel(action: string | null | undefined): string {
  if (!action) return '';
  const dot = action.lastIndexOf('.');
  return dot > 0 ? tAction(action.slice(0, dot), action.slice(dot + 1)) : action;
}

const stepText = computed(() => {
  const step = context.value?.step;
  if (!step) return '';
  const label = actionLabel(step.action);
  return step.row ? t('agent.context.step', { row: step.row, action: label }) : label;
});

const run = computed(() => {
  const status = context.value?.runStatus;
  if (!status) return null;
  if (status === 'failed') return { icon: XCircleIcon, class: 'text-red-600 dark:text-red-400', label: t('agent.context.runFailed') };
  if (status === 'completed') return { icon: CheckCircle2Icon, class: 'text-emerald-600 dark:text-emerald-400', label: t('agent.context.runCompleted') };
  if (status === 'running' || status === 'pending')
    return { icon: Loader2Icon, class: 'text-muted-foreground', spin: true, label: t('agent.context.runRunning') };
  return { icon: null, class: 'text-muted-foreground', label: t(`agent.context.runOther`, { status }) };
});

const runPrefix = computed(() => (context.value?.kind === 'run' ? t('agent.context.thisRun') : t('agent.context.lastRun')));
</script>

<template>
  <div
    v-if="context"
    class="rounded-md border px-3 py-2 text-xs space-y-1 transition-opacity"
    :class="agentStore.contextOff ? 'opacity-60 border-dashed' : 'bg-muted/40'"
    data-testid="agent-context-bar"
  >
    <div class="flex items-center gap-1.5 min-w-0">
      <DiamondIcon class="w-3 h-3 shrink-0 text-primary" />
      <span class="font-medium truncate">{{ context.name }}</span>
      <span class="text-muted-foreground shrink-0">· {{ t(`agent.context.kind.${context.kind}`) }}</span>
      <span
        v-if="context.unsaved"
        class="shrink-0 rounded border px-1 text-[10px] text-muted-foreground"
        :title="t('agent.context.unsavedTitle')"
      >
        {{ t('agent.context.unsaved') }}
      </span>
      <span
        v-if="agentStore.contextTrimmed && !agentStore.contextOff"
        class="shrink-0 rounded border border-amber-500/40 px-1 text-[10px] text-amber-700 dark:text-amber-400"
        :title="t('agent.context.trimmedTitle')"
      >
        {{ t('agent.context.trimmed') }}
      </span>
      <button
        type="button"
        class="ml-auto shrink-0 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        :title="agentStore.contextOff ? t('agent.context.useTitle') : t('agent.context.dontUseTitle')"
        data-testid="agent-context-toggle"
        @click="agentStore.contextOff = !agentStore.contextOff"
      >
        <EyeOffIcon v-if="!agentStore.contextOff" class="w-3 h-3" />
        {{ agentStore.contextOff ? t('agent.context.use') : t('agent.context.dontUse') }}
      </button>
    </div>

    <p v-if="agentStore.contextOff" class="text-muted-foreground pl-[18px]">{{ t('agent.context.offNote') }}</p>
    <div v-else-if="stepText || run" class="flex items-center gap-2 pl-[18px] text-muted-foreground min-w-0">
      <span v-if="stepText" class="inline-flex items-center gap-0.5 min-w-0">
        <span class="truncate">{{ stepText }}</span>
        <button
          type="button"
          class="shrink-0 rounded hover:text-foreground"
          :title="t('agent.context.clearStep')"
          :aria-label="t('agent.context.clearStep')"
          @click="agentStore.clearContextStep()"
        >
          <XIcon class="w-3 h-3" />
        </button>
      </span>
      <span v-if="run" class="ml-auto shrink-0 inline-flex items-center gap-1" :title="context.failedStep ? actionLabel(context.failedStep) : undefined">
        {{ runPrefix }}
        <component :is="run.icon" v-if="run.icon" class="w-3 h-3" :class="[run.class, { 'animate-spin': run.spin }]" />
        <span :class="run.class">{{ run.label }}</span>
      </span>
    </div>
  </div>
</template>
