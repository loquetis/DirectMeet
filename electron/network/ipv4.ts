import { isIP } from 'node:net';
import os from 'node:os';

export function isIpv4(value: string): boolean {
  return isIP(value) === 4;
}

export function isPrivateIpv4(address: string): boolean {
  if (!isIpv4(address)) return false;
  if (address.startsWith('10.')) return true;
  if (address.startsWith('192.168.')) return true;
  if (address.startsWith('169.254.')) return true;
  if (address.startsWith('127.')) return true;
  const match = /^172\.(\d+)\./.exec(address);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function ipv4ToInt(address: string): number | null {
  if (!isIpv4(address)) return null;
  const parts = address.split('.').map(Number);
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

export function ipv4NetmaskPrefix(netmask: string): number | null {
  const value = ipv4ToInt(netmask);
  if (value === null) return null;
  let bits = 0;
  let seenZero = false;
  for (let i = 31; i >= 0; i -= 1) {
    const bit = (value >>> i) & 1;
    if (bit === 1) {
      if (seenZero) return null;
      bits += 1;
    } else {
      seenZero = true;
    }
  }
  return bits;
}

export function ipv4InSubnet(address: string, network: string, netmask: string): boolean {
  const addr = ipv4ToInt(address);
  const net = ipv4ToInt(network);
  const mask = ipv4ToInt(netmask);
  if (addr === null || net === null || mask === null) return false;
  return (addr & mask) === (net & mask);
}

export interface LocalIpv4 {
  address: string;
  netmask: string;
  iface: string;
}

export function listLocalIpv4(): LocalIpv4[] {
  const results: LocalIpv4[] = [];
  for (const [iface, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const family = String(entry.family);
      if ((family === 'IPv4' || family === '4') && !entry.internal && isIpv4(entry.address)) {
        results.push({ address: entry.address, netmask: entry.netmask, iface });
      }
    }
  }
  return results;
}

export function localIpv4ForGateway(gateway: string | null, locals = listLocalIpv4()): string | null {
  if (gateway) {
    const match = locals.find((entry) => ipv4InSubnet(gateway, entry.address, entry.netmask));
    if (match) return match.address;
  }
  const preferred = locals.find((entry) => isPrivateIpv4(entry.address) && !entry.address.startsWith('169.254.'));
  return preferred?.address ?? locals[0]?.address ?? null;
}

export function ipv4MappedIpv6(address: string): Buffer {
  const buf = Buffer.alloc(16);
  buf[10] = 0xff;
  buf[11] = 0xff;
  const parts = address.split('.').map(Number);
  buf[12] = parts[0] ?? 0;
  buf[13] = parts[1] ?? 0;
  buf[14] = parts[2] ?? 0;
  buf[15] = parts[3] ?? 0;
  return buf;
}

export function ipv6BufferToIpv4(buf: Buffer, offset = 0): string | null {
  if (buf.length < offset + 16) return null;
  const mapped =
    buf.readUInt32BE(offset) === 0 &&
    buf.readUInt32BE(offset + 4) === 0 &&
    buf.readUInt16BE(offset + 8) === 0 &&
    buf.readUInt16BE(offset + 10) === 0xffff;
  if (mapped) {
    return `${buf[offset + 12]}.${buf[offset + 13]}.${buf[offset + 14]}.${buf[offset + 15]}`;
  }
  const allZero = buf.subarray(offset, offset + 16).every((byte) => byte === 0);
  if (allZero) return null;
  return null;
}
