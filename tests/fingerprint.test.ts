import { describe, expect, it } from 'vitest';
import {
  fingerprintsEqual,
  formatFingerprint,
  isValidFingerprint,
  normalizeFingerprint,
} from '../shared/fingerprint';

describe('fingerprint helpers', () => {
  const hex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('normalizes prefixes, colons, and case', () => {
    expect(normalizeFingerprint(`SHA-256:${formatFingerprint(hex)}`)).toBe(hex);
    expect(normalizeFingerprint(hex.toUpperCase())).toBe(hex);
  });

  it('validates SHA-256 length', () => {
    expect(isValidFingerprint(hex)).toBe(true);
    expect(isValidFingerprint('abcd')).toBe(false);
  });

  it('compares fingerprints in constant time after normalization', () => {
    expect(fingerprintsEqual(hex, formatFingerprint(hex))).toBe(true);
    expect(fingerprintsEqual(hex, 'f'.repeat(64))).toBe(false);
  });
});
