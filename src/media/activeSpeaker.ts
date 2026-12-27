export class ActiveSpeakerMonitor {
  private context: AudioContext | null = null;
  private analysers = new Map<string, { analyser: AnalyserNode; source: MediaStreamAudioSourceNode }>();
  private raf = 0;
  private current: string | null = null;

  constructor(private readonly onChange: (participantId: string | null) => void) {}

  watch(participantId: string, stream: MediaStream): void {
    if (stream.getAudioTracks().length === 0) return;
    this.unwatch(participantId);
    if (!this.context) {
      this.context = new AudioContext();
    }
    const source = this.context.createMediaStreamSource(stream);
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    this.analysers.set(participantId, { analyser, source });
    this.start();
  }

  unwatch(participantId: string): void {
    const entry = this.analysers.get(participantId);
    if (!entry) return;
    entry.source.disconnect();
    this.analysers.delete(participantId);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    for (const id of [...this.analysers.keys()]) {
      this.unwatch(id);
    }
    void this.context?.close();
    this.context = null;
    this.current = null;
  }

  private start(): void {
    if (this.raf) return;
    const tick = () => {
      let bestId: string | null = null;
      let bestLevel = 0.04;
      const data = new Uint8Array(256);
      for (const [id, entry] of this.analysers) {
        entry.analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
        const rms = Math.sqrt(sum / data.length);
        if (rms > bestLevel) {
          bestLevel = rms;
          bestId = id;
        }
      }
      if (bestId !== this.current) {
        this.current = bestId;
        this.onChange(bestId);
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
}
