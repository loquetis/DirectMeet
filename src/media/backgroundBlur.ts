export type BlurLevel = 'off' | 'light' | 'strong';

export const BLUR_LEVELS: Array<{ id: BlurLevel; label: string }> = [
  { id: 'off', label: 'Blur off' },
  { id: 'light', label: 'Light blur' },
  { id: 'strong', label: 'Strong blur' },
];

export function blurRadiusForLevel(level: BlurLevel): number {
  if (level === 'light') return 8;
  if (level === 'strong') return 18;
  return 0;
}

export function mediapipeAssetUrl(relativePath: string): string {
  const base = new URL('.', window.location.href);
  return new URL(relativePath.replace(/^\.\//, ''), base).toString();
}

interface SegmenterLike {
  segmentForVideo: (
    video: HTMLVideoElement,
    timestamp: number,
  ) => {
    categoryMask?: { getAsUint8Array: () => Uint8Array; width: number; height: number; close: () => void };
    confidenceMasks?: Array<{ getAsFloat32Array: () => Float32Array; width: number; height: number; close: () => void }>;
    close: () => void;
  };
  close: () => void;
}

export class BackgroundBlurProcessor {
  private segmenter: SegmenterLike | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private maskCanvas: HTMLCanvasElement | null = null;
  private outputStream: MediaStream | null = null;
  private sourceTrack: MediaStreamTrack | null = null;
  private raf = 0;
  private level: BlurLevel = 'off';
  private running = false;
  unavailableReason: string | null = null;

  getLevel(): BlurLevel {
    return this.level;
  }

  isAvailable(): boolean {
    return this.segmenter !== null;
  }

  async init(): Promise<boolean> {
    if (this.segmenter) return true;
    try {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(mediapipeAssetUrl('mediapipe/wasm'));
      const options = {
        baseOptions: {
          modelAssetPath: mediapipeAssetUrl('mediapipe/selfie_segmenter.tflite'),
          delegate: 'GPU' as const,
        },
        runningMode: 'VIDEO' as const,
        outputCategoryMask: true,
        outputConfidenceMasks: true,
      };
      try {
        this.segmenter = (await vision.ImageSegmenter.createFromOptions(fileset, options)) as unknown as SegmenterLike;
      } catch {
        this.segmenter = (await vision.ImageSegmenter.createFromOptions(fileset, {
          ...options,
          baseOptions: { ...options.baseOptions, delegate: 'CPU' },
        })) as unknown as SegmenterLike;
      }
      this.unavailableReason = null;
      return true;
    } catch (error) {
      this.segmenter = null;
      this.unavailableReason =
        error instanceof Error
          ? `Background blur is unavailable on this computer: ${error.message}`
          : 'Background blur is unavailable on this computer.';
      return false;
    }
  }

  async setSourceTrack(track: MediaStreamTrack | null): Promise<MediaStreamTrack | null> {
    this.stopLoop();
    this.sourceTrack = track;
    if (!track || this.level === 'off') {
      this.teardownOutput();
      return track;
    }
    const ready = await this.init();
    if (!ready) {
      return this.startSafeLoop(track);
    }
    return this.startLoop(track);
  }

  async setLevel(level: BlurLevel): Promise<MediaStreamTrack | null> {
    this.level = level;
    return this.setSourceTrack(this.sourceTrack);
  }

  getOutputTrack(): MediaStreamTrack | null {
    if (this.level === 'off') return this.sourceTrack;
    return this.outputStream?.getVideoTracks()[0] ?? null;
  }

  stop(): void {
    this.stopLoop();
    this.teardownOutput();
    this.segmenter?.close();
    this.segmenter = null;
    this.sourceTrack = null;
    this.level = 'off';
  }

  private async startLoop(track: MediaStreamTrack): Promise<MediaStreamTrack> {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([track]);
    await this.video.play();

    this.canvas = document.createElement('canvas');
    this.maskCanvas = document.createElement('canvas');
    this.outputStream = this.canvas.captureStream(30);
    this.running = true;
    const draw = () => {
      if (!this.running) return;
      this.renderFrame();
      this.raf = requestAnimationFrame(draw);
    };
    this.raf = requestAnimationFrame(draw);
    return this.outputStream.getVideoTracks()[0] ?? this.startSafeLoop(track);
  }

  private async startSafeLoop(track: MediaStreamTrack): Promise<MediaStreamTrack> {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.srcObject = new MediaStream([track]);
    try {
      await this.video.play();
    } catch {
      // A black frame is still safer than sending the raw camera.
    }
    this.canvas = document.createElement('canvas');
    this.outputStream = this.canvas.captureStream(15);
    this.running = true;
    const draw = () => {
      if (!this.running || !this.canvas) return;
      const width = this.video?.videoWidth || 1280;
      const height = this.video?.videoHeight || 720;
      this.canvas.width = width;
      this.canvas.height = height;
      const ctx = this.canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, width, height);
        if (this.video && this.video.readyState >= 2) {
          ctx.filter = 'blur(24px)';
          ctx.drawImage(this.video, 0, 0, width, height);
          ctx.filter = 'none';
        }
      }
      this.raf = requestAnimationFrame(draw);
    };
    this.raf = requestAnimationFrame(draw);
    return this.outputStream.getVideoTracks()[0]!;
  }

  private renderFrame(): void {
    const video = this.video;
    const canvas = this.canvas;
    const maskCanvas = this.maskCanvas;
    const segmenter = this.segmenter;
    if (!video || !canvas || !maskCanvas || !segmenter) return;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const radius = blurRadiusForLevel(this.level);
    if (radius <= 0 || video.readyState < 2) {
      ctx.filter = 'none';
      ctx.drawImage(video, 0, 0, width, height);
      return;
    }

    let result: ReturnType<SegmenterLike['segmentForVideo']> | null = null;
    try {
      result = segmenter.segmentForVideo(video, performance.now());
      const mask = this.readPersonMask(result, width, height);
      ctx.filter = 'none';
      ctx.drawImage(video, 0, 0, width, height);

      maskCanvas.width = width;
      maskCanvas.height = height;
      const maskCtx = maskCanvas.getContext('2d');
      if (!maskCtx) return;
      const image = maskCtx.createImageData(width, height);
      for (let i = 0; i < width * height; i += 1) {
        const alpha = mask[i] ?? 0;
        image.data[i * 4] = 255;
        image.data[i * 4 + 1] = 255;
        image.data[i * 4 + 2] = 255;
        image.data[i * 4 + 3] = alpha;
      }
      maskCtx.putImageData(image, 0, 0);

      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(maskCanvas, 0, 0, width, height);
      ctx.restore();

      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.filter = `blur(${radius}px)`;
      ctx.drawImage(video, 0, 0, width, height);
      ctx.restore();
      ctx.filter = 'none';
    } catch {
      ctx.filter = 'blur(24px)';
      ctx.drawImage(video, 0, 0, width, height);
      ctx.filter = 'none';
    } finally {
      result?.close();
    }
  }

  private readPersonMask(
    result: ReturnType<SegmenterLike['segmentForVideo']>,
    width: number,
    height: number,
  ): Uint8ClampedArray {
    const output = new Uint8ClampedArray(width * height);
    const confidence = result.confidenceMasks?.[0];
    if (confidence) {
      const values = confidence.getAsFloat32Array();
      this.scaleMask(values, confidence.width, confidence.height, output, width, height, true);
      confidence.close();
      return output;
    }
    const category = result.categoryMask;
    if (category) {
      const values = category.getAsUint8Array();
      const floats = new Float32Array(values.length);
      for (let i = 0; i < values.length; i += 1) {
        floats[i] = values[i] === 0 ? 0 : 1;
      }
      this.scaleMask(floats, category.width, category.height, output, width, height, true);
      category.close();
    }
    return output;
  }

  private scaleMask(
    source: Float32Array,
    sourceWidth: number,
    sourceHeight: number,
    target: Uint8ClampedArray,
    width: number,
    height: number,
    personIsHigh: boolean,
  ): void {
    for (let y = 0; y < height; y += 1) {
      const sy = Math.min(sourceHeight - 1, Math.floor((y / height) * sourceHeight));
      for (let x = 0; x < width; x += 1) {
        const sx = Math.min(sourceWidth - 1, Math.floor((x / width) * sourceWidth));
        const value = source[sy * sourceWidth + sx] ?? 0;
        const person = personIsHigh ? value : 1 - value;
        target[y * width + x] = Math.max(0, Math.min(255, Math.round(person * 255)));
      }
    }
  }

  private stopLoop(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
  }

  private teardownOutput(): void {
    this.outputStream?.getTracks().forEach((track) => track.stop());
    this.outputStream = null;
    this.canvas = null;
    this.maskCanvas = null;
  }
}
