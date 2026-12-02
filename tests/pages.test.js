import { describe, expect, it } from 'vitest';
import { loadPage, read } from './helpers.js';

describe('homepage (index.html)', () => {
  it('runs app.js and marketplace.js without errors', async () => {
    const { errors } = await loadPage('index.html', ['assets/js/app.js', 'assets/js/marketplace.js']);
    // The only tolerated failure is the dynamic Supabase import, which jsdom cannot perform; it must be handled, not thrown.
    expect(errors).toEqual([]);
  });

  it('fills in the footer year', async () => {
    const { document } = await loadPage('index.html', ['assets/js/app.js']);
    expect(document.getElementById('year').textContent).toBe(String(new Date().getFullYear()));
  });

  it('loads the Tawk live-chat widget exactly once', async () => {
    const { document } = await loadPage('index.html', ['assets/js/app.js', 'assets/js/marketplace.js']);
    expect(document.querySelectorAll('script[src^="https://embed.tawk.to/"]').length).toBe(1);
  });

  it('links to the SIWES page and to the real messages page', async () => {
    const { document } = await loadPage('index.html', ['assets/js/app.js']);
    expect(document.querySelector('.nav-links a[href="siwes.html"]')).not.toBeNull();
    expect(document.querySelector('a[href="chat.html"]')).not.toBeNull();
    expect(document.querySelector('a[href$="messages.html"]')).toBeNull();
  });

  it('no longer loads the Selar SIWES order flow or demo listings', () => {
    const html = read('index.html');
    expect(html).not.toMatch(/selar/i);
    expect(html).not.toMatch(/mockItems/);
  });

  it('does not call the defunct visitor-count service', async () => {
    const { fetchCalls } = await loadPage('index.html', ['assets/js/app.js']);
    expect(fetchCalls.filter((u) => u.includes('countapi'))).toEqual([]);
  });
});

describe('SIWES holding page (siwes.html)', () => {
  it('runs without errors', async () => {
    const { errors } = await loadPage('siwes.html', ['assets/js/app.js']);
    expect(errors).toEqual([]);
  });

  it('collects no personal data, takes no payment and calls no API', async () => {
    const html = read('siwes.html');
    const { document, fetchCalls } = await loadPage('siwes.html', ['assets/js/app.js']);
    expect(document.querySelectorAll('form, input, textarea, select').length).toBe(0);
    expect(html).not.toMatch(/selar|paystack|\/api\//i);
    expect(fetchCalls).toEqual([]);
  });

  it('presents the three products and keeps DAVELYX branding', async () => {
    const { document } = await loadPage('siwes.html', []);
    const titles = [...document.querySelectorAll('.price-card h3')].map((h) => h.textContent);
    expect(titles).toEqual(['Technical Report', 'Complete Bundle', 'Presentation Slides']);
    expect(document.querySelector('.brand').textContent).toContain('DAVELYX');
    expect(document.querySelector('meta[name="viewport"]')).not.toBeNull();
  });
});
