// Writes the public blank default format files served by siwes-format.html.
//   node scripts/make-default-format.mjs
// They contain placeholders only and are safe to publish.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderDefaultFormat } from '../server/render/default-format.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'assets', 'templates');
mkdirSync(out, { recursive: true });
const { docx, pdf } = await renderDefaultFormat();
writeFileSync(join(out, 'davelyx-siwes-default-format.docx'), docx);
writeFileSync(join(out, 'davelyx-siwes-default-format.pdf'), pdf);
console.log(`Wrote ${join(out, 'davelyx-siwes-default-format.docx')} (${docx.length} bytes) and .pdf (${pdf.length} bytes)`);
