import { isIP } from 'node:net';
import { PUBLIC_IP_TIMEOUT_MS } from '../../shared/constants';

export interface PublicIpProvider {
  name: string;
  url: string;
  parse: (body: string) => string;
}

export interface PublicIpResult {
  ip: string | null;
  provider: string | null;
  attempts: Array<{ provider: string; ok: boolean; error?: string }>;
}

export const PUBLIC_IP_PROVIDERS: PublicIpProvider[] = [
  {
    name: 'ipify',
    url: 'https://api.ipify.org?format=json',
    parse: (body) => {
      const parsed = JSON.parse(body) as { ip?: string };
      return parsed.ip ?? '';
    },
  },
  {
    name: 'ipify64',
    url: 'https://api64.ipify.org?format=json',
    parse: (body) => {
      const parsed = JSON.parse(body) as { ip?: string };
      return parsed.ip ?? '';
    },
  },
  {
    name: 'ifconfig.me',
    url: 'https://ifconfig.me/ip',
    parse: (body) => body.trim(),
  },
  {
    name: 'icanhazip',
    url: 'https://icanhazip.com',
    parse: (body) => body.trim(),
  },
  {
    name: 'amazonaws',
    url: 'https://checkip.amazonaws.com',
    parse: (body) => body.trim(),
  },
];

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

function extractIp(value: string): string | null {
  const trimmed = value.trim().replace(/^"|"$/g, '');
  if (isIP(trimmed)) return trimmed;
  const match = trimmed.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  if (match && isIP(match[0])) return match[0];
  return null;
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; text: () => Promise<string> }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json, text/plain;q=0.9' },
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function detectPublicIp(options?: {
  fetchImpl?: FetchLike;
  providers?: PublicIpProvider[];
  timeoutMs?: number;
}): Promise<PublicIpResult> {
  const fetchImpl = options?.fetchImpl ?? (globalThis.fetch as FetchLike);
  const providers = options?.providers ?? PUBLIC_IP_PROVIDERS;
  const timeoutMs = options?.timeoutMs ?? PUBLIC_IP_TIMEOUT_MS;
  const attempts: PublicIpResult['attempts'] = await Promise.all(
    providers.map(async (provider) => {
      try {
        const response = await fetchWithTimeout(fetchImpl, provider.url, timeoutMs);
        if (!response.ok) {
          return { provider: provider.name, ok: false, error: `HTTP ${response.status}` };
        }
        const body = await response.text();
        const parsed = extractIp(provider.parse(body));
        if (!parsed) {
          return { provider: provider.name, ok: false, error: 'Response did not contain an IP address' };
        }
        return { provider: provider.name, ok: true, ip: parsed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { provider: provider.name, ok: false, error: message };
      }
    }),
  );

  const winner = attempts.find((attempt) => attempt.ok && 'ip' in attempt) as
    | { provider: string; ok: true; ip: string }
    | undefined;
  return {
    ip: winner?.ip ?? null,
    provider: winner?.provider ?? null,
    attempts: attempts.map(({ provider, ok, error }) => ({ provider, ok, error })),
  };
}
