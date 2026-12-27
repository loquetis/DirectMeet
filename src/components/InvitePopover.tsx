import type { HostNetworkDto } from '../../shared/ipc';
import { formatFingerprint } from '../../shared/fingerprint';

interface InvitePopoverProps {
  network: HostNetworkDto;
  onCopy: (text: string) => void;
  onClose: () => void;
}

export function InvitePopover({ network, onCopy, onClose }: InvitePopoverProps) {
  const upnpClass = network.upnp.status === 'mapped' ? 'ok' : network.upnp.status === 'pending' ? 'warn' : 'danger';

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
      <div className={`badge ${upnpClass}`} style={{ marginBottom: 12 }}>
        UPnP: {network.upnp.status} · TCP {network.port}
        {network.upnp.mappedUdp ? ` · UDP ${network.port}` : ` · UDP ${network.port} may need manual forward`}
      </div>
      <p className="muted">{network.upnp.message}</p>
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
      {!network.publicInvite && (
        <div className="info-banner">Public IP could not be detected. Share a LAN invite or enter the IP manually.</div>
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
