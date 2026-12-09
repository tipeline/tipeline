<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { FolderOpen, Globe, ShieldAlert, ShieldCheck, Terminal } from 'lucide-vue-next';
import {
  describePluginPermissions,
  type PluginPermissionItem,
  type PluginPermissions,
} from '@tipeline/utils';

/**
 * What a plugin declares it can do (plugin-permissions.md), in plain words. `null`: it
 * declares nothing, so it has full access, shown as a warning. `added`: what an update asks
 * for beyond the installed version, listed instead of a full declaration.
 */
const props = withDefaults(
  defineProps<{
    permissions?: PluginPermissions | null;
    added?: Array<PluginPermissionItem | { kind: 'undeclared' }>;
    compact?: boolean;
    title?: string;
  }>(),
  { permissions: undefined, added: undefined, compact: false, title: undefined }
);
const { t } = useI18n();

const items = computed<Array<PluginPermissionItem | { kind: 'undeclared' }>>(() => {
  if (props.added) return props.added;
  if (props.permissions === null) return [{ kind: 'undeclared' }];
  return props.permissions ? describePluginPermissions(props.permissions) : [];
});

function text(item: PluginPermissionItem | { kind: 'undeclared' }): string {
  switch (item.kind) {
    case 'network':
      return t('plugins.permissions.network', { hosts: item.hosts.join(', ') });
    case 'networkWorkflow':
      return t('plugins.permissions.networkWorkflow');
    case 'networkAny':
      return t('plugins.permissions.networkAny');
    case 'files':
      return t(`plugins.permissions.files.${item.access}`);
    case 'programs':
      return t('plugins.permissions.programs');
    case 'nothing':
      return t('plugins.permissions.nothing');
    case 'undeclared':
      return t('plugins.permissions.undeclared');
  }
}
const icon = (kind: string) =>
  kind === 'network' || kind === 'networkAny' || kind === 'networkWorkflow'
    ? Globe
    : kind === 'files'
      ? FolderOpen
      : kind === 'programs'
        ? Terminal
        : kind === 'undeclared'
          ? ShieldAlert
          : ShieldCheck;
</script>

<template>
  <div v-if="items.length" :class="compact ? 'space-y-0.5' : 'space-y-1'" data-testid="plugin-permissions">
    <p v-if="title" class="text-xs font-medium text-muted-foreground">{{ title }}</p>
    <p
      v-for="(item, index) in items"
      :key="index"
      class="flex items-start gap-1.5"
      :class="[
        compact ? 'text-[11px]' : 'text-xs',
        item.kind === 'undeclared' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground',
      ]"
      data-testid="plugin-permission"
    >
      <component :is="icon(item.kind)" :class="compact ? 'w-3 h-3 mt-px' : 'w-3.5 h-3.5 mt-0.5'" class="shrink-0" />
      <span class="min-w-0 wrap-anywhere">{{ text(item) }}</span>
    </p>
  </div>
</template>
