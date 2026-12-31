import type { HostNetworkDto } from '../../shared/ipc';
import { formatFingerprint } from '../../shared/fingerprint';
import { buildInviteUri } from '../../shared/invite';

interface InvitePopoverProps {
  network: HostNetworkDto;
  usePublicServers: boolean;
  manualPublicHost: string;
  onManualPublicHost: (value: string) => void;
  onTogglePublicServers: (value: boolean) => void;
  onCopy: (text: string) => void;
  onClose: () => void;
}

export function InvitePopover({
  network,
  usePublicServers,
  manualPublicHost,
  onManualPublicHost,
  onTogglePublicServers,
  onCopy,
  onClose,
}: InvitePopoverProps) {
  const upnpClass = network.upnp.status === 'mapped' ? 'ok' : network.upnp.status === 'pending' ? 'warn' : 'danger';
  const methodLabel =
    network.upnp.method === 'upnp'
      ? 'UPnP IGD'
      : network.upnp.method === 'nat-pmp'
        ? 'NAT-PMP'
        : network.upnp.method === 'pcp'
          ? 'PCP'
          : null;
  const manualHost = manualPublicHost.trim();
  let manualInvite: string | null = null;
  if (manualHost) {
    try {
      manualInvite = buildInviteUri({
        host: manualHost,
        port: network.port,
        roomCode: network.roomCode,
        fingerprint: network.fingerprint,
      });
    } catch {
      manualInvite = null;
    }
  }

  return (
    <div className="popover">
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
        <strong>Invite people</strong>
        <button className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="muted invite-meta">
        Room {network.roomCode} · Port {network.port}
      </div>
      <div className="muted invite-fingerprint">Fingerprint {formatFingerprint(network.fingerprint)}</div>
      <label className="field" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input type="checkbox" checked={usePublicServers} onChange={(event) => onTogglePublicServers(event.target.checked)} />
        Use public servers to find my public IP (STUN + IP lookup)
      </label>
      <div className={`badge ${upnpClass}`} style={{ marginBottom: 12 }}>
        Port mapping: {network.upnp.status}
        {methodLabel ? ` via ${methodLabel}` : ''} · TCP {network.port} for signaling
      </div>
      <p className="muted">{network.upnp.message}</p>
      {network.upnp.status === 'failed' && (
        <p className="muted">
          Manual setup: on the host router, forward TCP {network.port} to {network.primaryLanIp ?? 'this computer'}.
          Internet guests then use the public IP invite. Allow DirectMeet through the host firewall.
        </p>
      )}
      {network.publicInvite && (
        <>
          <label>Public IP invite ({network.publicIp})</label>
          <div className="invite-line">
            <code>{network.publicInvite}</code>
            <button className="btn" onClick={() => onCopy(network.publicInvite!)}>
              Copy
            </button>
          </div>
        </>
      )}
      <div className="field">
        <label>Public IP / hostname</label>
        <input
          value={manualPublicHost}
          onChange={(event) => onManualPublicHost(event.target.value)}
          placeholder="203.0.113.10 or meet.example.com"
        />
        <p className="muted">
          Internet guests need your public IP and port forwarding of TCP {network.port}, or turn on public servers.
        </p>
      </div>
      {manualInvite && (
        <div className="invite-line">
          <code>{manualInvite}</code>
          <button className="btn" onClick={() => onCopy(manualInvite!)}>
            Copy
          </button>
        </div>
      )}
      {network.lanInvites.map((invite, index) => (
        <div key={invite}>
          <label>LAN invite ({network.lanIps[index]})</label>
          <div className="invite-line">
            <code>{invite}</code>
            <button className="btn" onClick={() => onCopy(invite)}>
              Copy
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
