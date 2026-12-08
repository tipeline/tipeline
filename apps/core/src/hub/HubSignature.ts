import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';
import { OFFICIAL_HUB, OFFICIAL_HUB_KEYS } from '@/hub/officialHub';
import { keyIdOf, parseSignature, verifySignature } from '@tipeline/utils/hubSigning';

export { signedMessage, keyIdOf } from '@tipeline/utils/hubSigning';

/**
 * Release signatures. A checksum only proves the file matches the catalog, and both come
 * from the same place: whoever can change the hub can change both. A signature is made
 * with a private key that never lives on the hub, so a hub that was taken over still
 * can't hand out code Tipeline accepts.
 *
 * An item's `signature` is `ed25519:<key id>:<base64>` over its type, identifier, version
 * and checksum (the exact text is in @tipeline/utils/hubSigning). Signing the identifier
 * and version, not only the checksum, stops a hub from serving one signed file under
 * another item's name or another version number.
 *
 * Which hubs must sign:
 * - Tipeline Hub, with the keys Tipeline ships (officialHub.ts).
 * - Any hub given signing keys (`tipeline hub add … --key`, or the hub's settings): only
 *   those keys count, so an organization's hub accepts nothing it didn't sign.
 * - Other hubs don't have to. A signature by one of Tipeline's keys is still checked there,
 *   and one by a key Tipeline doesn't know is ignored.
 */

export type HubKeys = Readonly<Record<string, string>>;

function describeItem(hub: Hub, item: HubCatalogItem): string {
  const kind = item.type === 'task' ? 'Workflow' : item.type === 'app' ? 'App' : 'Plugin';
  return `${kind} "${item.identifier}" from hub "${hub.name}"`;
}

function isOfficialHub(hub: Hub): boolean {
  if (hub.id === OFFICIAL_HUB.id) return true;
  if (hub.type !== 'remote') return false;
  try {
    return new URL(hub.target.trim()).origin === new URL(OFFICIAL_HUB.target).origin;
  } catch {
    return false;
  }
}

function keysById(publicKeys: readonly string[]): HubKeys {
  return Object.fromEntries(publicKeys.map((key) => [keyIdOf(key), key]));
}

/**
 * The keys a hub's items must be signed with, or null when the hub doesn't have to sign.
 * `officialKeys` is for tests.
 */
export function requiredKeys(hub: Hub, officialKeys: HubKeys = OFFICIAL_HUB_KEYS): HubKeys | null {
  if (isOfficialHub(hub)) return officialKeys;
  if (hub.signing_keys?.length) return keysById(hub.signing_keys);
  return null;
}

export function requiresSignature(hub: Hub): boolean {
  return requiredKeys(hub) !== null;
}

export type SignatureState = 'verified' | 'unsigned' | 'unknown-key';

/**
 * Throws when the item may not be used; otherwise says what was checked. See the top of
 * this file for which hubs must sign. `officialKeys` is for tests.
 */
export function verifyHubSignature(hub: Hub, item: HubCatalogItem, officialKeys: HubKeys = OFFICIAL_HUB_KEYS): SignatureState {
  const required = requiredKeys(hub, officialKeys);
  const keys = required ?? officialKeys;
  const raw = item.signature === undefined || item.signature === null ? '' : String(item.signature).trim();
  const whose = isOfficialHub(hub) ? 'Tipeline' : `the hub's owner`;

  if (!raw) {
    if (!required) return 'unsigned';
    throw new Error(
      `${describeItem(hub, item)} isn't signed, so Tipeline won't use it. ` +
        `Every item on this hub must be signed by ${whose}; an unsigned one wasn't published by them. Nothing was installed.`
    );
  }

  const parsed = parseSignature(raw);
  if (!parsed) {
    if (!required) return 'unknown-key';
    throw new Error(
      `${describeItem(hub, item)} has a signature this version of Tipeline can't read. ` +
        `Update Tipeline and try again. Nothing was installed.`
    );
  }

  const publicKey = keys[parsed.keyId];
  if (!publicKey) {
    if (!required) return 'unknown-key';
    throw new Error(
      isOfficialHub(hub)
        ? `${describeItem(hub, item)} is signed with a key this version of Tipeline doesn't trust (${parsed.keyId}). ` +
            `If Tipeline changed its signing key, update Tipeline and try again. Nothing was installed.`
        : `${describeItem(hub, item)} is signed with key ${parsed.keyId}, which isn't one of this hub's signing keys. ` +
            `If the hub's owner changed keys, add the new public key to the hub's settings. Nothing was installed.`
    );
  }

  if (!verifySignature(item, parsed.signature, publicKey)) {
    throw new Error(
      `${describeItem(hub, item)} failed its signature check, so nothing was installed. ` +
        `Its name, version or checksum was changed after it was signed.`
    );
  }
  return 'verified';
}
