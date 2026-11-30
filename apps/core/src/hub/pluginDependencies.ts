import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const NPM_INSTALL_TIMEOUT_MS = 90_000;

/**
 * The npm the Desktop app ships next to Core (staged by apps/desktop/scripts/stage-core.mjs),
 * so plugins with packages install on computers without Node.js. A Core started from the repo
 * or by `tipeline start` has no copy and uses the npm on PATH.
 */
export const BUNDLED_NPM_CLI = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'npm',
  'bin',
  'npm-cli.js'
);

/** True when the package.json in `dir` lists packages to install. No package.json: nothing to do. */
export function pluginHasDependencies(dir: string): boolean {
  let pkg: any;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return false;
  }
  return ['dependencies', 'optionalDependencies'].some(
    (key) => pkg?.[key] && typeof pkg[key] === 'object' && Object.keys(pkg[key]).length > 0
  );
}

interface NpmCommand {
  program: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  bundled: boolean;
}

const INSTALL_ARGS = ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline'];

export function npmCommand(bundledCli: string = BUNDLED_NPM_CLI): NpmCommand {
  if (fs.existsSync(bundledCli)) {
    // Core runs on Electron's Node here, so the same binary runs npm. Install scripts are off:
    // they call `node`, which isn't on an app's PATH, and compiled packages built by them
    // wouldn't load in Electron's Node anyway.
    return {
      program: process.execPath,
      args: [bundledCli, ...INSTALL_ARGS, '--ignore-scripts'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      bundled: true,
    };
  }
  return { program: 'npm', args: INSTALL_ARGS, bundled: false };
}

/**
 * Installs a staged plugin's packages. Skipped when it lists none, which is most plugins:
 * they only use Node's built-in modules.
 */
export async function installPluginDependencies(
  cwd: string,
  bundledCli: string = BUNDLED_NPM_CLI
): Promise<void> {
  if (!pluginHasDependencies(cwd)) {
    console.log(`[HubSyncService] No packages to install in ${cwd}`);
    return;
  }
  const { program, args, env, bundled } = npmCommand(bundledCli);
  console.log(`[HubSyncService] Running npm install (${bundled ? 'bundled' : 'system'} npm) in ${cwd}...`);
  await new Promise<void>((resolve, reject) => {
    // --no-audit/--no-fund/--prefer-offline: this install only needs the
    // packages themselves — the extra registry round-trips those flags skip
    // are what turn an otherwise-instant install into something slow enough
    // to trip a client-side timeout.
    const child = spawn(program, args, { cwd, stdio: 'ignore', ...(env ? { env } : {}) });

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`npm install timed out after ${NPM_INSTALL_TIMEOUT_MS / 1000}s in ${cwd}`));
    }, NPM_INSTALL_TIMEOUT_MS);

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timeout);
      if (err.code === 'ENOENT' && !bundled) {
        reject(
          new Error(
            'This plugin needs npm packages, but npm was not found. Install Node.js (nodejs.org) and try again.'
          )
        );
      } else {
        reject(err);
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      if (code === 0) {
        console.log(`[HubSyncService] npm install finished in ${cwd}`);
        resolve();
      } else {
        reject(new Error(`npm install exited with code ${code} in ${cwd}`));
      }
    });
  });
}
