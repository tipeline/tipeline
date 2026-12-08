import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createKeyFile,
  keyIdOf,
  openKeyFile,
  parsePublicKey,
  parseSignature,
  privateKeyFromSeed,
  publicKeyOf,
  signedMessage,
  signItem,
  verifySignature,
} from '../src/hubSigning';

// Shared test vector: Core's HubSignature tests and tipeline-catalog's test/signing.test.mjs
// check the same values. Private key = the Ed25519 seed 0x01..0x20.
const SEED = Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1));
const PUBLIC_KEY = 'ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=';
const KEY_ID = '65b60673d6ed884b';
const ITEM = { type: 'plugin', identifier: 'gmail', version: '1.1.2', checksum: `sha256:${'ab'.repeat(32)}` };
const SIGNATURE = 'qQpwk4osdE7s/6gYNoWsHyJbDV1b2Yq6khS2P1V2oxt2OlrVST4uAfQ6+vhN8uY9VgP+8Kz7DknTOWoDt/1+DA==';

describe('hub signing', () => {
  it('matches the shared test vector', () => {
    const key = privateKeyFromSeed(SEED);
    expect(signedMessage(ITEM)).toBe(`tipeline-hub-item:v1\ntype:plugin\nidentifier:gmail\nversion:1.1.2\nchecksum:sha256:${'ab'.repeat(32)}`);
    expect(publicKeyOf(key)).toBe(PUBLIC_KEY);
    expect(keyIdOf(PUBLIC_KEY)).toBe(KEY_ID);
    expect(signItem(key, ITEM)).toBe(`ed25519:${KEY_ID}:${SIGNATURE}`);
  });

  it('verifies only the item and key it was made for', () => {
    const parsed = parseSignature(signItem(privateKeyFromSeed(SEED), ITEM))!;
    expect(parsed.keyId).toBe(KEY_ID);
    expect(verifySignature(ITEM, parsed.signature, PUBLIC_KEY)).toBe(true);
    expect(verifySignature({ ...ITEM, version: '1.1.3' }, parsed.signature, PUBLIC_KEY)).toBe(false);
    const other = publicKeyOf(crypto.generateKeyPairSync('ed25519').privateKey);
    expect(verifySignature(ITEM, parsed.signature, other)).toBe(false);
    expect(parseSignature('rsa:abc')).toBeNull();
  });

  it('reads public keys as people paste them', () => {
    expect(parsePublicKey(` ${PUBLIC_KEY} `)).toBe(PUBLIC_KEY);
    expect(parsePublicKey(`${KEY_ID}:${PUBLIC_KEY}`)).toBe(PUBLIC_KEY);
    expect(() => parsePublicKey(`0123456789abcdef:${PUBLIC_KEY}`)).toThrow(/doesn't belong/);
    expect(() => parsePublicKey('not a key')).toThrow(/isn't a hub public key/);
  });

  it('opens a key file with its passphrase only', () => {
    const file = createKeyFile('correct horse battery', SEED);
    expect(file).toMatchObject({ keyId: KEY_ID, publicKey: PUBLIC_KEY });
    expect(JSON.stringify(file)).not.toContain(SEED.toString('base64'));
    expect(publicKeyOf(openKeyFile(file, 'correct horse battery'))).toBe(PUBLIC_KEY);
    expect(() => openKeyFile(file, 'wrong horse battery')).toThrow(/Wrong passphrase/);
  });

  it('opens key files made by tipeline-catalog', () => {
    // Written by tipeline-catalog's encryptKeyFile for the shared test seed.
    const file = {"format":"tipeline-signing-key:v1","keyId":"65b60673d6ed884b","publicKey":"ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=","kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"gjpdqwANe4Up/8epejEU9w=="},"cipher":{"name":"aes-256-gcm","iv":"URQ8rA129UOdeVvg","tag":"v6q7/qKXhNpYT9pafTK+OQ=="},"ciphertext":"QqE+TBt5c+tTzz95tULB9XBRYhydurbjFWb0Y+Xvoh8="};
    expect(publicKeyOf(openKeyFile(file as any, 'catalog passphrase'))).toBe(PUBLIC_KEY);
  });
});
