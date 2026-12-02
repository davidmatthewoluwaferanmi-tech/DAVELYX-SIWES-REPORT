import { describe, expect, it } from 'vitest';
import { pagePath, safeNext } from '../assets/js/safe-redirect.js';

const PAGES_URL = 'https://user.github.io/DAVELYX-SIWES-REPORT/login.html?next=x';
const ROOT_URL = 'https://davelyx.example/login.html';

describe('safeNext', () => {
  it('falls back to the homepage next to the current page (works under a sub-path)', () => {
    expect(safeNext(null, PAGES_URL)).toBe('https://user.github.io/DAVELYX-SIWES-REPORT/index.html');
    expect(safeNext('', ROOT_URL)).toBe('https://davelyx.example/index.html');
  });

  it('keeps same-origin targets, relative or absolute-path', () => {
    expect(safeNext('sell.html', PAGES_URL)).toBe('https://user.github.io/DAVELYX-SIWES-REPORT/sell.html');
    expect(safeNext('/DAVELYX-SIWES-REPORT/item.html?id=1', PAGES_URL)).toBe('https://user.github.io/DAVELYX-SIWES-REPORT/item.html?id=1');
  });

  it.each([
    'https://evil.example/phish',
    '//evil.example/phish',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://user.github.io.evil.example/',
  ])('rejects off-origin target %s', (target) => {
    expect(safeNext(target, ROOT_URL)).toBe('https://davelyx.example/index.html');
  });

  it('returns the plain fallback if the current URL is unusable', () => {
    expect(safeNext('sell.html', 'not a url')).toBe('index.html');
  });
});

describe('pagePath', () => {
  it('builds sibling paths that keep the sub-path', () => {
    expect(pagePath('sell.html', PAGES_URL)).toBe('/DAVELYX-SIWES-REPORT/sell.html');
    expect(pagePath('sell.html', ROOT_URL)).toBe('/sell.html');
  });
});
