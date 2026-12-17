import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IpcClient } from '../electron/main/utils/IpcClient';

// A real node-ipc server that refuses the first request like Core's IpcTransport does
// (`unauthorized`, naming the request), then counts sign-ins: the Desktop used to ignore
// the refusal, so the request was lost without a word.
const nodeIpcPath = createRequire(import.meta.url)
  .resolve('node-ipc')
  .replace(/\.cjs$/, '.js');
const socketRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-'));
const serverScript = path.join(socketRoot, 'server.mjs');
fs.writeFileSync(
  serverScript,
  `import ipc from ${JSON.stringify(nodeIpcPath)};
ipc.config.id = 'tipeline_core';
ipc.config.socketRoot = ${JSON.stringify(`${socketRoot}/`)};
ipc.config.silent = true;
let signIns = 0;
ipc.serve(() => {
  ipc.server.on('authenticate', (_, socket) => { signIns++; ipc.server.emit(socket, 'signIns', { signIns }); });
  ipc.server.on('exec', (message, socket) =>
    ipc.server.emit(socket, 'unauthorized', { ok: false, event: 'exec', correlationId: message.correlationId }));
});
ipc.server.start();`
);

let server: ChildProcess | null = null;
const waitFor = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
};

afterEach(() => {
  server?.kill('SIGKILL');
  delete process.env.TIPELINE_IPC_SOCKET_ROOT;
  fs.rmSync(socketRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('IpcClient when Core refuses a request', () => {
  it('hands the refusal to its listener, logs it, and signs in again', async () => {
    process.env.TIPELINE_IPC_SOCKET_ROOT = `${socketRoot}/`;
    server = spawn(process.execPath, [serverScript], { stdio: 'ignore' });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});

    const refused: any[] = [];
    let signIns = 0;
    await IpcClient.init({
      unauthorized: (data: any) => refused.push(data),
      signIns: (data: any) => (signIns = data.signIns),
    });
    await waitFor(() => signIns === 1);

    expect(IpcClient.send('exec', { correlationId: 'corr-1', payload: { identifier: 'wf' } })).toBe('sent');
    await waitFor(() => refused.length === 1 && signIns === 2);

    expect(refused[0]).toMatchObject({ event: 'exec', correlationId: 'corr-1' });
    expect(error.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/refused "exec" \(corr-1\)/);
    expect(signIns).toBe(2);
  }, 20_000);
});
