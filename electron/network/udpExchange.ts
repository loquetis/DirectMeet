import dgram from 'node:dgram';

export type UdpExchange = (
  host: string,
  port: number,
  packet: Buffer,
  timeoutMs: number,
) => Promise<Buffer>;

export function createUdpExchange(): UdpExchange {
  return (host, port, packet, timeoutMs) =>
    new Promise((resolve, reject) => {
      const socket = dgram.createSocket('udp4');
      let settled = false;
      const finish = (error: Error | null, message?: Buffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // Socket may already be closed.
        }
        if (error) reject(error);
        else resolve(message ?? Buffer.alloc(0));
      };
      const timer = setTimeout(() => finish(new Error(`UDP request to ${host}:${port} timed out`)), timeoutMs);
      socket.once('error', (error) => finish(error));
      socket.once('message', (message) => finish(null, message));
      socket.send(packet, port, host, (error) => {
        if (error) finish(error);
      });
    });
}
