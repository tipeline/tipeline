<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { SEND } from '@/ipc-channels';
import { invokeCore } from '@/utils/invoke';
import { capabilityKey } from '@/utils/capabilities';
import type { Capability } from '@tipeline/schemas';

/** Mirrors PolicyStatus in apps/core/src/policy/OrganizationPolicy.ts. */
interface PolicyStatus {
  state: 'none' | 'active' | 'invalid';
  path: string;
  problem?: string;
  rules: {
    hubs?: { allow?: string[]; requireSigned?: boolean };
    plugins?: {
      allow?: string[];
      deny?: string[];
      allowUndeclared?: boolean;
      allowPrograms?: boolean;
      maxFiles?: false | 'workflow' | 'read' | 'write';
      allowAnyNetwork?: boolean;
    };
    workflows?: { deny?: Capability[] };
    updates?: { automatic?: boolean };
    assistant?: { enabled?: boolean };
  };
}

const { t } = useI18n();
const status = ref<PolicyStatus | null>(null);
const failed = ref(false);

onMounted(async () => {
  try {
    status.value = await invokeCore<PolicyStatus>(SEND.POLICY_STATUS);
  } catch {
    failed.value = true;
  }
});

/** Each rule the policy sets, as a label and a value, in the order people look for them. */
const rows = computed(() => {
  const rules = status.value?.rules ?? {};
  const out: { label: string; value: string }[] = [];
  const list = (items?: string[]) => (items?.length ? items.join(', ') : t('settings.policy.none'));
  const allowed = (value?: boolean) => t(value ? 'settings.policy.allowed' : 'settings.policy.notAllowed');
  if (rules.hubs?.allow) out.push({ label: t('settings.policy.rules.hubsAllow'), value: list(rules.hubs.allow) });
  if (rules.hubs?.requireSigned !== undefined) {
    out.push({ label: t('settings.policy.rules.hubsSigned'), value: t(rules.hubs.requireSigned ? 'settings.policy.yes' : 'settings.policy.no') });
  }
  if (rules.plugins?.allow) out.push({ label: t('settings.policy.rules.pluginsAllow'), value: list(rules.plugins.allow) });
  if (rules.plugins?.deny?.length) out.push({ label: t('settings.policy.rules.pluginsDeny'), value: list(rules.plugins.deny) });
  if (rules.plugins?.allowUndeclared !== undefined) {
    out.push({ label: t('settings.policy.rules.pluginsUndeclared'), value: allowed(rules.plugins.allowUndeclared) });
  }
  if (rules.plugins?.allowPrograms !== undefined) {
    out.push({ label: t('settings.policy.rules.pluginsPrograms'), value: allowed(rules.plugins.allowPrograms) });
  }
  if (rules.plugins?.maxFiles !== undefined) {
    out.push({ label: t('settings.policy.rules.pluginsFiles'), value: t(`settings.policy.files.${String(rules.plugins.maxFiles)}`) });
  }
  if (rules.plugins?.allowAnyNetwork !== undefined) {
    out.push({ label: t('settings.policy.rules.pluginsAnyNetwork'), value: allowed(rules.plugins.allowAnyNetwork) });
  }
  if (rules.workflows?.deny?.length) {
    out.push({
      label: t('settings.policy.rules.workflowsDeny'),
      value: rules.workflows.deny.map((c) => t(`capabilities.label.${capabilityKey(c)}`)).join(', '),
    });
  }
  if (rules.updates?.automatic !== undefined) {
    out.push({ label: t('settings.policy.rules.updates'), value: t(rules.updates.automatic ? 'settings.policy.on' : 'settings.policy.updatesOff') });
  }
  if (rules.assistant?.enabled !== undefined) {
    out.push({ label: t('settings.policy.rules.assistant'), value: t(rules.assistant.enabled ? 'settings.policy.on' : 'settings.policy.off') });
  }
  return out;
});
</script>

<template>
  <section class="space-y-6">
    <div>
      <div class="text-sm font-medium">{{ t('settings.policy.title') }}</div>
      <div class="text-xs text-muted-foreground mt-0.5">{{ t('settings.policy.description') }}</div>
    </div>

    <p v-if="failed" class="text-sm text-muted-foreground m-0">{{ t('settings.policy.unavailable') }}</p>

    <template v-else-if="status">
      <div v-if="status.state === 'none'" class="rounded-lg border px-4 py-3 text-sm">
        {{ t('settings.policy.noPolicy') }}
        <div class="text-xs text-muted-foreground mt-1 break-all">{{ t('settings.policy.where', { path: status.path }) }}</div>
      </div>

      <template v-else>
        <div
          v-if="status.state === 'invalid'"
          class="rounded-lg border border-destructive/50 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          {{ status.problem }} {{ t('settings.policy.strict') }}
        </div>
        <div v-else class="text-xs text-muted-foreground break-all">{{ t('settings.policy.setIn', { path: status.path }) }}</div>

        <div class="rounded-lg border divide-y">
          <div v-for="row in rows" :key="row.label" class="flex items-start justify-between gap-4 px-4 py-3">
            <span class="text-sm">{{ row.label }}</span>
            <span class="text-sm text-muted-foreground text-right break-all">{{ row.value }}</span>
          </div>
          <div v-if="!rows.length" class="px-4 py-3 text-sm text-muted-foreground">{{ t('settings.policy.noRules') }}</div>
        </div>
      </template>
    </template>
  </section>
</template>
