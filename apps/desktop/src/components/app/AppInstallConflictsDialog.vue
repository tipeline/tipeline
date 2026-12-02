<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { TriangleAlert } from 'lucide-vue-next';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { format } from 'date-fns';
import { TZDate } from '@date-fns/tz';
import { useTimezone } from '@/composables/useTimezone';
import type { InstallMatch } from '@/components/task/InstallExistingDialog.vue';

/** What installing an app file would duplicate (Core.appInstallCheck). */
export interface AppInstallCheck {
  app: {
    name: string;
    matches: { identifier: string; name: string; version: string | null; createdAt: string | null }[];
  };
  workflows: {
    alias: string;
    file: string;
    name: string;
    version: string | null;
    /** The installed workflow that is the same: reused without asking. */
    reuse: string | null;
    matches: InstallMatch[];
  }[];
}

/** The answers, as Core.appInstall takes them. */
export interface AppInstallChoices {
  app?: 'copy' | { replace: string };
  workflows?: Record<string, 'copy' | { use: string } | { replace: string }>;
}

// Shown when an app file looks already installed: for the app, replace the installed one
// or install a new app; for each bundled workflow that isn't the same as an installed one,
// use the installed one, replace it with the file's version, or install a copy.
const props = defineProps<{ fileName: string; check: AppInstallCheck; busy?: boolean }>();
const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{ install: [choices: AppInstallChoices] }>();

const { t } = useI18n();

const asked = computed(() => props.check.workflows.filter((w) => !w.reuse && w.matches.length > 0));
// Already installed exactly as in the file: used by default, a copy only if asked for.
const same = computed(() => props.check.workflows.filter((w) => w.reuse));

// Values are `copy`, `replace:<id>` or `use:<id>`.
const appChoice = ref('copy');
const workflowChoices = ref<Record<string, string>>({});

watch(
  () => [open.value, props.check] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    // Defaults avoid a duplicate: replace the app, keep the installed workflows as they are.
    const app = props.check.app.matches[0];
    appChoice.value = app ? `replace:${app.identifier}` : 'copy';
    workflowChoices.value = Object.fromEntries([
      ...asked.value.map((w) => [w.alias, `use:${w.matches[0].identifier}`]),
      ...same.value.map((w) => [w.alias, `use:${w.reuse}`]),
    ]);
  },
  { immediate: true }
);

const statusOf = (match: InstallMatch) => {
  if (match.sameFile) return match.edited ? t('tasks.installExisting.sameFileEdited') : t('tasks.installExisting.sameFile');
  if (match.edited === null) return t('tasks.installExisting.sameNameMadeHere');
  return match.edited ? t('tasks.installExisting.sameNameEdited') : t('tasks.installExisting.sameNameOtherFile');
};
const label = (item: { name: string; version: string | null }) =>
  item.version ? `${item.name} v${item.version}` : item.name;

// Two installed with the same name are told apart by when each was installed.
// The database stores UTC without a zone, so one is added before reading it.
const { appTimezone } = useTimezone();
const installedOn = (createdAt: string | null | undefined) => {
  if (!createdAt) return '';
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(createdAt) ? createdAt : `${createdAt.replace(' ', 'T')}Z`;
  try {
    return format(new TZDate(new Date(iso), appTimezone.value), 'MMM d, yyyy HH:mm');
  } catch {
    return createdAt;
  }
};

const toChoice = (value: string) => {
  if (value === 'copy') return 'copy' as const;
  const [kind, identifier] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
  return kind === 'use' ? { use: identifier } : { replace: identifier };
};

function install() {
  emit('install', {
    // The app's values are only `copy` and `replace:<id>`.
    ...(props.check.app.matches.length ? { app: toChoice(appChoice.value) as AppInstallChoices['app'] } : {}),
    workflows: Object.fromEntries(
      Object.entries(workflowChoices.value).map(([alias, value]) => [alias, toChoice(value)])
    ) as AppInstallChoices['workflows'],
  });
}
</script>

