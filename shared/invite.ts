import { DEFAULT_SIGNALING_PORT, PROTOCOL_SCHEME, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './constants';
import { isValidFingerprint, normalizeFingerprint } from './fingerprint';

export interface InviteTarget {
  host: string;
  port: number;
  roomCode: string;
  fingerprint: string;
}

export interface ParsedInvite extends InviteTarget {
  raw: string;
}

const ROOM_CODE_RE = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function isValidRoomCode(code: string): boolean {
  return ROOM_CODE_RE.test(normalizeRoomCode(code));
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function isIpv6(host: string): boolean {
  if (!host.includes(':')) return false;
  try {
    const parsed = new URL(`http://[${host}]`);
    return parsed.hostname.replace(/^\[|\]$/g, '').length > 0;
  } catch {
    return false;
  }
}

export function isValidHost(host: string): boolean {
  const trimmed = host.trim();
  if (!trimmed) return false;
  if (trimmed === 'localhost') return true;
  if (isIpv4(trimmed) || isIpv6(trimmed)) return true;
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
    trimmed,
  );
}

function formatHostForUri(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

export function buildInviteUri(target: InviteTarget): string {
  if (!isValidHost(target.host)) {
    throw new Error(`Invalid host: ${target.host}`);
  }
  if (!isValidPort(target.port)) {
    throw new Error(`Invalid port: ${target.port}`);
  }
  const roomCode = normalizeRoomCode(target.roomCode);
  if (!isValidRoomCode(roomCode)) {
    throw new Error(`Invalid room code: ${target.roomCode}`);
  }
  if (!isValidFingerprint(target.fingerprint)) {
    throw new Error('Invalid certificate fingerprint');
  }
  const fp = normalizeFingerprint(target.fingerprint);
  return `${PROTOCOL_SCHEME}://${formatHostForUri(target.host)}:${target.port}/${roomCode}?fp=${fp}`;
}

export function parseInviteUri(input: string): ParsedInvite {
  const raw = input.trim();
  if (!raw) {
    throw new Error('Invite is empty');
  }

  let url: URL;
  try {
    if (raw.includes('://')) {
      url = new URL(raw);
    } else if (/^[^/\s]+:\d+\/[A-Za-z0-9]+/.test(raw)) {
      url = new URL(`${PROTOCOL_SCHEME}://${raw}`);
    } else {
      throw new Error('Unrecognized invite format');
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Unrecognized invite format') {
      throw error;
    }
    throw new Error('Could not parse invite URI');
  }

  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (scheme !== PROTOCOL_SCHEME && scheme !== 'https' && scheme !== 'wss') {
    throw new Error(`Unsupported invite scheme: ${scheme}`);
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port ? Number(url.port) : DEFAULT_SIGNALING_PORT;
  const roomCode = normalizeRoomCode(url.pathname.replace(/^\//, '').split('/')[0] ?? '');
  const fingerprint = url.searchParams.get('fp') ?? url.searchParams.get('fingerprint') ?? '';

  if (!isValidHost(host)) {
    throw new Error('Invite is missing a valid host IP or hostname');
  }
  if (!isValidPort(port)) {
    throw new Error('Invite has an invalid port');
  }
  if (!isValidRoomCode(roomCode)) {
    throw new Error('Invite has an invalid room code');
  }
  if (!isValidFingerprint(fingerprint)) {
    throw new Error('Invite is missing a valid SHA-256 certificate fingerprint');
  }

  return {
    raw,
    host,
    port,
    roomCode,
    fingerprint: normalizeFingerprint(fingerprint),
  };
}

export function tryParseInviteUri(input: string): ParsedInvite | null {
  try {
    return parseInviteUri(input);
  } catch {
    return null;
  }
}
