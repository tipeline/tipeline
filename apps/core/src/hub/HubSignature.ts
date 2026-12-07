import crypto from 'crypto';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';
import { OFFICIAL_HUB, OFFICIAL_HUB_KEYS } from '@/hub/officialHub';

/**
 * Release signatures. A checksum only proves the file matches the catalog, and both come
 * from the same place: whoever can change the hub can change both. A signature is made
 * with a private key that never lives on the hub, so a hub that was taken over still
 * can't hand out code Tipeline accepts.
 *
 * An item's `signature` is `ed25519:<key id>:<base64 signature>` over this text (UTF-8,
 * lines joined with "\n", no trailing newline):
 *
 *   tipeline-hub-item:v1
 *   type:<type>
 *   identifier:<identifier>
 *   version:<version>
 *   checksum:sha256:<lowercase hex>
 *
 * Signing the identifier and version, not only the checksum, stops a hub from serving one
 * signed file under another item's name or another version number. tipeline-catalog's
 * scripts/signing.mjs builds the same text; both repos test the same vector.
 *
 * The key id is the first 16 hex characters of the SHA-256 of the raw 32-byte public key.
 */

const SIGNATURE_FORMAT = /^ed25519:([0-9a-f]{16}):([A-Za-z0-9+/]+={0,2})$/;

export type HubKeys = Readonly<Record<string, string>>;

function describeItem(hub: Hub, item: HubCatalogItem): string {
  const kind = item.type === 'task' ? 'Workflow' : item.type === 'app' ? 'App' : 'Plugin';
  return `${kind} "${item.identifier}" from hub "${hub.name}"`;
}

export function signedMessage(item: Pick<HubCatalogItem, 'type' | 'identifier' | 'version' | 'checksum'>): string {
  return [
    'tipeline-hub-item:v1',
    `type:${item.type}`,
    `identifier:${item.identifier}`,
    `version:${item.version}`,
    `checksum:${String(item.checksum ?? '').trim().toLowerCase()}`,
  ].join('\n');
}

export function keyIdOf(rawPublicKeyBase64: string): string {
  return crypto.createHash('sha256').update(Buffer.from(rawPublicKeyBase64, 'base64')).digest('hex').slice(0, 16);
}

function publicKeyFrom(rawBase64: string): crypto.KeyObject {
  const x = Buffer.from(rawBase64, 'base64').toString('base64url');
  return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
}

/** The official hub, by id or by address (a hub someone added by hand with the same URL counts too). */
export function requiresSignature(hub: Hub): boolean {
  if (hub.id === OFFICIAL_HUB.id) return true;
  if (hub.type !== 'remote') return false;
  try {
    return new URL(hub.target.trim()).origin === new URL(OFFICIAL_HUB.target).origin;
  } catch {
    return false;
  }
}

export type SignatureState = 'verified' | 'unsigned' | 'unknown-key';

/**
 * Throws when the item may not be used; otherwise says what was checked.
 * - The official hub: every item needs a valid signature by a key Tipeline ships with.
 * - Other hubs: unsigned items are fine (people's own and local hubs don't sign), and a
 *   signature by a key this Tipeline doesn't know is ignored. But a signature claiming a
 *   known key must be valid: a broken one means the item was changed after signing.
 */
export function verifyHubSignature(hub: Hub, item: HubCatalogItem, keys: HubKeys = OFFICIAL_HUB_KEYS): SignatureState {
  const required = requiresSignature(hub);
  const raw = item.signature === undefined || item.signature === null ? '' : String(item.signature).trim();

  if (!raw) {
    if (!required) return 'unsigned';
    throw new Error(
      `${describeItem(hub, item)} isn't signed, so Tipeline won't use it. ` +
        `Every item on ${OFFICIAL_HUB.name} is signed by Tipeline; an unsigned one wasn't published by Tipeline. Nothing was installed.`
    );
  }

  const match = SIGNATURE_FORMAT.exec(raw);
  if (!match) {
    if (!required) return 'unknown-key';
    throw new Error(
      `${describeItem(hub, item)} has a signature this version of Tipeline can't read. ` +
        `Update Tipeline and try again. Nothing was installed.`
    );
  }

  const [, keyId, signature] = match;
  const publicKey = keys[keyId];
  if (!publicKey) {
    if (!required) return 'unknown-key';
    throw new Error(
      `${describeItem(hub, item)} is signed with a key this version of Tipeline doesn't trust (${keyId}). ` +
        `If Tipeline changed its signing key, update Tipeline and try again. Nothing was installed.`
    );
  }

  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(signedMessage(item), 'utf8'), publicKeyFrom(publicKey), Buffer.from(signature, 'base64'));
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Error(
      `${describeItem(hub, item)} failed its signature check, so nothing was installed. ` +
        `Its name, version or checksum was changed after it was signed.`
    );
  }
  return 'verified';
}
