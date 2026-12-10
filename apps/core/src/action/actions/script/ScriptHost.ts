import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fork, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';

/**
 * The script host (apps/docs/internals/organization-trust.md, decision 1): `script.runScript`
 * code runs in QuickJS (WebAssembly) inside its own Node process, never in Core. The process
 * starts under Node's permission model with nothing allowed but reading its own file and the
 * QuickJS packages, no child processes and an empty environment, so even an escape from
 * QuickJS lands somewhere with no files, programs or secrets.
 *
 * One host per Core thread (each run thread has its own), started on first use, reused for
 * later scripts, stopped when idle and when Core ends (it exits by itself when it stops
 * hearing from Core). A script that hangs or uses too much memory fails its own step; a host
 * that dies fails the scripts it was running and the next script starts a new one.
 */

const HOST_SCRIPT = fs.realpathSync(fileURLToPath(new URL('./host/scriptHost.mjs', import.meta.url)));
const IDLE_MS = 5 * 60_000;
const PING_MS = 15_000;
/** How long past its own timeout Core waits for the host before giving up on it. */
const GRACE_MS = 5_000;
export const SCRIPT_MEMORY_LIMIT = 256 * 1024 * 1024;

/** A package's folder and ESM entry, found from where Core resolves it. */
function packageOf(name: string, from: string): { folder: string; entry: string } {
  const resolved = fs.realpathSync(createRequire(from).resolve(name));
  let folder = path.dirname(resolved);
  while (!fs.existsSync(path.join(folder, 'package.json'))) {
    const parent = path.dirname(folder);
    if (parent === folder) throw new Error(`Can't find the package folder of ${name}`);
    folder = parent;
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'));
  const exported = pkg.exports?.['.']?.import;
  return { folder, entry: exported ? path.join(folder, exported) : resolved };
}

let quickjsFiles: { core: string; variant: string; folders: string[] } | null = null;

function quickjs() {
  if (!quickjsFiles) {
    const core = packageOf('quickjs-emscripten-core', import.meta.url);
    const variant = packageOf('@jitl/quickjs-wasmfile-release-sync', import.meta.url);
    const ffi = packageOf('@jitl/quickjs-ffi-types', variant.entry);
    quickjsFiles = { core: core.entry, variant: variant.entry, folders: [core.folder, variant.folder, ffi.folder] };
  }
  return quickjsFiles;
}

/** Node flags for the host: read its own file and QuickJS, nothing else. */
export function scriptHostFlags(): string[] {
  return ['--permission', `--allow-fs-read=${HOST_SCRIPT}`, ...quickjs().folders.map((f) => `--allow-fs-read=${f}`)];
}

/** The host's environment: the time zone and locale for dates, nothing else. */
function hostEnv(): NodeJS.ProcessEnv {
  const pick = (names: string[]) =>
    Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]]));
  return {
    ...pick(['TZ', 'LANG', 'LC_ALL']),
    // Desktop runs Core on Electron's Node: the same binary, in Node mode.
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  };
}

/** Context as JSON text for the host, with dates kept as dates. */
export function encodeContext(context: Record<string, unknown>): string {
  const walk = (value: unknown): unknown => {
    if (value instanceof Date) return { __tipelineDate: Number.isNaN(value.getTime()) ? null : value.toISOString() };
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object' && !ArrayBuffer.isView(value) && typeof (value as any).toJSON !== 'function') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
    }
    return value;
  };
  return JSON.stringify(walk(context)) ?? '{}';
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onLog?: (args: unknown[]) => void;
  timer: NodeJS.Timeout;
}

class ScriptHostProcess {
  readonly child: ChildProcess;
  readonly ready: Promise<void>;
  lastUsed = Date.now();
  private nextId = 1;
  private active = 0;
  private pending = new Map<number, Pending>();
  private timers: NodeJS.Timeout[] = [];
  stopped = false;

