import NatAPI from 'nat-api';

export type UpnpStatus = 'idle' | 'pending' | 'mapped' | 'failed';

export interface UpnpResult {
  status: UpnpStatus;
  mappedTcp: boolean;
  mappedUdp: boolean;
  port: number;
  message: string;
}

export interface PortMapper {
  mapTcp(port: number): Promise<void>;
  mapUdp(port: number): Promise<void>;
  unmapTcp(port: number): Promise<void>;
  unmapUdp(port: number): Promise<void>;
  destroy(): Promise<void>;
}

function promisifyMap(client: NatAPI, port: number, protocol: 'TCP' | 'UDP'): Promise<void> {
  return new Promise((resolve, reject) => {
    client.map(
      {
        publicPort: port,
        privatePort: port,
        protocol,
        description: 'DirectMeet',
        ttl: 7200,
      },
      (err) => {
        if (err) reject(err);
        else resolve();
      },
    );
  });
}

function promisifyUnmap(client: NatAPI, port: number, protocol: 'TCP' | 'UDP'): Promise<void> {
  return new Promise((resolve) => {
    client.unmap({ publicPort: port, privatePort: port, protocol }, () => resolve());
  });
}

export function createNatApiMapper(): PortMapper {
  const client = new NatAPI({ enablePMP: true, description: 'DirectMeet', ttl: 7200 });
  return {
    mapTcp: (port) => promisifyMap(client, port, 'TCP'),
    mapUdp: (port) => promisifyMap(client, port, 'UDP'),
    unmapTcp: (port) => promisifyUnmap(client, port, 'TCP'),
    unmapUdp: (port) => promisifyUnmap(client, port, 'UDP'),
    destroy: () =>
      new Promise((resolve) => {
        client.destroy(() => resolve());
      }),
  };
}

export async function attemptPortMapping(
  port: number,
  mapperFactory: () => PortMapper = createNatApiMapper,
  timeoutMs = 8000,
): Promise<{ result: UpnpResult; mapper: PortMapper | null }> {
  const mapper = mapperFactory();
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('UPnP/NAT-PMP timed out')), timeoutMs);
  });

  try {
    await Promise.race([mapper.mapTcp(port), timeout]);
    let mappedUdp = false;
    try {
      await Promise.race([mapper.mapUdp(port), timeout]);
      mappedUdp = true;
    } catch {
      mappedUdp = false;
    }
    return {
      mapper,
      result: {
        status: 'mapped',
        mappedTcp: true,
        mappedUdp,
        port,
        message: mappedUdp
          ? `Router mapped TCP and UDP port ${port}.`
          : `Router mapped TCP port ${port}. UDP mapping was unavailable; WebRTC may still need manual UDP forwarding.`,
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
        message: `Automatic port mapping failed (${detail}). Forward TCP ${port} (signaling) and UDP ${port} (media) to this computer if guests are outside your LAN.`,
      },
    };
  }
}
