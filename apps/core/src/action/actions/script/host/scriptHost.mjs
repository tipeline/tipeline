// The script host: the process `script.runScript` code runs in
// (apps/docs/internals/organization-trust.md, decision 1). Core starts it with
// `child_process.fork` under Node's permission model with nothing allowed but reading the
// QuickJS files, and an empty environment. Each script runs in QuickJS compiled to
// WebAssembly: a separate JavaScript engine that can only reach the functions this file hands
// it (log, date and number formatting, base64). Plain JavaScript with no Core imports.
//
// Usage: node --permission … scriptHost.mjs <quickjs-emscripten-core ESM entry> <variant ESM entry>
//
// Core → host:  { type: 'run', id, code, context, timeout, memoryLimit }
//               context is JSON text; dates arrive as { "__tipelineDate": iso }.
//               { type: 'ping' }
// Host → Core:  { type: 'ready' } | { type: 'loadError', error }
//               { type: 'log', id, args }
//               { type: 'result', id, ok, value, undefined, error }
import { pathToFileURL } from 'node:url';

const [coreEntry, variantEntry] = process.argv.slice(2);

// Core pings while it still needs this host; a host it forgot exits on its own.
const QUIET_LIMIT_MS = 60_000;
let lastHeard = Date.now();
setInterval(() => {
  if (Date.now() - lastHeard > QUIET_LIMIT_MS) process.exit(0);
}, 10_000).unref();
process.on('disconnect', () => process.exit(0));

let QuickJS;
let shouldInterruptAfterDeadline;
try {
  const core = await import(pathToFileURL(coreEntry).href);
  const variant = (await import(pathToFileURL(variantEntry).href)).default;
  shouldInterruptAfterDeadline = core.shouldInterruptAfterDeadline;
  QuickJS = await core.newQuickJSWASMModuleFromVariant(variant);
} catch (err) {
  process.send({ type: 'loadError', error: { message: err?.message ?? String(err) } });
  process.exit(1);
}

// Runs inside QuickJS before the script: turns the context into globals and adds what QuickJS
// lacks, backed by Node in this process. Intl here is a subset: DateTimeFormat and
// NumberFormat (format, formatToParts, resolvedOptions), and the toLocale… methods.
const BOOTSTRAP = String.raw`
(() => {
  const host = globalThis.__tipelineHost;
  const send = globalThis.__tipelineLog;
  const contextText = globalThis.__tipelineContext;
  delete globalThis.__tipelineHost;
  delete globalThis.__tipelineLog;
  delete globalThis.__tipelineContext;

  const call = (...args) => {
    const answer = JSON.parse(host(JSON.stringify(args)));
    if (answer.error) {
      const Kind = { RangeError, TypeError, SyntaxError }[answer.error.name] ?? Error;
      throw new Kind(answer.error.message);
    }
    return answer.value;
  };
  // Numbers and times go as text so NaN and Infinity survive JSON.
  const timeOf = (d) => String(d === undefined ? Date.now() : d instanceof Date ? d.getTime() : new Date(d).getTime());

  for (const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
    Object.defineProperty(Date.prototype, method, {
      value: function (locales, options) { return call('date', method, String(this.getTime()), locales, options); },
      writable: true, configurable: true,
    });
  }
  Object.defineProperty(Number.prototype, 'toLocaleString', {
    value: function (locales, options) { return call('number', String(Number(this)), locales, options); },
    writable: true, configurable: true,
  });

  function formatter(kind, valueOf) {
    function Format(locales, options) {
      if (!(this instanceof Format)) return new Format(locales, options);
      call(kind, 'resolvedOptions', locales, options); // throws now for a bad locale or option
      Object.defineProperty(this, '_args', { value: [locales, options] });
    }
    Format.prototype.format = function (value) { return call(kind, 'format', ...this._args, valueOf(value)); };
    Format.prototype.formatToParts = function (value) { return call(kind, 'formatToParts', ...this._args, valueOf(value)); };
    Format.prototype.resolvedOptions = function () { return call(kind, 'resolvedOptions', ...this._args); };
    return Format;
  }
  globalThis.Intl = {
    DateTimeFormat: formatter('dateTimeFormat', timeOf),
    NumberFormat: formatter('numberFormat', (n) => String(Number(n))),
  };

  globalThis.btoa = (text) => call('btoa', String(text));
  globalThis.atob = (text) => call('atob', String(text));

  const logArg = (a) => {
    if (a === undefined) return { u: 1 };
    if (typeof a === 'function' || typeof a === 'symbol' || typeof a === 'bigint') return { s: String(a) };
    try {
      const json = JSON.stringify(a);
      return json === undefined ? { s: String(a) } : { j: json };
    } catch {
      return { s: String(a) };
    }
  };
  globalThis.log = (...args) => { send(JSON.stringify(args.map(logArg))); };

  const context = JSON.parse(contextText, (key, value) =>
    value && typeof value === 'object' && '__tipelineDate' in value
      ? new Date(value.__tipelineDate === null ? NaN : value.__tipelineDate)
      : value
  );
  for (const name of Object.keys(context)) globalThis[name] = context[name];
})();
`;

