import { describe, expect, it } from 'vitest';
import { attemptPortMapping, createCompositeMapper, failureMessage } from '../electron/network/upnp';
import type { UdpExchange } from '../electron/network/udpExchange';
import type { HttpClient } from '../electron/network/upnpIgd';

const descriptionXml = `<?xml version="1.0"?>
<root>
  <device>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
        <controlURL>http://192.168.10.254:5000/ctl/IPConn</controlURL>
      </service>
    </serviceList>
  </device>
</root>`;

describe('automatic port mapping fallbacks', () => {
  it('uses UPnP IGD when the router answers SSDP and SOAP', async () => {
    const httpClient: HttpClient = async (url, init) => {
      if (init.method === 'GET') return { status: 200, body: descriptionXml };
      if (String(init.headers?.SOAPAction).includes('GetExternalIPAddress')) {
        return { status: 200, body: '<NewExternalIPAddress>203.0.113.80</NewExternalIPAddress>' };
      }
      if (String(init.headers?.SOAPAction).includes('AddPortMapping')) {
        expect(init.body).toContain('<NewInternalClient>192.168.10.20</NewInternalClient>');
        expect(init.body).toContain('<NewExternalPort>47821</NewExternalPort>');
        return { status: 200, body: '<u:AddPortMappingResponse/>' };
      }
      return { status: 200, body: '' };
    };

    const mapper = createCompositeMapper({
      detectGateway: async () => '192.168.10.254',
      lanIpForGateway: () => '192.168.10.20',
      discoverIgd: async () => [{ location: 'http://192.168.10.254:5000/rootDesc.xml', st: null }],
      httpClient,
      refreshLeases: false,
      udpExchange: async () => {
        throw new Error('NAT-PMP should not run after UPnP succeeds');
      },
    });

    const { result, mapper: active } = await attemptPortMapping(47821, () => mapper, 2000);
    expect(result.status).toBe('mapped');
    expect(result.method).toBe('upnp');
    expect(result.externalIp).toBe('203.0.113.80');
    expect(result.gateway).toBe('192.168.10.254');
    expect(result.message).toContain('UPnP IGD mapped TCP port 47821');
    await active?.unmapTcp(47821);
    await active?.destroy();
  });

  it('falls back to NAT-PMP when UPnP discovery finds nothing', async () => {
    const udpExchange: UdpExchange = async (host, port, packet) => {
      expect(host).toBe('192.168.0.33');
      expect(port).toBe(5351);
      if (packet[1] === 0) {
        const response = Buffer.alloc(12);
        response[1] = 128;
        response[8] = 198;
        response[9] = 51;
        response[10] = 100;
        response[11] = 7;
        return response;
      }
      const response = Buffer.alloc(16);
      response[1] = 130;
      response.writeUInt16BE(47821, 10);
      response.writeUInt32BE(7200, 12);
      return response;
    };

    const mapper = createCompositeMapper({
      detectGateway: async () => '192.168.0.33',
      lanIpForGateway: () => '192.168.0.42',
      discoverIgd: async () => [],
      refreshLeases: false,
      udpExchange,
    });

    const { result } = await attemptPortMapping(47821, () => mapper, 2000);
    expect(result.status).toBe('mapped');
    expect(result.method).toBe('nat-pmp');
    expect(result.externalIp).toBe('198.51.100.7');
    expect(result.message).toContain('NAT-PMP mapped TCP port 47821');
  });

  it('falls back to PCP when UPnP and NAT-PMP fail', async () => {
    const udpExchange: UdpExchange = async (_host, _port, packet) => {
      if (packet[0] === 2) {
        const response = Buffer.from(packet);
        response[1] = 0x81;
        return response;
      }
      throw new Error('NAT-PMP timed out');
    };

    const mapper = createCompositeMapper({
      detectGateway: async () => '10.1.2.3',
      lanIpForGateway: () => '10.1.2.40',
      discoverIgd: async () => {
        throw new Error('No UPnP Internet Gateway Device responded');
      },
      refreshLeases: false,
      udpExchange,
    });

    const { result } = await attemptPortMapping(47821, () => mapper, 2000);
    expect(result.status).toBe('mapped');
    expect(result.method).toBe('pcp');
    expect(result.message).toContain('PCP mapped TCP port 47821');
  });

  it('returns a manual port-forward failure when every method fails', async () => {
    const mapper = createCompositeMapper({
      detectGateway: async () => '192.168.1.1',
      lanIpForGateway: () => '192.168.1.20',
      discoverIgd: async () => [],
      refreshLeases: false,
      udpExchange: async () => {
        throw new Error('timed out');
      },
    });

    const { result, mapper: active } = await attemptPortMapping(47821, () => mapper, 2000);
    expect(active).toBeNull();
    expect(result.status).toBe('failed');
    expect(result.method).toBeNull();
    expect(result.message).toContain('Forward TCP 47821 to this computer for signaling');
    expect(failureMessage(47821, 'router refused')).toContain('Forward TCP 47821');
  });
});
