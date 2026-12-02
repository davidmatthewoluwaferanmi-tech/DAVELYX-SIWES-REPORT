import { describe, expect, it } from 'vitest';
import { ALPHABET, CODE_LENGTH, formatCode, generateCode, hashCode, normalizeCode } from '../../server/codes.js';

const SECRET = 'test-secret-'.padEnd(48, 'x');

describe('access code primitives', () => {
  it('generates 20 Crockford base32 symbols (100 bits) with no repeats in 10,000 draws', () => {
    const seen = new Set();
    for (let i = 0; i < 10000; i++) {
      const c = generateCode();
      expect(c).toHaveLength(CODE_LENGTH);
      for (const ch of c) expect(ALPHABET).toContain(ch);
      seen.add(c);
    }
    expect(seen.size).toBe(10000);
  });

  it('uses every symbol roughly uniformly (no modulo bias)', () => {
    const counts = Object.fromEntries([...ALPHABET].map((c) => [c, 0]));
    for (let i = 0; i < 5000; i++) for (const ch of generateCode()) counts[ch]++;
    const expected = (5000 * CODE_LENGTH) / ALPHABET.length;
    for (const n of Object.values(counts)) expect(Math.abs(n - expected) / expected).toBeLessThan(0.1);
  });

  it('formats with a product prefix and normalises what customers type', () => {
    const raw = 'ABCDE0123456789FGHJK';
    const shown = formatCode(raw, 'bundle');
    expect(shown).toBe('BND-ABCDE-01234-56789-FGHJK');
    expect(normalizeCode(shown)).toBe(raw);
    expect(normalizeCode(' bnd abcde-o1234 56789 fghjk ')).toBe(raw); // lower case, spaces, O for 0
    expect(normalizeCode('ABCDEOI23456789FGHJK')).toBe('ABCDE0123456789FGHJK'); // O→0, I→1
  });

  it('rejects malformed input', () => {
    for (const bad of [null, '', 'short', 'ABCDE0123456789FGHJ', 'ABCDE0123456789FGHJKX', 'ABCDE0123456789FGHU!', 'x'.repeat(100), 42]) {
      expect(normalizeCode(bad)).toBeNull();
    }
  });

  it('hashes with a keyed HMAC: deterministic per secret, different across secrets', () => {
    const raw = generateCode();
    expect(hashCode(raw, SECRET)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashCode(raw, SECRET)).toBe(hashCode(raw, SECRET));
    expect(hashCode(raw, SECRET)).not.toBe(hashCode(raw, SECRET + 'y'));
  });

  it('refuses a weak secret', () => {
    expect(() => hashCode(generateCode(), 'short')).toThrow(/at least 32/);
  });
});