/** Answers the bootstrap's calls with Node's own Intl and base64. */
function hostCall(args) {
  // JSON turns undefined into null; Intl treats null options as an error, undefined as none.
  const [op, ...rest] = args.map((a) => (a === null ? undefined : a));
  switch (op) {
    case 'date': {
      const [method, time, locales, options] = rest;
      return new Date(Number(time))[method](locales, options);
    }
    case 'number': {
      const [value, locales, options] = rest;
      return Number(value).toLocaleString(locales, options);
    }
    case 'dateTimeFormat':
    case 'numberFormat': {
      const [method, locales, options, value] = rest;
      const format = op === 'dateTimeFormat' ? new Intl.DateTimeFormat(locales, options) : new Intl.NumberFormat(locales, options);
      if (method === 'resolvedOptions') return format.resolvedOptions();
      const input = op === 'dateTimeFormat' ? new Date(Number(value)) : Number(value);
      return method === 'formatToParts' ? format.formatToParts(input) : format.format(input);
    }
    case 'btoa':
      return btoa(rest[0]);
    case 'atob':
      return atob(rest[0]);
    default:
      throw new Error(`Unknown call ${op}`);
  }
}

const decodeLogArg = (a) => (a.u ? undefined : 's' in a ? a.s : JSON.parse(a.j));

/** Turns a QuickJS error value into a message Core shows. */
function messageOf(vm, errorHandle, timeout, memoryLimit) {
  const error = vm.dump(errorHandle);
  const message = typeof error === 'object' && error !== null ? (error.message ?? JSON.stringify(error)) : String(error);
  if (error?.name === 'InternalError' && message === 'interrupted') {
    return `Stopped after ${timeout / 1000} s: the script didn't finish.`;
  }
  if (error?.name === 'InternalError' && /out of memory/i.test(message)) {
    return `The script used more than ${Math.round(memoryLimit / 1024 / 1024)} MB of memory.`;
  }
  return message;
}

/** The script's return value as plain data: what's JSON-safe, like vm2's result was. */
function valueOf(vm, handle) {
  switch (vm.typeof(handle)) {
    case 'undefined':
    case 'function':
    case 'symbol':
      return { undefined: true };
    case 'number':
      return { value: vm.getNumber(handle) };
    case 'string':
      return { value: vm.getString(handle) };
    case 'boolean':
      return { value: vm.dump(handle) };
    case 'bigint':
      return { value: vm.getBigInt(handle) };
    default: {
      const json = vm.getProp(vm.global, 'JSON');
      const stringify = vm.getProp(json, 'stringify');
      json.dispose();
      const result = vm.callFunction(stringify, vm.undefined, handle);
      stringify.dispose();
      if (result.error) return { errorHandle: result.error };
      const text = result.value;
      const out = vm.typeof(text) === 'string' ? { value: JSON.parse(vm.getString(text)) } : { undefined: true };
      text.dispose();
      return out;
    }
  }
}

function run({ id, code, context, timeout, memoryLimit }) {
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(memoryLimit);
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeout));
  const vm = runtime.newContext();
  try {
    const hostFn = vm.newFunction('host', (argsHandle) => {
      let answer;
      try {
        answer = { value: hostCall(JSON.parse(vm.getString(argsHandle))) };
      } catch (err) {
        answer = { error: { name: err?.name, message: err?.message ?? String(err) } };
      }
      return vm.newString(JSON.stringify(answer));
    });
    const logFn = vm.newFunction('log', (argsHandle) => {
      process.send({ type: 'log', id, args: JSON.parse(vm.getString(argsHandle)).map(decodeLogArg) });
    });
    const contextHandle = vm.newString(context);
    vm.setProp(vm.global, '__tipelineHost', hostFn);
    vm.setProp(vm.global, '__tipelineLog', logFn);
    vm.setProp(vm.global, '__tipelineContext', contextHandle);
    hostFn.dispose();
    logFn.dispose();
    contextHandle.dispose();

    const boot = vm.evalCode(BOOTSTRAP, 'bootstrap.js');
    if (boot.error) {
      const message = messageOf(vm, boot.error, timeout, memoryLimit);
      boot.error.dispose();
      return { id, ok: false, error: { message } };
    }
    boot.value.dispose();

    // The code is the body of an async function, as it always was.
    const started = vm.evalCode(`(async () => {\n${code}\n})()`, 'script.js');
    if (started.error) {
      const message = messageOf(vm, started.error, timeout, memoryLimit);
      started.error.dispose();
      return { id, ok: false, error: { message } };
    }
    const promise = started.value;
    const jobs = runtime.executePendingJobs();
    if (jobs.error) {
      const message = messageOf(vm, jobs.error, timeout, memoryLimit);
      jobs.error.dispose();
      promise.dispose();
      return { id, ok: false, error: { message } };
    }
    const state = vm.getPromiseState(promise);
    promise.dispose();
    // Nothing a script can call settles a promise later (no timers, no network), so one still
    // pending now never will.
    if (state.type === 'pending') {
      return { id, ok: false, error: { message: "The script didn't finish: it waits for something that never happens." } };
    }
    if (state.type === 'rejected') {
      const message = messageOf(vm, state.error, timeout, memoryLimit);
      state.error.dispose();
      return { id, ok: false, error: { message } };
    }
    try {
      const out = valueOf(vm, state.value);
      if (out.errorHandle) {
        // A result JSON can't hold (a circular object).
        const message = messageOf(vm, out.errorHandle, timeout, memoryLimit);
        out.errorHandle.dispose();
        return { id, ok: false, error: { message } };
      }
      return { id, ok: true, ...out };
    } finally {
      state.value.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

process.on('message', (msg) => {
  lastHeard = Date.now();
  if (msg?.type !== 'run') return;
  let reply;
  try {
    reply = run(msg);
  } catch (err) {
    reply = { id: msg.id, ok: false, error: { message: err?.message ?? String(err) } };
  }
  process.send({ type: 'result', ...reply });
});

process.send({ type: 'ready' });
