import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Puts every file with its hash, and a version made from those, on top of src/sw.js.
 * So a change to any file gives a new worker, and the worker can refuse files of another build.
 */
export function buildWorker(source: string, files: ReadonlyMap<string, string | Uint8Array>): string {
  const names = [...files.keys()].filter((name) => name !== 'sw.js').sort();
  const sha = (data: string | Uint8Array) => createHash('sha256').update(data);
  const hashed = (address: string, name = address) => [address, `sha256-${sha(files.get(name)!).digest('base64')}`];
  const list = [hashed('./', 'index.html'), ...names.map((name) => hashed(name))];
  const version = sha(JSON.stringify([source, list])).digest('hex');
  return [
    `const VERSION = ${JSON.stringify(version.slice(0, 16))};`,
    `const FILES = ${JSON.stringify(list)};`,
    source,
  ].join('\n');
}

/** Writes sw.js once everything else, public files included, is in the output folder. */
function offlineWorker(): Plugin {
  return {
    name: 'offline-worker',
    apply: 'build',
    writeBundle({ dir }) {
      const files = new Map<string, Uint8Array>();
      for (const entry of readdirSync(dir!, { recursive: true, withFileTypes: true })) {
        // Hosts often refuse dot files, and one refused file would stop the whole install.
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        const path = join(entry.parentPath, entry.name);
        files.set(relative(dir!, path).split(sep).join('/'), readFileSync(path));
      }
      const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8');
      writeFileSync(join(dir!, 'sw.js'), buildWorker(source, files));
    },
  };
}

export default defineConfig({
  // Relative, so the build runs from any folder of any host.
  base: './',
  plugins: [offlineWorker()],
});
