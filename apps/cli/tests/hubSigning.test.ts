import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyFile, keyIdOf, parseSignature, verifySignature } from '@tipeline/utils/hubSigning';
import { hubKeygen, hubSign, hubVerify } from '../src/hubSigningCommands';

let dir: string;
let keyFile: string;
let publicKey: string;
const sha = (data: string) => `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sign-'));
  const file = createKeyFile('a long test passphrase');
  publicKey = file.publicKey;
  keyFile = path.join(dir, 'key.json');
  fs.writeFileSync(keyFile, JSON.stringify(file));
  fs.mkdirSync(path.join(dir, 'hub', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hub', 'workflows', 'a.yml'), 'name: A');
  fs.writeFileSync(path.join(dir, 'hub', 'workflows', 'b.yml'), 'name: B, changed after publishing');
  fs.writeFileSync(
    path.join(dir, 'hub', 'hub.json'),
    JSON.stringify({
      name: 'kept',
      items: [
        { type: 'task', identifier: 'a', version: '1.0.0', file: 'workflows/a.yml', checksum: sha('name: A') },
        { type: 'task', identifier: 'b', version: '1.0.0', file: 'workflows/b.yml', checksum: sha('name: B') },
      ],
    })
  );
  process.env.TIPELINE_SIGNING_PASSPHRASE = 'a long test passphrase';
  process.exitCode = undefined;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  delete process.env.TIPELINE_SIGNING_PASSPHRASE;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const catalog = () => JSON.parse(fs.readFileSync(path.join(dir, 'hub', 'hub.json'), 'utf8'));

describe('tipeline hub sign', () => {
  it('signs items whose file matches, and refuses one changed behind its checksum', async () => {
    await hubSign(path.join(dir, 'hub'), { key: keyFile });
    const [a, b] = catalog().items;
    const parsed = parseSignature(a.signature)!;
    expect(parsed.keyId).toBe(keyIdOf(publicKey));
    expect(verifySignature(a, parsed.signature, publicKey)).toBe(true);
    expect(b.signature).toBeUndefined();
    expect(catalog().name).toBe('kept');
    expect(process.exitCode).toBe(1);
  });

  it('a dry run needs no key and writes nothing', async () => {
    const before = fs.readFileSync(path.join(dir, 'hub', 'hub.json'), 'utf8');
    await hubSign(path.join(dir, 'hub'), { key: path.join(dir, 'missing.json'), dryRun: true });
    expect(fs.readFileSync(path.join(dir, 'hub', 'hub.json'), 'utf8')).toBe(before);
  });

  it('refuses a wrong passphrase, writing nothing', async () => {
    process.env.TIPELINE_SIGNING_PASSPHRASE = 'not the passphrase';
    await expect(hubSign(path.join(dir, 'hub'), { key: keyFile })).rejects.toThrow(/Wrong passphrase/);
    expect(catalog().items[0].signature).toBeUndefined();
  });
});

describe('tipeline hub verify', () => {
  it('passes a signed item and fails the rest', async () => {
    await hubSign(path.join(dir, 'hub'), { key: keyFile });
    process.exitCode = undefined;
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((line: string) => void lines.push(line));
    hubVerify(path.join(dir, 'hub'), [publicKey]);
    expect(lines.find((l) => l.includes('task a'))).toMatch(/^ok/);
    expect(lines.find((l) => l.includes('task b'))).toMatch(/^FAIL.*not signed/);
    expect(process.exitCode).toBe(1);
  });

  it('fails everything against another key', async () => {
    await hubSign(path.join(dir, 'hub'), { key: keyFile });
    process.exitCode = undefined;
    const other = createKeyFile('another long passphrase').publicKey;
    const lines: string[] = [];
    vi.mocked(console.log).mockImplementation((line: string) => void lines.push(line));
    hubVerify(path.join(dir, 'hub'), [other]);
    expect(lines.find((l) => l.includes('task a'))).toMatch(/isn't one of the given keys/);
  });
});

describe('tipeline hub keygen', () => {
  it('writes an encrypted key file and refuses to overwrite it', async () => {
    const out = path.join(dir, 'new', 'key.json');
    await hubKeygen({ out });
    const file = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(file.format).toBe('tipeline-signing-key:v1');
    expect(fs.statSync(out).mode & 0o777).toBe(0o600);
    await expect(hubKeygen({ out })).rejects.toThrow(/already exists/);
  });
});
