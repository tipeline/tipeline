import crypto from 'node:crypto';

// Node-only, so it has its own entry point (@tipeline/utils/hubSigning): the main barrel
// also runs in Desktop's renderer.
//
// Hub signatures. An item's `signature` is `ed25519:<key id>:<base64>` over this text
// (UTF-8, lines joined with "\n", no trailing newline):
//
//   tipeline-hub-item:v1
//   type:<type>
//   identifier:<identifier>
//   version:<version>
//   checksum:sha256:<lowercase hex>
//
// The key id is the first 16 hex characters of the SHA-256 of the raw 32-byte public key.
// tipeline-catalog's scripts/signing.mjs builds the same text and key files; both test the
// same vector, so Core, the CLI and the official hub's publisher can't drift apart.

export interface SignableItem {
  type: string;
  identifier: string;
  version: string;
  checksum?: string | null;
  signature?: string | null;
}

export const SIGNATURE_FORMAT = /^ed25519:([0-9a-f]{16}):([A-Za-z0-9+/]+={0,2})$/;
const PUBLIC_KEY_FORMAT = /^[A-Za-z0-9+/]{43}=$/;
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
// scrypt cost for key files: ~0.5 s and 128 MiB per try, which makes guessing slow.
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

export function signedMessage(item: SignableItem): string {
  return [
    'tipeline-hub-item:v1',
    `type:${item.type}`,
    `identifier:${item.identifier}`,
    `version:${item.version}`,
    `checksum:${String(item.checksum ?? '').trim().toLowerCase()}`,
  ].join('\n');
}

export function keyIdOf(publicKeyBase64: string): string {
  return crypto.createHash('sha256').update(Buffer.from(publicKeyBase64, 'base64')).digest('hex').slice(0, 16);
}

/**
 * A public key as people paste it: the base64 of the raw 32-byte Ed25519 key, optionally
 * as `<key id>:<key>` (the way `tipeline hub keygen` prints it). Returns the bare key, or
 * throws saying what's wrong. A key id that doesn't match the key is refused, since it
 * means the two halves came from different keys.
 */
export function parsePublicKey(input: string): string {
  const text = String(input ?? '').trim();
  const [maybeId, maybeKey] = text.includes(':') ? text.split(':', 2) : [null, text];
  const key = (maybeKey ?? '').trim();
  if (!PUBLIC_KEY_FORMAT.test(key) || Buffer.from(key, 'base64').length !== 32) {
    throw new Error(
      `"${text}" isn't a hub public key. Paste the "Public key" line \`tipeline hub keygen\` printed (44 characters, ending in "=").`
    );
  }
  if (maybeId !== null && maybeId.trim() !== keyIdOf(key)) {
    throw new Error(`The key id "${maybeId.trim()}" doesn't belong to that public key (its id is ${keyIdOf(key)}).`);
  }
  return key;
}

export function privateKeyFromSeed(seed: Buffer): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

export function publicKeyOf(privateKey: crypto.KeyObject): string {
  const jwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function publicKeyFrom(base64: string): crypto.KeyObject {
  const x = Buffer.from(base64, 'base64').toString('base64url');
  return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
}

export function signItem(privateKey: crypto.KeyObject, item: SignableItem): string {
  const keyId = keyIdOf(publicKeyOf(privateKey));
  const signature = crypto.sign(null, Buffer.from(signedMessage(item), 'utf8'), privateKey).toString('base64');
  return `ed25519:${keyId}:${signature}`;
}

/** The parts of a signature, or null when it isn't one this version can read. */
export function parseSignature(signature: unknown): { keyId: string; signature: string } | null {
  const match = SIGNATURE_FORMAT.exec(String(signature ?? '').trim());
  return match ? { keyId: match[1], signature: match[2] } : null;
}

/** True when the signature is valid for this item and made by `publicKey`. */
export function verifySignature(item: SignableItem, signature: string, publicKey: string): boolean {
  try {
    return crypto.verify(
      null,
      Buffer.from(signedMessage(item), 'utf8'),
      publicKeyFrom(publicKey),
      Buffer.from(signature, 'base64')
    );
  } catch {
    return false;
  }
}

// --- key files ---------------------------------------------------------------

export interface SigningKeyFile {
  format: 'tipeline-signing-key:v1';
  keyId: string;
  publicKey: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string };
  ciphertext: string;
}

/** A new key file: the private key encrypted with the passphrase (scrypt + AES-256-GCM). */
export function createKeyFile(passphrase: string, seed: Buffer = crypto.randomBytes(32)): SigningKeyFile {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32, SCRYPT);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()]);
  const publicKey = publicKeyOf(privateKeyFromSeed(seed));
  return {
    format: 'tipeline-signing-key:v1',
    keyId: keyIdOf(publicKey),
    publicKey,
    kdf: { name: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('base64') },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    ciphertext: ciphertext.toString('base64'),
  };
}

export function openKeyFile(file: SigningKeyFile, passphrase: string): crypto.KeyObject {
  if (file?.format !== 'tipeline-signing-key:v1') throw new Error('Not a Tipeline signing key file.');
  const { N, r, p, salt } = file.kdf;
  const key = crypto.scryptSync(passphrase, Buffer.from(salt, 'base64'), 32, { N, r, p, maxmem: SCRYPT.maxmem });
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(file.cipher.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(file.cipher.tag, 'base64'));
  let seed: Buffer;
  try {
    seed = Buffer.concat([decipher.update(Buffer.from(file.ciphertext, 'base64')), decipher.final()]);
  } catch {
    throw new Error('Wrong passphrase for the signing key.');
  }
  const privateKey = privateKeyFromSeed(seed);
  if (publicKeyOf(privateKey) !== file.publicKey) throw new Error("The signing key file is damaged: its keys don't match.");
  return privateKey;
}
