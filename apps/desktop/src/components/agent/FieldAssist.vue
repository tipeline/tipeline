<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, provide, ref, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFieldValue, useFormValues, useSetFieldValue } from 'vee-validate';
import { ArrowUpIcon, CheckIcon, Loader2Icon, XIcon } from 'lucide-vue-next';
import { fieldEditText, fieldEditValue, withContext, type FieldEditKind } from '@tipeline/agent/field-value';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/sonner';
import VersionDiff from '@/components/task/VersionDiff.vue';
import { useAgentStore } from '@/store/agentStore';
import { useConnectionStore } from '@/store/connectionStore';
import { appliedFieldValue, FIELD_ASSIST, FIELD_ASSIST_PANEL, kindOfValue, maskedFieldText, maskedStep, type AssistStep } from '@/utils/fieldAssist';

/**
 * Around a code or text field of a step: a one-line request rewrites just that field. The field
 * places the sparkle that opens it (FieldAssistButton) among its own buttons.
 * The change shows as a diff under the field, to apply or discard; nothing is saved until the
 * step is.
 */
const props = defineProps<{
  fieldName: string;
  label: string;
  description?: string;
  kind: FieldEditKind;
  disabled?: boolean;
}>();

const { t, locale } = useI18n();
const agentStore = useAgentStore();
const connectionStore = useConnectionStore();
const assist = inject(FIELD_ASSIST)!;
const formValues = useFormValues();
const fieldValue = useFieldValue<unknown>(() => props.fieldName);
const setFieldValue = useSetFieldValue<unknown>(() => props.fieldName);
// A script's variables come in through the step's Context, so a rewrite can add to it.
const contextValue = useFieldValue<unknown>('context');
const setContextValue = useSetFieldValue<unknown>('context');

// Once a provider is set up. Its model calls go out from this computer with this computer's
// key, so not on a Server workspace.
const available = computed(() => agentStore.configured && !connectionStore.isRemote && !props.disabled);

interface Rewrite {
  prompt: string;
  /** The kind it was written as: a body can go from text to JSON meanwhile. */
  kind: FieldEditKind;
  /** The field's text when it was asked. */
  before: string;
  /** Missing when the field alone can't do it: `note` says why. */
  text?: string;
  note: string;
  /** What the script needs added to the step's Context, by key. */
  context: Record<string, string>;
}

const open = ref(false);
const prompt = ref('');
const thinking = ref(false);
const error = ref('');
const rewrite = ref<Rewrite | null>(null);
/** After Apply: what Undo puts back, while the field still holds what was applied. */
const applied = ref<{ previous: unknown; now: string; context?: { previous: unknown; now: string } } | null>(null);

const root = ref<HTMLElement | null>(null);

const copy = <T,>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
function currentStep(): AssistStep {
  return { ...assist.step.value!, params: copy(formValues.value ?? {}) };
}
const currentText = computed(() => maskedFieldText(currentStep(), props.fieldName));

/** Edited since the request: applying would lose that edit. */
const stale = computed(() => !!rewrite.value && rewrite.value.before !== currentText.value);
const unchanged = computed(() => rewrite.value?.text !== undefined && rewrite.value.text === rewrite.value.before);
const needsContext = computed(() => Object.keys(rewrite.value?.context ?? {}).length > 0);
/** Context with the script's new entries; null when there are none, or it holds a variable. */
const nextContext = computed(() => (needsContext.value ? withContext(contextValue.value, rewrite.value!.context) : null));
const canApply = computed(() => rewrite.value?.text !== undefined && (!unchanged.value || !!nextContext.value));
const canUndo = computed(
  () =>
    !!applied.value &&
    applied.value.now === JSON.stringify(fieldValue.value) &&
    (!applied.value.context || applied.value.context.now === JSON.stringify(contextValue.value))
);

const panel = ref<HTMLElement | null>(null);
/** A tall field leaves the panel, or its diff, below the visible part of the window. */
async function showPanel() {
  await nextTick();
  panel.value?.scrollIntoView?.({ block: 'nearest' });
}

async function focusPrompt() {
  await showPanel();
  panel.value?.querySelector<HTMLInputElement>('[data-field-assist-prompt]')?.focus();
}

function toggle() {
  if (open.value) return close();
  open.value = true;
  void focusPrompt();
}

// Bumped to drop an answer that's still on its way: canceled, closed or asked again.
let asked = 0;
function stop() {
  asked++;
  thinking.value = false;
}
onBeforeUnmount(stop);

function close() {
  stop();
  open.value = false;
  rewrite.value = null;
  applied.value = null;
  error.value = '';
  prompt.value = '';
  // Behind the full-size editor when that's open.
  if (!host.value) root.value?.querySelector<HTMLElement>('[data-testid="field-assist-open"]')?.focus();
}

