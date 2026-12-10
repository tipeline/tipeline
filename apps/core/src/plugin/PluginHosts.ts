import fs from 'fs';
import os from 'os';
import path from 'path';
import { fork, spawn, type ChildProcess } from 'child_process';
import { fileURLToPath } from 'url';
import type { PluginPermissions } from '@tipeline/utils';
import { pluginIsolation, sandboxCommand, sandboxProfile } from '@/plugin/PluginSandbox';
import { PluginEgressProxy } from '@/plugin/PluginEgressProxy';

/**
 * Plugin hosts (apps/docs/internals/plugin-permissions.md, stage 2): each turned-on plugin's
 * code runs in its own Node process, started under Node's permission model with only what
 * the plugin declared, never in Core. Core sends it action calls over IPC.
 *
 * - One host per plugin, reused across calls; started on first use, stopped when idle, when
 *   the plugin is turned off, updated or removed, and when Core (or the run thread that
 *   started it) ends: the host exits by itself when it stops hearing from Core.
 * - `files: "workflow"`: the files a call names in params marked `file: "read" | "write"` are
 *   granted when the host starts (Node fixes permissions then), so a call naming other files
 *   gets a host started for those.
 * - On macOS, a host also runs in the operating system's sandbox (PluginSandbox): no reads
 *   outside its grants, and network only through its proxy (PluginEgressProxy), which lets
 *   through the hosts the plugin declared. Elsewhere, or when the sandbox isn't working,
 *   Node's flags are all there is, and network can't be restricted.
 * - Live objects in params (an SSH connection) stay in Core; the host gets a stand-in whose
 *   method calls Core runs on the real object, only for objects that call carried.
 */

export interface PluginHostSpec {
  key: string;
  /** The plugin's folder and entry file, as real paths. */
  folder: string;
  entry: string;
  /** What it declared; null when it declared nothing (full access, still out of Core). */
  permissions: PluginPermissions | null;
  /** Params that name files, by action: `file: "read"` or `"write"` in its param defs. */
  fileParams: Record<string, { name: string; mode: 'read' | 'write' }[]>;
}

/** How each loaded plugin's hosts are started, by key (filled by PluginLoader). */
export const PluginHostRegistry: Record<string, PluginHostSpec> = {};

const HOST_SCRIPT = fs.realpathSync(fileURLToPath(new URL('./host/pluginHost.mjs', import.meta.url)));
const IDLE_MS = 5 * 60_000;
const PING_MS = 15_000;
/** Hosts kept per plugin at once (file plugins get one per set of files). */
const HOSTS_PER_PLUGIN = 4;

interface FileGrants {
  read: string[];
  write: string[];
}

/** The real path Node's permission checks compare against, for a path that may not exist yet. */
function realPathOf(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    const parent = path.dirname(target);
    return parent === target ? target : path.join(realPathOf(parent), path.basename(target));
  }
}

/** The outermost folder that would have to be created for `target` (or `target` itself). */
function firstMissing(target: string): string {
  let missing = target;
  for (let parent = path.dirname(missing); parent !== missing && !fs.existsSync(parent); parent = path.dirname(parent)) {
    missing = parent;
  }
  return missing;
}

/**
 * A file param's value as the paths it names, read the way plugins read it: a list, a JSON
 * list in text, or comma/newline-separated text; list items may be `{ path }`, `{ media }` or
 * `{ file }` objects. URLs and data: URIs aren't files.
 */
function pathsIn(value: unknown): string[] {
  let items: unknown[] = [];
  if (Array.isArray(value)) items = value;
  else if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = text.split(/[\n,]/);
      }
    } else items = text.split(/[\n,]/);
  }
  return items
    .map((item) => (typeof item === 'string' ? item : ((item as any)?.path ?? (item as any)?.media ?? (item as any)?.file)))
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item && !/^(data|https?):/i.test(item));
}

/**
 * The files a call may touch, from its params marked as files, resolved the way plugins
 * resolve them: `~` is the home folder, relative paths start at the workflow file's folder.
 */
