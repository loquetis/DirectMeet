import { randomBytes } from 'node:crypto';
import { ipv4MappedIpv6, ipv6BufferToIpv4 } from './ipv4';
import { createUdpExchange, type UdpExchange } from './udpExchange';

export const PCP_PORT = 5351;
export const PCP_DEFAULT_LEASE_SECONDS = 7200;

const PCP_RESULT_MESSAGES: Record<number, string> = {
  1: 'unsupported version',
  2: 'not authorized',
  3: 'malformed request',
  4: 'unsupported opcode',
  5: 'unsupported option',
  6: 'malformed option',
  7: 'network failure',
  8: 'no resources',
  9: 'unsupported protocol',
  10: 'user exceeded quota',
  11: 'cannot provide external address',
  12: 'address mismatch',
  13: 'excessive remote peers',
};

export interface PcpMapResult {
  externalPort: number;
  leaseSeconds: number;
  externalIp: string | null;
}

export interface PcpClientOptions {
  gateway: string;
  clientIp: string;
  timeoutMs?: number;
  exchange?: UdpExchange;
  nonce?: Buffer;
}

function pcpError(code: number, action: string): Error {
  const detail = PCP_RESULT_MESSAGES[code] ?? `result code ${code}`;
  return new Error(`PCP ${action} failed (${detail})`);
}

export function encodePcpMapRequest(options: {
  clientIp: string;
  nonce: Buffer;
  internalPort: number;
  suggestedExternalPort: number;
  leaseSeconds: number;
  protocol?: number;
}): Buffer {
  if (options.nonce.length !== 12) throw new Error('PCP mapping nonce must be 12 bytes');
  const packet = Buffer.alloc(60);
  packet[0] = 2; // version
  packet[1] = 1; // MAP opcode, request
  packet.writeUInt32BE(options.leaseSeconds, 4);
  ipv4MappedIpv6(options.clientIp).copy(packet, 8);
  options.nonce.copy(packet, 24);
  packet[36] = options.protocol ?? 6; // TCP
  packet.writeUInt16BE(options.internalPort, 40);
  packet.writeUInt16BE(options.suggestedExternalPort, 42);
  // Suggested external IP left as zeros so the router chooses.
  return packet;
}

export function decodePcpMapResponse(response: Buffer, nonce: Buffer): PcpMapResult {
  if (response.length < 60) throw new Error('PCP mapping response was truncated');
  if (response[0] !== 2) throw new Error('PCP mapping used an unexpected version');
  if (response[1] !== 0x81) throw new Error('PCP mapping used an unexpected opcode');
  const code = response[3] ?? 0;
  if (code !== 0) throw pcpError(code, 'mapping');
  const returnedNonce = response.subarray(24, 36);
  if (!returnedNonce.equals(nonce)) throw new Error('PCP mapping nonce did not match');
  return {
    leaseSeconds: response.readUInt32BE(4),
    externalPort: response.readUInt16BE(42),
    externalIp: ipv6BufferToIpv4(response, 44),
  };
}

export class PcpClient {
  private readonly gateway: string;
  private readonly clientIp: string;
  private readonly timeoutMs: number;
  private readonly exchange: UdpExchange;
  private readonly nonce: Buffer;

  constructor(options: PcpClientOptions) {
    this.gateway = options.gateway;
    this.clientIp = options.clientIp;
    this.timeoutMs = options.timeoutMs ?? 1500;
    this.exchange = options.exchange ?? createUdpExchange();
    this.nonce = options.nonce ?? randomBytes(12);
  }

  async mapTcp(port: number, leaseSeconds = PCP_DEFAULT_LEASE_SECONDS): Promise<PcpMapResult> {
    const packet = encodePcpMapRequest({
      clientIp: this.clientIp,
      nonce: this.nonce,
      internalPort: port,
      suggestedExternalPort: leaseSeconds === 0 ? 0 : port,
      leaseSeconds,
    });
    const response = await this.exchange(this.gateway, PCP_PORT, packet, this.timeoutMs);
    return decodePcpMapResponse(response, this.nonce);
  }

  async unmapTcp(port: number): Promise<void> {
    try {
      await this.mapTcp(port, 0);
    } catch {
      // Best-effort unmap.
    }
  }
}
