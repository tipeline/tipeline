<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { DiamondIcon } from 'lucide-vue-next';
import type { ContextLabel } from '@/utils/assistantContext';

/**
 * A line across the chat where it moves to another workflow or run, so earlier messages read
 * as being about the one before.
 */
defineProps<{ context: ContextLabel }>();
const { t } = useI18n();
</script>

<template>
  <div class="flex w-full items-center gap-2 text-[11px] text-muted-foreground" data-testid="agent-context-break">
    <div class="h-px flex-1 bg-border" />
    <span class="inline-flex min-w-0 items-center gap-1">
      <DiamondIcon class="w-3 h-3 shrink-0" />
      <span class="truncate">
        {{ t('agent.context.nowLooking', { name: context.name, kind: t(`agent.context.kind.${context.kind}`) }) }}
      </span>
    </span>
    <div class="h-px flex-1 bg-border" />
  </div>
</template>
