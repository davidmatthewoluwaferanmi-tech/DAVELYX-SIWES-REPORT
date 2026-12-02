import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { ROOT, htmlPages, listFiles, read } from './helpers.js';

const isLocal = (ref) => ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref);

describe('internal links', () => {
  for (const page of htmlPages()) {
    it(`${page}: every local href/src points to an existing file`, () => {
      const { document } = new JSDOM(read(page)).window;
      const refs = [...document.querySelectorAll('[href], [src]')]
        .map((el) => el.getAttribute('href') ?? el.getAttribute('src'))
        .filter(isLocal)
        .map((ref) => ref.split(/[?#]/)[0])
        .filter(Boolean);
      const missing = refs.filter((ref) => !existsSync(join(ROOT, ref.replace(/^\.\//, ''))));
      expect(missing).toEqual([]);
    });
  }

  it('front-end code uses no root-absolute internal paths (they break under a sub-path)', () => {
    const files = [...htmlPages(), ...listFiles(join(ROOT, 'assets/js'), (f) => f.endsWith('.js'))];
    const offenders = [];
    for (const file of files) {
      const text = read(file);
      // The SIWES API is always served from the host root (/api/...), so it is allowed.
      for (const match of text.matchAll(/(?:href|src|action)=["']\/(?!\/|api\/)[^"']*|["'`]\/(?!\/)[\w-]+\.(?:html|js|css|png|jpe?g)/g)) {
        offenders.push(`${file}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('nothing references removed pages or the retired SIWES/Selar flow', () => {
    const files = [...htmlPages(), ...listFiles(join(ROOT, 'assets/js'), (f) => f.endsWith('.js'))];
    const offenders = files.filter((file) => /my-listings\.html|messages\.html|siwes-generator|selar-pay|selar-links|api\/generate|siwes-prompt|countapi/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});
