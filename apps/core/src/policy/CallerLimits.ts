import { AsyncLocalStorage } from 'async_hooks';
import { CAPABILITIES, workflowCapabilities, type Capability } from '@tipeline/schemas';
import { describeCapability } from '@/policy/OrganizationPolicy';

/**
 * Limits for whoever sent the message Core is handling, set by the client that relays it
 * (apps/docs/internals/organization-trust.md, decision 3). The Tipeline Server sends
 * `limits: { denyCapabilities: ['programs', 'remote'] }` with every message from a user who
 * isn't allowed to give workflows that access, and Core refuses to save a workflow that has
 * it, by any path: new, edited, installed, reloaded, restored, or written by the Assistant.
 *
 * Only ever narrows what a caller can do: a client that sends nothing gets no limits, as before.
 */

interface Limits {
  denyCapabilities: Capability[];
}

const current = new AsyncLocalStorage<Limits>();

/** Runs `fn` with the limits a message carries (`message.limits`), if any. */
export function runWithCallerLimits<T>(message: any, fn: () => T): T {
  const deny = message?.limits?.denyCapabilities;
  if (!Array.isArray(deny) || !deny.length) return fn();
  const denyCapabilities = deny.filter((c: unknown): c is Capability => (CAPABILITIES as readonly unknown[]).includes(c));
  return current.run({ denyCapabilities }, fn);
}

/** Throws when the caller may not save a workflow that can do what `source` does. */
export async function assertCallerMaySave(source: unknown) {
  const limits = current.getStore();
  if (!limits?.denyCapabilities.length) return;
  let parsed: any = source;
  if (typeof source === 'string') {
    try {
      parsed = JSON.parse(source);
    } catch {
      return; // not a workflow source Core could run either
    }
  }
  // Sub-workflows aren't followed: one someone else saved was allowed to them.
  const { capabilities } = await workflowCapabilities(parsed, async () => null);
  const denied = capabilities.map((c) => c.capability).filter((c) => limits.denyCapabilities.includes(c));
  if (denied.length) {
    throw new Error(
      `You can't save a workflow that can ${denied.map(describeCapability).join(' or ')}: your role doesn't allow it. Ask an admin to add that step.`
    );
  }
}
