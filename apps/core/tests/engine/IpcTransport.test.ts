import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPCModule } from 'node-ipc';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IpcTransport } from '@engine/IpcTransport';

// Real node-ipc: the crash this guards against is thrown inside its socket callback.
describe('IpcTransport with bad messages', () => {
  const ipc = new (IPCModule as any)();
  const socketRoot = `${mkdtempSync(join(tmpdir(), 'tl-ipc-'))}/`;
  const socketPath = `${socketRoot}app.test_core`;
  const fatal = vi.fn();
  const handled = vi.fn();
  let transport: IpcTransport;

  beforeAll(async () => {
    ipc.config.id = 'test_core';
    ipc.config.appspace = 'app.';
    ipc.config.socketRoot = socketRoot;
    ipc.config.silent = true;
    process.on('uncaughtException', fatal);
    process.on('unhandledRejection', fatal);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    transport = new IpcTransport(ipc, 'secret');
    await new Promise<void>((resolve) => {
      ipc.serve(socketPath, () => {
        transport.attach();
        transport.on('ping', (message) => handled(message));
        transport.on('throws', (message) => handled(message.correlationId));
        transport.on('rejects', async (message) => handled(message.correlationId));
        resolve();
      });
      ipc.server.start();
    });
  });

  afterAll(() => {
    ipc.server.stop();
    process.off('uncaughtException', fatal);
    process.off('unhandledRejection', fatal);
    vi.restoreAllMocks();
    rmSync(socketRoot, { recursive: true, force: true });
  });

  /** Sends raw frames on one connection, the way node-ipc's parser reads them. */
  async function send(...messages: object[]) {
    const socket = net.connect(socketPath);
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(messages.map((m) => `${JSON.stringify(m)}\f`).join(''));
    await new Promise((resolve) => setTimeout(resolve, 100));
    socket.destroy();
  }

  const authenticate = { type: 'authenticate', data: { token: 'secret' } };

  it('ignores a message with no event name, and carries on', async () => {
    await send({ data: { correlationId: 'x' } }, authenticate, { type: 'ping', data: { ok: true } });
    expect(fatal).not.toHaveBeenCalled();
    expect(handled).toHaveBeenCalledWith({ ok: true });
  });

  // node-ipc 14 sends these as they are; 12 sent {} and the handlers read message.correlationId.
  it('gives handlers {} for a null, empty or missing payload, as node-ipc 12 did', async () => {
    handled.mockClear();
    await send(authenticate, { type: 'ping', data: null }, { type: 'ping', data: '' }, { type: 'ping' });
    expect(handled.mock.calls).toEqual([[{}], [{}], [{}]]);
  });

  it('survives a handler that throws on a message with no data', async () => {
    await send(authenticate, { type: 'throws' }, { type: 'rejects' });
    expect(fatal).not.toHaveBeenCalled();
  });

  /** Like send, but returns the frames Core wrote back. */
  async function exchange(...messages: object[]) {
    const socket = net.connect(socketPath);
    let received = '';
    socket.on('data', (chunk) => (received += chunk.toString()));
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(messages.map((m) => `${JSON.stringify(m)}\f`).join(''));
    await new Promise((resolve) => setTimeout(resolve, 100));
    socket.destroy();
    return received.split('\f').filter(Boolean).map((frame) => JSON.parse(frame));
  }

  // A refused request used to be answered with only the event name, which the Desktop
  // ignored, and nothing was logged: a run asked for then just never happened.
  it('refuses a request before authentication by name and correlationId, and logs it', async () => {
    handled.mockClear();
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    const replies = await exchange({ type: 'ping', data: { correlationId: 'corr-x' } });
    expect(handled).not.toHaveBeenCalled();
    expect(replies).toContainEqual({
      type: 'unauthorized',
      data: expect.objectContaining({ ok: false, event: 'ping', correlationId: 'corr-x' }),
    });
    expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/refused "ping".*corr-x/i);
  });

  it('logs a wrong token', async () => {
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    const replies = await exchange({ type: 'authenticate', data: { token: 'nope' } });
    expect(replies).toContainEqual({ type: 'unauthorized', data: expect.objectContaining({ ok: false }) });
    expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/token/i);
  });
});
