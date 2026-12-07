import fs from 'fs';
import crypto from 'crypto';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';
import { verifyHubSignature } from '@/hub/HubSignature';

const CHECKSUM_FORMAT = /^sha256:([0-9a-f]{64})$/i;

function describeItem(hub: Hub, item: HubCatalogItem): string {
  const kind = item.type === 'task' ? 'Workflow' : item.type === 'app' ? 'App' : 'Plugin';
  return `${kind} "${item.identifier}" from hub "${hub.name}"`;
}

/**
 * The expected sha256 hex of an item's `file`. Every hub item needs one, whatever
 * the hub's type: an item with no checksum, or with anything other than
 * `sha256:<64 hex>`, is refused, so a file is never installed unchecked.
 */
export function expectedSha256(hub: Hub, item: HubCatalogItem): string {
  if (item.checksum === undefined || item.checksum === null || String(item.checksum).trim() === '') {
    throw new Error(
      `${describeItem(hub, item)} has no checksum, so Tipeline won't use its file. ` +
        `Every hub item needs "checksum": "sha256:<hex>" in hub.json.`
    );
  }
  const match = CHECKSUM_FORMAT.exec(String(item.checksum).trim());
  if (!match) {
    throw new Error(
      `${describeItem(hub, item)} has checksum "${item.checksum}", which this version of Tipeline can't check. ` +
        `Only "sha256:<hex>" is supported. Nothing was installed.`
    );
  }
  return match[1].toLowerCase();
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Everything Tipeline checks before it uses an item's file, without fetching it: a usable
 * checksum, and the signature over it (required on the official hub, see HubSignature).
 */
export function assertTrustedItem(hub: Hub, item: HubCatalogItem): string {
  const expected = expectedSha256(hub, item);
  verifyHubSignature(hub, item);
  return expected;
}

/**
 * Throws when the item has no usable checksum, isn't signed where it must be, or the
 * file's bytes don't match the checksum. Every install, update and preview reads an
 * item's file through this.
 */
export async function verifyHubFile(hub: Hub, item: HubCatalogItem, filePath: string): Promise<void> {
  const expected = assertTrustedItem(hub, item);
  const actual = await sha256File(filePath);
  if (actual !== expected) {
    throw new Error(
      `${describeItem(hub, item)} failed its checksum check, so nothing was installed. ` +
        `The file doesn't match what the hub catalog lists.\n` +
        `Expected: sha256:${expected}\n` +
        `Actual:   sha256:${actual}`
    );
  }
}
