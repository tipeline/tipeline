// Writes hub.json for the sub-workflows example hub, with each file's checksum.
//
//   node publish.mjs            Site Summary 1.0.0, Site Status 1.0.0 and the Site Checker app
//   node publish.mjs breaking   Site Summary 1.1.0, which renames the output Site Status reads
//
// Run it again with no argument to go back.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const breaking = process.argv[2] === 'breaking';

const entries = [
  {
    identifier: 'site-summary',
    name: 'Site Summary',
    description: 'Returns a one-line summary of a site (used by Site Status).',
    file: breaking ? 'updates/site-summary-1.1.0-breaking.yml' : 'workflows/site-summary.yml',
  },
  {
    identifier: 'site-status',
    name: 'Site Status',
    description: 'Runs Site Summary from this hub as a step and shows what it returned.',
    file: 'workflows/site-status.yml',
  },
  {
    type: 'app',
    identifier: 'site-checker',
    name: 'Site Checker',
    description: 'An app that runs Site Status and Site Summary from this hub.',
    file: 'apps/site-checker.yml',
  },
];

const items = entries.map((entry) => {
  const content = fs.readFileSync(path.join(here, entry.file));
  const version = /^version:\s*(\S+)/m.exec(content.toString())[1];
  return {
    type: 'task',
    ...entry,
    author: 'Tipeline',
    version,
    checksum: `sha256:${crypto.createHash('sha256').update(content).digest('hex')}`,
  };
});

fs.writeFileSync(
  path.join(here, 'hub.json'),
  JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2) + '\n'
);
console.log(items.map((i) => `${i.identifier} ${i.version}`).join('\n'));
