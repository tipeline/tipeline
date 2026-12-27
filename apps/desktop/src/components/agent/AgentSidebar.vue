<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { BotIcon, HistoryIcon, SquarePenIcon, XIcon, ArrowUpIcon } from 'lucide-vue-next';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import AgentTurnView from '@/components/agent/AgentTurnView.vue';
import AgentSetupCard from '@/components/agent/AgentSetupCard.vue';
import AgentContextBar from '@/components/agent/AgentContextBar.vue';
import AgentContextBreak from '@/components/agent/AgentContextBreak.vue';
import { contextBreaks } from '@/utils/assistantContext';
import { useAgentStore, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH } from '@/store/agentStore';
import { useSettingsStore } from '@/store/settingsStore';

/** The assistant, docked on the right of every page. */
const { t } = useI18n();
const router = useRouter();
const agentStore = useAgentStore();
const settingsStore = useSettingsStore();

const draft = ref('');
const composer = ref<InstanceType<typeof Textarea> | null>(null);
const thread = ref<HTMLElement | null>(null);

// Settings may still be on their way: until they're in, show neither the provider nor setup.
const settingsReady = ref(Object.keys(settingsStore.settings).length > 0);
/** No provider set up yet: the panel says what's needed instead of greeting. */
const needsSetup = computed(() => settingsReady.value && !agentStore.configured);
/** The dashboard sent a request before setup: it's in the box, to send once a provider is set up. */
const requestKept = ref(false);

watch(
  () => agentStore.pendingPrompt,
  (text) => {
    if (!text) return;
    if (!draft.value.trim()) draft.value = text;
    agentStore.pendingPrompt = '';
    requestKept.value = true;
  },
  { immediate: true }
);
watch(() => agentStore.configured, (configured) => {
  if (configured) requestKept.value = false;
});

function focusComposer() {
  const el = (composer.value as any)?.$el ?? composer.value;
  (el as HTMLTextAreaElement | null)?.focus();
}

// The tray's Ask button: the window may still be coming forward, so focus again once it has.
function focusComposerWhenShown() {
  focusComposer();
  if (!document.hasFocus()) window.addEventListener('focus', focusComposer, { once: true });
}
watch(() => agentStore.composerFocusRequest, () => nextTick(focusComposerWhenShown));
onUnmounted(() => window.removeEventListener('focus', focusComposer));

onMounted(async () => {
  await settingsStore.load().catch(() => {});
  settingsReady.value = true;
  focusComposerWhenShown();
});

async function send() {
  const text = draft.value.trim();
  if (!text || agentStore.busyThinking) return;
  // Not set up: nothing can answer yet (Send is off too), so the request stays in the box.
  if (needsSetup.value) return;
  if (await agentStore.submit(text)) draft.value = '';
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    void send();
  }
}

/** "Now looking at …" lines where the chat moves to another workflow or run. */
const breaks = computed(() => {
  const context = agentStore.context;
  const current = context ? { kind: context.kind, identifier: context.identifier, name: context.name } : null;
  return contextBreaks(agentStore.turns, current);
});

// Follow the conversation as turns are added and change phase.
watch(
  () => agentStore.turns.map((turn) => turn.phase).join() + String(needsSetup.value) + (breaks.value.after ? `${breaks.value.after.kind}:${breaks.value.after.identifier}` : ''),
  async () => {
    await nextTick();
    thread.value?.scrollTo({ top: thread.value.scrollHeight, behavior: 'smooth' });
  }
);

function startResize(e: PointerEvent) {
  const startX = e.clientX;
  const startWidth = agentStore.sidebarWidth;
  const target = e.currentTarget as HTMLElement;
  target.setPointerCapture(e.pointerId);
  const onMove = (move: PointerEvent) => {
    const width = startWidth + (startX - move.clientX);
    agentStore.sidebarWidth = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
  };
  const onUp = () => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', onUp);
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', onUp);
}

function newChat() {
  agentStore.newChat();
  focusComposer();
}

/** With the page's context on, the box and the empty state say what can be asked. */
const contextOn = computed(() => !!agentStore.context && !agentStore.contextOff);
const placeholder = computed(() => {
  if (!contextOn.value) return t('agent.sidebar.placeholder');
  return agentStore.context!.kind === 'run' ? t('agent.context.placeholderRun') : t('agent.context.placeholder');
});

/**
 * Questions to start from, for the page's context. After a failed run "Why did it fail?" comes
 * first. `fill` ones go in the box to finish; the others are sent as they are.
 */
const suggestions = computed<Array<{ text: string; fill?: boolean }>>(() => {
  const context = agentStore.context;
  if (!context || agentStore.contextOff) return [];
  const list: Array<{ text: string; fill?: boolean }> = [];
  if (context.runStatus === 'failed') {
    list.push({ text: t('agent.context.chips.whyFailed') });
    list.push({ text: t('agent.change.fixPrompt') });
  }
  list.push({ text: context.kind === 'run' ? t('agent.context.chips.explainRun') : t('agent.context.chips.explain') });
  if (context.step?.row) list.push({ text: t('agent.context.chips.step', { row: context.step.row }) });
  if (context.kind === 'workflow') {
    list.push({ text: t('agent.context.chips.inputs') });
    list.push({ text: t('agent.context.chips.addStep'), fill: true });
  }
  list.push({ text: t('agent.context.chips.action'), fill: true });
  return list;
});

