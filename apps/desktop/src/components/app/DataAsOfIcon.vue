<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Clock } from 'lucide-vue-next';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { relativeTime, toTime } from '@/utils/appTimeline';

// A small clock on a component whose data isn't live (`dataAsOf`): a cache hit, or the
// last run read from history. Its tooltip says how old the data is, and keeps up.
const props = defineProps<{ value: unknown }>();
const { t, locale } = useI18n();

const TICK_MS = 30_000;
const now = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | undefined;
onMounted(() => (ticker = setInterval(() => (now.value = Date.now()), TICK_MS)));
onBeforeUnmount(() => clearInterval(ticker));

// Epoch milliseconds may come as text (written in the builder, or from a {{ }} template).
const time = computed(() => {
  const v = props.value;
  return toTime(typeof v === 'string' && /^\d{10,}$/.test(v.trim()) ? Number(v) : v);
});
const label = computed(() => {
  const at = time.value;
  if (!at) return '';
  const age =
    Math.abs(now.value - at.getTime()) < 60_000
      ? t('apps.dataAsOf.justNow')
      : relativeTime(at, new Date(now.value), locale.value);
  const date = at.toLocaleString(locale.value, {
    month: 'short',
    day: 'numeric',
    ...(at.getFullYear() !== new Date(now.value).getFullYear() ? { year: 'numeric' } : {}),
    hour: 'numeric',
    minute: '2-digit',
  });
  return t('apps.dataAsOf.tooltip', { age, date });
});
</script>

<template>
  <TooltipProvider v-if="time" :delay-duration="200">
    <Tooltip>
      <TooltipTrigger as-child>
        <span
          class="absolute top-1 right-1 z-10 inline-flex size-5 items-center justify-center rounded-full bg-background/80 text-muted-foreground hover:text-foreground"
          role="img"
          tabindex="0"
          :aria-label="label"
          data-testid="app-data-as-of"
        >
          <Clock class="size-3" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end">{{ label }}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
