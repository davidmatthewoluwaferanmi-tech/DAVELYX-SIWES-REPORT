import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from '../scripts/build.mjs';
import { ROOT, htmlPages, listFiles, read } from './helpers.js';

describe('allowlist build (what a host may publish)', () => {
  let out;
  beforeAll(() => { out = build(join(mkdtempSync(join(tmpdir(), 'davelyx-build-')), 'dist')); });
  afterAll(() => rmSync(join(out, '..'), { recursive: true, force: true }));

  it('publishes every HTML page and the CSS/JS assets', () => {
    for (const page of htmlPages()) expect(existsSync(join(out, page)), page).toBe(true);
    expect(existsSync(join(out, 'assets/css/style.css'))).toBe(true);
    expect(existsSync(join(out, 'assets/js/app.js'))).toBe(true);
  });

  it('never publishes database, config, test, tooling or secret files', () => {
    const published = listFiles(out).map((f) => f.replace(/^.*?dist\//, ''));
    const forbidden = published.filter((f) => /\.(sql|md|json|ya?ml|txt|mjs|env)$|^\.|(^|\/)(tests|scripts|api|node_modules)\//.test(f));
    expect(forbidden).toEqual([]);
    expect(existsSync(join(out, 'siwes-prompt.txt'))).toBe(false);
  });

  it('removes the retired server endpoints and prompt from the repository', () => {
    for (const file of ['api/generate.js', 'api/selar-links.js', 'siwes-prompt.txt', 'selar-pay.js', 'assets/js/selar-pay.js', 'assets/js/siwes-generator.js']) {
      expect(existsSync(join(ROOT, file)), file).toBe(false);
    }
  });
});

describe('host configuration', () => {
  const vercel = JSON.parse(read('vercel.json'));

  it('Vercel serves only the allowlist build output', () => {
    expect(vercel.buildCommand).toBe('npm run build');
    expect(vercel.outputDirectory).toBe('dist');
  });

  it('Vercel does not auto-deploy feature branches', () => {
    expect(vercel.git.deploymentEnabled['chore/foundation-and-containment']).toBe(false);
  });

  it('Vercel sends baseline security headers on every route', () => {
    const headers = Object.fromEntries(vercel.headers.find((h) => h.source === '/(.*)').headers.map((h) => [h.key, h.value]));
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Frame-Options']).toBe('DENY');
    expect(headers['Referrer-Policy']).toBeTruthy();
    expect(headers['Content-Security-Policy-Report-Only']).toContain("frame-ancestors 'none'");
  });

  it('GitHub Pages (current live site) excludes SQL, tooling and tests', () => {
    const config = read('_config.yml');
    for (const name of ['package.json', 'scripts', 'tests', 'server', 'supabase', 'SIWES-REFERENCE', 'supabase-schema.sql', 'supabase-launch-schema.sql', 'supabase-launch-upgrade.sql', 'supabase-messaging-inbox.sql']) {
      expect(config).toContain(`- ${name}`);
    }
  });
});

describe('secrets', () => {
  it('no private keys or tokens are committed in source files', () => {
    const files = listFiles(ROOT, (f) => /\.(html|js|mjs|json|sql|yml|yaml|env|example|txt|md)$/.test(f) && !f.includes('package-lock'));
    const patterns = [/sk-(?:proj-)?[A-Za-z0-9_-]{20,}/, /sk_(?:live|test)_[A-Za-z0-9]{10,}/, /sb_secret_[A-Za-z0-9_-]{10,}/, /eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
    const hits = files.filter((f) => !f.startsWith('tests/') && patterns.some((p) => p.test(read(f))));
    expect(hits).toEqual([]);
  });
});
