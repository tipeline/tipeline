import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { keyIdOf, requiresSignature, signedMessage, verifyHubSignature } from '@/hub/HubSignature';
import type { Hub } from '@database/models/Hub';
import type { HubCatalogItem } from '@/hub/HubProvider';

// Shared test vector: tipeline-catalog's test/signing.test.mjs checks the same values, so
// the publisher and Core can't drift apart on what gets signed. Private key = the Ed25519
// seed 0x01..0x20.
const SEED = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const PUBLIC_KEY = 'ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=';
const KEY_ID = '65b60673d6ed884b';
const VECTOR_ITEM: HubCatalogItem = {
  type: 'plugin',
  identifier: 'gmail',
  name: 'Gmail',
  version: '1.1.2',
  file: 'plugins/gmail.zip',
  checksum: `sha256:${'ab'.repeat(32)}`,
};
const VECTOR_SIGNATURE =
  'qQpwk4osdE7s/6gYNoWsHyJbDV1b2Yq6khS2P1V2oxt2OlrVST4uAfQ6+vhN8uY9VgP+8Kz7DknTOWoDt/1+DA==';

const KEYS = { [KEY_ID]: PUBLIC_KEY };
const privateKey = crypto.createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), SEED]),
  format: 'der',
  type: 'pkcs8',
});

const official = { id: 'tipeline-hub', name: 'Tipeline Hub', type: 'remote', target: 'https://hub.tipeline.com' } as Hub;
const other = { id: 'h2', name: 'My hub', type: 'local_folder', target: '/tmp/hub' } as Hub;

function signed(item: HubCatalogItem, key = privateKey, keyId = KEY_ID): HubCatalogItem {
  const sig = crypto.sign(null, Buffer.from(signedMessage(item), 'utf8'), key).toString('base64');
  return { ...item, signature: `ed25519:${keyId}:${sig}` };
}

describe('the shared test vector', () => {
  it('builds the same text, key id and signature as tipeline-catalog', () => {
    expect(signedMessage(VECTOR_ITEM)).toBe(
      'tipeline-hub-item:v1\ntype:plugin\nidentifier:gmail\nversion:1.1.2\nchecksum:sha256:' + 'ab'.repeat(32)
    );
    expect(keyIdOf(PUBLIC_KEY)).toBe(KEY_ID);
    expect(signed(VECTOR_ITEM).signature).toBe(`ed25519:${KEY_ID}:${VECTOR_SIGNATURE}`);
  });
});

describe('requiresSignature', () => {
  it('is true for the official hub, by id or by address', () => {
    expect(requiresSignature(official)).toBe(true);
    expect(requiresSignature({ ...other, id: 'x', type: 'remote', target: 'https://hub.tipeline.com/' } as Hub)).toBe(true);
  });

  it('is false for other hubs', () => {
    expect(requiresSignature(other)).toBe(false);
    expect(requiresSignature({ ...other, type: 'remote', target: 'https://hub.example.com' } as Hub)).toBe(false);
  });
});

describe('verifyHubSignature on the official hub', () => {
  it('accepts an item signed by a trusted key', () => {
    expect(verifyHubSignature(official, signed(VECTOR_ITEM), KEYS)).toBe('verified');
  });

  it('refuses an unsigned item', () => {
    expect(() => verifyHubSignature(official, VECTOR_ITEM, KEYS)).toThrow(/isn't signed/);
  });

  it('refuses a signature by a key Tipeline does not ship', () => {
    const { privateKey: stranger } = crypto.generateKeyPairSync('ed25519');
    expect(() => verifyHubSignature(official, signed(VECTOR_ITEM, stranger, '0123456789abcdef'), KEYS)).toThrow(
      /doesn't trust \(0123456789abcdef\)/
    );
  });

  it('refuses a trusted key id with a forged signature', () => {
    const { privateKey: stranger } = crypto.generateKeyPairSync('ed25519');
    expect(() => verifyHubSignature(official, signed(VECTOR_ITEM, stranger), KEYS)).toThrow(/failed its signature check/);
  });

  it.each([
    ['checksum', { checksum: `sha256:${'cd'.repeat(32)}` }],
    ['version', { version: '9.9.9' }],
    ['identifier', { identifier: 'google-drive' }],
    ['type', { type: 'task' as const }],
  ])('refuses an item whose %s changed after signing', (_field, change) => {
    expect(() => verifyHubSignature(official, { ...signed(VECTOR_ITEM), ...change }, KEYS)).toThrow(
      /failed its signature check/
    );
  });

  it('refuses a signature it cannot read', () => {
    expect(() => verifyHubSignature(official, { ...VECTOR_ITEM, signature: 'rsa:abc' }, KEYS)).toThrow(/can't read/);
  });

  it('refuses everything when this build ships no keys', () => {
    expect(() => verifyHubSignature(official, signed(VECTOR_ITEM), {})).toThrow(/doesn't trust/);
  });

  it('treats the checksum case-insensitively, as the checksum check does', () => {
    const item = signed(VECTOR_ITEM);
    expect(verifyHubSignature(official, { ...item, checksum: item.checksum!.toUpperCase().replace('SHA256', 'sha256') }, KEYS)).toBe('verified');
  });
});

describe('verifyHubSignature on other hubs', () => {
  it('accepts unsigned items', () => {
    expect(verifyHubSignature(other, VECTOR_ITEM, KEYS)).toBe('unsigned');
  });

  it('ignores a signature by a key it does not know', () => {
    const { privateKey: stranger } = crypto.generateKeyPairSync('ed25519');
    expect(verifyHubSignature(other, signed(VECTOR_ITEM, stranger, '0123456789abcdef'), KEYS)).toBe('unknown-key');
  });

  it('verifies a signature by a known key, and refuses it when tampered', () => {
    expect(verifyHubSignature(other, signed(VECTOR_ITEM), KEYS)).toBe('verified');
    expect(() => verifyHubSignature(other, { ...signed(VECTOR_ITEM), version: '2.0.0' }, KEYS)).toThrow(
      /failed its signature check/
    );
  });
});