async function useSuggestion(suggestion: { text: string; fill?: boolean }) {
  if (suggestion.fill) {
    draft.value = `${suggestion.text} `;
    await nextTick();
    focusComposer();
    return;
  }
  if (agentStore.busyThinking || needsSetup.value) return;
  await agentStore.submit(suggestion.text);
}
</script>

<template>
  <!-- The outer box is what slides open (see DefaultLayout); the panel keeps its full width
       inside it so the chat is uncovered rather than squeezed. -->
  <div class="hidden md:flex h-full shrink-0" :style="{ width: `${agentStore.sidebarWidth}px` }">
    <aside
      class="relative flex h-full shrink-0 flex-col border-l bg-background"
      :style="{ width: `${agentStore.sidebarWidth}px` }"
      :aria-label="t('agent.sidebar.title')"
    >
      <div
        class="absolute inset-y-0 -left-1 w-2 cursor-col-resize z-10 hover:bg-primary/20"
        role="separator"
        aria-orientation="vertical"
        @pointerdown.prevent="startResize"
      />

      <div class="flex items-center gap-2 border-b px-4 h-14 shrink-0">
        <BotIcon class="w-4 h-4 text-muted-foreground" />
        <span class="text-sm font-medium">{{ t('agent.sidebar.title') }}</span>
        <button
          v-if="agentStore.providerLabel"
          type="button"
          class="text-[11px] text-muted-foreground border rounded-full px-2 py-0.5 hover:text-foreground"
          :title="t('agent.sidebar.providerTitle')"
          @click="router.push('/settings/agent')"
        >
          {{ agentStore.providerLabel }}
        </button>
        <span
          v-else-if="settingsReady"
          class="text-[11px] text-muted-foreground border border-dashed rounded-full px-2 py-0.5"
          :title="t('agent.sidebar.notSetUpTitle')"
        >
          {{ t('agent.sidebar.notSetUp') }}
        </span>
        <div class="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="icon" class="h-8 w-8" :title="t('agent.sidebar.newChat')" @click="newChat">
            <SquarePenIcon class="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" class="h-8 w-8" :title="t('agent.sidebar.history')" @click="router.push('/agent')">
            <HistoryIcon class="w-4 h-4" />
          </Button>
          <Button variant="ghost" size="icon" class="h-8 w-8" :title="t('agent.sidebar.close')" @click="agentStore.sidebarOpen = false">
            <XIcon class="w-4 h-4" />
          </Button>
        </div>
      </div>

      <div v-if="agentStore.context && !needsSetup" class="shrink-0 px-4 pt-3 space-y-2">
        <AgentContextBar />
        <div v-if="suggestions.length" class="flex flex-wrap gap-1.5" data-testid="agent-context-chips">
          <button
            v-for="suggestion in suggestions"
            :key="suggestion.text"
            type="button"
            class="rounded-full border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50"
            :disabled="!suggestion.fill && agentStore.busyThinking"
            @click="useSuggestion(suggestion)"
          >
            {{ suggestion.text }}
          </button>
        </div>
      </div>

      <div ref="thread" class="flex-1 min-h-0 overflow-y-auto scroll-fade px-4 py-4 space-y-6">
        <div v-if="agentStore.turns.length === 0 && !needsSetup" class="h-full flex flex-col items-center justify-center text-center px-6">
          <BotIcon class="w-10 h-10 mb-3 text-muted-foreground/40" />
          <p class="text-sm font-medium">{{ contextOn ? t('agent.context.emptyTitle') : t('agent.sidebar.emptyTitle') }}</p>
          <p class="text-xs text-muted-foreground mt-1 max-w-[30ch]">
            {{ contextOn ? t('agent.context.emptyDescription') : t('agent.sidebar.emptyDescription') }}
          </p>
        </div>
        <template v-for="turn in agentStore.turns" :key="turn.id">
          <AgentContextBreak v-if="breaks.before.has(turn.id)" :context="breaks.before.get(turn.id)!" />
          <AgentTurnView :turn="turn" />
        </template>
        <AgentContextBreak v-if="breaks.after && !needsSetup" :context="breaks.after" />
        <AgentSetupCard v-if="needsSetup" :request-kept="requestKept" />
      </div>

      <div class="border-t p-3 space-y-2 shrink-0">
        <button
          v-if="agentStore.activeProject?.instructions"
          type="button"
          class="flex items-center gap-1.5 max-w-full text-[11px] text-muted-foreground hover:text-foreground"
          :title="t('agent.sidebar.projectInstructionsTitle')"
          @click="router.push(`/projects/${agentStore.activeProject.identifier}`)"
        >
          <span
            class="w-2 h-2 rounded-full shrink-0 bg-muted-foreground"
            :style="agentStore.activeProject.color ? { backgroundColor: agentStore.activeProject.color } : undefined"
          />
          <span class="truncate">{{ t('agent.sidebar.projectInstructions', { name: agentStore.activeProject.name }) }}</span>
        </button>
        <Textarea
          ref="composer"
          v-model="draft"
          :placeholder="placeholder"
          class="min-h-24 max-h-60 resize-none text-sm"
          @keydown="onKeydown"
        />
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] text-muted-foreground">{{ t('agent.sidebar.hint') }}</span>
          <Button size="sm" :disabled="!draft.trim() || agentStore.busyThinking || needsSetup" @click="send">
            <ArrowUpIcon class="w-3.5 h-3.5 mr-1" /> {{ t('agent.sidebar.send') }}
          </Button>
        </div>
      </div>
    </aside>
  </div>
</template>
