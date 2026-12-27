<script setup lang="ts">
import { inject, type HTMLAttributes } from 'vue';
import { useI18n } from 'vue-i18n';
import { SparklesIcon } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import IconTooltip from '@/components/IconTooltip.vue';
import { cn } from '@/lib/utils';
import { FIELD_ASSIST_PANEL } from '@/utils/fieldAssist';

/**
 * The sparkle that opens a field's FieldAssist panel. Each kind of field places it first
 * among its own buttons (`{}`, full size); it shows nothing where the Assistant can't help.
 */
const props = withDefaults(defineProps<{ iconSize?: number; class?: HTMLAttributes['class'] }>(), {
  iconSize: 16,
  class: undefined,
});

// `data-testid` goes on the button, not on the tooltip around it.
defineOptions({ inheritAttrs: false });

const { t } = useI18n();
const assist = inject(FIELD_ASSIST_PANEL, null);
</script>

<template>
  <IconTooltip v-if="assist?.available.value" :label="t('agent.field.open')">
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      :class="cn('text-muted-foreground hover:text-foreground', { 'bg-muted text-foreground': assist.open.value }, props.class)"
      :aria-label="t('agent.field.openFor', { field: assist.label.value })"
      :aria-expanded="assist.open.value"
      data-testid="field-assist-open"
      v-bind="$attrs"
      @click="assist.toggle()"
    >
      <SparklesIcon :size="iconSize" />
    </Button>
  </IconTooltip>
</template>
