<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-vue-next';
import type { PluginPermissions } from '@tipeline/utils';
import PluginPermissionsList from '@/components/plugins/PluginPermissionsList.vue';

/**
 * Which plugin a workflow will use, when there's a choice: the hubs that offer a plugin
 * it needs, or (when several are installed) the installed ones. Each shows where it comes
 * from, its version and author, and whether that hub signs its items; the workflow's own
 * hub comes first and is preselected (Core orders them). The value is the plugin's key
 * (`tipeline/gmail`). With a single option it only says where the plugin comes from.
 */
export interface PluginOffer {
  /** The hub to install it from; empty for an installed plugin. */
  hubId: string;
  /** Where it comes from: the hub's name, or "added by hand". */
  hubName: string;
  identifier: string;
  name: string;
  key: string;
  version?: string;
  author?: string;
  /** Whether the hub signs its items; absent for an installed plugin. */
  signed?: boolean;
  sameHub?: boolean;
  /** Already installed: picking it uses it, nothing is installed. */
  installed?: boolean;
  /** What it declares it needs (null: nothing declared, full access); absent when unknown. */
  permissions?: PluginPermissions | null;
}

/** An installed plugin a workflow will use (Core's PluginUse). */
export interface PluginUse {
  group: string;
  key: string;
  pluginName: string;
  pluginIdentifier: string;
  sourceHubName?: string;
  sameHub: boolean;
}

/** `readonly`: only lists the options (the item drawer); nothing to select. */
defineProps<{ offers: PluginOffer[]; group: string; disabled?: boolean; readonly?: boolean }>();
const selected = defineModel<string>({ required: true });
const { t } = useI18n();
</script>

<template>
  <div class="space-y-1" data-testid="plugin-offers">
    <p class="text-xs text-muted-foreground">
      {{
        readonly
          ? t('hub.plugins.options')
          : offers.length > 1
            ? t('hub.plugins.chooseFrom', { count: offers.length })
            : t('hub.plugins.comesFrom')
      }}
    </p>
    <label
      v-for="offer in offers"
      :key="offer.key"
      class="flex items-start gap-2 rounded border px-2 py-1.5 text-xs"
      :class="[
        offers.length > 1 && !readonly ? 'cursor-pointer' : '',
        selected === offer.key && !readonly ? 'border-primary/50 bg-primary/5' : 'border-border',
      ]"
      data-testid="plugin-offer"
    >
      <input
        v-if="offers.length > 1 && !readonly"
        v-model="selected"
        type="radio"
        class="mt-0.5"
        :name="`plugin-offer-${group}`"
        :value="offer.key"
        :disabled="disabled"
      />
      <span class="min-w-0 flex-1 space-y-0.5">
        <span class="flex flex-wrap items-center gap-x-1.5">
          <span class="font-medium">{{ offer.hubName }}</span>
          <span class="text-muted-foreground">
            {{ offer.name }}<template v-if="offer.version"> {{ offer.version }}</template>
            <template v-if="offer.author"> · {{ t('hub.plugins.offerBy', { author: offer.author }) }}</template>
          </span>
          <span v-if="offer.installed" class="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            {{ t('hub.plugins.offerInstalled') }}
          </span>
          <span v-if="offer.signed" class="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
            <ShieldCheck class="w-3 h-3" /> {{ t('hub.plugins.offerSigned') }}
          </span>
          <span v-else-if="offer.signed === false" class="inline-flex items-center gap-0.5 text-muted-foreground">
            <ShieldOff class="w-3 h-3" /> {{ t('hub.plugins.offerNotSigned') }}
          </span>
        </span>
        <span
          class="block"
          :class="offer.sameHub ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400'"
        >
          {{ offer.sameHub ? t('hub.plugins.offerSameHub') : t('hub.plugins.offerOtherHub') }}
        </span>
        <!-- Installed or not, what it can do decides which one to pick. -->
        <PluginPermissionsList v-if="offer.permissions !== undefined" :permissions="offer.permissions" compact />
        <!-- The hub lists no permissions (a version from before they existed): say so, don't stay silent. -->
        <span
          v-else-if="!offer.installed"
          class="flex items-start gap-1.5 text-[11px] text-amber-700 dark:text-amber-400"
          data-testid="plugin-offer-permissions-unlisted"
        >
          <ShieldAlert class="w-3 h-3 mt-px shrink-0" />
          <span class="min-w-0 wrap-anywhere">{{ t('hub.plugins.offerPermissionsUnlisted') }}</span>
        </span>
      </span>
    </label>
  </div>
</template>
