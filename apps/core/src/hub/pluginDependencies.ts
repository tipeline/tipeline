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

/**
 * `npm ci` installs exactly what the plugin's package-lock.json pins, and checks each
 * package against the lock's integrity hash, so a hub item always gets the packages its
 * author tested (and, on a signed hub, signed) instead of whatever is newest on npm.
 * Install scripts are always off: a package's postinstall would otherwise run on this
 * computer at install time, before the user has turned the plugin on. With the bundled npm
 * they couldn't run anyway (they call `node`, which isn't on an app's PATH, and compiled
 * packages built by them wouldn't load in Electron's Node).
 */
const INSTALL_ARGS = ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'];

export function npmCommand(bundledCli: string = BUNDLED_NPM_CLI): NpmCommand {
  if (fs.existsSync(bundledCli)) {
    // Core runs on Electron's Node here, so the same binary runs npm.
    return {
      program: process.execPath,
      args: [bundledCli, ...INSTALL_ARGS],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      bundled: true,
    };
  }
  return { program: 'npm', args: INSTALL_ARGS, bundled: false };
}

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json'];

/** A plugin with packages must pin them; without a lockfile nothing is installed. */
function assertLockfile(dir: string) {
  if (LOCKFILES.some((name) => fs.existsSync(path.join(dir, name)))) return;
  throw new Error(
    'This plugin lists npm packages but has no package-lock.json, so Tipeline won\'t install it: ' +
      'without one, npm would install whatever versions are newest today, not the ones the plugin was tested with. ' +
      'Plugin authors: run `npm install` in the plugin folder and publish the package-lock.json with it.'
  );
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
  assertLockfile(cwd);
  const { program, args, env, bundled } = npmCommand(bundledCli);
  console.log(`[HubSyncService] Running npm ci (${bundled ? 'bundled' : 'system'} npm) in ${cwd}...`);
  await new Promise<void>((resolve, reject) => {
    // --no-audit/--no-fund/--prefer-offline: this install only needs the
    // packages themselves — the extra registry round-trips those flags skip
    // are what turn an otherwise-instant install into something slow enough
    // to trip a client-side timeout.
    const child = spawn(program, args, { cwd, stdio: 'ignore', ...(env ? { env } : {}) });

    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`npm ci timed out after ${NPM_INSTALL_TIMEOUT_MS / 1000}s in ${cwd}`));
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
        console.log(`[HubSyncService] npm ci finished in ${cwd}`);
        resolve();
      } else {
        reject(new Error(`npm ci exited with code ${code} in ${cwd}`));
      }
    });
  });
}
