import { detectDefaultGateway } from './gateway';
import { localIpv4ForGateway } from './ipv4';
import { NatPmpClient, NAT_PMP_DEFAULT_LEASE_SECONDS } from './natPmp';
import { PcpClient, PCP_DEFAULT_LEASE_SECONDS } from './pcp';
import type { UdpExchange } from './udpExchange';
import { UpnpIgdClient, type DiscoverIgd, type HttpClient } from './upnpIgd';

export type UpnpStatus = 'idle' | 'pending' | 'mapped' | 'failed';
export type PortMapMethod = 'upnp' | 'nat-pmp' | 'pcp';

export interface UpnpResult {
  status: UpnpStatus;
  mappedTcp: boolean;
  mappedUdp: boolean;
  port: number;
  message: string;
  method: PortMapMethod | null;
  externalIp: string | null;
  gateway: string | null;
}

export interface PortMapSuccess {
  method: PortMapMethod;
  externalIp: string | null;
  leaseSeconds: number;
  gateway: string | null;
}

export interface PortMapper {
  mapTcp(port: number): Promise<PortMapSuccess>;
  unmapTcp(port: number): Promise<void>;
  destroy(): Promise<void>;
}

export interface PortMappingOptions {
  timeoutMs?: number;
  detectGateway?: () => Promise<string | null>;
  lanIpForGateway?: (gateway: string | null) => string | null;
  httpClient?: HttpClient;
  discoverIgd?: DiscoverIgd;
  udpExchange?: UdpExchange;
  refreshLeases?: boolean;
}

const METHOD_LABEL: Record<PortMapMethod, string> = {
  upnp: 'UPnP IGD',
  'nat-pmp': 'NAT-PMP',
  pcp: 'PCP',
};

function mediaNote(): string {
  return 'WebRTC media uses dynamic UDP ports and does not need UDP forwarded. Very restrictive networks need a TURN relay.';
}

export function successMessage(port: number, success: PortMapSuccess): string {
  const method = METHOD_LABEL[success.method];
  const external = success.externalIp ? ` Router external IP: ${success.externalIp}.` : '';
  const gateway = success.gateway ? ` Gateway ${success.gateway}.` : '';
  return `${method} mapped TCP port ${port} for signaling.${gateway}${external} ${mediaNote()}`;
}

