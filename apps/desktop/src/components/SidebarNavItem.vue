<script setup lang="ts">
import { computed, type Component } from 'vue';
import { SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';

const props = defineProps<{
  item: {
    title: string;
    url: string;
    icon: Component;
    badge?: number;
    /** `urgent` (default): someone has to act. `info`: worth a look, nothing waits on it. */
    badgeTone?: 'urgent' | 'info';
    external?: boolean;
  };
}>();

// Collapsed to icons, the count badge is hidden: the tooltip carries the number instead.
const tooltip = computed(() =>
  props.item.badge ? `${props.item.title} (${props.item.badge})` : props.item.title
);
const info = computed(() => props.item.badgeTone === 'info');
</script>

<template>
  <SidebarMenuItem class="text-heading font-semibold">
    <SidebarMenuButton asChild class="text-sm font-medium" :tooltip="tooltip">
      <a v-if="item.external" :href="item.url" class="relative flex items-center gap-4" target="_blank">
        <component :is="item.icon" />
        <span>{{ item.title }}</span>
      </a>
      <router-link v-else :to="item.url" class="relative flex items-center gap-4">
        <component :is="item.icon" />
        <!-- Only while collapsed to icons, where the count badge below is hidden. Kept before
             the title: the button truncates its last span. -->
        <span
          v-if="item.badge"
          aria-hidden="true"
          class="pointer-events-none absolute top-1 right-1 hidden size-2 rounded-full ring-2 ring-sidebar group-data-[collapsible=icon]:block"
          :class="info ? 'bg-primary' : 'bg-destructive'"
        />
        <span>{{ item.title }}</span>
      </router-link>
    </SidebarMenuButton>
    <SidebarMenuBadge
      v-if="item.badge"
      :class="info ? 'bg-primary text-primary-foreground' : 'bg-destructive text-destructive-foreground'"
    >
      {{ item.badge }}
    </SidebarMenuBadge>
  </SidebarMenuItem>
</template>
