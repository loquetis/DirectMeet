import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseIgdServices,
  parseSoapFault,
  parseSsdpResponse,
  soapEnvelope,
  UpnpIgdClient,
  xmlTag,
} from '../electron/network/upnpIgd';

const descriptionXml = `<?xml version="1.0"?>
<root>
  <URLBase>http://192.168.0.33:49152/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>
    <deviceList>
      <device>
        <deviceType>urn:schemas-upnp-org:device:WANDevice:1</deviceType>
        <deviceList>
          <device>
            <deviceType>urn:schemas-upnp-org:device:WANConnectionDevice:1</deviceType>
            <serviceList>
              <service>
                <serviceType>urn:schemas-upnp-org:service:WANPPPConnection:1</serviceType>
                <controlURL>/ctl/PPP</controlURL>
              </service>
              <service>
                <serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
                <controlURL>/ctl/IPConn</controlURL>
              </service>
            </serviceList>
          </device>
        </deviceList>
      </device>
    </deviceList>
  </device>
</root>`;

describe('UPnP IGD parsing', () => {
  it('reads LOCATION from an SSDP response', () => {
    const hit = parseSsdpResponse(`HTTP/1.1 200 OK\r
CACHE-CONTROL: max-age=120\r
LOCATION: http://192.168.0.33:49152/rootDesc.xml\r
ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r
\r
`);
    expect(hit).toEqual({
      location: 'http://192.168.0.33:49152/rootDesc.xml',
      st: 'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
    });
  });

  it('prefers WANIPConnection over WANPPPConnection', () => {
    const services = parseIgdServices(descriptionXml, 'http://192.168.0.33:49152/rootDesc.xml');
    expect(services[0]?.serviceType).toBe('urn:schemas-upnp-org:service:WANIPConnection:1');
    expect(services[0]?.controlUrl).toBe('http://192.168.0.33:49152/ctl/IPConn');
    expect(services[0]?.gatewayHost).toBe('192.168.0.33');
  });

  it('builds a SOAP AddPortMapping envelope', () => {
    const xml = soapEnvelope('urn:schemas-upnp-org:service:WANIPConnection:1', 'AddPortMapping', {
      NewExternalPort: '47821',
      NewProtocol: 'TCP',
    });
    expect(xml).toContain('u:AddPortMapping');
    expect(xml).toContain('<NewExternalPort>47821</NewExternalPort>');
    expect(xmlTag(xml, 'NewProtocol')).toBe('TCP');
  });

  it('parses a SOAP fault', () => {
    const fault = parseSoapFault(`<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
  <s:Body>
    <s:Fault>
      <detail>
        <UPnPError>
          <errorCode>725</errorCode>
          <errorDescription>OnlyPermanentLeasesSupported</errorDescription>
        </UPnPError>
      </detail>
    </s:Fault>
  </s:Body>
</s:Envelope>`);
    expect(fault).toEqual({ code: '725', description: 'OnlyPermanentLeasesSupported' });
  });
});

describe('UPnP IGD client with a mock gateway', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
    server = null;
  });

  async function startMockIgd(options?: { permanentOnly?: boolean }) {
    const mappings = new Map<string, { client: string; port: number; lease: number }>();
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end(descriptionXml.replaceAll('http://192.168.0.33:49152/', `http://127.0.0.1:${port}/`));
          return;
        }
        const action = String(req.headers.soapaction ?? '');
        if (action.includes('AddPortMapping')) {
          const lease = Number(xmlTag(body, 'NewLeaseDuration') ?? '0');
          if (options?.permanentOnly && lease !== 0) {
            res.writeHead(500, { 'Content-Type': 'text/xml' });
            res.end(`<s:Fault><detail><UPnPError><errorCode>725</errorCode><errorDescription>OnlyPermanentLeasesSupported</errorDescription></UPnPError></detail></s:Fault>`);
            return;
          }
          mappings.set('TCP:47821', {
            client: xmlTag(body, 'NewInternalClient') ?? '',
            port: Number(xmlTag(body, 'NewInternalPort')),
            lease,
          });
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end('<s:Envelope><s:Body><u:AddPortMappingResponse/></s:Body></s:Envelope>');
          return;
        }
        if (action.includes('GetExternalIPAddress')) {
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end('<NewExternalIPAddress>203.0.113.55</NewExternalIPAddress>');
          return;
        }
        if (action.includes('DeletePortMapping')) {
          mappings.delete('TCP:47821');
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end('<s:Envelope><s:Body><u:DeletePortMappingResponse/></s:Body></s:Envelope>');
          return;
        }
        if (action.includes('GetSpecificPortMappingEntry')) {
          const mapping = mappings.get('TCP:47821');
          if (!mapping) {
            res.writeHead(500, { 'Content-Type': 'text/xml' });
            res.end('<errorCode>714</errorCode><errorDescription>NoSuchEntryInArray</errorDescription>');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/xml' });
          res.end(
            `<NewInternalClient>${mapping.client}</NewInternalClient><NewInternalPort>${mapping.port}</NewInternalPort><NewLeaseDuration>${mapping.lease}</NewLeaseDuration>`,
          );
          return;
        }
        res.writeHead(500);
        res.end('unknown action');
      });
    });

    const port = await new Promise<number>((resolve) => {
      server!.listen(0, '127.0.0.1', () => {
        const address = server!.address();
        resolve(typeof address === 'object' && address ? address.port : 0);
      });
    });
    return { port, mappings };
  }

  it('discovers the IGD, maps TCP, and reads the external IP', async () => {
    const mock = await startMockIgd();
    const client = new UpnpIgdClient({
      lanIp: '127.0.0.1',
      gateway: '127.0.0.1',
      timeoutMs: 1000,
      discover: async () => [{ location: `http://127.0.0.1:${mock.port}/rootDesc.xml`, st: null }],
    });
    const mapped = await client.mapTcp(47821);
    expect(mapped.externalIp).toBe('203.0.113.55');
    expect(mapped.service.controlUrl).toContain('/ctl/IPConn');
    expect(mock.mappings.get('TCP:47821')).toEqual({ client: '127.0.0.1', port: 47821, lease: 7200 });
    await client.unmapTcp(47821);
    expect(mock.mappings.has('TCP:47821')).toBe(false);
  });

  it('retries with a permanent lease when the router requires it', async () => {
    const mock = await startMockIgd({ permanentOnly: true });
    const client = new UpnpIgdClient({
      lanIp: '127.0.0.1',
      gateway: '127.0.0.1',
      timeoutMs: 1000,
      leaseSeconds: 7200,
      discover: async () => [{ location: `http://127.0.0.1:${mock.port}/rootDesc.xml`, st: null }],
    });
    const mapped = await client.mapTcp(47821);
    expect(mapped.leaseSeconds).toBe(0);
    expect(mock.mappings.get('TCP:47821')?.lease).toBe(0);
  });
});
