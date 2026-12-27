const HEX_RE = /^[0-9a-f]+$/;

/** Normalize a SHA-256 fingerprint to lowercase hex without separators. */
export function normalizeFingerprint(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/^sha-?256[:/]?/i, '')
    .replace(/[^0-9a-f]/g, '');
  return cleaned;
}

export function isValidFingerprint(input: string): boolean {
  const normalized = normalizeFingerprint(input);
  return normalized.length === 64 && HEX_RE.test(normalized);
}

/** Format lowercase hex as colon-separated uppercase pairs for display. */
export function formatFingerprint(input: string): string {
  const normalized = normalizeFingerprint(input);
  if (normalized.length !== 64) {
    return input;
  }
  return normalized
    .toUpperCase()
    .match(/.{2}/g)!
    .join(':');
}

export function fingerprintsEqual(a: string, b: string): boolean {
  const left = normalizeFingerprint(a);
  const right = normalizeFingerprint(b);
  if (left.length !== 64 || right.length !== 64) {
    return false;
  }
  if (left.length !== right.length) {
    return false;
  }
  let mismatch = 0;
  for (let i = 0; i < left.length; i += 1) {
    mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return mismatch === 0;
}