export function fileGrantsFor(spec: PluginHostSpec, action: string, params: any, workflowFile?: string): FileGrants {
  const grants: FileGrants = { read: [], write: [] };
  if (spec.permissions?.files !== 'workflow') return grants;
  const base = workflowFile ? path.dirname(workflowFile) : process.cwd();
  for (const { name, mode } of spec.fileParams[action] ?? []) {
    for (const raw of pathsIn(params?.[name])) {
      const expanded = raw === '~' || raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(1)) : raw;
      const real = realPathOf(path.resolve(base, expanded));
      grants.read.push(real);
      if (mode === 'write') {
        // Writing may need to create missing folders first: grant from the first missing
        // one. Node only treats a grant on a path that doesn't exist yet as a folder in its
        // wildcard form, so a missing one gets both.
        const missing = firstMissing(real);
        grants.write.push(missing);
        if (!fs.existsSync(missing)) grants.write.push(`${missing}/*`);
      }
    }
  }
  grants.read = [...new Set(grants.read)].sort();
  grants.write = [...new Set(grants.write)].sort();
  return grants;
}

/** Node flags for a host, from what the plugin declared and the files this call may touch. */
export function hostFlags(spec: PluginHostSpec, grants: FileGrants, tempDir: string): string[] {
  if (!spec.permissions) return [];
  const flags = [
    '--permission',
    `--allow-fs-read=${HOST_SCRIPT}`,
    `--allow-fs-read=${spec.folder}`,
    `--allow-fs-read=${tempDir}`,
    `--allow-fs-write=${tempDir}`,
  ];
  const { files, programs } = spec.permissions;
  if (files === 'read') flags.push('--allow-fs-read=*');
  if (files === 'write') flags.push('--allow-fs-read=*', '--allow-fs-write=*');
  if (files === 'workflow') {
    for (const p of grants.read) flags.push(`--allow-fs-read=${p}`);
    for (const p of grants.write) flags.push(`--allow-fs-write=${p}`);
  }
  if (programs) flags.push('--allow-child-process');
  return flags;
}

/** The host's environment: almost nothing, so a plugin can't read secrets from it. */
function hostEnv(spec: PluginHostSpec, tempDir: string, proxyPort: number | null = null): NodeJS.ProcessEnv {
  if (!spec.permissions) return { ...process.env, TMPDIR: tempDir };
  const pick = (names: string[]) =>
    Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]]));
  return {
    ...pick(['TZ', 'LANG', 'LC_ALL']),
    // Programs it runs (Drush, ssh) need to be found and to find the user's settings.
    ...(spec.permissions.programs ? pick(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'SSH_AUTH_SOCK']) : {}),
    TMPDIR: tempDir,
    // Desktop runs Core on Electron's Node: the same binary, in Node mode.
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    // In the sandbox, its proxy is the only way out: fetch, http and https all use it.
    ...(proxyPort !== null
      ? {
          HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
          HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
          NODE_USE_ENV_PROXY: '1',
        }
      : {}),
  };
}

/** Whether a value is a live object (a connection, a client) rather than data. */
function isLive(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Buffer.isBuffer(value) || value instanceof Date || ArrayBuffer.isView(value) || value instanceof Map || value instanceof Set) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== Array.prototype && proto !== null) return true;
  return Object.values(value).some((v) => typeof v === 'function');
}

function methodsOf(value: object): string[] {
  const names = new Set<string>();
  for (let o: any = value; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const name of Object.getOwnPropertyNames(o)) {
      if (name !== 'constructor' && typeof (value as any)[name] === 'function') names.add(name);
    }
  }
  return [...names];
}

/** Params as sent to a host: live objects swapped for markers, kept in `lives`. */
function encodeParams(value: unknown, lives: object[]): unknown {
  if (Array.isArray(value)) return value.map((item) => encodeParams(item, lives));
  if (isLive(value)) {
    lives.push(value as object);
    return { __tipelineLive: lives.length - 1, methods: methodsOf(value as object) };
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeParams(v, lives)]));
  }
  return value;
}