// The full-size editor has its own sparkle and shows this same panel, so a request or a
// change on screen goes along when it opens and closes.
const host = shallowRef<HTMLElement | null>(null);
provide(FIELD_ASSIST_PANEL, { available, label: computed(() => props.label), open, toggle, host });

async function ask(text = prompt.value.trim()) {
  if (!text || thinking.value) return;
  const step = maskedStep(currentStep());
  const before = currentText.value;
  const kind = kindOfValue(props.kind, step.params[props.fieldName]);
  // A follow-up builds on the change on screen, unless the field was edited since.
  const waiting = rewrite.value;
  const pending =
    waiting?.text !== undefined && !stale.value && waiting.kind === kind ? { prompt: waiting.prompt, value: waiting.text } : undefined;

  const id = ++asked;
  thinking.value = true;
  error.value = '';
  applied.value = null;
  try {
    const result = await agentStore.editField({
      prompt: text,
      kind,
      step,
      field: { name: props.fieldName, label: props.label, description: props.description },
      value: before,
      variables: assist.variables.value,
      pending,
      language: new Intl.DisplayNames(['en'], { type: 'language' }).of(locale.value),
    });
    if (id !== asked || !result) return;
    rewrite.value = {
      prompt: pending ? `${pending.prompt}; ${text}` : text,
      kind,
      before,
      // Laid out like the field shows JSON, so the diff has only what changed.
      text: result.value === undefined ? undefined : fieldEditText(fieldEditValue(kind, result.value)),
      note: result.note,
      // A follow-up may not repeat what the change on screen already needed.
      context: Object.fromEntries(
        Object.entries({ ...(pending ? waiting?.context : {}), ...result.context }).filter(([key]) => result.value?.includes(key))
      ),
    };
    prompt.value = '';
    void focusPrompt();
  } catch (reason: any) {
    if (id !== asked) return;
    error.value = reason?.message ?? String(reason);
    void showPanel();
  } finally {
    if (id === asked) thinking.value = false;
  }
}

function askAgain() {
  const text = rewrite.value?.prompt;
  rewrite.value = null;
  void ask(text);
}

function apply() {
  const { text, kind } = rewrite.value ?? {};
  if (text === undefined || !kind || stale.value) return;
  const next = appliedFieldValue(currentStep(), props.fieldName, kind, text);
  if (!next) {
    toast.error(t('agent.change.hiddenMoved'));
    return;
  }
  const previous = copy(fieldValue.value);
  const context = nextContext.value && { previous: copy(contextValue.value), now: JSON.stringify(nextContext.value) };
  if (context) setContextValue(copy(nextContext.value));
  setFieldValue(next.value);
  applied.value = { previous, now: JSON.stringify(next.value), ...(context ? { context } : {}) };
  rewrite.value = null;
}

function discard() {
  rewrite.value = null;
  void focusPrompt();
}

function undo() {
  if (!applied.value) return;
  setFieldValue(applied.value.previous);
  if (applied.value.context) setContextValue(applied.value.context.previous);
  applied.value = null;
  void focusPrompt();
}

function openInAssistant() {
  if (!rewrite.value) return;
  const { prompt: request, kind, text, note, context } = rewrite.value;
  // Goes along in the change, or as text when Context holds a variable.
  const toAdd = (nextContext.value ? [] : Object.entries(context)).map(
    ([key, value]) => `- ${t('agent.field.contextKey')}: \`${key}\`, ${t('agent.field.contextValue')}: \`${value}\``
  );
  assist.openInAssistant({
    stepIdentifier: assist.step.value!.identifier,
    field: props.fieldName,
    label: props.label,
    prompt: request,
    kind,
    text: canApply.value ? text : undefined,
    context: nextContext.value ? context : undefined,
    note: [note, ...(toAdd.length ? [[t('agent.field.addToContext'), '', ...toAdd].join('\n')] : [])].filter(Boolean).join('\n\n'),
  });
}

// Enter sends the request, not the step's form.
function onEnter(event: KeyboardEvent) {
  if (event.isComposing) return;
  event.preventDefault();
  void ask();
}
</script>

