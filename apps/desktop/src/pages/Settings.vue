<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useResizeObserver } from '@vueuse/core';
import { ChevronDown } from 'lucide-vue-next';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Page from '@/components/Page.vue';
import { cn } from '@/lib/utils';

const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();
const tab = ref('SettingsAppearance');

watch(
  () => route.name,
  (newName) => {
    if (typeof newName === 'string' && tab.value !== newName) {
      tab.value = newName;
    }
  },
  { immediate: true }
);

watch(tab, (newTab) => {
  if (newTab !== route.name) {
    router.push({ name: newTab });
  }
});

const tabs = computed(() => [
  { value: 'SettingsAppearance', label: t('settings.appearance.title') },
  { value: 'SettingsDefaults', label: t('settings.defaults.title') },
  { value: 'SettingsEnvironment', label: t('settings.environment.title') },
  { value: 'SettingsSecretVaults', label: t('settings.secretVaults.title') },
  { value: 'SettingsAgent', label: t('settings.agent.title') },
  { value: 'SettingsBackup', label: t('settings.backup.title') },
  { value: 'SettingsHubs', label: t('settings.hubs.title') },
  { value: 'SettingsRunHistory', label: t('runHistory.title') },
  { value: 'SettingsCache', label: t('cache.settings.title') },
  { value: 'SettingsShortcuts', label: t('settings.shortcuts.title') },
  { value: 'SettingsPolicy', label: t('settings.policy.title') },
  { value: 'SettingsAbout', label: t('settings.about.title') },
]);

// All twelve tabs don't fit a narrow page (smallest window with the sidebar and the Assistant
// open): the ones that don't fit go into a "More" menu at the end of the row. An invisible copy
// of the row measures each tab, so the split follows the real label widths in every language.
const TAB_CLASS =
  'inline-flex h-full shrink-0 items-center justify-center gap-1.5 border-b-2 border-transparent px-3 py-1 text-sm font-medium whitespace-nowrap';
const rowEl = ref<HTMLElement | null>(null);
const measureEl = ref<HTMLElement | null>(null);
const visibleCount = ref(tabs.value.length);

function fitTabs() {
  if (!rowEl.value || !measureEl.value) return;
  const widths = Array.from(measureEl.value.children).map(
    (el) => (el as HTMLElement).offsetWidth
  );
  const chevronWidth = widths.pop() ?? 0; // last two children: the More button's label and chevron
  const moreWidth = widths.pop() ?? 0;
  const available = rowEl.value.clientWidth;
  const sum = (count: number) =>
    widths.slice(0, count).reduce((total, w) => total + w, 0);
  if (sum(widths.length) <= available) {
    visibleCount.value = widths.length;
    return;
  }
  // Keep as many tabs as fit next to the More button, which shows the open tab's name when
  // that tab is in the menu.
  const activeIndex = tabs.value.findIndex((item) => item.value === tab.value);
  let count = widths.length - 1;
  while (count > 0) {
    const label = activeIndex >= count ? widths[activeIndex] : moreWidth;
    if (sum(count) + label + chevronWidth <= available) break;
    count--;
  }
  visibleCount.value = count;
}

useResizeObserver(rowEl, fitTabs);
onMounted(() => document.fonts?.ready.then(fitTabs));
watch([locale, tab], () => nextTick(fitTabs));

const visibleTabs = computed(() => tabs.value.slice(0, visibleCount.value));
const menuTabs = computed(() => tabs.value.slice(visibleCount.value));
const activeMenuTab = computed(() =>
  menuTabs.value.find((item) => item.value === tab.value)
);
</script>

<template>
  <Page scrollable>
    <template #title>{{ t('settings.title') }}</template>
    <template #content>
      <!-- The tab row takes the page's full width; the settings below keep their narrow column -->
      <Tabs v-model="tab" class="mb-6">
        <div ref="rowEl" class="relative min-w-0">
          <div
            ref="measureEl"
            aria-hidden="true"
            class="pointer-events-none invisible absolute top-0 left-0 flex h-0 overflow-hidden"
          >
            <span v-for="item in tabs" :key="item.value" :class="TAB_CLASS">{{
              item.label
            }}</span>
            <span :class="TAB_CLASS">{{ t('settings.moreTabs') }}</span>
            <span class="inline-flex shrink-0 items-center pl-1.5"
              ><ChevronDown class="size-4"
            /></span>
          </div>
          <TabsList>
            <TabsTrigger
              v-for="item in visibleTabs"
              :key="item.value"
              :value="item.value"
            >
              {{ item.label }}
            </TabsTrigger>
            <DropdownMenu v-if="menuTabs.length">
              <DropdownMenuTrigger as-child>
                <button
                  type="button"
                  :class="
                    cn(
                      TAB_CLASS,
                      'transition-colors hover:text-foreground focus-visible:outline-none',
                      activeMenuTab
                        ? 'text-foreground border-foreground'
                        : 'text-muted-foreground'
                    )
                  "
                >
                  {{
                    activeMenuTab ? activeMenuTab.label : t('settings.moreTabs')
                  }}
                  <ChevronDown class="size-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  v-for="item in menuTabs"
                  :key="item.value"
                  :class="
                    item.value === tab ? 'font-medium text-foreground' : ''
                  "
                  @select="tab = item.value"
                >
                  {{ item.label }}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </TabsList>
        </div>
      </Tabs>
      <div class="max-w-2xl">
        <RouterView />
      </div>
    </template>
  </Page>
</template>