const errorFrom = (error: any) =>
  Object.assign(new Error(error?.message ?? 'The plugin failed'), error?.code ? { code: error.code } : {});

class PluginHost {
  readonly child: ChildProcess;
  readonly ready: Promise<void>;
  lastUsed = Date.now();
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; lives: object[] }>();
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;

  constructor(
    readonly spec: PluginHostSpec,
    readonly id: string,
    grants: FileGrants,
    private readonly tempDir: string,
    private readonly onGone: (host: PluginHost) => void,
    /** Its proxy's port when it runs in the macOS sandbox, else null. */
    proxyPort: number | null = null
  ) {
    const execArgv = hostFlags(spec, grants, tempDir);
    if (proxyPort !== null && spec.permissions) {
      const profile = sandboxProfile({
        execPath: process.execPath,
        hostScript: HOST_SCRIPT,
        pluginFolder: spec.folder,
        tempDir,
        files: spec.permissions.files,
        grants,
        proxyPort,
        electron: !!process.versions.electron,
      });
      const { command, args } = sandboxCommand(profile, process.execPath, [...execArgv, HOST_SCRIPT, spec.entry]);
      this.child = spawn(command, args, {
        cwd: spec.folder,
        env: hostEnv(spec, tempDir, proxyPort),
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
    } else {
      this.child = fork(HOST_SCRIPT, [spec.entry], {
        cwd: spec.folder,
        execArgv,
        env: hostEnv(spec, tempDir),
        serialization: 'advanced',
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      });
    }
    this.ready = new Promise((resolve, reject) => {
      const onMessage = (msg: any) => {
        if (msg?.type === 'ready') {
          this.child.off('message', onMessage);
          resolve();
        } else if (msg?.type === 'loadError') {
          this.child.off('message', onMessage);
          reject(new Error(`Plugin "${spec.key}" could not start: ${msg.error?.message ?? 'unknown error'}`));
        }
      };
      this.child.on('message', onMessage);
      this.child.once('exit', (code) => reject(new Error(`Plugin "${spec.key}" stopped before it was ready (exit ${code})`)));
    });
    this.ready.catch(() => undefined);
    this.child.on('message', (msg: any) => this.onMessage(msg));
    this.child.on('exit', (code, signal) => this.gone(code, signal));
    this.child.on('error', () => undefined);
    // While Core needs it: a host that stops hearing from Core exits by itself (pluginHost.mjs).
    this.timers.push(setInterval(() => this.child.connected && this.child.send({ type: 'ping' }), PING_MS));
    this.timers.push(
      setInterval(() => {
        if (!this.pending.size && Date.now() - this.lastUsed > IDLE_MS) this.stop();
      }, 30_000)
    );
    for (const timer of this.timers) timer.unref();
  }

  get busy() {
    return this.pending.size > 0;
  }

  async call(action: string, params: unknown, workflowFile?: string): Promise<unknown> {
    await this.ready;
    this.lastUsed = Date.now();
    const lives: object[] = [];
    const payload = encodeParams(params ?? {}, lives);
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, lives });
      try {
        this.child.send({ type: 'call', id, action, params: payload, filePath: workflowFile });
      } catch (err: any) {
        this.pending.delete(id);
        reject(new Error(`Couldn't send the step to plugin "${this.spec.key}": ${err?.message ?? err}`));
      }
    }).finally(() => {
      this.lastUsed = Date.now();
    });
  }

  private async onMessage(msg: any) {
    if (msg?.type === 'result') {
      const call = this.pending.get(msg.id);
      if (!call) return;
      this.pending.delete(msg.id);
      if (msg.ok) call.resolve(msg.value);
      else call.reject(errorFrom(msg.error));
      return;
    }
    if (msg?.type === 'liveCall') {
      // Only an object this very call carried, only a method it has.
      const target: any = this.pending.get(msg.call)?.lives[msg.handle];
      try {
        if (!target || typeof target[msg.method] !== 'function') throw new Error(`No such object for this step`);
        const value = await target[msg.method](...(msg.args ?? []));
        this.child.send({ type: 'liveResult', id: msg.id, ok: true, value });
      } catch (err: any) {
        if (this.child.connected) {
          this.child.send({ type: 'liveResult', id: msg.id, ok: false, error: { message: err?.message ?? String(err), code: err?.code } });
        }
      }
    }
  }

  private gone(code: number | null, signal: NodeJS.Signals | null) {
    for (const timer of this.timers) clearInterval(timer);
    const why = this.stopped ? 'was stopped' : `stopped unexpectedly (${signal ?? `exit ${code}`})`;
    for (const call of this.pending.values()) call.reject(new Error(`Plugin "${this.spec.key}" ${why} while running this step`));
    this.pending.clear();
    fs.rmSync(this.tempDir, { recursive: true, force: true });
    this.onGone(this);
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.child.kill();
  }
}

