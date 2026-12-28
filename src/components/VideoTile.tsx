import { useEffect, useRef, useState } from 'react';

interface VideoTileProps {
  name: string;
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  speaking?: boolean;
  sharing?: boolean;
  audioEnabled?: boolean;
  videoEnabled?: boolean;
  featured?: boolean;
}

export function VideoTile({
  name,
  stream,
  muted = false,
  mirror = false,
  speaking = false,
  sharing = false,
  audioEnabled = true,
  videoEnabled = true,
  featured = false,
}: VideoTileProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [trackEpoch, setTrackEpoch] = useState(0);

  useEffect(() => {
    if (!stream) return;
    const bump = () => setTrackEpoch((value) => value + 1);
    stream.addEventListener('addtrack', bump);
    stream.addEventListener('removetrack', bump);
    const tracks = stream.getTracks();
    for (const track of tracks) {
      track.addEventListener('unmute', bump);
      track.addEventListener('mute', bump);
      track.addEventListener('ended', bump);
    }
    return () => {
      stream.removeEventListener('addtrack', bump);
      stream.removeEventListener('removetrack', bump);
      for (const track of tracks) {
        track.removeEventListener('unmute', bump);
        track.removeEventListener('mute', bump);
        track.removeEventListener('ended', bump);
      }
    };
  }, [stream]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.srcObject = stream;
    if (stream) {
      void node.play().catch(() => {
        // Autoplay can fail until the element is visible; the next track event retries.
      });
    }
  }, [stream, trackEpoch]);

  const hasVideo = Boolean(stream && stream.getVideoTracks().some((track) => track.readyState === 'live') && videoEnabled);
  const initials = name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className={`${featured ? 'share-stage' : 'tile'} ${speaking ? 'speaking' : ''} ${sharing ? 'sharing' : ''}`}>
      <video ref={ref} autoPlay playsInline muted={muted} className={mirror ? 'mirror' : undefined} />
      {!hasVideo && <div className="tile-fallback">{initials || '?'}</div>}
      <div className={featured ? 'share-label' : 'tile-label'}>
        {name}
        {!audioEnabled ? ' · muted' : ''}
        {sharing ? ' · sharing' : ''}
      </div>
    </div>
  );
}
