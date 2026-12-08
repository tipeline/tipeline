import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  createKeyFile,
  keyIdOf,
  openKeyFile,
  parsePublicKey,
  parseSignature,
  signItem,
  verifySignature,
  type SigningKeyFile,
} from '@tipeline/utils/hubSigning';

/**
 * `tipeline hub keygen`, `hub sign` and `hub verify`: tools for whoever publishes a hub.
 * They work on files only and don't need a running Core.
 *
 * The key file holds the private key encrypted with a passphrase. Its public key goes into
 * Tipeline as the hub's signing key (`tipeline hub add … --key`, or the hub's settings), and
 * from then on Tipeline installs only items from that hub that this key signed.
 */

export const DEFAULT_KEY_FILE = path.join(os.homedir(), '.tipeline-signing', 'hub-signing-key.json');

const keyFilePath = (file?: string) =>
  path.resolve((file || process.env.TIPELINE_SIGNING_KEY || DEFAULT_KEY_FILE).replace(/^~(?=$|\/)/, os.homedir()));

/** Reads a line from the terminal without echoing it. */
function readHidden(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return Promise.reject(
      new Error('The passphrase has to be typed at a terminal (or set TIPELINE_SIGNING_PASSPHRASE, for CI).')
    );
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (fn: () => void) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      fn();
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(() => resolve(value));
        if (ch === '\u0003') return done(() => reject(new Error('Cancelled.')));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const passphrase = (prompt: string) =>
  process.env.TIPELINE_SIGNING_PASSPHRASE ? Promise.resolve(process.env.TIPELINE_SIGNING_PASSPHRASE) : readHidden(prompt);

function printPublicKey(file: SigningKeyFile) {
  console.log(`\nKey id:     ${file.keyId}`);
  console.log(`Public key: ${file.publicKey}\n`);
  console.log('Give the public key to everyone who uses the hub (it is not secret):');
  console.log(`  tipeline hub add <name> <type> <address> --key ${file.publicKey}`);
  console.log('or paste it under Signing keys in the hub\'s settings in Tipeline.');
}

export async function hubKeygen(options: { out?: string; show?: boolean }) {
  const file = keyFilePath(options.out);
  if (options.show) {
    printPublicKey(JSON.parse(fs.readFileSync(file, 'utf8')));
    return;
  }
  if (fs.existsSync(file)) {
    throw new Error(`${file} already exists; not overwriting a signing key. Use --out for another file, or --show to see its public key.`);
  }
  const first = await passphrase('New passphrase (at least 12 characters): ');
  if (first.length < 12) throw new Error('The passphrase needs at least 12 characters.');
  if (!process.env.TIPELINE_SIGNING_PASSPHRASE && (await readHidden('Same passphrase again: ')) !== first) {
    throw new Error("The passphrases don't match.");
  }
  console.log('Encrypting (takes a moment)…');
  const keyFile = createKeyFile(first);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify(keyFile, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`Signing key written to ${file}`);
  console.log('Keep it, and its passphrase, somewhere safe and apart: without both you can no longer sign.');
  printPublicKey(keyFile);
}

interface HubItem {
  type: string;
  identifier: string;
  version: string;
  file?: string;
  checksum?: string;
  signature?: string;
  [key: string]: unknown;
}

function readCatalog(folder: string): { file: string; catalog: { items?: HubItem[]; [key: string]: unknown } } {
  const file = path.join(path.resolve(folder), 'hub.json');
  if (!fs.existsSync(file)) throw new Error(`No hub.json in ${path.resolve(folder)}. Point at the hub's folder (or a checkout of its repo).`);
  return { file, catalog: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

/** Why an item's file doesn't match its checksum, or null when it does. */
function fileProblem(folder: string, item: HubItem): string | null {
  if (!item.file) return 'has no "file"';
  if (/^https?:\/\//.test(item.file)) return `its file is a URL (${item.file}); sign a hub whose files are in the folder`;
  const match = /^sha256:([0-9a-f]{64})$/i.exec(String(item.checksum ?? '').trim());
  if (!match) return 'has no "checksum": "sha256:<hex>"';
  const filePath = path.isAbsolute(item.file) ? item.file : path.join(folder, item.file);
  if (!fs.existsSync(filePath)) return `its file ${item.file} isn't there`;
  const actual = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return actual === match[1].toLowerCase() ? null : `its file doesn't match its checksum (the file is sha256:${actual})`;
}

const label = (item: HubItem) => `${item.type} ${item.identifier} ${item.version}`;

/**
 * Signs every item in <folder>/hub.json whose file is in the folder and matches its
 * checksum. Anything else is listed and left unsigned, and the command fails, so a file
 * someone changed behind the checksum never gets a signature.
 */
export async function hubSign(folder: string, options: { key?: string; dryRun?: boolean }) {
  const root = path.resolve(folder);
  const { file, catalog } = readCatalog(root);
  const items = catalog.items ?? [];
  const problems = items.map((item) => ({ item, problem: fileProblem(root, item) }));
  const ready = problems.filter((p) => !p.problem).map((p) => p.item);
  const refused = problems.filter((p) => p.problem);

  if (!options.dryRun && ready.length) {
    const keyFile = keyFilePath(options.key);
    if (!fs.existsSync(keyFile)) throw new Error(`No signing key at ${keyFile}. Create one with: tipeline hub keygen`);
    const parsed: SigningKeyFile = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    const privateKey = openKeyFile(parsed, await passphrase(`Passphrase for signing key ${parsed.keyId}: `));
    for (const item of ready) item.signature = signItem(privateKey, item);
    fs.writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
  }

  console.log(`${options.dryRun ? 'Would sign' : 'Signed'} ${ready.length} of ${items.length} item(s) in ${file}`);
  for (const item of ready) console.log(`  ${label(item)}`);
  if (refused.length) {
    console.log(`\nNot signed: Tipeline will refuse these from a hub that requires signatures`);
    for (const { item, problem } of refused) console.log(`  ${label(item)}: ${problem}`);
    process.exitCode = 1;
  }
}

/**
 * Checks <folder>/hub.json the way Tipeline will for a hub with these signing keys: each
 * item signed by one of them, and each file matching its checksum. For CI and for
 * checking a hub before telling people to trust it.
 */
export function hubVerify(folder: string, keys: string[]) {
  const root = path.resolve(folder);
  const { file, catalog } = readCatalog(root);
  if (!keys.length) throw new Error('Give the public key(s) to check against: --key <public key>');
  const byId = Object.fromEntries(keys.map((key) => parsePublicKey(key)).map((key) => [keyIdOf(key), key]));
  let bad = 0;
  for (const item of catalog.items ?? []) {
    const signature = parseSignature(item.signature);
    const publicKey = signature ? byId[signature.keyId] : undefined;
    const problem = !item.signature
      ? 'not signed'
      : !signature
        ? "has a signature this version can't read"
        : !publicKey
          ? `signed with key ${signature.keyId}, which isn't one of the given keys`
          : !verifySignature(item, signature.signature, publicKey)
            ? 'signature does not match its name, version or checksum'
            : fileProblem(root, item);
    if (problem) bad++;
    console.log(`${problem ? 'FAIL' : 'ok  '}  ${label(item)}${problem ? `: ${problem}` : ''}`);
  }
  console.log(bad ? `\n${bad} item(s) in ${file} would be refused.` : `\nEvery item in ${file} verifies.`);
  if (bad) process.exitCode = 1;
}
