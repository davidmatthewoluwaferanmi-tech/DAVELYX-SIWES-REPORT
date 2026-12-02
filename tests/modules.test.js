import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { ROOT, htmlPages, listFiles, read } from './helpers.js';

// The marketplace, login, chat and sell pages are ES modules that import Supabase from a CDN,
// so they cannot execute in jsdom. Instead, verify their local wiring statically: a broken
// import silently disables the whole page in a real browser.
const jsFiles = listFiles(join(ROOT, 'assets/js'), (f) => f.endsWith('.js'));

function exportsOf(file) {
  const text = read(file);
  const names = new Set();
  for (const m of text.matchAll(/export\s+(?:async\s+)?(?:const|let|function)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of text.matchAll(/export\s*\{([^}]+)\}/g)) m[1].split(',').forEach((n) => names.add(n.trim().split(/\s+as\s+/).pop()));
  return names;
}

describe('front-end module wiring', () => {
  it('every local static import resolves to a real file and export', () => {
    const problems = [];
    for (const file of jsFiles) {
      for (const m of read(file).matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.\/[^'"]+)['"]/g)) {
        const target = `assets/js/${m[2].slice(2)}`;
        if (!existsSync(join(ROOT, target))) { problems.push(`${file}: missing ${target}`); continue; }
        const available = exportsOf(target);
        for (const name of m[1].split(',').map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
          if (!available.has(name)) problems.push(`${file}: ${target} has no export "${name}"`);
        }
      }
      for (const m of read(file).matchAll(/import\(\s*['"](\.\/[^'"]+)['"]\s*\)/g)) {
        if (!existsSync(join(ROOT, 'assets/js', m[1].slice(2)))) problems.push(`${file}: dynamic import missing ${m[1]}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('module scripts are loaded with type="module" and classic scripts without it', () => {
    const problems = [];
    for (const page of htmlPages()) {
      const { document } = new JSDOM(read(page)).window;
      for (const s of document.querySelectorAll('script[src^="assets/js/"]')) {
        const src = s.getAttribute('src');
        const isModule = /^\s*(import|export)\s/m.test(read(src));
        if (isModule && s.type !== 'module') problems.push(`${page}: ${src} needs type="module"`);
        if (!isModule && s.type === 'module') problems.push(`${page}: ${src} is not a module`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('marketplace, auth and chat pages still load their scripts', () => {
    const expected = {
      'marketplace.html': ['assets/js/marketplace.js'],
      'item.html': ['assets/js/item-page.js', 'assets/js/auth-nav.js'],
      'chat.html': ['assets/js/chat.js', 'assets/js/auth-nav.js'],
      'login.html': ['assets/js/login.js', 'assets/js/auth-nav.js'],
      'signup.html': ['assets/js/signup.js', 'assets/js/auth-nav.js'],
      'profile-setup.html': ['assets/js/profile-setup.js', 'assets/js/auth-nav.js'],
      'profile.html': ['assets/js/profile.js'],
      'sell.html': ['assets/js/sell-product.js'],
      'index.html': ['assets/js/app.js', 'assets/js/marketplace.js'],
    };
    for (const [page, scripts] of Object.entries(expected)) {
      const { document } = new JSDOM(read(page)).window;
      const loaded = [...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src'));
      expect(loaded, page).toEqual(expect.arrayContaining(scripts));
    }
  });
});

describe('marketplace page renders listings from data', () => {
  it('marketplace.js builds filters and shows an empty state without crashing when Supabase is unreachable', async () => {
    const { loadPage } = await import('./helpers.js');
    const { document, errors } = await loadPage('marketplace.html', ['assets/js/marketplace.js']);
    expect(errors).toEqual([]);
    expect(document.querySelectorAll('#category-bar .category-chip').length).toBeGreaterThan(5);
    expect(document.querySelectorAll('#location-filter option').length).toBe(38); // All Nigeria + 36 states + FCT
    expect(document.getElementById('empty-state').hidden).toBe(false);
  });
});
