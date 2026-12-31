import dgram from 'node:dgram';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeNatPmpExternalAddress,
  decodeNatPmpMapResponse,
  encodeNatPmpExternalAddressRequest,
  encodeNatPmpMapRequest,
  NatPmpClient,
  NAT_PMP_PORT,
} from '../electron/network/natPmp';
import {
  decodePcpMapResponse,
  encodePcpMapRequest,
  PcpClient,
} from '../electron/network/pcp';
import type { UdpExchange } from '../electron/network/udpExchange';

describe('NAT-PMP packet codec', () => {
  it('encodes a TCP map request for the signaling port', () => {
    const packet = encodeNatPmpMapRequest(47821, 7200, 'tcp');
    expect(packet.length).toBe(12);
    expect(packet[0]).toBe(0);
    expect(packet[1]).toBe(2);
    expect(packet.readUInt16BE(4)).toBe(47821);
    expect(packet.readUInt16BE(6)).toBe(47821);
    expect(packet.readUInt32BE(8)).toBe(7200);
  });

  it('encodes an unmap request with a zero lifetime', () => {
    const packet = encodeNatPmpMapRequest(47821, 0, 'tcp');
    expect(packet.readUInt16BE(6)).toBe(0);
    expect(packet.readUInt32BE(8)).toBe(0);
  });

  it('decodes a successful map response and external address', () => {
    const map = Buffer.alloc(16);
    map[0] = 0;
    map[1] = 130;
    map.writeUInt16BE(0, 2);
    map.writeUInt16BE(47821, 8);
    map.writeUInt16BE(47821, 10);
    map.writeUInt32BE(7200, 12);
    expect(decodeNatPmpMapResponse(map)).toEqual({ externalPort: 47821, leaseSeconds: 7200 });

    const external = Buffer.alloc(12);
    external[1] = 128;
    external[8] = 203;
    external[9] = 0;
    external[10] = 113;
    external[11] = 10;
    expect(decodeNatPmpExternalAddress(external)).toBe('203.0.113.10');
    expect(encodeNatPmpExternalAddressRequest()).toEqual(Buffer.from([0, 0]));
  });

  it('rejects a refused mapping', () => {
    const map = Buffer.alloc(16);
    map[1] = 130;
    map.writeUInt16BE(2, 2);
    expect(() => decodeNatPmpMapResponse(map)).toThrow(/not authorized or refused/);
  });
});

describe('NAT-PMP client with a mocked gateway', () => {
  it('maps TCP through the detected gateway address', async () => {
    const seen: Array<{ host: string; port: number; opcode: number }> = [];
    const exchange: UdpExchange = async (host, port, packet) => {
      seen.push({ host, port, opcode: packet[1] ?? -1 });
      if (packet[1] === 0) {
        const response = Buffer.alloc(12);
        response[1] = 128;
        response[8] = 198;
        response[9] = 51;
        response[10] = 100;
        response[11] = 20;
        return response;
      }
      const response = Buffer.alloc(16);
      response[1] = 130;
      response.writeUInt16BE(packet.readUInt16BE(4), 8);
      response.writeUInt16BE(packet.readUInt16BE(6), 10);
      response.writeUInt32BE(packet.readUInt32BE(8), 12);
      return response;
    };

    const client = new NatPmpClient({ gateway: '192.168.0.33', exchange, timeoutMs: 200 });
    await expect(client.mapTcp(47821)).resolves.toEqual({ externalPort: 47821, leaseSeconds: 7200 });
    await expect(client.getExternalIp()).resolves.toBe('198.51.100.20');
    expect(seen.every((item) => item.host === '192.168.0.33' && item.port === NAT_PMP_PORT)).toBe(true);
  });
});

describe('NAT-PMP against a local UDP responder', () => {
  let server: dgram.Socket | null = null;

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  });

  it('talks to a loopback NAT-PMP daemon', async () => {
    server = dgram.createSocket('udp4');
    await new Promise<void>((resolve) => server!.bind(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' ? address.port : 0;
    server.on('message', (message, rinfo) => {
      const response = Buffer.alloc(message[1] === 0 ? 12 : 16);
      if (message[1] === 0) {
        response[1] = 128;
        response[8] = 203;
        response[9] = 0;
        response[10] = 113;
        response[11] = 44;
      } else {
        response[1] = 130;
        response.writeUInt16BE(message.readUInt16BE(4), 8);
        response.writeUInt16BE(message.readUInt16BE(6) || message.readUInt16BE(4), 10);
        response.writeUInt32BE(message.readUInt32BE(8), 12);
      }
      server!.send(response, rinfo.port, rinfo.address);
    });

    const exchange: UdpExchange = (host, _ignored, packet, timeoutMs) =>
      new Promise((resolve, reject) => {
        const socket = dgram.createSocket('udp4');
        const timer = setTimeout(() => {
          socket.close();
          reject(new Error('timeout'));
        }, timeoutMs);
        socket.once('message', (reply) => {
          clearTimeout(timer);
          socket.close();
          resolve(reply);
        });
        socket.send(packet, port, host);
      });

    const client = new NatPmpClient({ gateway: '127.0.0.1', exchange, timeoutMs: 500 });
    await expect(client.mapTcp(47821)).resolves.toMatchObject({ externalPort: 47821 });
    await expect(client.getExternalIp()).resolves.toBe('203.0.113.44');
  });
});

describe('PCP packet codec', () => {
  it('encodes a MAP request and decodes the assigned external address', () => {
    const nonce = Buffer.alloc(12, 7);
    const packet = encodePcpMapRequest({
      clientIp: '192.168.0.42',
      nonce,
      internalPort: 47821,
      suggestedExternalPort: 47821,
      leaseSeconds: 7200,
    });
    expect(packet.length).toBe(60);
    expect(packet[0]).toBe(2);
    expect(packet[1]).toBe(1);
    expect(packet[36]).toBe(6);
    expect(packet.readUInt16BE(40)).toBe(47821);

    const response = Buffer.from(packet);
    response[1] = 0x81;
    response[3] = 0;
    response[44] = 0;
    response[45] = 0;
    response[54] = 0xff;
    response[55] = 0xff;
    response[56] = 203;
    response[57] = 0;
    response[58] = 113;
    response[59] = 9;
    expect(decodePcpMapResponse(response, nonce)).toEqual({
      externalPort: 47821,
      leaseSeconds: 7200,
      externalIp: '203.0.113.9',
    });
  });

  it('maps through a mocked PCP gateway', async () => {
    const nonce = Buffer.alloc(12, 3);
    const exchange: UdpExchange = async (_host, _port, packet) => {
      const response = Buffer.from(packet);
      response[1] = 0x81;
      return response;
    };
    const client = new PcpClient({
      gateway: '10.0.0.254',
      clientIp: '10.0.0.20',
      exchange,
      nonce,
      timeoutMs: 200,
    });
    await expect(client.mapTcp(47821)).resolves.toMatchObject({ externalPort: 47821, leaseSeconds: 7200 });
  });
});
