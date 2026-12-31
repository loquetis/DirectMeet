import { createUdpExchange, type UdpExchange } from './udpExchange';

export const NAT_PMP_PORT = 5351;
export const NAT_PMP_DEFAULT_LEASE_SECONDS = 7200;

const RESULT_MESSAGES: Record<number, string> = {
  1: 'unsupported version',
  2: 'not authorized or refused',
  3: 'network failure',
  4: 'out of resources',
  5: 'unsupported opcode',
};

export interface NatPmpMapResult {
  externalPort: number;
  leaseSeconds: number;
}

export interface NatPmpClientOptions {
  gateway: string;
  timeoutMs?: number;
  exchange?: UdpExchange;
}

function resultError(code: number, action: string): Error {
  const detail = RESULT_MESSAGES[code] ?? `result code ${code}`;
  return new Error(`NAT-PMP ${action} failed (${detail})`);
}

export function encodeNatPmpExternalAddressRequest(): Buffer {
  return Buffer.from([0, 0]);
}

export function encodeNatPmpMapRequest(
  port: number,
  leaseSeconds: number,
  protocol: 'tcp' | 'udp' = 'tcp',
): Buffer {
  const packet = Buffer.alloc(12);
  packet[0] = 0;
  packet[1] = protocol === 'tcp' ? 2 : 1;
  packet.writeUInt16BE(port, 4);
  packet.writeUInt16BE(leaseSeconds === 0 ? 0 : port, 6);
  packet.writeUInt32BE(leaseSeconds, 8);
  return packet;
}

export function decodeNatPmpExternalAddress(response: Buffer): string {
  if (response.length < 12) throw new Error('NAT-PMP external address response was truncated');
  if (response[0] !== 0) throw new Error('NAT-PMP external address used an unexpected version');
  if (response[1] !== 128) throw new Error('NAT-PMP external address used an unexpected opcode');
  const code = response.readUInt16BE(2);
  if (code !== 0) throw resultError(code, 'external address lookup');
  return `${response[8]}.${response[9]}.${response[10]}.${response[11]}`;
}

export function decodeNatPmpMapResponse(response: Buffer, protocol: 'tcp' | 'udp' = 'tcp'): NatPmpMapResult {
  if (response.length < 16) throw new Error('NAT-PMP mapping response was truncated');
  if (response[0] !== 0) throw new Error('NAT-PMP mapping used an unexpected version');
  const expectedOpcode = protocol === 'tcp' ? 130 : 129;
  if (response[1] !== expectedOpcode) throw new Error('NAT-PMP mapping used an unexpected opcode');
  const code = response.readUInt16BE(2);
  if (code !== 0) throw resultError(code, 'mapping');
  return {
    externalPort: response.readUInt16BE(10),
    leaseSeconds: response.readUInt32BE(12),
  };
}

export class NatPmpClient {
  private readonly gateway: string;
  private readonly timeoutMs: number;
  private readonly exchange: UdpExchange;

  constructor(options: NatPmpClientOptions) {
    this.gateway = options.gateway;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.exchange = options.exchange ?? createUdpExchange();
  }

  async getExternalIp(): Promise<string> {
    const response = await this.exchange(
      this.gateway,
      NAT_PMP_PORT,
      encodeNatPmpExternalAddressRequest(),
      this.timeoutMs,
    );
    return decodeNatPmpExternalAddress(response);
  }

  async mapTcp(port: number, leaseSeconds = NAT_PMP_DEFAULT_LEASE_SECONDS): Promise<NatPmpMapResult> {
    const response = await this.exchange(
      this.gateway,
      NAT_PMP_PORT,
      encodeNatPmpMapRequest(port, leaseSeconds, 'tcp'),
      this.timeoutMs,
    );
    return decodeNatPmpMapResponse(response, 'tcp');
  }

  async unmapTcp(port: number): Promise<void> {
    try {
      await this.mapTcp(port, 0);
    } catch {
      // Best-effort unmap.
    }
  }
}
