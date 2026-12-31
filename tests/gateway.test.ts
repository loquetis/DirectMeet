import { describe, expect, it } from 'vitest';
import {
  detectDefaultGateway,
  hexToIpv4LittleEndian,
  parseDarwinNetstat,
  parseDarwinRouteGet,
  parseLinuxIpRoute,
  parseLinuxProcNetRoute,
  parseWindowsPowerShell,
  parseWindowsRoutePrint,
} from '../electron/network/gateway';
import { ipv4InSubnet, localIpv4ForGateway } from '../electron/network/ipv4';

const linuxRouteTable = `Iface	Destination	Gateway 	Flags	RefCnt	Use	Metric	Mask		MTU	Window	IRTT
enp0s3	00000000	0102A8C0	0003	0	0	100	00000000	0	0	0
enp0s3	00000000	0164A8C0	0003	0	0	600	00000000	0	0	0
docker0	000011AC	00000000	0001	0	0	0	0000FFFF	0	0	0
enp0s3	0002A8C0	00000000	0001	0	0	100	00FFFFFF	0	0	0
`;

describe('default gateway detection', () => {
  it('decodes little-endian IPv4 hex from the Linux routing table', () => {
    expect(hexToIpv4LittleEndian('0102A8C0')).toBe('192.168.2.1');
    expect(hexToIpv4LittleEndian('FEA9FEA9')).toBe('169.254.169.254');
  });

  it('reads the lowest-metric default gateway from /proc/net/route', () => {
    expect(parseLinuxProcNetRoute(linuxRouteTable)).toBe('192.168.2.1');
  });

  it('does not assume the gateway ends in .1', () => {
    const table = `Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT
eth0 00000000 2100A8C0 0003 0 0 0 00000000 0 0 0
eth0 0000A8C0 00000000 0001 0 0 0 00FFFFFF 0 0 0
`;
    expect(parseLinuxProcNetRoute(table)).toBe('192.168.0.33');
  });

  it('parses Linux ip route output', () => {
    const output = `default via 10.0.0.254 dev eth0 proto dhcp metric 100
default via 10.0.0.1 dev eth1 proto dhcp metric 200
10.0.0.0/24 dev eth0 proto kernel scope link src 10.0.0.20
`;
    expect(parseLinuxIpRoute(output)).toBe('10.0.0.254');
  });

  it('parses macOS route get and netstat output', () => {
    expect(
      parseDarwinRouteGet(`   route to: default
destination: default
       mask: default
    gateway: 192.168.10.254
  interface: en0
`),
    ).toBe('192.168.10.254');

    expect(
      parseDarwinNetstat(`Routing tables

Internet:
Destination        Gateway            Flags        Netif Expire
default            10.1.2.3           UGSc           en0
127.0.0.1          127.0.0.1          UH             lo0
`),
    ).toBe('10.1.2.3');
  });

  it('parses Windows route print output and prefers the lowest metric', () => {
    const output = `===========================================================================
IPv4 Route Table
===========================================================================
Active Routes:
Network Destination        Netmask          Gateway       Interface  Metric
          0.0.0.0          0.0.0.0         10.0.0.1        10.0.0.20     50
          0.0.0.0          0.0.0.0       192.168.0.1      192.168.0.42     25
        127.0.0.0        255.0.0.0         On-link         127.0.0.1    331
===========================================================================
`;
    expect(parseWindowsRoutePrint(output)).toBe('192.168.0.1');
  });

  it('parses a PowerShell NextHop value', () => {
    expect(parseWindowsPowerShell('192.168.50.254\r\n')).toBe('192.168.50.254');
  });

  it('uses the injected OS readers instead of guessing .1', async () => {
    const gateway = await detectDefaultGateway({
      platform: 'linux',
      readFile: async () => linuxRouteTable,
      execFile: async () => {
        throw new Error('should not shell out when /proc/net/route works');
      },
    });
    expect(gateway).toBe('192.168.2.1');
  });

  it('falls back to ip route when /proc/net/route is unavailable', async () => {
    const gateway = await detectDefaultGateway({
      platform: 'linux',
      readFile: async () => {
        throw new Error('missing');
      },
      execFile: async (file) => {
        if (file === 'ip') return 'default via 172.16.5.9 dev wlan0 metric 10\n';
        throw new Error(`unexpected ${file}`);
      },
    });
    expect(gateway).toBe('172.16.5.9');
  });

  it('selects the local IPv4 address on the same subnet as the gateway', () => {
    expect(ipv4InSubnet('192.168.0.33', '192.168.0.42', '255.255.255.0')).toBe(true);
    expect(
      localIpv4ForGateway('192.168.0.33', [
        { address: '10.0.0.8', netmask: '255.255.255.0', iface: 'eth1' },
        { address: '192.168.0.42', netmask: '255.255.255.0', iface: 'eth0' },
      ]),
    ).toBe('192.168.0.42');
  });
});
