import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

export const ROOT = resolve(import.meta.dirname, '..');
export const read = (file) => readFileSync(join(ROOT, file), 'utf8');

export function listFiles(dir = ROOT, filter = () => true) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (['node_modules', '.git', 'dist', 'coverage'].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, filter));
    else if (filter(full)) out.push(relative(ROOT, full).replace(/\\/g, '/'));
  }
  return out;
}

export const htmlPages = () => readdirSync(ROOT).filter((f) => f.endsWith('.html'));

// Load a page into jsdom WITHOUT fetching anything from the network, then run the given
// local classic scripts in order. Collects every error the page would show in the console.
export async function loadPage(page, scripts, { url = 'https://example.test/DAVELYX-SIWES-REPORT/' + page } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(e));
  const dom = new JSDOM(read(page), { url, runScripts: 'outside-only', virtualConsole, pretendToBeVisual: true });
  const { window } = dom;
  window.addEventListener('error', (e) => errors.push(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => errors.push(e.reason));
  const fetchCalls = [];
  window.fetch = (input) => { fetchCalls.push(String(input)); return Promise.reject(new Error('network disabled in tests')); };
  for (const script of scripts) {
    try { window.eval(read(script)); } catch (error) { errors.push(error); }
  }
  // Let promise chains (dynamic imports, fetch fallbacks) settle.
  await new Promise((r) => setTimeout(r, 50));
  return { dom, window, document: window.document, errors, fetchCalls };
}
