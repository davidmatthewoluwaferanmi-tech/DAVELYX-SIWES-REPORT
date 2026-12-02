// Allowlist build: copies ONLY the public website into dist/.
// Anything not matched here (SQL, tests, config, docs, future private files) is never deployed.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIRS = ['assets'];
export const PUBLIC_EXTENSIONS = /\.(html|css|js|png|jpe?g|webp|svg|ico|woff2?)$/i;
// The blank default-format downloads (placeholders only). No other Word or PDF file is ever published.
export const PUBLIC_DOWNLOADS = /^assets[\\/]templates[\\/]davelyx-siwes-default-format\.(docx|pdf)$/;

function copyDir(src, dest) {
  for (const entry of readdirSync(src)) {
    const from = join(src, entry);
    const to = join(dest, entry);
    if (statSync(from).isDirectory()) copyDir(from, to);
    else if (PUBLIC_EXTENSIONS.test(entry) || PUBLIC_DOWNLOADS.test(relative(ROOT, from))) {
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to);
    }
  }
}

export function build(outDir = join(ROOT, 'dist')) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(ROOT)) {
    if (entry.endsWith('.html') && statSync(join(ROOT, entry)).isFile()) cpSync(join(ROOT, entry), join(outDir, entry));
  }
  for (const dir of PUBLIC_DIRS) {
    if (existsSync(join(ROOT, dir))) copyDir(join(ROOT, dir), join(outDir, dir));
  }
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = build(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`Built public site into ${out}`);
}