<template>
  <div ref="root" :data-field-assist="fieldName">
    <slot />

    <Teleport :to="host" :disabled="!host">
      <!-- Escape closes this, not the step's window. -->
      <div v-if="open && available" ref="panel" class="mt-2 rounded-md border text-sm" data-testid="field-assist" @keydown.esc.stop.prevent="close">
        <template v-if="rewrite">
          <p class="border-b px-3 py-2 text-xs text-muted-foreground break-words">{{ rewrite.prompt }}</p>
          <VersionDiff
            v-if="rewrite.text !== undefined && !unchanged"
            class="max-h-72 border-b"
            compact
            :before="rewrite.before"
            :after="rewrite.text"
          />
          <p v-if="unchanged && !rewrite.note && !needsContext" class="border-b px-3 py-2 text-xs">{{ t('agent.field.unchanged') }}</p>
          <p v-if="rewrite.note" class="border-b px-3 py-2 text-xs break-words" data-testid="field-assist-note">{{ rewrite.note }}</p>
          <div v-if="Object.keys(rewrite.context).length" class="border-b px-3 py-2 text-xs" data-testid="field-assist-context">
            <p>{{ nextContext ? t('agent.field.addsToContext') : t('agent.field.addToContext') }}</p>
            <dl v-for="(value, key) in rewrite.context" :key="key" class="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <div class="flex items-baseline gap-1.5">
                <dt class="text-muted-foreground">{{ t('agent.field.contextKey') }}</dt>
                <dd class="rounded bg-muted px-1.5 py-0.5 font-mono break-all select-all">{{ key }}</dd>
              </div>
              <div class="flex items-baseline gap-1.5">
                <dt class="text-muted-foreground">{{ t('agent.field.contextValue') }}</dt>
                <dd class="rounded bg-muted px-1.5 py-0.5 font-mono break-all select-all">{{ value }}</dd>
              </div>
            </dl>
          </div>
          <div class="flex flex-wrap items-center gap-2 border-b px-3 py-2">
            <p v-if="stale" class="w-full text-xs text-amber-700 dark:text-amber-400" data-testid="field-assist-stale">
              {{ t('agent.field.stale') }}
            </p>
            <template v-if="canApply">
              <Button v-if="stale" type="button" size="sm" :disabled="thinking" data-testid="field-assist-retry" @click="askAgain">
                {{ t('agent.change.askAgain') }}
              </Button>
              <Button v-else type="button" size="sm" :disabled="thinking" data-testid="field-assist-apply" @click="apply">
                {{ t('agent.change.apply') }}
              </Button>
            </template>
            <Button type="button" size="sm" variant="ghost" :disabled="thinking" data-testid="field-assist-discard" @click="discard">
              {{ t('agent.change.discard') }}
            </Button>
            <Button
              v-if="assist.canOpenInAssistant.value"
              type="button"
              size="sm"
              variant="link"
              class="ml-auto px-0"
              :disabled="thinking"
              data-testid="field-assist-handoff"
              @click="openInAssistant"
            >
              {{ t('agent.field.openInAssistant') }}
            </Button>
          </div>
        </template>

        <div v-if="canUndo" class="flex items-center gap-1.5 border-b px-3 py-1.5 text-xs text-muted-foreground" data-testid="field-assist-applied">
          <CheckIcon class="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
          {{ applied?.context ? t('agent.field.appliedWithContext') : t('agent.field.applied') }}
          <Button type="button" size="sm" variant="ghost" class="ml-auto h-6" data-testid="field-assist-undo" @click="undo">
            {{ t('agent.field.undo') }}
          </Button>
        </div>

        <p v-if="error" class="border-b px-3 py-2 text-xs text-destructive whitespace-pre-line break-words" role="alert">{{ error }}</p>

        <div class="flex items-center gap-1 p-1.5">
          <Input
            v-model="prompt"
            data-field-assist-prompt
            class="h-8 flex-1 border-0 shadow-none focus-visible:ring-0"
            :placeholder="rewrite?.text !== undefined ? t('agent.field.followUp') : t(`agent.field.placeholder.${kind}`)"
            :aria-label="t('agent.field.openFor', { field: label })"
            :readonly="thinking"
            @keydown.enter="onEnter"
          />
          <template v-if="thinking">
            <span class="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
              <Loader2Icon class="h-3.5 w-3.5 animate-spin" />{{ t('agent.field.thinking') }}
            </span>
            <Button type="button" size="sm" variant="ghost" data-testid="field-assist-cancel" @click="stop">{{ t('common.cancel') }}</Button>
          </template>
          <template v-else>
            <Button type="button" size="icon" class="h-7 w-7" :disabled="!prompt.trim()" :title="t('agent.field.send')" :aria-label="t('agent.field.send')" @click="ask()">
              <ArrowUpIcon :size="14" />
            </Button>
            <Button type="button" size="icon" variant="ghost" class="h-7 w-7" :title="t('common.close')" :aria-label="t('common.close')" @click="close">
              <XIcon :size="14" />
            </Button>
          </template>
        </div>
      </div>
    </Teleport>
  </div>
</template>
