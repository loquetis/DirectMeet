import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIpv4, isPrivateIpv4 } from './ipv4';

export const UPNP_DEFAULT_LEASE_SECONDS = 7200;
const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;

const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];

const SERVICE_PREFERENCE = [
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];

export interface IgdService {
  location: string;
  controlUrl: string;
  serviceType: string;
  gatewayHost: string;
}

export interface UpnpMapResult {
  leaseSeconds: number;
  externalIp: string | null;
  service: IgdService;
}

export interface HttpResponse {
  status: number;
  body: string;
}

export type HttpClient = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string; timeoutMs: number },
) => Promise<HttpResponse>;

export interface SsdpHit {
  location: string;
  st: string | null;
}

export type DiscoverIgd = (options: {
  timeoutMs: number;
  gateway: string | null;
}) => Promise<SsdpHit[]>;

export interface UpnpIgdClientOptions {
  timeoutMs?: number;
  leaseSeconds?: number;
  gateway?: string | null;
  lanIp: string;
  httpClient?: HttpClient;
  discover?: DiscoverIgd;
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function xmlTag(xml: string, tag: string): string | null {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, 'i');
  const match = pattern.exec(xml);
  return match ? decodeXml(match[1]!.trim()) : null;
}

export function xmlBlocks(xml: string, tag: string): string[] {
  const pattern = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, 'gi');
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) {
    blocks.push(match[1] ?? '');
  }
  return blocks;
}

export function parseSsdpResponse(message: string): SsdpHit | null {
  const headers = new Map<string, string>();
  for (const line of message.split(/\r?\n/)) {
    const index = line.indexOf(':');
    if (index <= 0) continue;
    headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
  }
  const location = headers.get('location');
  if (!location) return null;
  return { location, st: headers.get('st') ?? headers.get('nt') ?? null };
}

export function parseIgdServices(descriptionXml: string, location: string): IgdService[] {
  const urlBase = xmlTag(descriptionXml, 'URLBase') || location;
  const services: IgdService[] = [];
  for (const block of xmlBlocks(descriptionXml, 'service')) {
    const serviceType = xmlTag(block, 'serviceType');
    const controlUrl = xmlTag(block, 'controlURL');
    if (!serviceType || !controlUrl) continue;
    if (!/WANIPConnection:\d|WANPPPConnection:\d/i.test(serviceType)) continue;
    let resolved: URL;
    try {
      resolved = new URL(controlUrl, urlBase);
    } catch {
      continue;
    }
    services.push({
      location,
      controlUrl: resolved.href,
      serviceType,
      gatewayHost: resolved.hostname,
    });
  }
  services.sort((a, b) => {
    const ai = SERVICE_PREFERENCE.indexOf(a.serviceType);
    const bi = SERVICE_PREFERENCE.indexOf(b.serviceType);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  return services;
}

export function soapEnvelope(serviceType: string, action: string, args: Record<string, string>): string {
  const body = Object.entries(args)
    .map(([key, value]) => `<${key}>${escapeXml(value)}</${key}>`)
    .join('');
  return (
    '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    `<s:Body><u:${action} xmlns:u="${escapeXml(serviceType)}">${body}</u:${action}></s:Body>` +
    '</s:Envelope>'
  );
}

export function parseSoapFault(xml: string): { code: string | null; description: string | null } | null {
  if (!/Fault/i.test(xml) && !xmlTag(xml, 'errorCode')) return null;
  return {
    code: xmlTag(xml, 'errorCode'),
    description: xmlTag(xml, 'errorDescription') ?? xmlTag(xml, 'faultstring'),
  };
}

async function defaultHttpClient(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string; timeoutMs: number },
): Promise<HttpResponse> {
  const parsed = new URL(url);
  const transport = parsed.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(
      parsed,
      {
        method: init.method,
        headers: init.headers,
        timeout: init.timeoutMs,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      reject(new Error(`UPnP HTTP request to ${parsed.host} timed out`));
    });
    request.on('error', reject);
    if (init.body) request.write(init.body);
    request.end();
  });
}

export async function isAllowedIgdUrl(url: string, gateway: string | null): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isPrivateIpv4(host)) return true;
  if (gateway && host === gateway) return true;
  if (isIpv4(host)) return false;
  try {
    const resolved = await lookup(host, { family: 4 });
    return isPrivateIpv4(resolved.address) || resolved.address === gateway;
  } catch {
    return false;
  }
}

