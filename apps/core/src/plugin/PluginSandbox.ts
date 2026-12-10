import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import type { PluginPermissions } from '@tipeline/utils';

/**
 * The operating-system sandbox around plugin hosts (apps/docs/internals/organization-trust.md,
 * decision 4). Node's permission flags are a seat belt; this is the boundary that holds against
 * code written to get out of them. macOS only for now: `sandbox-exec` with a profile generated
 * from the plugin's declaration, denying everything by default.
 *
 * - Reads: the system's own libraries, the Node (or Electron) runtime, the plugin's folder, its
 *   temp folder and the files the step was granted. Not the user's home, not ~/.tipeline.
 * - Writes: its temp folder and the files the step was granted for writing.
 * - Network: only to its own proxy in Core (PluginEgressProxy), which lets through the hosts the
 *   plugin declared. A plugin that opens its own socket gets EPERM from macOS.
 * - Programs: none. A plugin that declares `programs: true` needs full access and gets no
 *   sandbox (the UI says so), like one that declares nothing.
 *
 * Kept replaceable: everything about the command is in this file, so if Apple removes
 * `sandbox-exec`, only this file changes. Core checks it works before using it
 * (`sandboxAvailable`); when it doesn't, hosts run restricted by Node only, and the Plugins page
 * says "restricted", never "isolated".
 */

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

export interface SandboxGrants {
  read: string[];
  write: string[];
}

/** How a plugin's code is contained: what Desktop and the CLI show. */
export type PluginIsolation = 'sandboxed' | 'restricted' | 'none';

/** SBPL string literal: backslashes and quotes escaped. */
const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The runtime's own files: the Node binary's install folder, or the Electron app bundle. */
function runtimeRoot(execPath: string): string {
  const real = fs.realpathSync(execPath);
  const bundle = real.indexOf('.app/Contents/');
  if (bundle !== -1) return real.slice(0, bundle + '.app'.length);
  // …/bin/node → the install folder (lib/, include/ beside bin/).
  return path.dirname(path.dirname(real));
}

/**
 * The sandbox profile for one host. `grants.write` may hold Node's wildcard form (`dir/*`) for
 * folders that don't exist yet; here those become the folder itself.
 */
export function sandboxProfile(options: {
  execPath: string;
  hostScript: string;
  pluginFolder: string;
  tempDir: string;
  files: PluginPermissions['files'];
  grants: SandboxGrants;
  proxyPort: number;
  electron: boolean;
}): string {
  const { execPath, hostScript, pluginFolder, tempDir, files, grants, proxyPort, electron } = options;
  const plain = (p: string) => (p.endsWith('/*') ? p.slice(0, -2) : p);
  const readPaths = [runtimeRoot(execPath), path.dirname(hostScript), pluginFolder, tempDir, ...grants.read.map(plain)];
  const writePaths = [tempDir, ...grants.write.map(plain)];
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    `(allow process-exec (literal ${quote(fs.realpathSync(execPath))}))`,
    '(allow signal (target self))',
    '(allow sysctl-read)',
    // Node lists "/" while resolving paths; reading metadata elsewhere only says what exists.
    '(allow file-read-metadata)',
    '(allow file-read* (literal "/"))',
    '(allow file-read*',
    '  (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/private/var/db/timezone")',
    '  (literal "/private/etc/localtime") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
    ...readPaths.map((p) => `  (subpath ${quote(p)})`),
    ')',
    '(allow file-write*',
    '  (literal "/dev/null")',
    ...writePaths.map((p) => `  (subpath ${quote(p)})`),
    ')',
    '(allow file-ioctl (literal "/dev/null"))',
  ];
  if (files === 'read') lines.push('(allow file-read* (subpath "/"))');
  if (files === 'write') lines.push('(allow file-read* (subpath "/"))', '(allow file-write* (subpath "/"))');
  // Electron checks its own code signature at start; without this it only logs an error.
  if (electron) lines.push('(allow mach-task-name)');
  lines.push('(deny network*)', `(allow network-outbound (remote ip ${quote(`localhost:${proxyPort}`)}))`);
  return lines.join('\n') + '\n';
}

let checked: boolean | null = null;

/**
 * Whether the sandbox can be used here: macOS, `sandbox-exec` present, and a trial host that
 * must be refused a file outside its grants really is. Checked once per Core process.
 */
export function sandboxAvailable(): boolean {
  if (checked !== null) return checked;
  checked = false;
  if (process.platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC)) return checked;
  let dir: string | null = null;
  try {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tipeline-sandbox-check-')));
    const outside = path.join(dir, 'outside.txt');
    const inside = path.join(dir, 'inside');
    fs.mkdirSync(inside);
    fs.writeFileSync(outside, 'secret');
    const profile = sandboxProfile({
      execPath: process.execPath,
      hostScript: path.join(inside, 'host.mjs'),
      pluginFolder: inside,
      tempDir: inside,
      files: false,
      grants: { read: [], write: [] },
      proxyPort: 9,
      electron: !!process.versions.electron,
    });
    const code = `const fs=require('fs');let r='';try{fs.readFileSync(${JSON.stringify(outside)});r+='read-allowed'}catch(e){r+=e.code}` +
      `;try{fs.writeFileSync(${JSON.stringify(path.join(inside, 'w.txt'))},'x');r+=' write-ok'}catch(e){r+=' '+e.code};console.log(r)`;
    const result = spawnSync(SANDBOX_EXEC, ['-p', profile, process.execPath, '-e', code], {
      env: { TMPDIR: inside, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      encoding: 'utf8',
      timeout: 10_000,
    });
    checked = result.status === 0 && /^EPERM write-ok$/m.test(result.stdout ?? '');
    if (!checked) {
      console.warn(`[PluginSandbox] The macOS sandbox isn't working here, so plugins run restricted by Node only: ${(result.stderr || result.stdout || result.error?.message || '').trim().slice(0, 300)}`);
    }
  } catch (err: any) {
    console.warn(`[PluginSandbox] Couldn't check the macOS sandbox, so plugins run restricted by Node only: ${err?.message ?? err}`);
    checked = false;
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
  return checked;
}

/** Tests: forget the check, or force an answer. */
export function setSandboxAvailableForTests(value: boolean | null) {
  checked = value;
}

/** How a plugin with this declaration runs on this computer. */
export function pluginIsolation(permissions: PluginPermissions | null): PluginIsolation {
  if (!permissions || permissions.programs) return 'none';
  return sandboxAvailable() ? 'sandboxed' : 'restricted';
}

/** The command that starts a sandboxed host: `sandbox-exec -p <profile> <runtime> …args`. */
export function sandboxCommand(profile: string, execPath: string, args: string[]): { command: string; args: string[] } {
  return { command: SANDBOX_EXEC, args: ['-p', profile, execPath, ...args] };
}
