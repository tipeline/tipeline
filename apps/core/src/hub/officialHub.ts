/**
 * The official hub and the keys its releases are signed with. Kept apart from HubService
 * so the signature check can read it without loading the database layer.
 */

/**
 * The official hub. Every Core has it from the first start, under this fixed id, so items
 * installed from it keep the same hub link on every machine. Like the Local workspace it
 * can't be edited or removed — its address ships with Tipeline — but it can be switched off.
 */
export const OFFICIAL_HUB = {
  id: 'tipeline-hub',
  name: 'Tipeline Hub',
  type: 'remote' as const,
  target: 'https://hub.tipeline.com',
};

/**
 * Public keys of the Tipeline release signing keys, by key id (see HubSignature).
 * Every item the official hub serves must be signed by one of these. The private keys
 * never touch the hub, GitHub or Cloudflare, so taking over the hub's hosting isn't
 * enough to ship code to Tipeline users.
 *
 * Rotating: add the new key here and ship a Core release, then sign with it; drop the
 * old key only once Cores that know the new one are what people run. A key listed
 * here can sign anything, so a key that leaked is removed in the next release.
 *
 * Generated with `node scripts/signing-key.mjs` in tipeline-catalog (it prints this line).
 */
export const OFFICIAL_HUB_KEYS: Readonly<Record<string, string>> = Object.freeze({
  // Release key 1, created 2026-12-07.
  '58916bafadb90338': 'jOjo8oTrfVHRvlnTer50Xw7E88NJvBST5hWOv/mTGL0=',
});
