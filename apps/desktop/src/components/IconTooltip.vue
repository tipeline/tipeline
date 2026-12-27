<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

// The name of an icon-only button, on hover or keyboard focus. The button (the one element
// in the slot) still needs its own `aria-label`, and no `title`: both would show.
defineProps<{ label: string }>();
</script>

<template>
  <!-- Not on every focus: a window that opens or closes moves focus to a button by itself. -->
  <TooltipProvider :delay-duration="300" ignore-non-keyboard-focus>
    <Tooltip>
      <TooltipTrigger as-child>
        <slot />
      </TooltipTrigger>
      <TooltipContent>{{ label }}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>
