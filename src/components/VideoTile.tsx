import { useEffect, useRef } from 'react';

interface VideoTileProps {
  name: string;
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  speaking?: boolean;
  sharing?: boolean;
  audioEnabled?: boolean;
  videoEnabled?: boolean;
  spotlight?: boolean;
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
  spotlight = false,
}: VideoTileProps) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.srcObject = stream;
  }, [stream]);

  const hasVideo = Boolean(stream && stream.getVideoTracks().some((track) => track.readyState === 'live') && videoEnabled);
  const initials = name
    .split(' ')
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className={`${spotlight ? 'spotlight' : 'tile'} ${speaking ? 'speaking' : ''} ${sharing ? 'sharing' : ''}`}>
      <video ref={ref} autoPlay playsInline muted={muted} className={mirror ? 'mirror' : undefined} />
      {!hasVideo && <div className="tile-fallback">{initials || '?'}</div>}
      <div className={spotlight ? 'share-label' : 'tile-label'}>
        {name}
        {!audioEnabled ? ' · muted' : ''}
        {sharing ? ' · sharing' : ''}
      </div>
    </div>
  );
}
