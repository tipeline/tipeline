import { computed } from 'vue';
import { useStreamStore, type StreamEvent } from '@/store/stream';
import { runEndEvent } from '@/composables/useTimelineUpdater';

/**
 * Returns a filtered view of stream events for a specific pipeline execution.
 * hasEnded is true once the run has ended for good (see runEndEvent); lastStartOrEnd is
 * the latest start, end or error event.
 */
export function useStreamListenerPipeline(pipelineIdentifier: string) {
  const store = useStreamStore();

  const events = computed<StreamEvent[]>(() =>
    store.events.filter((e) => e.pipelineIdentifier === pipelineIdentifier)
  );

  // 'end' (Pipeline.ts's taskEnd) reliably carries this pipeline's identifier.
  // 'end_all' (the outer exec/run handler's completion broadcast) currently
  // broadcasts a bare string as its data payload, so it never carries a
  // pipelineIdentifier and would never match the filter above on its own —
  // still checked here in case that's fixed, or for paths where it does.
  // Waiting for an approval ends with a paused 'end', and the run starts again once
  // someone decides: that's not the end (see runEndEvent).
  const hasEnded = computed(() => !!runEndEvent(events.value));

  // The latest start, end or error: it changes each time the run starts, stops, waits for
  // an approval or goes on after one. The run page reloads the saved run then, since the
  // status it shows comes from Core (a paused end doesn't change hasEnded).
  const lastStartOrEnd = computed<StreamEvent | null>(() => {
    for (let i = events.value.length - 1; i >= 0; i--) {
      const type = events.value[i].type;
      if (type === 'start' || type === 'end' || type === 'end_all' || type === 'error') {
        return events.value[i];
      }
    }
    return null;
  });

  return { events, hasEnded, lastStartOrEnd };
}
