import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_SIGNALING_PORT } from '../shared/constants';
import { formatFingerprint } from '../shared/fingerprint';
import type { DesktopSourceDto, HostNetworkDto } from '../shared/ipc';
import { parseInviteUri, tryParseInviteUri } from '../shared/invite';
import type { ChatPayload, ParticipantInfo, PendingGuest, ServerMessage } from '../shared/protocol';
import { ChatPanel } from './components/ChatPanel';
import { InvitePopover } from './components/InvitePopover';
import { ParticipantsPanel } from './components/ParticipantsPanel';
import { ScreenSharePicker } from './components/ScreenSharePicker';
import { VideoTile } from './components/VideoTile';
import { ActiveSpeakerMonitor } from './media/activeSpeaker';
import { BackgroundBlurProcessor, BLUR_LEVELS, type BlurLevel } from './media/backgroundBlur';
import { FileSession, type TransferView } from './media/fileSession';
import { listDevices, openLocalMedia, openScreenShare, stopStream, type DeviceLists } from './media/devices';
import { MeshManager, type RemotePeerMedia } from './webrtc/mesh';
import { APP_VERSION } from '../shared/constants';
import { buildIceServers } from '../shared/iceServers';

type Screen = 'home' | 'prejoin' | 'waiting' | 'meeting' | 'ended';
type Intent = 'host' | 'join';

interface JoinDraft {
  invite: string;
  host: string;
  port: string;
  roomCode: string;
  fingerprint: string;
}

const NAME_KEY = 'directmeet.displayName';
const PUBLIC_SERVERS_KEY = 'directmeet.usePublicServers';

function readUsePublicServers(): boolean {
  return localStorage.getItem(PUBLIC_SERVERS_KEY) === 'true';
}

function currentIceServers() {
  return buildIceServers(readUsePublicServers(), {
    url: localStorage.getItem('directmeet.turnUrl') || '',
    username: localStorage.getItem('directmeet.turnUser') || '',
    credential: localStorage.getItem('directmeet.turnPass') || '',
  });
}

function playLobbyChime(): void {
  const context = new AudioContext();
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.frequency.value = 880;
  gain.gain.value = 0.05;
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + 0.18);
  oscillator.onended = () => void context.close();
}

