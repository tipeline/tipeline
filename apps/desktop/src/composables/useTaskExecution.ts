import { watch, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useStream } from '@/composables/useStream';
import { SEND } from '@/ipc-channels';
import { toast } from '@/components/ui/sonner';

/**
 * How long a run request may go without any answer from Core (a start or an error) before
 * the user hears it may be lost. A run normally starts within a few seconds (its worker
 * thread loads first).
 */
export const RUN_ANSWER_TIMEOUT_MS = 20_000;

export function useTaskExecution() {
  const { t } = useI18n();
  const { execute, events, isRunning, stop, currentCorrelationId, queued, noAnswer } = useStream();
  const executionError = ref<string | null>(null);

  // A run request that went nowhere is said so, instead of the Run button just doing nothing.
  watch(queued, (isQueued) => {
    if (isQueued) toast.info(t('tasks.runQueued'));
  });
  watch(noAnswer, (none) => {
    if (!none) return;
    toast.warning(t('tasks.runNoAnswer'), {
      description: t('tasks.runNoAnswerHint', {
        seconds: Math.round(RUN_ANSWER_TIMEOUT_MS / 1000),
        id: currentCorrelationId.value ?? '',
      }),
    });
  });

  let processedCount = 0;
  watch(events, (newEvents) => {
    if (newEvents.length < processedCount) processedCount = 0;
    const pending = newEvents.slice(processedCount);
    processedCount = newEvents.length;
    for (const latest of pending) {
      if (latest.type === 'error') {
        const msg = typeof latest.error === 'string'
          ? latest.error
          : latest.error?.message ?? t('common.unknownError');
        executionError.value = msg;
        toast.error(t('tasks.taskFailed'), { description: msg });
      } else if (latest.type === 'start') {
        executionError.value = null;
      }
    }
  }, { deep: true });

  /**
   * cache: 'bypass' runs every step without the result cache, 'refresh' replaces what's stored.
   * breakpoints: a debug run pauses before these steps.
   */
  function executeTask(
    identifier: string,
    variables: any = {},
    stepMode = false,
    debugMode = false,
    cache?: 'bypass' | 'refresh',
    breakpoints: string[] = []
  ) {
    executionError.value = null;
    console.info(`[run] asking Core to run "${identifier}"`);
    execute(
      SEND.TASK_EXEC,
      {
        identifier,
        variables,
        stepMode,
        debugMode,
        ...(cache ? { cache } : {}),
        ...(breakpoints.length ? { breakpoints } : {}),
      },
      { answerTimeoutMs: RUN_ANSWER_TIMEOUT_MS }
    );
  }

  function sendDebugNext() {
    if (!currentCorrelationId.value) return;
    window.ipcRenderer.send(SEND.DEBUG_NEXT, { correlationId: currentCorrelationId.value });
  }

  function sendDebugRun() {
    if (!currentCorrelationId.value) return;
    window.ipcRenderer.send(SEND.DEBUG_RUN, { correlationId: currentCorrelationId.value });
  }

  function sendDebugPause() {
    if (!currentCorrelationId.value) return;
    window.ipcRenderer.send(SEND.DEBUG_PAUSE, { correlationId: currentCorrelationId.value });
  }

  /**
   * The debugger's other commands, for a paused run (or any debug run, for breakpoints):
   * skip, nextPass, retry, breakpoints { identifiers }, updateStep { identifier, params,
   * destination }, setVariable { name, value }.
   */
  function sendDebugCommand(command: string, data: Record<string, unknown> = {}) {
    if (!currentCorrelationId.value) return;
    window.ipcRenderer.send(SEND.DEBUG_COMMAND, {
      correlationId: currentCorrelationId.value,
      payload: JSON.parse(JSON.stringify({ command, ...data })),
    });
  }

  function sendDebugStop() {
    if (!currentCorrelationId.value) return;
    window.ipcRenderer.send(SEND.DEBUG_STOP, { correlationId: currentCorrelationId.value });
    stop();
  }

  return {
    isRunning,
    executeTask,
    events,
    executionError,
    currentCorrelationId,
    stopExecution: stop,
    sendDebugNext,
    sendDebugRun,
    sendDebugPause,
    sendDebugStop,
    sendDebugCommand,
  };
}
