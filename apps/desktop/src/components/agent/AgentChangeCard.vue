<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { CheckIcon, ChevronRightIcon, PencilLineIcon, TriangleAlert } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import VersionDiff from '@/components/task/VersionDiff.vue';
import { useActionTitle } from '@/composables/useAssistantContext';
import { changeParts, type ChangePart } from '@/utils/assistantContext';
import { useAgentStore, type AgentTurn } from '@/store/agentStore';

/**
 * A change the Assistant proposes to the workflow: what it does, each step it touches with
 * its diff, and Apply or Discard. Steps the request didn't call for are pointed out.
 */
const props = defineProps<{ turn: AgentTurn }>();

const { t } = useI18n();
const agentStore = useAgentStore();
const actionTitle = useActionTitle();

const change = computed(() => props.turn.change!);
const parts = computed(() => changeParts(props.turn.base, change.value.source, actionTitle));

const label = (part: ChangePart) => {
  if (part.section !== 'step') return t(`agent.change.section.${part.section}`);
  return part.row ? t('agent.change.step', { row: part.row, title: part.title }) : (part.title ?? '');
};
const unrelated = computed(() =>
  parts.value.filter((part) => change.value.unrelated.includes(part.key)).map(label)
);

// A few parts show their diff right away; a long list starts closed.
const OPEN_UP_TO = 3;
const toggled = ref(new Set<string>());
const isOpen = (part: ChangePart) => parts.value.length <= OPEN_UP_TO !== toggled.value.has(part.key);
function toggle(part: ChangePart) {
  const next = new Set(toggled.value);
  if (!next.delete(part.key)) next.add(part.key);
  toggled.value = next;
}

const KIND_CLASS: Record<ChangePart['kind'], string> = {
  added: 'text-emerald-700 dark:text-emerald-400',
  removed: 'text-red-600 dark:text-red-400',
  changed: 'text-muted-foreground',
  moved: 'text-muted-foreground',
};
</script>

<template>
  <div class="rounded-md border text-sm" :class="{ 'opacity-70': change.state && change.state !== 'applied' }" data-testid="agent-change">
    <div class="flex items-start gap-2 px-3 py-2 border-b">
      <PencilLineIcon class="w-4 h-4 mt-0.5 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <p class="font-medium break-words">{{ change.summary || t('agent.change.title', { name: turn.context?.name ?? '' }) }}</p>
        <p class="text-xs text-muted-foreground truncate">{{ t('agent.change.title', { name: turn.context?.name ?? '' }) }}</p>
      </div>
    </div>

    <p
      v-if="unrelated.length"
      class="flex items-start gap-1.5 border-b bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
      data-testid="agent-change-unrelated"
    >
      <TriangleAlert class="w-3.5 h-3.5 mt-px shrink-0" />
      {{ t('agent.change.unrelated', { steps: unrelated.join(', ') }) }}
    </p>

    <ul class="m-0 list-none divide-y p-0">
      <li v-for="part in parts" :key="part.key" data-testid="agent-change-part">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs hover:bg-muted/50"
          :aria-expanded="isOpen(part)"
          @click="toggle(part)"
        >
          <ChevronRightIcon class="w-3 h-3 shrink-0 text-muted-foreground transition-transform" :class="{ 'rotate-90': isOpen(part) }" />
          <span class="min-w-0 truncate font-medium">{{ label(part) }}</span>
          <span class="ml-auto shrink-0" :class="KIND_CLASS[part.kind]">{{ t(`agent.change.kind.${part.kind}`) }}</span>
        </button>
        <template v-if="isOpen(part)">
          <p v-if="part.kind === 'moved'" class="px-3 pb-2 text-xs text-muted-foreground">{{ t('agent.change.movedNote') }}</p>
          <VersionDiff v-else class="max-h-72 border-t" compact :before="part.before" :after="part.after" />
        </template>
      </li>
    </ul>

    <ul v-if="change.warnings.length" class="m-0 list-disc space-y-0.5 border-t py-2 pl-7 pr-3 text-xs text-amber-700 dark:text-amber-400">
      <li v-for="(warning, i) in change.warnings" :key="i" class="break-words">{{ warning }}</li>
    </ul>

    <div class="flex flex-wrap items-center gap-2 border-t px-3 py-2">
      <p v-if="change.state" class="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="agent-change-state">
        <CheckIcon v-if="change.state === 'applied'" class="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
        {{ t(`agent.change.state.${change.state}`) }}
      </p>
      <template v-else>
        <p v-if="change.stale" class="w-full text-xs text-amber-700 dark:text-amber-400" data-testid="agent-change-stale">
          {{ t('agent.change.stale') }}
        </p>
        <Button
          v-if="change.stale"
          size="sm"
          :disabled="agentStore.busyThinking"
          data-testid="agent-change-retry"
          @click="agentStore.retryChange(turn.id)"
        >
          {{ t('agent.change.askAgain') }}
        </Button>
        <Button v-else size="sm" data-testid="agent-change-apply" @click="agentStore.applyChange(turn.id)">
          {{ t('agent.change.apply') }}
        </Button>
        <Button size="sm" variant="ghost" data-testid="agent-change-discard" @click="agentStore.discardChange(turn.id)">
          {{ t('agent.change.discard') }}
        </Button>
      </template>
    </div>
  </div>
</template>
