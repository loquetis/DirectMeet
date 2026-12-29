import { describe, expect, it } from 'vitest';
import { detectPublicIp, type FetchLike, type PublicIpProvider } from '../electron/network/publicIp';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

describe('public IP detection with fallbacks', () => {
  const providers: PublicIpProvider[] = [
    { name: 'first', url: 'https://example.test/first', parse: (body) => JSON.parse(body).ip },
    { name: 'second', url: 'https://example.test/second', parse: (body) => body.trim() },
    { name: 'third', url: 'https://example.test/third', parse: (body) => body.trim() },
  ];

  it('returns the first successful provider', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith('/first')) return jsonResponse({ ip: '203.0.113.44' });
      return jsonResponse('198.51.100.1');
    };
    const result = await detectPublicIp({ fetchImpl, providers, timeoutMs: 500 });
    expect(result.ip).toBe('203.0.113.44');
    expect(result.provider).toBe('first');
    expect(result.attempts.find((attempt) => attempt.provider === 'first')?.ok).toBe(true);
  });

  it('falls back when earlier providers fail, timeout, or return junk', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith('/first')) return jsonResponse({ nope: true });
      if (url.endsWith('/second')) return jsonResponse('not-an-ip', 503);
      return jsonResponse('198.51.100.77\n');
    };
    const result = await detectPublicIp({ fetchImpl, providers, timeoutMs: 500 });
    expect(result.ip).toBe('198.51.100.77');
    expect(result.provider).toBe('third');
    expect(result.attempts.map((attempt) => attempt.ok)).toEqual([false, false, true]);
  });

  it('returns null when every provider fails', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new Error('network down');
    };
    const result = await detectPublicIp({ fetchImpl, providers, timeoutMs: 200 });
    expect(result.ip).toBeNull();
    expect(result.provider).toBeNull();
    expect(result.attempts).toHaveLength(3);
  });
});
