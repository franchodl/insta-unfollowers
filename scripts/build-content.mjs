/**
 * Bundle the ESM content script + shared libs into a classic IIFE so the
 * extension does not need web_accessible_resources for JS modules.
 */
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/content/content.js'],
  outfile: 'src/content/content.bundle.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome116'],
  logLevel: 'info',
});

console.log('Built src/content/content.bundle.js');