export default function App() {
  const api = window.directmeet;
  const [screen, setScreen] = useState<Screen>('home');
  const [intent, setIntent] = useState<Intent>('host');
  const [displayName, setDisplayName] = useState(() => localStorage.getItem(NAME_KEY) || '');
  const [joinDraft, setJoinDraft] = useState<JoinDraft>({
    invite: '',
    host: '',
    port: String(DEFAULT_SIGNALING_PORT),
    roomCode: '',
    fingerprint: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('Ready');
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [devices, setDevices] = useState<DeviceLists>({ cameras: [], microphones: [], speakers: [] });
  const [audioDeviceId, setAudioDeviceId] = useState('');
  const [videoDeviceId, setVideoDeviceId] = useState('');
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [self, setSelf] = useState<ParticipantInfo | null>(null);
  const [participants, setParticipants] = useState<ParticipantInfo[]>([]);
  const [pending, setPending] = useState<PendingGuest[]>([]);
  const [locked, setLocked] = useState(false);
  const [chat, setChat] = useState<ChatPayload[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(true);
  const [unread, setUnread] = useState(0);
  const [network, setNetwork] = useState<HostNetworkDto | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [remoteMedia, setRemoteMedia] = useState<Record<string, RemotePeerMedia>>({});
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [pickerSources, setPickerSources] = useState<DesktopSourceDto[] | null>(null);
  const [activeSpeaker, setActiveSpeaker] = useState<string | null>(null);
  const [endedReason, setEndedReason] = useState('The meeting has ended.');
  const [copied, setCopied] = useState(false);
  const [usePublicServers, setUsePublicServers] = useState(() => readUsePublicServers());
  const [manualPublicHost, setManualPublicHost] = useState(() => localStorage.getItem('directmeet.manualPublicHost') || '');
  const [blurLevel, setBlurLevel] = useState<BlurLevel>('off');
  const [blurNotice, setBlurNotice] = useState<string | null>(null);
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const [transfers, setTransfers] = useState<TransferView[]>([]);

  const meshRef = useRef<MeshManager | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const speakerRef = useRef<ActiveSpeakerMonitor | null>(null);
  const selfIdRef = useRef('');
  const chatOpenRef = useRef(false);
  const pendingCountRef = useRef(0);
  const blurRef = useRef<BackgroundBlurProcessor | null>(null);
  const outgoingVideoRef = useRef<MediaStreamTrack | null>(null);
  const previewStreamRef = useRef<MediaStream | null>(null);
  const fileSessionRef = useRef<FileSession | null>(null);
  const messageQueueRef = useRef(Promise.resolve());
  const blurLevelRef = useRef<BlurLevel>('off');
  blurLevelRef.current = blurLevel;
  const audioEnabledRef = useRef(audioEnabled);
  const videoEnabledRef = useRef(videoEnabled);
  audioEnabledRef.current = audioEnabled;
  videoEnabledRef.current = videoEnabled;

  chatOpenRef.current = chatOpen;

  const isHost = self?.role === 'host';
  const sharingParticipant = participants.find((person) => person.screenSharing) ?? null;
  const localPreview = previewStream ?? localStream;

  const persistName = (name: string) => {
    setDisplayName(name);
    localStorage.setItem(NAME_KEY, name);
  };

  const copyText = async (text: string) => {
    await api.copyText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  const refreshDevices = useCallback(async () => {
    try {
      setDevices(await listDevices());
    } catch {
      // Device labels may be empty until permission is granted.
    }
  }, []);

  const applyBlurToCamera = useCallback(async (stream: MediaStream | null, level: BlurLevel) => {
    const cameraTrack = stream?.getVideoTracks()[0] ?? null;
    if (!blurRef.current) blurRef.current = new BackgroundBlurProcessor();
    const processor = blurRef.current;
    const outputTrack = await processor.setLevel(level).then(() => processor.setSourceTrack(cameraTrack));
    outgoingVideoRef.current = outputTrack;
    if (level !== 'off' && processor.unavailableReason) {
      setBlurNotice(`${processor.unavailableReason} DirectMeet is sending a blurred fallback instead of the raw camera.`);
    } else if (level !== 'off') {
      setBlurNotice(null);
    }
    if (previewStreamRef.current) {
      previewStreamRef.current.getTracks().forEach((track) => {
        if (track !== cameraTrack && track !== stream?.getAudioTracks()[0]) track.stop();
      });
    }
    if (stream && outputTrack && outputTrack !== cameraTrack) {
      const previewTracks: MediaStreamTrack[] = [];
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) previewTracks.push(audioTrack);
      previewTracks.push(outputTrack);
      const preview = new MediaStream(previewTracks);
      previewStreamRef.current = preview;
      setPreviewStream(preview);
    } else {
      previewStreamRef.current = stream;
      setPreviewStream(stream);
    }
    return outputTrack;
  }, []);

  const startPreview = useCallback(async () => {
    stopStream(localStreamRef.current);
    try {
      const stream = await openLocalMedia({
        audioDeviceId: audioDeviceId || undefined,
        videoDeviceId: videoDeviceId || undefined,
        audioEnabled: audioEnabledRef.current,
        videoEnabled: videoEnabledRef.current,
      });
      localStreamRef.current = stream;
      setLocalStream(stream);
      await applyBlurToCamera(stream, blurLevelRef.current);
      await refreshDevices();
    } catch (error) {
      localStreamRef.current = null;
      setLocalStream(null);
      setPreviewStream(null);
      setAudioEnabled(false);
      setVideoEnabled(false);
      throw error;
    }
  }, [applyBlurToCamera, audioDeviceId, audioEnabled, refreshDevices, videoDeviceId, videoEnabled]);

  const sendMediaState = useCallback(
    async (next?: { audio?: boolean; video?: boolean; screen?: boolean }) => {
      await api.send({
        type: 'media-state',
        audioEnabled: next?.audio ?? audioEnabled,
        videoEnabled: next?.video ?? videoEnabled,
        screenSharing: next?.screen ?? Boolean(screenStreamRef.current),
      });
    },
    [api, audioEnabled, videoEnabled],
  );

  const cleanupMeeting = useCallback(async () => {
    meshRef.current?.closeAll();
    meshRef.current = null;
    speakerRef.current?.stop();
    speakerRef.current = null;
    stopStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setScreenStream(null);
    stopStream(localStreamRef.current);
    localStreamRef.current = null;
    setLocalStream(null);
    blurRef.current?.stop();
    blurRef.current = null;
    outgoingVideoRef.current = null;
    previewStreamRef.current = null;
    setPreviewStream(null);
    await fileSessionRef.current?.cleanup();
    fileSessionRef.current = null;
    setTransfers([]);
    setRemoteMedia({});
    setParticipants([]);
    setPending([]);
    setChat([]);
    setSelf(null);
    setNetwork(null);
    setInviteOpen(false);
    setPickerSources(null);
    setUnread(0);
    try {
      await api.disconnect();
    } catch {
      // Ignore disconnect races.
    }
  }, [api]);

  const ensureMesh = useCallback(() => {
    if (meshRef.current) return meshRef.current;
    const mesh = new MeshManager({
      sendSignal: (to, data) => {
        void api.send({ type: 'signal', to, data });
      },
      onRemoteMedia: (media) => {
        setRemoteMedia((current) => ({ ...current, [media.participantId]: media }));
        speakerRef.current?.watch(media.participantId, media.cameraStream);
      },
      onPeerClosed: (participantId) => {
        speakerRef.current?.unwatch(participantId);
        setRemoteMedia((current) => {
          const next = { ...current };
          delete next[participantId];
          return next;
        });
      },
      onFileChannel: (_participantId, channel) => {
        channel.addEventListener('message', (event) => {
          fileSessionRef.current?.handleChannelMessage(_participantId, event.data as ArrayBuffer | string);
        });
      },
    });
    mesh.setIceServers(currentIceServers());
    meshRef.current = mesh;
    speakerRef.current = new ActiveSpeakerMonitor(setActiveSpeaker);
    return mesh;
  }, [api]);

  const applyLocalTracksToMesh = useCallback(() => {
    const stream = localStreamRef.current;
    meshRef.current?.setLocalTracks(
      stream?.getAudioTracks()[0] ?? null,
      outgoingVideoRef.current ?? stream?.getVideoTracks()[0] ?? null,
    );
  }, []);

  const handleServerMessage = useCallback(
    async (message: ServerMessage) => {
      switch (message.type) {
        case 'hello':
          break;
        case 'lobby-waiting':
          setStatus(`Waiting for ${message.hostName} to admit you`);
          setScreen('waiting');
          break;
        case 'lobby-update':
          if (message.pending.length > pendingCountRef.current) {
            playLobbyChime();
            setPeopleOpen(true);
          }
          pendingCountRef.current = message.pending.length;
          setPending(message.pending);
          setLocked(message.locked);
          break;
        case 'denied':
          setEndedReason(message.reason);
          setScreen('ended');
          await cleanupMeeting();
          break;
        case 'admitted': {
          selfIdRef.current = message.self.id;
          setSelf(message.self);
          setParticipants(message.participants);
          setLocked(message.locked);
          setScreen('meeting');
          setStatus('Connected');
          const mesh = ensureMesh();
          mesh.setSelfId(message.self.id);
          if (!fileSessionRef.current) {
            fileSessionRef.current = new FileSession(
              api,
              () => selfIdRef.current,
              () => setTransfers(fileSessionRef.current?.snapshot() ?? []),
              (messageText) => setError(messageText),
            );
          }
          fileSessionRef.current.setMesh(mesh);
          applyLocalTracksToMesh();
          if (localStreamRef.current) {
            speakerRef.current?.watch(message.self.id, localStreamRef.current);
          }
          for (const person of message.participants) {
            if (person.id !== message.self.id) {
              await mesh.connectToParticipant(person, false);
            }
          }
          await sendMediaState();
          break;
        }
        case 'participant-joined': {
          setParticipants((current) =>
            current.some((person) => person.id === message.participant.id)
              ? current
              : [...current, message.participant],
          );
          const mesh = ensureMesh();
          await mesh.connectToParticipant(message.participant, true);
          break;
        }
        case 'participant-left':
          setParticipants((current) => current.filter((person) => person.id !== message.participantId));
          meshRef.current?.closePeer(message.participantId);
          await fileSessionRef.current?.handleServerMessage(message);
          break;
        case 'kicked':
          setEndedReason(message.reason);
          setScreen('ended');
          await cleanupMeeting();
          break;
        case 'room-lock':
          setLocked(message.locked);
          break;
        case 'signal':
          await meshRef.current?.handleSignal(message.from, message.data);
          break;
        case 'chat':
          setChat((current) => [...current, message.message]);
          if (!chatOpenRef.current && message.message.from !== selfIdRef.current) {
            setUnread((count) => count + 1);
          }
          break;
        case 'file-offer':
          setChat((current) =>
            current.some((item) => item.id === message.file.id)
              ? current
              : [
                  ...current,
                  {
                    id: message.file.id,
                    from: message.from,
                    displayName: message.displayName,
                    text: message.file.name,
                    ts: message.ts,
                    file: message.file,
                  },
                ],
          );
          if (!chatOpenRef.current && message.from !== selfIdRef.current) {
            setUnread((count) => count + 1);
          }
          await fileSessionRef.current?.handleServerMessage(message);
          break;
        case 'file-accept':
        case 'file-decline':
        case 'file-cancel':
        case 'file-resume':
        case 'file-relay-chunk':
        case 'file-relay-ack':
        case 'file-complete':
        case 'file-fail':
          await fileSessionRef.current?.handleServerMessage(message);
          break;
        case 'media-map':
          meshRef.current?.setRemoteScreenStreamId(message.participantId, message.screenStreamId);
          break;
        case 'media-state':
          setParticipants((current) =>
            current.map((person) =>
              person.id === message.participantId
                ? {
                    ...person,
                    audioEnabled: message.audioEnabled,
                    videoEnabled: message.videoEnabled,
                    screenSharing: message.screenSharing,
                  }
                : person,
            ),
          );
          break;
        case 'host-ended':
          setEndedReason(message.reason);
          setScreen('ended');
          await cleanupMeeting();
          break;
        case 'error':
          setError(message.message);
          setStatus(message.message);
          break;
        default:
          break;
      }
    },
    [applyLocalTracksToMesh, cleanupMeeting, ensureMesh, sendMediaState],
  );

  useEffect(() => {
    const unsubscribe = api.onEvent((event) => {
      if (event.type === 'signaling') {
        messageQueueRef.current = messageQueueRef.current
          .then(() => handleServerMessage(event.message))
          .catch((error) => {
            console.warn('Failed to handle signaling message', error);
          });
      } else if (event.type === 'signaling-closed') {
        if (screen === 'meeting' || screen === 'waiting') {
          setEndedReason(event.reason);
          setScreen('ended');
          void cleanupMeeting();
        }
      } else if (event.type === 'host-network') {
        setNetwork(event.network);
      } else if (event.type === 'protocol-invite') {
        const parsed = tryParseInviteUri(event.invite);
        setIntent('join');
        setScreen('home');
        setJoinDraft((current) => ({
          ...current,
          invite: event.invite,
          host: parsed?.host ?? current.host,
          port: parsed ? String(parsed.port) : current.port,
          roomCode: parsed?.roomCode ?? current.roomCode,
          fingerprint: parsed?.fingerprint ?? current.fingerprint,
        }));
      } else if (event.type === 'permission-error') {
        setError(event.message);
      }
    });
    return unsubscribe;
  }, [api, cleanupMeeting, handleServerMessage, screen]);

  useEffect(() => {
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = audioEnabled;
    });
    localStreamRef.current?.getVideoTracks().forEach((track) => {
      track.enabled = videoEnabled;
    });
    if (outgoingVideoRef.current) {
      outgoingVideoRef.current.enabled = videoEnabled;
    }
  }, [audioEnabled, videoEnabled, localStream, previewStream]);

  const goPrejoin = async (nextIntent: Intent) => {
    setError(null);
    if (!displayName.trim()) {
      setError('Enter a display name to continue.');
      return;
    }
    persistName(displayName.trim());
    if (nextIntent === 'join') {
      try {
        if (joinDraft.invite.trim()) {
          const parsed = parseInviteUri(joinDraft.invite);
          setJoinDraft((current) => ({
            ...current,
            host: parsed.host,
            port: String(parsed.port),
            roomCode: parsed.roomCode,
            fingerprint: parsed.fingerprint,
          }));
        } else if (!joinDraft.host || !joinDraft.roomCode || !joinDraft.fingerprint) {
          setError('Paste an invite or fill in IP, port, room code, and fingerprint.');
          return;
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Invalid invite');
        return;
      }
    }
    setIntent(nextIntent);
    setScreen('prejoin');
    try {
      await startPreview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start camera preview');
    }
  };

  const enterMeeting = async () => {
    setError(null);
    setStatus(intent === 'host' ? 'Starting meeting…' : 'Connecting to host…');
    try {
      if (!localStreamRef.current) {
        try {
          await startPreview();
        } catch (mediaError) {
          setError(
            mediaError instanceof Error
              ? mediaError.message
              : 'Continuing without camera or microphone.',
          );
        }
      }
      if (intent === 'host') {
        const started = await api.hostStart(displayName.trim(), usePublicServers);
        setNetwork(started.network);
        setPeopleOpen(true);
      } else {
        const parsed = joinDraft.invite.trim() ? parseInviteUri(joinDraft.invite) : null;
        await api.joinConnect({
          host: parsed?.host ?? joinDraft.host.trim(),
          port: Number(parsed?.port ?? joinDraft.port),
          roomCode: parsed?.roomCode ?? joinDraft.roomCode,
          fingerprint: parsed?.fingerprint ?? joinDraft.fingerprint,
          displayName: displayName.trim(),
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enter the meeting');
      setStatus('Ready');
    }
  };

  const leaveMeeting = async () => {
    if (isHost) {
      await api.hostStop();
    } else {
      try {
        await api.send({ type: 'leave' });
      } catch {
        // Socket may already be closed.
      }
    }
    await cleanupMeeting();
    setScreen('home');
    setStatus('Ready');
  };

  const toggleAudio = async () => {
    const next = !audioEnabled;
    setAudioEnabled(next);
    if (next && !localStreamRef.current?.getAudioTracks().length) {
      await startPreview();
      applyLocalTracksToMesh();
    }
    if (screen === 'meeting') {
      await sendMediaState({ audio: next });
    }
  };

  const toggleVideo = async () => {
    const next = !videoEnabled;
    setVideoEnabled(next);
    if (next && !localStreamRef.current?.getVideoTracks().length) {
      await startPreview();
      applyLocalTracksToMesh();
    }
    if (screen === 'meeting') {
      await sendMediaState({ video: next });
    }
  };

  const changeDevice = async (kind: 'audio' | 'video', deviceId: string) => {
    if (kind === 'audio') setAudioDeviceId(deviceId);
    else setVideoDeviceId(deviceId);
    const stream = await openLocalMedia({
      audioDeviceId: kind === 'audio' ? deviceId : audioDeviceId || undefined,
      videoDeviceId: kind === 'video' ? deviceId : videoDeviceId || undefined,
      audioEnabled,
      videoEnabled,
    });
    stopStream(localStreamRef.current);
    localStreamRef.current = stream;
    setLocalStream(stream);
    await applyBlurToCamera(stream, blurLevelRef.current);
    applyLocalTracksToMesh();
  };

  const changeBlur = async (level: BlurLevel) => {
    setBlurLevel(level);
    blurLevelRef.current = level;
    await applyBlurToCamera(localStreamRef.current, level);
    applyLocalTracksToMesh();
  };

  const sendChatFile = async (file: File) => {
    try {
      if (!fileSessionRef.current) {
        fileSessionRef.current = new FileSession(
          api,
          () => selfIdRef.current,
          () => setTransfers(fileSessionRef.current?.snapshot() ?? []),
          (messageText) => setError(messageText),
        );
        fileSessionRef.current.setMesh(meshRef.current);
      }
      await fileSessionRef.current.offerFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send that file');
    }
  };

  const startShare = async () => {
    try {
      const sources = await api.getDesktopSources();
      setPickerSources(sources);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not list screens and windows');
    }
  };

  const pickShareSource = async (source: DesktopSourceDto) => {
    setPickerSources(null);
    try {
      const stream = await openScreenShare(source.id);
      stopStream(screenStreamRef.current);
      screenStreamRef.current = stream;
      setScreenStream(stream);
      const track = stream.getVideoTracks()[0] ?? null;
      track?.addEventListener('ended', () => {
        void stopShare();
      });
      await meshRef.current?.setScreenTrack(track);
      await api.send({ type: 'media-map', screenStreamId: meshRef.current?.getLocalScreenStreamId() ?? stream.id });
      setParticipants((current) =>
        current.map((person) => (person.id === selfIdRef.current ? { ...person, screenSharing: true } : person)),
      );
      await sendMediaState({ screen: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Screen sharing failed');
    }
  };

  const stopShare = async () => {
    stopStream(screenStreamRef.current);
    screenStreamRef.current = null;
    setScreenStream(null);
    await meshRef.current?.setScreenTrack(null);
    await api.send({ type: 'media-map', screenStreamId: null });
    setParticipants((current) =>
      current.map((person) => (person.id === selfIdRef.current ? { ...person, screenSharing: false } : person)),
    );
    await sendMediaState({ screen: false });
  };

  const sharedScreen = useMemo(() => {
    if (screenStream) {
      return { name: `${displayName} (your screen)`, stream: screenStream, local: true };
    }
    if (sharingParticipant && sharingParticipant.id !== self?.id) {
      return {
        name: `${sharingParticipant.displayName}'s screen`,
        stream: remoteMedia[sharingParticipant.id]?.screenStream ?? null,
        local: false,
      };
    }
    return null;
  }, [displayName, remoteMedia, screenStream, self?.id, sharingParticipant]);

  if (!api) {
    return (
      <div className="home">
        <div className="home-card">
          <h1>DirectMeet</h1>
          <p>This application must be launched as the DirectMeet desktop app.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {screen === 'home' && (
        <div className="home">
          <div className="home-card">
            <div className="brand">
              <div className="brand-mark">DM</div>
              <div>
                <h1>DirectMeet</h1>
                <div className="muted">Self-hosted meetings. No DirectMeet server. Version {APP_VERSION}</div>
              </div>
            </div>
            <p className="lede">
              Host a private meeting on this computer, or join someone directly with an IP invite. Audio, video, screen
              share, and chat stay peer-to-peer.
            </p>
            {error && <div className="error-banner">{error}</div>}
            <label className="field" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={usePublicServers}
                onChange={(event) => {
                  const next = event.target.checked;
                  setUsePublicServers(next);
                  localStorage.setItem(PUBLIC_SERVERS_KEY, String(next));
                  meshRef.current?.setIceServers(currentIceServers());
                  if (next) void api.lookupPublicIp().then((info) => info && setNetwork(info));
                }}
              />
              Use public servers to find my public IP (STUN + IP lookup)
            </label>
            <p className="muted">Off by default. DirectMeet contacts Google STUN and public IP lookup services only when this is on. A custom TURN server below is used only if you fill it in.</p>
            <div className="field">
              <label>Optional TURN URL</label>
              <input
                defaultValue={localStorage.getItem('directmeet.turnUrl') || ''}
                onBlur={(event) => localStorage.setItem('directmeet.turnUrl', event.target.value.trim())}
                placeholder="turn:turn.example:3478"
              />
            </div>
            <div className="row">
              <div className="field">
                <label>TURN username</label>
                <input
                  defaultValue={localStorage.getItem('directmeet.turnUser') || ''}
                  onBlur={(event) => localStorage.setItem('directmeet.turnUser', event.target.value)}
                />
              </div>
              <div className="field">
                <label>TURN credential</label>
                <input
                  type="password"
                  defaultValue={localStorage.getItem('directmeet.turnPass') || ''}
                  onBlur={(event) => localStorage.setItem('directmeet.turnPass', event.target.value)}
                />
              </div>
            </div>
            <div className="field">
              <label>Display name</label>
              <input value={displayName} onChange={(event) => persistName(event.target.value)} maxLength={32} />
            </div>
            <div className="home-grid">
              <section className="panel">
                <h2>Host a meeting</h2>
                <p>Starts an encrypted signaling server on this machine and creates a waiting room.</p>
                <button className="btn btn-primary btn-block" onClick={() => void goPrejoin('host')}>
                  Host Meeting
                </button>
              </section>
              <section className="panel">
                <h2>Join a meeting</h2>
                <p>Paste a DirectMeet invite, or enter the host IP, port, room code, and fingerprint.</p>
                <div className="field">
                  <label>Invite link</label>
                  <input
                    value={joinDraft.invite}
                    onChange={(event) => setJoinDraft({ ...joinDraft, invite: event.target.value })}
                    placeholder="directmeet://203.0.113.10:47821/AB2CD3?fp=…"
                  />
                </div>
                <div className="row">
                  <div className="field">
                    <label>Host IP</label>
                    <input
                      value={joinDraft.host}
                      onChange={(event) => setJoinDraft({ ...joinDraft, host: event.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Port</label>
                    <input
                      value={joinDraft.port}
                      onChange={(event) => setJoinDraft({ ...joinDraft, port: event.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Room code</label>
                  <input
                    value={joinDraft.roomCode}
                    onChange={(event) => setJoinDraft({ ...joinDraft, roomCode: event.target.value.toUpperCase() })}
                  />
                </div>
                <div className="field">
                  <label>Certificate fingerprint</label>
                  <input
                    value={joinDraft.fingerprint}
                    onChange={(event) => setJoinDraft({ ...joinDraft, fingerprint: event.target.value })}
                  />
                </div>
                <button className="btn btn-primary btn-block" onClick={() => void goPrejoin('join')}>
                  Join Meeting
                </button>
              </section>
            </div>
          </div>
        </div>
      )}

      {screen === 'prejoin' && (
        <div className="prejoin">
          <div className="prejoin-card">
            <h2>{intent === 'host' ? 'Ready to host' : 'Ready to join'}</h2>
            <p className="muted">Check your camera and microphone before entering.</p>
            {error && <div className="error-banner">{error}</div>}
            <div className="preview-wrap">
              <video
                autoPlay
                muted
                playsInline
                ref={(node) => {
                  if (node) node.srcObject = localPreview;
                }}
              />
              {!videoEnabled && <div className="preview-fallback">{audioEnabled ? 'Audio only' : 'View only'}</div>}
            </div>
            {blurNotice && <div className="info-banner">{blurNotice}</div>}
            <div className="field">
              <label>Background blur</label>
              <select value={blurLevel} onChange={(event) => void changeBlur(event.target.value as BlurLevel)}>
                {BLUR_LEVELS.map((level) => (
                  <option key={level.id} value={level.id}>
                    {level.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="device-grid">
              <div>
                <label>Microphone</label>
                <select value={audioDeviceId} onChange={(event) => void changeDevice('audio', event.target.value)}>
                  <option value="">Default microphone</option>
                  {devices.microphones.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || 'Microphone'}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label>Camera</label>
                <select value={videoDeviceId} onChange={(event) => void changeDevice('video', event.target.value)}>
                  <option value="">Default camera</option>
                  {devices.cameras.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || 'Camera'}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="prejoin-actions">
              <button className="btn" onClick={() => void toggleAudio()}>
                {audioEnabled ? 'Mute mic' : 'Unmute mic'}
              </button>
              <button className="btn" onClick={() => void toggleVideo()}>
                {videoEnabled ? 'Turn camera off' : 'Turn camera on'}
              </button>
              <button
                className="btn"
                onClick={() => {
                  stopStream(localStreamRef.current);
                  localStreamRef.current = null;
                  setLocalStream(null);
                  setError(null);
                  setScreen('home');
                }}
              >
                Back
              </button>
              <button className="btn btn-primary" onClick={() => void enterMeeting()}>
                {intent === 'host' ? 'Start meeting' : 'Ask to join'}
              </button>
            </div>
          </div>
        </div>
      )}

      {screen === 'waiting' && (
        <div className="wait-screen">
          <div className="wait-card">
            <h2>Waiting room</h2>
            <p className="muted">{status}</p>
            <div className="preview-wrap">
              <video
                autoPlay
                muted
                playsInline
                ref={(node) => {
                  if (node) node.srcObject = localPreview;
                }}
              />
            </div>
            <div className="wait-actions">
              <button className="btn btn-danger" onClick={() => void leaveMeeting()}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {screen === 'meeting' && (
        <div className="meeting">
          <header className="meeting-top">
            <div>
              <strong>DirectMeet</strong>
              <div className="meeting-meta">
                <span>{status}</span>
                {network && <span>Room {network.roomCode}</span>}
                {locked && <span className="badge warn">Locked</span>}
                {pending.length > 0 && <span className="badge warn">{pending.length} waiting</span>}
                {sharingParticipant && (
                  <span className="badge ok">{sharingParticipant.displayName} is sharing</span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, position: 'relative' }}>
              {copied && <span className="badge ok">Copied</span>}
              {isHost && network && (
                <button className="btn" onClick={() => setInviteOpen((open) => !open)}>
                  Invite
                </button>
              )}
            </div>
            {inviteOpen && network && (
              <InvitePopover
                network={network}
                usePublicServers={usePublicServers}
                manualPublicHost={manualPublicHost}
                onManualPublicHost={(value) => {
                  setManualPublicHost(value);
                  localStorage.setItem('directmeet.manualPublicHost', value);
                }}
                onTogglePublicServers={(next) => {
                  setUsePublicServers(next);
                  localStorage.setItem(PUBLIC_SERVERS_KEY, String(next));
                  meshRef.current?.setIceServers(currentIceServers());
                  if (next) void api.lookupPublicIp().then((info) => info && setNetwork(info));
                }}
                onCopy={(text) => void copyText(text)}
                onClose={() => setInviteOpen(false)}
              />
            )}
          </header>
          <div className="meeting-body">
            <div className="stage">
              {error && <div className="error-banner">{error}</div>}
              {blurNotice && <div className="info-banner">{blurNotice}</div>}
              {sharedScreen && (
                <VideoTile
                  featured
                  name={sharedScreen.name}
                  stream={sharedScreen.stream}
                  muted={sharedScreen.local}
                  videoEnabled
                  sharing
                />
              )}
              <div className={`grid ${sharedScreen ? 'compact' : ''}`}>
                <VideoTile
                  name={`${displayName} (you)`}
                  stream={localPreview}
                  muted
                  mirror
                  speaking={activeSpeaker === self?.id}
                  sharing={Boolean(screenStream)}
                  audioEnabled={audioEnabled}
                  videoEnabled={videoEnabled}
                />
                {participants
                  .filter((person) => person.id !== self?.id)
                  .map((person) => (
                    <VideoTile
                      key={person.id}
                      name={person.displayName}
                      stream={remoteMedia[person.id]?.cameraStream ?? null}
                      speaking={activeSpeaker === person.id}
                      sharing={person.screenSharing}
                      audioEnabled={person.audioEnabled}
                      videoEnabled={person.videoEnabled}
                    />
                  ))}
              </div>
            </div>
            {peopleOpen && (
              <ParticipantsPanel
                isHost={Boolean(isHost)}
                locked={locked}
                pending={pending}
                participants={participants}
                selfId={self?.id ?? ''}
                onAllow={(guestId) => void api.send({ type: 'lobby-allow', guestId })}
                onDeny={(guestId) => void api.send({ type: 'lobby-deny', guestId })}
                onKick={(participantId) => void api.send({ type: 'kick', participantId })}
                onToggleLock={() => void api.send({ type: 'lock-room', locked: !locked })}
              />
            )}
            {chatOpen && (
              <ChatPanel
                messages={chat}
                selfId={self?.id ?? ''}
                transfers={transfers}
                onSend={(text) => void api.send({ type: 'chat', text })}
                onSendFile={(file) => void sendChatFile(file)}
                onAcceptFile={(fileId, from) => void fileSessionRef.current?.accept(fileId, from)}
                onDeclineFile={(fileId, from) => void fileSessionRef.current?.decline(fileId, from)}
                onCancelFile={(fileId) => void fileSessionRef.current?.cancel(fileId)}
                onSaveFile={(fileId, fileName) => void fileSessionRef.current?.save(fileId, fileName)}
                onCopy={(text) => void copyText(text)}
                onOpenLink={(url) => void api.openExternal(url)}
              />
            )}
          </div>
          <footer className="control-bar">
            <button className={`ctrl ${audioEnabled ? '' : 'off'}`} onClick={() => void toggleAudio()}>
              {audioEnabled ? 'Mute' : 'Unmute'}
            </button>
            <button className={`ctrl ${videoEnabled ? '' : 'off'}`} onClick={() => void toggleVideo()}>
              {videoEnabled ? 'Camera' : 'Camera off'}
            </button>
            <label className="ctrl">
              Blur
              <select value={blurLevel} onChange={(event) => void changeBlur(event.target.value as BlurLevel)}>
                {BLUR_LEVELS.map((level) => (
                  <option key={level.id} value={level.id}>
                    {level.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ctrl">
              Mic
              <select value={audioDeviceId} onChange={(event) => void changeDevice('audio', event.target.value)}>
                <option value="">Default</option>
                {devices.microphones.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || 'Microphone'}
                  </option>
                ))}
              </select>
            </label>
            <label className="ctrl">
              Cam
              <select value={videoDeviceId} onChange={(event) => void changeDevice('video', event.target.value)}>
                <option value="">Default</option>
                {devices.cameras.map((device) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || 'Camera'}
                  </option>
                ))}
              </select>
            </label>
            <button className={`ctrl ${screenStream ? 'active' : ''}`} onClick={() => void (screenStream ? stopShare() : startShare())}>
              {screenStream ? 'Stop share' : 'Share'}
            </button>
            <button className={`ctrl ${peopleOpen ? 'active' : ''}`} onClick={() => setPeopleOpen((open) => !open)}>
              People
            </button>
            <div className="ctrl-wrap">
              <button
                className={`ctrl ${chatOpen ? 'active' : ''}`}
                onClick={() => {
                  setChatOpen((open) => !open);
                  setUnread(0);
                }}
              >
                Chat
              </button>
              {unread > 0 && !chatOpen && <span className="unread">{unread}</span>}
            </div>
            <button className="ctrl leave" onClick={() => void leaveMeeting()}>
              Leave
            </button>
          </footer>
          {pickerSources && (
            <ScreenSharePicker sources={pickerSources} onPick={(source) => void pickShareSource(source)} onClose={() => setPickerSources(null)} />
          )}
        </div>
      )}

      {screen === 'ended' && (
        <div className="end-screen">
          <div className="end-card">
            <h2>Meeting ended</h2>
            <p className="muted">{endedReason}</p>
            {network && <p className="muted">Fingerprint {formatFingerprint(network.fingerprint)}</p>}
            <button
              className="btn btn-primary"
              onClick={() => {
                setError(null);
                setScreen('home');
              }}
            >
              Back to home
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
