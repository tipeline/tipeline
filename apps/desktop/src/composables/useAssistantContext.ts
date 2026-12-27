import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { SEND } from '@/ipc-channels';
import { invokeCore } from '@/utils/invoke';
import { useAgentStore } from '@/store/agentStore';
import { useActionT } from '@/composables/useActionT';
import {
  buildWorkflowContext,
  contextStep,
  type ActionTitle,
  type AssistantContextSource,
} from '@/utils/assistantContext';

/** The builder rows' action titles ("System · Message"), plugin actions by their name. */
export function useActionTitle(): ActionTitle {
  const { tAction, groupName } = useActionT();
  return (group, name) => ({ group: groupName(group) || group, action: tAction(group, name) || name });
}

/** Gives the Assistant this page's context while the page is open. */
export function useAssistantContext(source: AssistantContextSource) {
  const agentStore = useAgentStore();
  let unregister: (() => void) | null = null;
  onMounted(() => {
    unregister = agentStore.registerContext(source);
  });
  onBeforeUnmount(() => unregister?.());
}

/** A Core call that never throws: null when it fails or gives nothing back. */
async function ask<T>(channel: string, payload: unknown): Promise<T | null> {
  try {
    return ((await invokeCore<T>(channel, payload)) ?? null) as T | null;
  } catch {
    return null;
  }
}

/** The newest run of a workflow, as Core's pipelineDetail (secrets hidden), or null. */
async function lastRunOf(taskIdentifier: string): Promise<any | null> {
  const list = await ask<any[]>(SEND.PIPELINE_LIST, { taskIdentifier, limit: 1, offset: 0 });
  const latest = Array.isArray(list) ? list[0] : null;
  if (!latest?.identifier) return null;
  return ask<any>(SEND.PIPELINE_DETAIL, { pipelineIdentifier: latest.identifier });
}

/**
 * The workflow builder's context: the workflow as the builder holds it (unsaved edits
 * included), the step last opened or picked, and the last run, fetched again after each run.
 */
export function useWorkflowAssistantContext(options: {
  identifier: string;
  task: Ref<{ name?: string } | null | undefined>;
  source: Ref<any>;
  unsaved: Ref<boolean>;
  selectedStep: Ref<string | null>;
  /** True while a run from the builder is going: the last run is fetched again when it ends. */
  running: Ref<boolean>;
  /** Puts a change the user applied in the builder. */
  apply: NonNullable<AssistantContextSource['apply']>;
}) {
  const actionTitle = useActionTitle();
  const lastRun = ref<any | null>(null);
  const refresh = async () => {
    lastRun.value = await lastRunOf(options.identifier);
  };
  onMounted(() => void refresh());
  watch(options.running, (running, was) => {
    if (was && !running) void refresh();
  });

  useAssistantContext({
    summary: () => {
      const source = options.source.value;
      if (!source) return null;
      const step = contextStep(source, options.selectedStep.value);
      const run = lastRun.value;
      const failed = run?.status === 'failed' ? (run.actions ?? []).find((a: any) => a.status === 'failed') : null;
      return {
        kind: 'workflow',
        identifier: options.identifier,
        name: source.name || options.task.value?.name || options.identifier,
        step: step ? { identifier: step.identifier, row: step.row, action: step.action } : null,
        runStatus: run?.status ?? null,
        failedStep: failed ? (contextStep(source, failed.identifier)?.action ?? null) : null,
        unsaved: options.unsaved.value,
      };
    },
    build: async () => {
      if (!options.source.value) return null;
      // The run may have ended since the bar last looked.
      await refresh();
      const source = options.source.value;
      return buildWorkflowContext({
        kind: 'workflow',
        identifier: options.identifier,
        name: source.name || options.task.value?.name || options.identifier,
        source,
        unsaved: options.unsaved.value,
        selectedStep: options.selectedStep.value,
        pipeline: lastRun.value,
        actionTitle,
      });
    },
    clearStep: () => {
      options.selectedStep.value = null;
    },
    snapshot: () => (options.source.value ? JSON.parse(JSON.stringify(options.source.value)) : null),
    apply: options.apply,
  });
}

/**
 * A run page's context: the run (status, steps, failed step, final values with secrets hidden)
 * and the workflow as it is saved now.
 */
export function useRunAssistantContext(options: {
  taskIdentifier: Ref<string>;
  pipeline: Ref<any>;
}) {
  const actionTitle = useActionTitle();
  const task = ref<any | null>(null);
  watch(
    options.taskIdentifier,
    async (identifier) => {
      task.value = identifier ? await ask<any>(SEND.TASK_DETAIL, { identifier }) : null;
    },
    { immediate: true }
  );

  useAssistantContext({
    summary: () => {
      const run = options.pipeline.value;
      if (!run?.identifier || !task.value) return null;
      const failed = (run.actions ?? []).find((a: any) => a.status === 'failed');
      const runSource = typeof run.source === 'string' ? safeParse(run.source) : run.source;
      return {
        kind: 'run',
        identifier: options.taskIdentifier.value,
        name: task.value.name ?? options.taskIdentifier.value,
        runStatus: run.status ?? null,
        runIdentifier: run.identifier,
        failedStep: failed ? (contextStep(runSource, failed.identifier)?.action ?? null) : null,
      };
    },
    build: async () => {
      const run = options.pipeline.value;
      // Edited since the page opened: a change has to start from the workflow as it is now.
      const latest = await ask<any>(SEND.TASK_DETAIL, { identifier: options.taskIdentifier.value });
      if (latest) task.value = latest;
      if (!run?.identifier || !task.value?.source) return null;
      return buildWorkflowContext({
        kind: 'run',
        identifier: options.taskIdentifier.value,
        name: task.value.name ?? options.taskIdentifier.value,
        source: task.value.source,
        pipeline: run,
        actionTitle,
      });
    },
    snapshot: () => {
      const source = task.value?.source;
      return typeof source === 'string' ? safeParse(source) : (source ?? null);
    },
  });
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