<template>
  <AlertDialog v-model:open="open">
    <AlertDialogContent class="max-h-[85vh] flex flex-col">
      <AlertDialogHeader>
        <AlertDialogTitle>{{ t('apps.installExisting.title') }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ t('apps.installExisting.description', { file: fileName }) }}
        </AlertDialogDescription>
      </AlertDialogHeader>

      <div class="min-h-0 overflow-y-auto scroll-fade space-y-4">
        <section v-if="check.app.matches.length" class="space-y-1.5">
          <h3 class="text-sm font-medium">{{ t('apps.installExisting.appHeading', { name: check.app.name }) }}</h3>
          <RadioGroup v-model="appChoice" class="rounded-md border divide-y gap-0">
            <label
              v-for="match in check.app.matches"
              :key="match.identifier"
              class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50"
            >
              <RadioGroupItem :value="`replace:${match.identifier}`" class="mt-0.5" />
              <div class="min-w-0">
                <div class="truncate">
                  {{
                    check.app.matches.length > 1
                      ? t('apps.installExisting.replaceAppNamed', { date: installedOn(match.createdAt) })
                      : t('apps.installExisting.replaceApp')
                  }}
                </div>
                <p class="text-xs text-muted-foreground">{{ t('apps.installExisting.replaceAppHint') }}</p>
              </div>
            </label>
            <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
              <RadioGroupItem value="copy" class="mt-0.5" />
              <div class="min-w-0">
                <div>{{ t('apps.installExisting.newApp') }}</div>
                <p class="text-xs text-muted-foreground">{{ t('apps.installExisting.newAppHint') }}</p>
              </div>
            </label>
          </RadioGroup>
        </section>

        <section v-for="workflow in asked" :key="workflow.alias" class="space-y-1.5">
          <h3 class="text-sm font-medium truncate">
            {{ t('apps.installExisting.workflowHeading', { name: label(workflow) }) }}
          </h3>
          <RadioGroup v-model="workflowChoices[workflow.alias]" class="rounded-md border divide-y gap-0">
            <template v-for="match in workflow.matches" :key="match.identifier">
              <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
                <RadioGroupItem :value="`use:${match.identifier}`" class="mt-0.5" />
                <div class="min-w-0">
                  <div class="truncate">
                    {{
                      workflow.matches.length > 1
                        ? t('apps.installExisting.useNamed', { date: installedOn(match.createdAt) })
                        : t('apps.installExisting.use')
                    }}
                  </div>
                  <p class="text-xs text-muted-foreground flex items-center gap-1">
                    <TriangleAlert v-if="match.edited" class="w-3 h-3 shrink-0 text-amber-600 dark:text-amber-400" />
                    {{ statusOf(match) }}. {{ t('apps.installExisting.useHint') }}
                  </p>
                </div>
              </label>
              <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
                <RadioGroupItem :value="`replace:${match.identifier}`" class="mt-0.5" />
                <div class="min-w-0">
                  <div class="truncate">
                    {{
                      workflow.matches.length > 1
                        ? t('apps.installExisting.replaceNamed', { date: installedOn(match.createdAt) })
                        : t('apps.installExisting.replace')
                    }}
                  </div>
                  <p class="text-xs text-muted-foreground">
                    {{
                      match.edited !== false
                        ? t('tasks.installExisting.replaceLosesEdits')
                        : t('tasks.installExisting.replaceKeeps')
                    }}
                  </p>
                </div>
              </label>
            </template>
            <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
              <RadioGroupItem value="copy" class="mt-0.5" />
              <div class="min-w-0">
                <div>{{ t('apps.installExisting.copy') }}</div>
                <p class="text-xs text-muted-foreground">{{ t('apps.installExisting.copyHint') }}</p>
              </div>
            </label>
          </RadioGroup>
        </section>

        <section v-for="workflow in same" :key="workflow.alias" class="space-y-1.5">
          <h3 class="text-sm font-medium truncate">
            {{ t('apps.installExisting.workflowHeading', { name: label(workflow) }) }}
          </h3>
          <RadioGroup v-model="workflowChoices[workflow.alias]" class="rounded-md border divide-y gap-0">
            <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
              <RadioGroupItem :value="`use:${workflow.reuse}`" class="mt-0.5" />
              <div class="min-w-0">
                <div>{{ t('apps.installExisting.use') }}</div>
                <p class="text-xs text-muted-foreground">{{ t('apps.installExisting.sameHint') }}</p>
              </div>
            </label>
            <label class="flex items-start gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-accent/50">
              <RadioGroupItem value="copy" class="mt-0.5" />
              <div class="min-w-0">
                <div>{{ t('apps.installExisting.copy') }}</div>
                <p class="text-xs text-muted-foreground">{{ t('apps.installExisting.copyHint') }}</p>
              </div>
            </label>
          </RadioGroup>
        </section>
      </div>

      <AlertDialogFooter>
        <AlertDialogCancel :disabled="busy">{{ t('common.cancel') }}</AlertDialogCancel>
        <Button :disabled="busy" @click="install">{{ t('apps.installExisting.install') }}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
