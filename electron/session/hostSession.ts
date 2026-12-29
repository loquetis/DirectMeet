import { DEFAULT_SIGNALING_PORT } from '../../shared/constants';
import { buildInviteUri } from '../../shared/invite';
import { generateSessionCertificate, type SessionCertificate } from '../certs/generateCert';
import { detectPublicIp } from '../network/publicIp';
import { listLanAddresses, primaryLanIp } from '../network/lanIp';
import { attemptPortMapping, type PortMapper, type UpnpResult } from '../network/upnp';
import { generateHostToken, generateRoomCode } from '../server/roomCode';
import { findAvailablePort, SignalingServer } from '../server/signalingServer';

export interface HostNetworkInfo {
  port: number;
  roomCode: string;
  fingerprint: string;
  publicIp: string | null;
  publicIpProvider: string | null;
  lanIps: string[];
  primaryLanIp: string | null;
  publicInvite: string | null;
  lanInvites: string[];
  upnp: UpnpResult;
}

export interface HostStartResult {
  hostToken: string;
  certificate: SessionCertificate;
  network: HostNetworkInfo;
}

export class HostSession {
  server: SignalingServer | null = null;
  certificate: SessionCertificate | null = null;
  hostToken: string | null = null;
  roomCode: string | null = null;
  network: HostNetworkInfo | null = null;
  private mapper: PortMapper | null = null;

  async start(
    displayName: string,
    preferredPort = DEFAULT_SIGNALING_PORT,
    usePublicServers = false,
  ): Promise<HostStartResult> {
    await this.stop();

    const certificate = generateSessionCertificate();
    const roomCode = generateRoomCode();
    const hostToken = generateHostToken();
    const port = await findAvailablePort(preferredPort);

    const server = new SignalingServer({
      port,
      tls: { key: certificate.key, cert: certificate.cert },
      roomCode,
      hostToken,
      hostDisplayName: displayName,
    });
    const boundPort = await server.start();

    const lan = listLanAddresses();
    const lanIps = lan.map((item) => item.address);
    const lanPrimary = primaryLanIp();
    const fingerprint = certificate.fingerprint;
    const lanInvites = lanIps.map((ip) =>
      buildInviteUri({ host: ip, port: boundPort, roomCode, fingerprint }),
    );
    const publicInvite = null;

    const pendingUpnp: UpnpResult = {
      status: 'pending',
      mappedTcp: false,
      mappedUdp: false,
      port: boundPort,
      message: 'Attempting UPnP/NAT-PMP port mapping…',
    };

    this.server = server;
    this.certificate = certificate;
    this.hostToken = hostToken;
    this.roomCode = roomCode;
    this.network = {
      port: boundPort,
      roomCode,
      fingerprint,
      publicIp: null,
      publicIpProvider: null,
      lanIps,
      primaryLanIp: lanPrimary,
      publicInvite,
      lanInvites,
      upnp: pendingUpnp,
    };

    if (usePublicServers) void this.lookupPublicIp();

    return { hostToken, certificate, network: this.network };
  }

  async lookupPublicIp(): Promise<HostNetworkInfo | null> {
    const network = this.network;
    if (!network) return null;
    const publicResult = await detectPublicIp();
    if (!this.network || !publicResult.ip) return this.network;
    this.network = {
      ...this.network,
      publicIp: publicResult.ip,
      publicIpProvider: publicResult.provider,
      publicInvite: buildInviteUri({
        host: publicResult.ip,
        port: this.network.port,
        roomCode: this.network.roomCode,
        fingerprint: this.network.fingerprint,
      }),
    };
    return this.network;
  }

  async mapPorts(port: number): Promise<UpnpResult> {
    const { result, mapper } = await attemptPortMapping(port);
    this.mapper = mapper;
    if (this.network) {
      this.network = { ...this.network, upnp: result };
    }
    return result;
  }

  async stop(): Promise<void> {
    if (this.mapper && this.network) {
      try {
        await this.mapper.unmapTcp(this.network.port);
      } catch {
        // Mapping cleanup is best-effort.
      }
      try {
        await this.mapper.destroy();
      } catch {
        // Ignore destroy failures.
      }
    }
    this.mapper = null;
    if (this.server) {
      await this.server.stop();
    }
    this.server = null;
    this.certificate = null;
    this.hostToken = null;
    this.roomCode = null;
    this.network = null;
  }
}
