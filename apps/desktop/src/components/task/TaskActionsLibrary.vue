<script setup>
import { ref, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  SidebarProvider,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
} from '@/components/ui/sidebar';
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ChevronRight, History } from 'lucide-vue-next';
import { useLocalStorage } from '@vueuse/core';
import DraggableSubMenu from '@/components/task/DraggableSubMenu.vue';
import { useIcon } from '@/composables/useIcon';
import { useRememberedChoice } from '@/composables/useRememberedChoice';
import { useRecentActions } from '@/composables/useRecentActions';
const { getIconComponent } = useIcon();
const { t } = useI18n();

const props = defineProps({
  menuItems: {
    type: Array,
    required: true,
    default: () => [],
  },
});

// Adds the action as a new step at the end of the workflow (the parent decides how).
const emit = defineEmits(['add']);

const query = ref('');
const searchInputRef = ref(null);

defineExpose({
  focusSearch: () => searchInputRef.value?.focus(),
});

const isFiltering = computed(() => query.value.trim().length > 0);

// ---- what the list shows when not searching: All, Core or Plugins (remembered)
const SCOPES = ['all', 'core', 'plugins'];
const storedScope = useRememberedChoice('actionsScope', SCOPES, 'all', 'builder');
const coreGroups = computed(() => props.menuItems.filter((item) => !item.isPlugin));
const pluginGroups = computed(() => props.menuItems.filter((item) => item.isPlugin));
const hasPlugins = computed(() => pluginGroups.value.length > 0);
// With no plugins there is nothing to switch between, so the list is everything.
const scope = computed({
  get: () => (hasPlugins.value ? storedScope.value : 'all'),
  set: (value) => {
    storedScope.value = value;
  },
});
const scopeOptions = computed(() => [
  { value: 'all', label: t('actionsLibrary.scope.all'), count: props.menuItems.length },
  { value: 'core', label: t('actionsLibrary.scope.core'), count: coreGroups.value.length },
  { value: 'plugins', label: t('actionsLibrary.scope.plugins'), count: pluginGroups.value.length },
]);
const listRef = ref(null);
function setScope(value) {
  scope.value = value;
  if (listRef.value) listRef.value.scrollTop = 0;
}
const visibleGroups = computed(() => {
  if (scope.value === 'core') return coreGroups.value;
  if (scope.value === 'plugins') return pluginGroups.value;
  return props.menuItems;
});

// ---- the Recent group: the last actions added, as they are in the library now
// (an action from a plugin that was since turned off drops out)
const RECENT_ID = '__recent';
const { recentActions } = useRecentActions();
const recentItems = computed(() => {
  const list = Array.isArray(recentActions.value) ? recentActions.value : [];
  return list
    .map(({ group, name }) =>
      props.menuItems.find((item) => item.id === group)?.children?.find((child) => child.name === name)
    )
    .filter(Boolean);
});

// ---- which groups are open, kept for the next time the builder opens
const openGroups = useLocalStorage('tipeline:builder:openActionGroups', [RECENT_ID]);
const isOpen = (id) => Array.isArray(openGroups.value) && openGroups.value.includes(id);
function setOpen(id, open) {
  const rest = (Array.isArray(openGroups.value) ? openGroups.value : []).filter((x) => x !== id);
  openGroups.value = open ? [...rest, id] : rest;
}
// Recent keeps its own state; Collapse all is about the action groups.
const openGroupCount = computed(
  () => visibleGroups.value.filter((item) => item.children && isOpen(item.id)).length
);
function collapseAll() {
  openGroups.value = isOpen(RECENT_ID) ? [RECENT_ID] : [];
}

const groupLabels = computed(() =>
  Object.fromEntries(props.menuItems.map((group) => [group.id, group.label]))
);

