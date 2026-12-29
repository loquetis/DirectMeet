import dgram from 'node:dgram';
import os from 'node:os';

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
  unmapTcp(port: number): Promise<void>;
  destroy(): Promise<void>;
}

function defaultGateway(): string | null {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        const parts = entry.address.split('.').map(Number);
        if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.1`;
      }
    }
  }
  return null;
}

function sendNatPmp(gateway: string, packet: Buffer, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('NAT-PMP timed out'));
    }, timeoutMs);
    socket.once('error', (error) => {
      clearTimeout(timer);
      socket.close();
      reject(error);
    });
    socket.once('message', (message) => {
      clearTimeout(timer);
      socket.close();
      resolve(message);
    });
    socket.send(packet, 5351, gateway);
  });
}

export function createNatPmpMapper(timeoutMs = 1500): PortMapper {
  const gateway = defaultGateway();
  return {
    async mapTcp(port: number) {
      if (!gateway) throw new Error('No LAN gateway was found');
      const packet = Buffer.alloc(12);
      packet[1] = 2; // TCP
      packet.writeUInt16BE(port, 4);
      packet.writeUInt16BE(port, 6);
      packet.writeUInt32BE(7200, 8);
      const response = await sendNatPmp(gateway, packet, timeoutMs);
      if (response.length < 4 || response[3] !== 0) {
        throw new Error('NAT-PMP mapping was rejected');
      }
    },
    async unmapTcp(port: number) {
      if (!gateway) return;
      const packet = Buffer.alloc(12);
      packet[1] = 2;
      packet.writeUInt16BE(port, 4);
      packet.writeUInt16BE(0, 6);
      packet.writeUInt32BE(0, 8);
      try {
        await sendNatPmp(gateway, packet, timeoutMs);
      } catch {
        // Best-effort unmap.
      }
    },
    async destroy() {},
  };
}

export async function attemptPortMapping(
  port: number,
  mapperFactory: () => PortMapper = createNatPmpMapper,
  timeoutMs = 8000,
): Promise<{ result: UpnpResult; mapper: PortMapper | null }> {
  const mapper = mapperFactory();
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('NAT-PMP timed out')), timeoutMs);
  });

  try {
    await Promise.race([mapper.mapTcp(port), timeout]);
    return {
      mapper,
      result: {
        status: 'mapped',
        mappedTcp: true,
        mappedUdp: false,
        port,
        message: `Router mapped TCP port ${port} for signaling. WebRTC media uses dynamic UDP ports and does not need UDP ${port} forwarded. Very restrictive networks need a TURN relay.`,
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
        message: `Automatic port mapping failed (${detail}). Forward TCP ${port} to this computer for signaling. WebRTC media does not use a fixed UDP port; very restrictive networks need a TURN relay.`,
      },
    };
  }
}
