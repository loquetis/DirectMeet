import type { ParticipantInfo, PendingGuest } from '../../shared/protocol';

interface ParticipantsPanelProps {
  isHost: boolean;
  locked: boolean;
  pending: PendingGuest[];
  participants: ParticipantInfo[];
  selfId: string;
  onAllow: (guestId: string) => void;
  onDeny: (guestId: string) => void;
  onKick: (participantId: string) => void;
  onToggleLock: () => void;
}

export function ParticipantsPanel({
  isHost,
  locked,
  pending,
  participants,
  selfId,
  onAllow,
  onDeny,
  onKick,
  onToggleLock,
}: ParticipantsPanelProps) {
  return (
    <aside className="sidebar">
      <h3>Participants {locked ? '· Room locked' : ''}</h3>
      <div className="sidebar-body">
        {isHost && (
          <button className="btn btn-block" onClick={onToggleLock} style={{ marginBottom: 12 }}>
            {locked ? 'Unlock room' : 'Lock room'}
          </button>
        )}
        {isHost && pending.length > 0 && (
          <>
            <div className="muted" style={{ marginBottom: 8 }}>
              Waiting room
            </div>
            {pending.map((guest) => (
              <div className="guest-card" key={guest.id}>
                <strong>{guest.displayName}</strong>
                <div className="muted">{guest.ip}</div>
                <div className="guest-actions">
                  <button className="btn btn-ok" onClick={() => onAllow(guest.id)}>
                    Allow
                  </button>
                  <button className="btn btn-danger" onClick={() => onDeny(guest.id)}>
                    Deny
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
        <div className="muted" style={{ margin: '8px 0' }}>
          In this meeting
        </div>
        {participants.map((person) => (
          <div className="person-row" key={person.id}>
            <strong>
              {person.displayName}
              {person.id === selfId ? ' (you)' : ''}
              {person.role === 'host' ? ' · Host' : ''}
            </strong>
            <div className="muted">
              {person.audioEnabled ? 'Mic on' : 'Muted'} · {person.videoEnabled ? 'Camera on' : 'Camera off'}
              {person.screenSharing ? ' · Sharing screen' : ''}
            </div>
            {isHost && person.id !== selfId && (
              <div className="person-actions">
                <button className="btn btn-danger" onClick={() => onKick(person.id)}>
                  Kick
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}