  constructor(private readonly onGone: (host: ScriptHostProcess) => void) {
    const { core, variant } = quickjs();
    this.child = fork(HOST_SCRIPT, [core, variant], {
      execArgv: scriptHostFlags(),
      env: hostEnv(),
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    this.ready = new Promise((resolve, reject) => {
      const onMessage = (msg: any) => {
        if (msg?.type === 'ready') {
          this.child.off('message', onMessage);
          resolve();
        } else if (msg?.type === 'loadError') {
          this.child.off('message', onMessage);
          reject(new Error(`The script sandbox could not start: ${msg.error?.message ?? 'unknown error'}`));
        }
      };
      this.child.on('message', onMessage);
      this.child.once('exit', (code) => reject(new Error(`The script sandbox stopped before it was ready (exit ${code})`)));
    });
    this.ready.catch(() => undefined);
    this.child.on('message', (msg: any) => this.onMessage(msg));
    this.child.on('exit', (code, signal) => this.gone(code, signal));
    this.child.on('error', () => undefined);
    this.timers.push(setInterval(() => this.child.connected && this.child.send({ type: 'ping' }), PING_MS));
    this.timers.push(
      setInterval(() => {
        if (!this.pending.size && Date.now() - this.lastUsed > IDLE_MS) this.stop();
      }, 30_000)
    );
    for (const timer of this.timers) timer.unref();
    // The host never keeps Core (or a test run) alive by itself.
    this.child.unref();
    (this.child as any).channel?.unref?.();
  }

  async run(code: string, context: string, timeout: number, onLog?: (args: unknown[]) => void): Promise<unknown> {
    // Holds the caller's process open while a script is starting or running.
    this.active++;
    (this.child as any).channel?.ref?.();
    try {
      await this.ready;
    } catch (err) {
      this.release();
      throw err;
    }
    this.lastUsed = Date.now();
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      // QuickJS stops the script itself at `timeout`; this only catches a host that stopped answering.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Stopped after ${timeout / 1000} s: the script didn't finish.`));
        this.stop();
      }, timeout + GRACE_MS);
      this.pending.set(id, { resolve, reject, onLog, timer });
      try {
        this.child.send({ type: 'run', id, code, context, timeout, memoryLimit: SCRIPT_MEMORY_LIMIT });
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`Couldn't send the script to its sandbox: ${err?.message ?? err}`));
      }
    }).finally(() => {
      this.lastUsed = Date.now();
      this.release();
    });
  }

  private release() {
    this.active--;
    if (this.active === 0) (this.child as any).channel?.unref?.();
  }

  private onMessage(msg: any) {
    const call = this.pending.get(msg?.id);
    if (!call) return;
    if (msg.type === 'log') {
      if (call.onLog) call.onLog(msg.args ?? []);
      else console.log('[Script Log]:', ...(msg.args ?? []));
      return;
    }
    if (msg.type !== 'result') return;
    clearTimeout(call.timer);
    this.pending.delete(msg.id);
    if (msg.ok) call.resolve(msg.undefined ? undefined : msg.value);
    else call.reject(new Error(msg.error?.message ?? 'The script failed'));
  }

  private gone(code: number | null, signal: NodeJS.Signals | null) {
    for (const timer of this.timers) clearInterval(timer);
    const why = this.stopped ? 'was stopped' : `stopped unexpectedly (${signal ?? `exit ${code}`})`;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(`The script sandbox ${why} while running this script`));
    }
    this.pending.clear();
    this.onGone(this);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.child.kill();
  }
}

export class ScriptHost {
  private static host: ScriptHostProcess | null = null;

  /** Runs a script in the sandbox and returns what it returned (`undefined` when nothing). */
  static async run(
    code: string,
    context: Record<string, unknown>,
    { timeout, onLog }: { timeout: number; onLog?: (args: unknown[]) => void }
  ): Promise<unknown> {
    const encoded = encodeContext(context);
    if (!this.host || this.host.stopped) {
      this.host = new ScriptHostProcess((gone) => {
        if (this.host === gone) this.host = null;
      });
    }
    return await this.host.run(code, encoded, timeout, onLog);
  }

  static stop() {
    const host = this.host;
    this.host = null;
    host?.stop();
  }

  static get running(): boolean {
    return this.host !== null;
  }
}
