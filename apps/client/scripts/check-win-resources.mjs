/**
 * Stops a Windows build when a git-ignored binary is missing from resources/.
 * electron-builder only warns about a missing extraResources file and ships the installer without it,
 * which is easy to miss in a fresh clone or worktree.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const resources = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../resources');
const required = [
  { file: 'LuminaThumbProvider.dll', use: 'Explorer thumbnails', fix: 'run pnpm build:thumb (needs zig or cl.exe)' },
  { file: 'cloudflared.exe', use: 'online room tunnel', fix: 'copy it from another checkout, or download the Windows amd64 build from the cloudflared releases page' },
];

/** True when the file is there and starts with the MZ header of a Windows binary */
const isWindowsBinary = (file) => {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(2);
      return fs.readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === 'MZ';
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
};

const missing = required.filter(({ file }) => !isWindowsBinary(path.join(resources, file)));
if (missing.length) {
  console.error('[check-win-resources] The Windows package would ship without:');
  for (const { file, use, fix } of missing) console.error(`  - apps/client/resources/${file} (${use}): ${fix}`);
  process.exit(1);
}
console.log(`[check-win-resources] ${required.map(({ file }) => file).join(', ')} present`);