function buildSearchPacket(st: string): Buffer {
  return Buffer.from(
    [
      'M-SEARCH * HTTP/1.1',
      `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
      'MAN: "ssdp:discover"',
      'MX: 2',
      `ST: ${st}`,
      '',
      '',
    ].join('\r\n'),
  );
}

export async function discoverIgdDevices(options: {
  timeoutMs: number;
  gateway: string | null;
}): Promise<SsdpHit[]> {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const hits = new Map<string, SsdpHit>();
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // Ignore close races.
      }
      resolve([...hits.values()]);
    };

    const timer = setTimeout(finish, options.timeoutMs);

    socket.on('message', (message) => {
      const parsed = parseSsdpResponse(message.toString('utf8'));
      if (parsed) hits.set(parsed.location, parsed);
    });
    socket.on('error', finish);

    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(2);
      } catch {
        // Some environments reject multicast TTL changes.
      }
      const packets = SEARCH_TARGETS.map(buildSearchPacket);
      const sendAll = (host: string) => {
        for (const packet of packets) {
          socket.send(packet, SSDP_PORT, host);
        }
      };
      sendAll(SSDP_ADDRESS);
      if (options.gateway) sendAll(options.gateway);
    });
  });
}

export class UpnpIgdClient {
  private readonly timeoutMs: number;
  private readonly leaseSeconds: number;
  private readonly gateway: string | null;
  private readonly lanIp: string;
  private readonly httpClient: HttpClient;
  private readonly discover: DiscoverIgd;
  private service: IgdService | null = null;

  constructor(options: UpnpIgdClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 2500;
    this.leaseSeconds = options.leaseSeconds ?? UPNP_DEFAULT_LEASE_SECONDS;
    this.gateway = options.gateway ?? null;
    this.lanIp = options.lanIp;
    this.httpClient = options.httpClient ?? defaultHttpClient;
    this.discover = options.discover ?? discoverIgdDevices;
  }

  get activeService(): IgdService | null {
    return this.service;
  }

  async findService(): Promise<IgdService> {
    if (this.service) return this.service;
    const hits = await this.discover({ timeoutMs: this.timeoutMs, gateway: this.gateway });
    if (hits.length === 0) throw new Error('No UPnP Internet Gateway Device responded');

    const errors: string[] = [];
    for (const hit of hits) {
      try {
        if (!(await isAllowedIgdUrl(hit.location, this.gateway))) {
          errors.push(`ignored non-LAN location ${hit.location}`);
          continue;
        }
        const description = await this.httpClient(hit.location, {
          method: 'GET',
          timeoutMs: this.timeoutMs,
          headers: { Accept: 'text/xml, application/xml, */*' },
        });
        if (description.status < 200 || description.status >= 300) {
          errors.push(`device description HTTP ${description.status}`);
          continue;
        }
        const services = parseIgdServices(description.body, hit.location);
        for (const service of services) {
          if (await isAllowedIgdUrl(service.controlUrl, this.gateway)) {
            this.service = service;
            return service;
          }
        }
        errors.push('device description had no WAN connection service');
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    throw new Error(errors[0] ?? 'UPnP device description did not include a WAN connection service');
  }

  private async soap(action: string, args: Record<string, string>): Promise<string> {
    const service = await this.findService();
    const response = await this.httpClient(service.controlUrl, {
      method: 'POST',
      timeoutMs: this.timeoutMs,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        SOAPAction: `"${service.serviceType}#${action}"`,
      },
      body: soapEnvelope(service.serviceType, action, args),
    });
    const fault = parseSoapFault(response.body);
    if (response.status >= 400 || fault) {
      const code = fault?.code ? ` ${fault.code}` : '';
      const description = fault?.description ?? `HTTP ${response.status}`;
      const error = new Error(`UPnP ${action} failed (${description}${code ? `, code${code}` : ''})`);
      (error as Error & { upnpCode?: string }).upnpCode = fault?.code ?? undefined;
      throw error;
    }
    return response.body;
  }

  async getExternalIp(): Promise<string | null> {
    try {
      const body = await this.soap('GetExternalIPAddress', {});
      const ip = xmlTag(body, 'NewExternalIPAddress');
      return ip && isIpv4(ip) ? ip : null;
    } catch {
      return null;
    }
  }

  private async addPortMapping(port: number, leaseSeconds: number): Promise<void> {
    await this.soap('AddPortMapping', {
      NewRemoteHost: '',
      NewExternalPort: String(port),
      NewProtocol: 'TCP',
      NewInternalPort: String(port),
      NewInternalClient: this.lanIp,
      NewEnabled: '1',
      NewPortMappingDescription: 'DirectMeet',
      NewLeaseDuration: String(leaseSeconds),
    });
  }

  async mapTcp(port: number): Promise<UpnpMapResult> {
    try {
      await this.addPortMapping(port, this.leaseSeconds);
      return {
        leaseSeconds: this.leaseSeconds,
        externalIp: await this.getExternalIp(),
        service: await this.findService(),
      };
    } catch (error) {
      const code = (error as Error & { upnpCode?: string }).upnpCode;
      if (code === '725' || /OnlyPermanentLeasesSupported/i.test(error instanceof Error ? error.message : '')) {
        await this.addPortMapping(port, 0);
        return {
          leaseSeconds: 0,
          externalIp: await this.getExternalIp(),
          service: await this.findService(),
        };
      }
      if (code === '718' || /ConflictInMappingEntry/i.test(error instanceof Error ? error.message : '')) {
        const existing = await this.getSpecificMapping(port);
        if (existing && existing.internalClient === this.lanIp && existing.internalPort === port) {
          return {
            leaseSeconds: existing.leaseSeconds,
            externalIp: await this.getExternalIp(),
            service: await this.findService(),
          };
        }
      }
      throw error;
    }
  }

  private async getSpecificMapping(
    port: number,
  ): Promise<{ internalClient: string; internalPort: number; leaseSeconds: number } | null> {
    try {
      const body = await this.soap('GetSpecificPortMappingEntry', {
        NewRemoteHost: '',
        NewExternalPort: String(port),
        NewProtocol: 'TCP',
      });
      const internalClient = xmlTag(body, 'NewInternalClient');
      const internalPort = Number(xmlTag(body, 'NewInternalPort'));
      const leaseSeconds = Number(xmlTag(body, 'NewLeaseDuration') ?? '0');
      if (!internalClient || !Number.isFinite(internalPort)) return null;
      return { internalClient, internalPort, leaseSeconds: Number.isFinite(leaseSeconds) ? leaseSeconds : 0 };
    } catch {
      return null;
    }
  }

  async unmapTcp(port: number): Promise<void> {
    if (!this.service) {
      try {
        await this.findService();
      } catch {
        return;
      }
    }
    try {
      await this.soap('DeletePortMapping', {
        NewRemoteHost: '',
        NewExternalPort: String(port),
        NewProtocol: 'TCP',
      });
    } catch {
      // Best-effort unmap.
    }
  }
}
