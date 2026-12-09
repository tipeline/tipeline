import fs from 'fs';
import path from 'path';
import { parsePluginPermissions, type PluginPermissions } from '@tipeline/utils';

/**
 * A plugin's manifest: what its package.json says about it, read as data, so Core knows a
 * plugin's group, name, version and permissions without running any of its code
 * (apps/docs/internals/plugin-permissions.md).
 *
 *   { "name": "tipeline-plugin-gmail", "version": "1.1.2", "description": "…", "author": "…",
 *     "tipeline": { "group": "gmail", "name": "Gmail", "image": "image.png",
 *                   "permissions": { "network": [...], "files": "workflow", "programs": false } } }
 *
 * Older packages have no `tipeline` block: Core then knows a plugin only once its code runs,
 * which happens only after it's turned on, and its permissions show as not declared.
 */
export interface PluginManifest {
  version?: string;
  description?: string;
  author?: string;
  /** From `tipeline`: absent in older packages. */
  group?: string;
  name?: string;
  image?: string;
  /** Null when not declared (full access), or when the declaration can't be read (`permissionsError`). */
  permissions: PluginPermissions | null;
  permissionsError?: string;
}

/** The manifest in `dir`'s package.json, or null when there's none (or it isn't JSON). */
export function readPluginManifest(dir: string): PluginManifest | null {
  let pkg: any;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== 'object') return null;
  const block = pkg.tipeline && typeof pkg.tipeline === 'object' ? pkg.tipeline : {};
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const author = typeof pkg.author === 'string' ? pkg.author : text(pkg.author?.name);

  let permissions: PluginPermissions | null = null;
  let permissionsError: string | undefined;
  if (block.permissions !== undefined) {
    try {
      permissions = parsePluginPermissions(block.permissions);
    } catch (err: any) {
      permissionsError = err?.message ?? String(err);
    }
  }
  const group = text(block.group);
  return {
    version: text(pkg.version),
    description: text(pkg.description),
    ...(author ? { author } : {}),
    ...(group && /^[A-Za-z][A-Za-z0-9]*$/.test(group) ? { group } : {}),
    ...(text(block.name) ? { name: text(block.name) } : {}),
    ...(text(block.image) ? { image: text(block.image) } : {}),
    permissions,
    ...(permissionsError ? { permissionsError } : {}),
  };
}
