import { ref, watch } from 'vue';
import { useStreamStore, type StreamEvent } from '@/store/stream';

/**
 * Bumped each time this window decides an approval (an app's Approvals component or the
 * Approvals page). Core has already moved the run from paused to running by then, so a
 * list that refreshes on it shows the new status right away.
 */
export const approvalDecisions = ref(0);

export function notifyApprovalDecided() {
  approvalDecisions.value++;
}

/**
 * Calls `onChange` when runs a view shows may have changed without the view doing it:
 * an approval decided in this window, or a Core stream event that `relevant` picks.
 * Stream events reach every window, so this also covers a decision made in another
 * window (the resumed run's progress is broadcast) or by another client.
 */
export function useRunChanges(
  onChange: () => void,
  relevant: (event: StreamEvent) => boolean
) {
  watch(approvalDecisions, () => onChange());
  onStreamEvent(relevant, onChange);
}

/** Calls `onChange` for each new Core stream event (from any window's runs) that `relevant` picks. */
export function onStreamEvent(
  relevant: (event: StreamEvent) => boolean,
  onChange: () => void
) {
  const stream = useStreamStore();
  // The newest event, not the count: the log is capped, so its length stops changing.
  watch(
    () => stream.events[stream.events.length - 1],
    (event) => {
      if (event && relevant(event)) onChange();
    }
  );
}