// One flat list while searching. An action matches on its own name, its group's
// name (so "browser" finds every browser action) or its description, ranked in
// that order; names that start with the query come first.
// Searches the groups the switch shows (Core or Plugins); the other side's matches are
// only counted, for the "N more in …" line under the results.
function searchGroups(groups) {
  const q = query.value.trim().toLowerCase();
  if (!q) return [];
  const ranked = [];
  for (const group of groups) {
    const groupMatches = group.label?.toLowerCase().includes(q);
    for (const child of group.children ?? []) {
      const label = child.label?.toLowerCase() ?? '';
      let rank = -1;
      if (label.startsWith(q)) rank = 0;
      else if (label.includes(q)) rank = 1;
      else if (groupMatches) rank = 2;
      else if (child.description?.toLowerCase().includes(q)) rank = 3;
      if (rank !== -1) ranked.push({ rank, order: ranked.length, child });
    }
  }
  return ranked.sort((a, b) => a.rank - b.rank || a.order - b.order).map((entry) => entry.child);
}
const searchResults = computed(() => searchGroups(visibleGroups.value));
const otherScope = computed(() =>
  scope.value === 'core' ? 'plugins' : scope.value === 'plugins' ? 'core' : null
);
const otherMatchCount = computed(() => {
  if (!otherScope.value || !isFiltering.value) return 0;
  return searchGroups(otherScope.value === 'core' ? coreGroups.value : pluginGroups.value).length;
});
function showAllResults() {
  scope.value = 'all';
  activeIndex.value = 0;
  searchInputRef.value?.focus();
}

// The result Enter adds. Starts on the first result for every new query.
const activeIndex = ref(0);
watch(query, () => {
  activeIndex.value = 0;
});

function addAction(child) {
  emit('add', child);
  query.value = '';
}

function onSearchKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    if (query.value) query.value = '';
    else event.target.blur();
    return;
  }
  const count = searchResults.value.length;
  if (!count) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    activeIndex.value = (activeIndex.value + 1) % count;
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    activeIndex.value = (activeIndex.value - 1 + count) % count;
  } else if (event.key === 'Enter') {
    event.preventDefault();
    addAction(searchResults.value[activeIndex.value]);
  }
}
</script>

