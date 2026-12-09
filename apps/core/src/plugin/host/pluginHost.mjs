// A plugin host: the process one plugin's code runs in (apps/docs/internals/plugin-permissions.md,
// stage 2). Core starts it with `child_process.fork`, under Node's permission model with only
// what the plugin declared, and sends it action calls over IPC. Plain JavaScript with no Core
// imports: everything this file loads runs with the plugin's permissions, not Core's.
//
// Usage: node --permission … pluginHost.mjs <plugin entry file>
//
// Core → host:  { type: 'call', id, action, params, filePath }
//               { type: 'liveResult', id, ok, value, error }   (answer to a liveCall)
//               { type: 'ping' }
// Host → Core:  { type: 'ready' } | { type: 'loadError', error }
//               { type: 'result', id, ok, value, error }
//               { type: 'liveCall', id, call, handle, method, args }
//
// Live objects (an SSH connection from ssh.connect) never leave Core: a param holding one
// arrives as { __tipelineLive: handle, methods: [...] }, and this file turns it into a stand-in
// whose methods ask Core to run them on the real object.
import { pathToFileURL } from 'node:url';

const entry = process.argv[2];
// Core pings while it still needs this host; a host it forgot (its run thread was ended)
// exits on its own.
const QUIET_LIMIT_MS = 60_000;
let lastHeard = Date.now();
setInterval(() => {
  if (Date.now() - lastHeard > QUIET_LIMIT_MS && pendingCalls === 0) process.exit(0);
}, 10_000).unref();
process.on('disconnect', () => process.exit(0));

const errorOf = (err) => ({
  message: err?.message ?? String(err),
  ...(err?.name && err.name !== 'Error' ? { name: err.name } : {}),
  ...(err?.code ? { code: err.code } : {}),
});

let pendingCalls = 0;
let nextLiveId = 1;
const liveWaiting = new Map();

function liveStandIn(callId, marker) {
  const standIn = {};
  for (const method of marker.methods) {
    standIn[method] = (...args) =>
      new Promise((resolve, reject) => {
        const id = nextLiveId++;
        liveWaiting.set(id, { resolve, reject });
        process.send({ type: 'liveCall', id, call: callId, handle: marker.__tipelineLive, method, args });
      });
  }
  return standIn;
}

/** Params as the plugin sees them: live-object markers turned into stand-ins. */
function revive(callId, value) {
  if (Array.isArray(value)) return value.map((item) => revive(callId, item));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    if (typeof value.__tipelineLive === 'number' && Array.isArray(value.methods)) return liveStandIn(callId, value);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revive(callId, item)]));
  }
  return value;
}

let actions;
try {
  const mod = await import(pathToFileURL(entry).href);
  const definition = mod.default ?? mod;
  actions = definition?.actions;
  if (!actions || typeof actions !== 'object') throw new Error('it must export { group, actions }');
  process.send({ type: 'ready' });
} catch (err) {
  process.send({ type: 'loadError', error: errorOf(err) });
  process.exit(1);
}

process.on('message', async (msg) => {
  lastHeard = Date.now();
  if (msg?.type === 'liveResult') {
    const waiting = liveWaiting.get(msg.id);
    if (!waiting) return;
    liveWaiting.delete(msg.id);
    if (msg.ok) waiting.resolve(msg.value);
    else waiting.reject(Object.assign(new Error(msg.error?.message ?? 'Core could not run it'), msg.error ?? {}));
    return;
  }
  if (msg?.type !== 'call') return;
  pendingCalls++;
  try {
    const action = actions[msg.action];
    if (typeof action !== 'function') throw new Error(`Unknown action ${msg.action}`);
    const task = { getFilePath: () => msg.filePath ?? undefined };
    const value = await action(revive(msg.id, msg.params ?? {}), task);
    try {
      process.send({ type: 'result', id: msg.id, ok: true, value });
    } catch (err) {
      // A result that can't be copied to Core (a function, a live object): say so plainly.
      process.send({
        type: 'result',
        id: msg.id,
        ok: false,
        error: { message: `${msg.action} returned something that can't leave the plugin (${err?.message ?? err}); actions must return data` },
      });
    }
  } catch (err) {
    process.send({ type: 'result', id: msg.id, ok: false, error: errorOf(err) });
  } finally {
    pendingCalls--;
  }
});