export class PluginHosts {
  private static hosts = new Map<string, PluginHost>();
  /** One proxy per sandboxed plugin, shared by its hosts. */
  private static proxies = new Map<string, PluginEgressProxy>();

  /** Runs one action of a loaded plugin in its host, starting the host if needed. */
  static async call(key: string, action: string, params: any, task?: { getFilePath?: () => string | undefined }) {
    const spec = PluginHostRegistry[key];
    if (!spec) throw new Error(`Plugin "${key}" isn't loaded`);
    const workflowFile = task?.getFilePath?.() ?? undefined;
    const grants = fileGrantsFor(spec, action, params, workflowFile);
    const proxyPort = await this.proxyPortFor(spec);
    const started = Date.now();
    try {
      return await this.hostFor(spec, grants, proxyPort).call(action, params, workflowFile);
    } catch (err: any) {
      // A plugin only sees "fetch failed" when its proxy refuses a host: say why.
      const refused = this.proxies.get(key)?.refusedSince(started) ?? [];
      if (refused.length && err instanceof Error) err.message = `${err.message} (${refused.join('; ')})`;
      throw err;
    }
  }

  /** The port of the plugin's proxy when its hosts run in the macOS sandbox, else null. */
  private static async proxyPortFor(spec: PluginHostSpec): Promise<number | null> {
    if (pluginIsolation(spec.permissions) !== 'sandboxed' || !spec.permissions) return null;
    let proxy = this.proxies.get(spec.key);
    if (!proxy) {
      proxy = new PluginEgressProxy(spec.key, spec.permissions.network);
      this.proxies.set(spec.key, proxy);
    }
    return await proxy.ready;
  }

  private static hostFor(spec: PluginHostSpec, grants: FileGrants, proxyPort: number | null = null): PluginHost {
    const id = `${spec.key}|${JSON.stringify(grants)}`;
    const existing = this.hosts.get(id);
    if (existing) return existing;
    const mine = [...this.hosts.values()].filter((h) => h.spec.key === spec.key && !h.busy).sort((a, b) => a.lastUsed - b.lastUsed);
    while (mine.length && mine.length + 1 > HOSTS_PER_PLUGIN) mine.shift()!.stop();
    const tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-plugin-')));
    const host = new PluginHost(
      spec,
      id,
      grants,
      tempDir,
      (gone) => {
        if (this.hosts.get(gone.id) === gone) this.hosts.delete(gone.id);
      },
      proxyPort
    );
    this.hosts.set(id, host);
    return host;
  }

  /** Stops a plugin's hosts (turned off, updated, removed). */
  static stop(key: string) {
    for (const host of this.hosts.values()) if (host.spec.key === key) host.stop();
    // Its declaration may change with an update: the next call starts a proxy for the new one.
    this.proxies.get(key)?.close();
    this.proxies.delete(key);
  }

  static stopAll() {
    for (const host of this.hosts.values()) host.stop();
    for (const proxy of this.proxies.values()) proxy.close();
    this.proxies.clear();
  }

  /** How many hosts are running, by plugin key (for tests and diagnostics). */
  static running(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const host of this.hosts.values()) counts[host.spec.key] = (counts[host.spec.key] ?? 0) + 1;
    return counts;
  }
}
