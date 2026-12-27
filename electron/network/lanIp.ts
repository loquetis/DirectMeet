import os from 'node:os';

export interface LanAddress {
  address: string;
  family: 'IPv4' | 'IPv6';
  iface: string;
}

function isPrivateIpv4(address: string): boolean {
  if (address.startsWith('10.')) return true;
  if (address.startsWith('192.168.')) return true;
  if (address.startsWith('169.254.')) return true;
  const match = /^172\.(\d+)\./.exec(address);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function listLanAddresses(): LanAddress[] {
  const results: LanAddress[] = [];
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      const family = String(entry.family) === 'IPv6' || String(entry.family) === '6' ? 'IPv6' : 'IPv4';
      if (family === 'IPv6') {
        if (entry.address.startsWith('fe80:') || entry.address === '::1') continue;
        results.push({ address: entry.address, family, iface: name });
        continue;
      }
      if (isPrivateIpv4(entry.address) || family === 'IPv4') {
        results.push({ address: entry.address, family, iface: name });
      }
    }
  }
  const ipv4 = results.filter((item) => item.family === 'IPv4');
  return ipv4.length > 0 ? ipv4 : results;
}

export function primaryLanIp(): string | null {
  const addresses = listLanAddresses();
  const preferred = addresses.find((item) => item.family === 'IPv4' && isPrivateIpv4(item.address));
  return preferred?.address ?? addresses[0]?.address ?? null;
}
