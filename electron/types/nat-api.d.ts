declare module 'nat-api' {
  interface MapOptions {
    publicPort?: number;
    privatePort?: number;
    protocol?: 'TCP' | 'UDP' | string;
    ttl?: number;
    description?: string;
  }

  class NatAPI {
    constructor(opts?: { ttl?: number; description?: string; enablePMP?: boolean; autoUpdate?: boolean });
    map(port: number, cb: (err?: Error | null) => void): void;
    map(opts: MapOptions, cb: (err?: Error | null) => void): void;
    unmap(port: number, cb: (err?: Error | null) => void): void;
    unmap(opts: MapOptions, cb: (err?: Error | null) => void): void;
    externalIp(cb: (err: Error | null, ip?: string) => void): void;
    destroy(cb?: () => void): void;
  }

  export = NatAPI;
}