export function failureMessage(port: number, detail: string): string {
  return `Automatic port mapping failed (${detail}). Forward TCP ${port} to this computer for signaling. ${mediaNote()}`;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

class LeaseRefresher {
  private timer: ReturnType<typeof setInterval> | null = null;

  start(leaseSeconds: number, refresh: () => Promise<void>): void {
    this.stop();
    if (leaseSeconds <= 0) return;
    const intervalMs = Math.max(15_000, Math.floor((leaseSeconds * 1000) / 2));
    this.timer = setInterval(() => {
      void refresh().catch(() => {
        // Keep the last successful mapping; the next interval retries.
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export function createCompositeMapper(options: PortMappingOptions = {}): PortMapper {
  const detectGateway = options.detectGateway ?? detectDefaultGateway;
  const lanIpForGateway = options.lanIpForGateway ?? ((gateway: string | null) => localIpv4ForGateway(gateway));
  const refreshLeases = options.refreshLeases ?? true;
  const methodTimeoutMs = options.timeoutMs ?? 3500;
  const refresher = new LeaseRefresher();

  let active:
    | { method: 'upnp'; client: UpnpIgdClient; port: number }
    | { method: 'nat-pmp'; client: NatPmpClient; port: number }
    | { method: 'pcp'; client: PcpClient; port: number }
    | null = null;
  let gateway: string | null = null;

  const refreshActive = async () => {
    if (!active) return;
    if (active.method === 'upnp') await active.client.mapTcp(active.port);
    else if (active.method === 'nat-pmp') await active.client.mapTcp(active.port, NAT_PMP_DEFAULT_LEASE_SECONDS);
    else await active.client.mapTcp(active.port, PCP_DEFAULT_LEASE_SECONDS);
  };

  return {
    async mapTcp(port: number) {
      gateway = await detectGateway();
      const lanIp = lanIpForGateway(gateway);
      const errors: string[] = [];

      if (lanIp) {
        try {
          const client = new UpnpIgdClient({
            timeoutMs: methodTimeoutMs,
            gateway,
            lanIp,
            httpClient: options.httpClient,
            discover: options.discoverIgd,
          });
          const mapped = await client.mapTcp(port);
          active = { method: 'upnp', client, port };
          if (refreshLeases) refresher.start(mapped.leaseSeconds, refreshActive);
          return {
            method: 'upnp' as const,
            externalIp: mapped.externalIp,
            leaseSeconds: mapped.leaseSeconds,
            gateway: mapped.service.gatewayHost || gateway,
          };
        } catch (error) {
          errors.push(`UPnP IGD: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        errors.push('UPnP IGD: no LAN IPv4 address was found');
      }

      if (!gateway) {
        errors.push('NAT-PMP: default gateway was not found in the OS routing table');
        errors.push('PCP: default gateway was not found in the OS routing table');
        throw new Error(errors.join('; '));
      }

      try {
        const client = new NatPmpClient({
          gateway,
          timeoutMs: Math.min(methodTimeoutMs, 1500),
          exchange: options.udpExchange,
        });
        const mapped = await client.mapTcp(port);
        let externalIp: string | null = null;
        try {
          externalIp = await client.getExternalIp();
        } catch {
          externalIp = null;
        }
        active = { method: 'nat-pmp', client, port };
        if (refreshLeases) refresher.start(mapped.leaseSeconds || NAT_PMP_DEFAULT_LEASE_SECONDS, refreshActive);
        return {
          method: 'nat-pmp' as const,
          externalIp,
          leaseSeconds: mapped.leaseSeconds,
          gateway,
        };
      } catch (error) {
        errors.push(`NAT-PMP: ${error instanceof Error ? error.message : String(error)}`);
      }

      if (!lanIp) {
        errors.push('PCP: no LAN IPv4 address was found');
        throw new Error(errors.join('; '));
      }

      try {
        const client = new PcpClient({
          gateway,
          clientIp: lanIp,
          timeoutMs: Math.min(methodTimeoutMs, 1500),
          exchange: options.udpExchange,
        });
        const mapped = await client.mapTcp(port);
        active = { method: 'pcp', client, port };
        if (refreshLeases) refresher.start(mapped.leaseSeconds || PCP_DEFAULT_LEASE_SECONDS, refreshActive);
        return {
          method: 'pcp' as const,
          externalIp: mapped.externalIp,
          leaseSeconds: mapped.leaseSeconds,
          gateway,
        };
      } catch (error) {
        errors.push(`PCP: ${error instanceof Error ? error.message : String(error)}`);
      }

      throw new Error(errors.join('; '));
    },

    async unmapTcp(port: number) {
      refresher.stop();
      if (!active) return;
      try {
        await active.client.unmapTcp(port);
      } catch {
        // Mapping cleanup is best-effort.
      }
    },

    async destroy() {
      refresher.stop();
      active = null;
    },
  };
}

export function createNatPmpMapper(timeoutMs = 1500, gateway?: string, exchange?: UdpExchange): PortMapper {
  const refresher = new LeaseRefresher();
  let client: NatPmpClient | null = null;
  let resolvedGateway = gateway ?? null;

  return {
    async mapTcp(port: number) {
      resolvedGateway = resolvedGateway ?? (await detectDefaultGateway());
      if (!resolvedGateway) throw new Error('No LAN gateway was found');
      client = new NatPmpClient({ gateway: resolvedGateway, timeoutMs, exchange });
      const mapped = await client.mapTcp(port);
      let externalIp: string | null = null;
      try {
        externalIp = await client.getExternalIp();
      } catch {
        externalIp = null;
      }
      refresher.start(mapped.leaseSeconds || NAT_PMP_DEFAULT_LEASE_SECONDS, async () => {
        await client?.mapTcp(port);
      });
      return {
        method: 'nat-pmp',
        externalIp,
        leaseSeconds: mapped.leaseSeconds,
        gateway: resolvedGateway,
      };
    },
    async unmapTcp(port: number) {
      refresher.stop();
      if (!client) return;
      await client.unmapTcp(port);
    },
    async destroy() {
      refresher.stop();
      client = null;
    },
  };
}

export async function attemptPortMapping(
  port: number,
  mapperFactory: () => PortMapper = () => createCompositeMapper(),
  timeoutMs = 12000,
): Promise<{ result: UpnpResult; mapper: PortMapper | null }> {
  const mapper = mapperFactory();

  try {
    const mapped = await withTimeout(mapper.mapTcp(port), timeoutMs, 'Automatic port mapping timed out');
    return {
      mapper,
      result: {
        status: 'mapped',
        mappedTcp: true,
        mappedUdp: false,
        port,
        method: mapped.method,
        externalIp: mapped.externalIp,
        gateway: mapped.gateway,
        message: successMessage(port, mapped),
      },
    };
  } catch (error) {
    try {
      await mapper.destroy();
    } catch {
      // Ignore cleanup errors after a failed mapping attempt.
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      mapper: null,
      result: {
        status: 'failed',
        mappedTcp: false,
        mappedUdp: false,
        port,
        method: null,
        externalIp: null,
        gateway: null,
        message: failureMessage(port, detail),
      },
    };
  }
}