<template>
  <div class="flex flex-col flex-1 w-full min-h-0">
    <!-- Search input - always visible at top -->
    <div class="px-1 pb-2 shrink-0">
      <div class="relative">
        <Input
          ref="searchInputRef"
          v-model="query"
          :placeholder="t('actionsLibrary.searchPlaceholder')"
          class="h-8 text-sm pr-10"
          @keydown="onSearchKeydown"
        />
        <kbd
          class="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100"
        >
          <template v-if="!isFiltering"><span class="text-xs">⌘</span>F</template>
          <template v-else>esc</template>
        </kbd>
      </div>
    </div>

    <!-- All / Core / Plugins: shown once there are plugins to switch to -->
    <div
      v-if="hasPlugins"
      class="mx-1 mb-2 flex shrink-0 items-center rounded-md border p-0.5"
      role="group"
      :aria-label="t('actionsLibrary.scope.label')"
    >
      <Button
        v-for="option in scopeOptions"
        :key="option.value"
        size="sm"
        :variant="scope === option.value ? 'secondary' : 'ghost'"
        class="h-7 flex-1 gap-1.5 px-2"
        :aria-pressed="scope === option.value"
        @click="setScope(option.value)"
      >
        {{ option.label }}
        <span class="font-mono text-[10px] tabular-nums text-muted-foreground">{{ option.count }}</span>
      </Button>
    </div>

    <!-- Actions list - scrolls independently -->
    <div ref="listRef" class="flex-1 overflow-y-auto scroll-fade min-h-0">
    <SidebarProvider class="sidebar-provider-override">
      <SidebarMenu v-if="isFiltering" class="py-1">
        <template v-if="searchResults.length">
          <div class="flex items-center gap-2 px-2 pb-1 text-xs text-muted-foreground">
            <span class="font-medium">{{ t('actionsLibrary.results', searchResults.length) }}</span>
            <span class="ml-auto">{{ t('actionsLibrary.resultsHint') }}</span>
          </div>
          <!-- Key forces DraggableSubMenu to remount when the results change -->
          <DraggableSubMenu
            :key="searchResults.map((c) => `${c.group}.${c.name}`).join(',')"
            :children="searchResults"
            results
            :query="query"
            :group-labels="groupLabels"
            :active-index="activeIndex"
            @add="addAction"
            @hover="activeIndex = $event"
          />
        </template>
        <div
          v-else
          class="px-2 py-4 text-sm text-muted-foreground text-center"
        >
          {{ t('actionsLibrary.noMatch', { query }) }}
        </div>
        <!-- Matches on the other side of the switch, one click away -->
        <button
          v-if="otherMatchCount"
          type="button"
          class="mx-2 mt-1 rounded px-1 py-1 text-left text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          data-testid="search-more"
          @click="showAllResults"
        >
          {{
            t(otherScope === 'core' ? 'actionsLibrary.moreInCore' : 'actionsLibrary.moreInPlugins', otherMatchCount)
          }}
        </button>
      </SidebarMenu>

      <SidebarMenu v-else class="py-2">
        <!-- Recent: the last actions added, with the group each one is from -->
        <Collapsible
          v-if="recentItems.length"
          :open="isOpen(RECENT_ID)"
          @update:open="setOpen(RECENT_ID, $event)"
          v-slot="{ open }"
        >
          <SidebarMenuItem>
            <CollapsibleTrigger as-child>
              <SidebarMenuButton class="w-full">
                <History class="size-4 text-primary" />
                <span class="min-w-0 flex-1 truncate">{{ t('actionsLibrary.recent') }}</span>
                <span class="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {{ recentItems.length }}
                </span>
                <ChevronRight class="size-4 transition-transform" :class="open ? 'rotate-90' : ''" />
              </SidebarMenuButton>
            </CollapsibleTrigger>
          </SidebarMenuItem>
          <CollapsibleContent>
            <DraggableSubMenu
              :key="recentItems.map((c) => `${c.group}.${c.name}`).join(',')"
              :children="recentItems"
              show-group
              :group-labels="groupLabels"
              @add="addAction"
            />
          </CollapsibleContent>
        </Collapsible>

        <template v-for="(item, index) in visibleGroups" :key="item.id || item.name">
          <!-- On All, Core and Plugins each get a heading (only needed once there are plugins) -->
          <div
            v-if="scope === 'all' && hasPlugins && (index === 0 || (item.isPlugin && !visibleGroups[index - 1]?.isPlugin))"
            class="flex items-center gap-2 px-2 pb-1"
            :class="index === 0 && !recentItems.length ? 'pt-0' : 'pt-3'"
          >
            <div class="h-px flex-1 bg-border" />
            <span class="text-xs text-muted-foreground font-medium shrink-0">
              {{ item.isPlugin ? t('actionsLibrary.plugins') : t('actionsLibrary.core') }}
            </span>
            <div class="h-px flex-1 bg-border" />
          </div>

          <SidebarMenuItem v-if="!item.children">
            <SidebarMenuButton as-child>
              <a :href="item.href || '#'" class="flex items-center gap-2">
                <component
                  v-if="item.icon"
                  :is="getIconComponent(item.icon)"
                  class="size-4"
                />
                <span>{{ item.label }}</span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>

          <Collapsible
            v-else
            :open="isOpen(item.id)"
            @update:open="setOpen(item.id, $event)"
            v-slot="{ open }"
          >
            <SidebarMenuItem>
              <CollapsibleTrigger as-child>
                <SidebarMenuButton class="w-full">
                  <component
                    v-if="item.icon"
                    :is="getIconComponent(item.icon)"
                    class="size-4"
                  />
                  <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                  <span class="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {{ item.children.length }}
                  </span>
                  <ChevronRight
                    class="size-4 transition-transform"
                    :class="open ? 'rotate-90' : ''"
                  />
                </SidebarMenuButton>
              </CollapsibleTrigger>
            </SidebarMenuItem>

            <CollapsibleContent>
              <!-- Key forces DraggableSubMenu to remount when its children change -->
              <DraggableSubMenu
                :key="item.children.map((c) => c.name).join(',')"
                :children="item.children"
                @add="addAction"
              />
            </CollapsibleContent>
          </Collapsible>
        </template>
      </SidebarMenu>
    </SidebarProvider>
    </div>

    <div
      v-if="!isFiltering && openGroupCount > 0"
      class="flex shrink-0 items-center gap-2 border-t px-2 pt-1.5 text-xs text-muted-foreground"
    >
      <span class="min-w-0 flex-1 truncate">{{ t('actionsLibrary.groupsOpen', openGroupCount) }}</span>
      <button
        type="button"
        class="shrink-0 rounded px-1 py-0.5 text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        @click="collapseAll"
      >
        {{ t('actionsLibrary.collapseAll') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
:deep(.sidebar-provider-override [data-slot='sidebar-wrapper']) {
  min-height: auto !important;
}

:deep([data-slot='sidebar-wrapper']) {
  min-height: auto !important;
}
</style>
