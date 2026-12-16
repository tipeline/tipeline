// What becomes of a request the renderer sends to Core when it can't go through: so a run
// that's asked for never just "does nothing" (no run, no log line, no toast).

/** 'sent' when it went out to Core, 'queued' when Core isn't connected (sent on reconnect). */
export type SendOutcome = 'sent' | 'queued';

type Notify = (channel: string, message: any) => void;

/**
 * Forwards a streaming request (a run, a debugger command…) to Core. When Core isn't
 * connected it waits in the client's queue: the request's own stream hears so (`queued`),
 * and the main log says which request is waiting.
 */
export function forwardStreamRequest(
  send: (event: string, payload: any) => SendOutcome | void,
  coreEvent: string,
  payload: any,
  notify: Notify
): SendOutcome {
  const outcome = send(coreEvent, payload) ?? 'sent';
  const correlationId = payload?.correlationId;
  if (outcome === 'queued') {
    console.warn(`[MessageManager] Core isn't connected: "${coreEvent}" (${correlationId}) waits until it is`);
    if (correlationId) notify(`stream:${correlationId}`, { type: 'queued', correlationId });
  }
  return outcome;
}

export const REFUSED_MESSAGE =
  "Core refused the request: this window isn't signed in to Core yet. Try again in a moment; if it keeps happening, restart Core (tipeline stop && tipeline start).";

/**
 * Core refused a request because the connection hasn't authenticated (IpcTransport's
 * `unauthorized`, naming the request by its correlationId). Fails it everywhere it could be
 * waiting: a query's promise (settle) and a run's stream (an `error`, shown like any refusal).
 */
export function failRefusedRequest(
  response: { event?: string; correlationId?: string } | null | undefined,
  settle: (correlationId: string, data: any, error?: string) => void,
  notify: Notify
): boolean {
  const correlationId = response?.correlationId;
  if (!correlationId) return false;
  console.error(`[MessageManager] Core refused "${response?.event}" (${correlationId}): not authenticated`);
  settle(correlationId, null, REFUSED_MESSAGE);
  notify(`stream:${correlationId}`, { type: 'error', correlationId, error: REFUSED_MESSAGE });
  return true;
}
