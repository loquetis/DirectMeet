export interface DeviceLists {
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
}

export async function listDevices(): Promise<DeviceLists> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return {
    cameras: devices.filter((device) => device.kind === 'videoinput'),
    microphones: devices.filter((device) => device.kind === 'audioinput'),
    speakers: devices.filter((device) => device.kind === 'audiooutput'),
  };
}

export async function openLocalMedia(options: {
  audioDeviceId?: string;
  videoDeviceId?: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}): Promise<MediaStream> {
  if (!options.audioEnabled && !options.videoEnabled) {
    return new MediaStream();
  }

  const constraints: MediaStreamConstraints = {
    audio: options.audioEnabled
      ? options.audioDeviceId
        ? { deviceId: { exact: options.audioDeviceId } }
        : true
      : false,
    video: options.videoEnabled
      ? options.videoDeviceId
        ? { deviceId: { exact: options.videoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } }
      : false,
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    stream.getAudioTracks().forEach((track) => {
      track.enabled = options.audioEnabled;
    });
    stream.getVideoTracks().forEach((track) => {
      track.enabled = options.videoEnabled;
    });
    return stream;
  } catch (error) {
    if (options.audioEnabled && options.videoEnabled) {
      try {
        return await openLocalMedia({ ...options, videoEnabled: false });
      } catch {
        try {
          return await openLocalMedia({ ...options, audioEnabled: false });
        } catch {
          return new MediaStream();
        }
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    const lowered = message.toLowerCase();
    if (lowered.includes('permission') || lowered.includes('notallowed')) {
      throw new Error('Camera or microphone permission is required for the devices you turned on.');
    }
    if (lowered.includes('not found') || lowered.includes('requested device not found') || lowered.includes('notfound')) {
      return new MediaStream();
    }
    throw new Error(`Could not open camera/microphone: ${message}`);
  }
}

export async function openScreenShare(sourceId: string): Promise<MediaStream> {
  const constraints = {
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: 1920,
        maxHeight: 1080,
        maxFrameRate: 15,
      },
    },
  } as unknown as MediaStreamConstraints;

  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not start screen sharing: ${message}`);
  }
}

export function stopStream(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}
