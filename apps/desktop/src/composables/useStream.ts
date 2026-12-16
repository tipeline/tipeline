import { ref, onUnmounted } from 'vue';
import { generateIdentifier } from '@tipeline/utils';
import type { StreamEvent, StreamEventType } from '@/store/stream';

const TERMINAL: Set<StreamEventType> = new Set(['end_all', 'error']);

/**
 * Sends a streaming request to tipeline-core and receives push events back.
 *
 * Each execute() call creates a unique correlationId. The main process forwards
 * core push events on the channel `stream:<correlationId>` so only this
 * composable instance receives them — no global bus needed.
 *
 * Events are written to the local `events` ref AND to streamStore so that
 * cross-component views (e.g. HomeRecentActivity) can observe all executions.
 */
export function useStream() {
  const events = ref<StreamEvent[]>([]);
  const isRunning = ref(false);
  const currentCorrelationId = ref<string | null>(null);
  // Core isn't connected: the request waits in the main process until it is.
  const queued = ref(false);
  // Nothing came back within answerTimeoutMs: the request may be lost (or Core is very busy).
  const noAnswer = ref(false);

  let activeChannel: string | null = null;
  let activeHandler: ((_: any, response: any) => void) | null = null;
  let answerTimer: ReturnType<typeof setTimeout> | null = null;

  function clearAnswerTimer() {
    if (answerTimer) clearTimeout(answerTimer);
    answerTimer = null;
  }

  function cleanup() {
    clearAnswerTimer();
    if (activeChannel && activeHandler) {
      window.ipcRenderer.off(activeChannel, activeHandler);
      activeChannel = null;
      activeHandler = null;
    }
  }

  /**
   * answerTimeoutMs: when nothing at all comes back by then (no start, no error), noAnswer
   * turns on and isRunning off, so the request isn't left spinning forever. The stream is
   * still heard: a run that starts late carries on as usual.
   */
  function execute(sendChannel: string, payload: any = {}, options: { answerTimeoutMs?: number } = {}) {
    cleanup();
    events.value = [];
    queued.value = false;
    noAnswer.value = false;

    const correlationId = generateIdentifier();
    currentCorrelationId.value = correlationId;
    activeChannel = `stream:${correlationId}`;
    isRunning.value = true;

    if (options.answerTimeoutMs) {
      answerTimer = setTimeout(() => {
        answerTimer = null;
        console.warn(
          `[run] ${sendChannel} ${correlationId}: no answer from Core after ${options.answerTimeoutMs} ms`
        );
        noAnswer.value = true;
        isRunning.value = false;
      }, options.answerTimeoutMs);
    }

    activeHandler = (_: any, response: any) => {
      // From the main process, not Core: the request waits for Core to connect. Only news
      // while the request itself waits (a debugger command on the same channel isn't).
      if (response?.type === 'queued') {
        if (answerTimer) queued.value = true;
        return;
      }
      clearAnswerTimer();
      queued.value = false;
      if (noAnswer.value) {
        // A late answer: the request wasn't lost after all.
        noAnswer.value = false;
        if (!TERMINAL.has(response.type)) isRunning.value = true;
      }

      const event: StreamEvent = {
        type: response.type as StreamEventType,
        correlationId,
        taskIdentifier: response.data?.taskIdentifier ?? '',
        pipelineIdentifier: response.data?.pipelineIdentifier ?? '',
        timestamp: Date.now(),
        data: response.data,
        error: response.error ?? undefined,
      };

      events.value.push(event);

      if (TERMINAL.has(event.type)) {
        isRunning.value = false;
        cleanup();
      }
    };

    window.ipcRenderer.on(activeChannel, activeHandler);
    window.ipcRenderer.send(sendChannel, { correlationId, payload });
  }

  function stop() {
    cleanup();
    isRunning.value = false;
  }

  onUnmounted(cleanup);

  return { execute, events, isRunning, stop, currentCorrelationId, queued, noAnswer };
}
