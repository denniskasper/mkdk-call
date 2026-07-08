/**
 * Background Blur (backlog #10, ADR-0006): on-device person segmentation +
 * canvas compositing. This module is lazy-loaded on first enable — importing
 * it pulls the MediaPipe WASM runtime (~11 MB) and the committed segmentation
 * model, all served by this deployment, never a third party. Segmentation
 * output never leaves the browser.
 */
import { ImageSegmenter } from '@mediapipe/tasks-vision';
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import modelAssetPath from './assets/selfie_segmenter.tflite?url';

/** Segmentation input width — the model works at 256×256 internally, so
 * feeding full camera frames only costs downscale work without quality. */
const SEG_WIDTH = 256;
/** Nominal rate of the output track; actual frames follow the camera. */
const OUTPUT_FPS = 30;
/** Soft edge between the sharp person and the blurred background. */
const EDGE_BLUR_PX = 4;

export interface BlurPipelineOptions {
  /**
   * Fail-closed contract: called once if the pipeline dies mid-flight. The
   * caller must turn the outgoing video off — never silently fall back to the
   * raw camera, which would expose exactly what blur was hiding.
   */
  onFailure: () => void;
}

async function createSegmenter(): Promise<ImageSegmenter> {
  const fileset = { wasmLoaderPath, wasmBinaryPath };
  const options = (delegate: 'GPU' | 'CPU') =>
    ({
      baseOptions: { modelAssetPath, delegate },
      runningMode: 'VIDEO',
      outputConfidenceMasks: true,
      outputCategoryMask: false,
    }) as const;
  try {
    return await ImageSegmenter.createFromOptions(fileset, options('GPU'));
  } catch {
    // No usable WebGL (rare) — the CPU delegate is slower but works anywhere.
    return await ImageSegmenter.createFromOptions(fileset, options('CPU'));
  }
}

/**
 * camera track → hidden <video> → per-frame mask → composite canvas →
 * captureStream track. One cross-browser path (no insertable streams).
 *
 * Ownership: the source camera track stays owned by the caller (it is never
 * stopped here); the output canvas track is owned by the pipeline and stops
 * with it.
 */
export class BlurPipeline {
  private readonly video = document.createElement('video');
  private readonly out = document.createElement('canvas');
  private readonly person = document.createElement('canvas');
  private readonly seg = document.createElement('canvas');
  private readonly maskCanvas = document.createElement('canvas');
  private readonly outCtx = must2d(this.out);
  private readonly personCtx = must2d(this.person);
  private readonly segCtx = must2d(this.seg, { willReadFrequently: true });
  private readonly maskCtx = must2d(this.maskCanvas);
  private maskPixels = new ImageData(1, 1);
  private stream: MediaStream | null = null;
  private source: MediaStreamTrack;
  private rafId = 0;
  private paused = false;
  private stopped = false;

  private constructor(
    private readonly segmenter: ImageSegmenter,
    source: MediaStreamTrack,
    private readonly opts: BlurPipelineOptions,
  ) {
    this.source = source;
    this.video.muted = true;
    this.video.playsInline = true;
  }

  static async create(source: MediaStreamTrack, opts: BlurPipelineOptions): Promise<BlurPipeline> {
    const pipeline = new BlurPipeline(await createSegmenter(), source, opts);
    try {
      await pipeline.start();
    } catch (err) {
      pipeline.stop();
      throw err;
    }
    return pipeline;
  }

  /** The processed video track to send and preview. */
  get track(): MediaStreamTrack {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) throw new Error('blur pipeline has no output track');
    return track;
  }

  private async start(): Promise<void> {
    this.video.srcObject = new MediaStream([this.source]);
    await this.video.play();
    if (!this.video.videoWidth) {
      await new Promise<void>((resolve, reject) => {
        this.video.addEventListener('resize', () => resolve(), { once: true });
        this.video.addEventListener('error', () => reject(new Error('video failed')), {
          once: true,
        });
      });
    }
    this.resize(this.video.videoWidth, this.video.videoHeight);
    this.processFrame(); // paint before capturing — the first frame is never blank
    this.stream = this.out.captureStream(OUTPUT_FPS);
    this.schedule();
  }

  /** Swap the camera feeding the pipeline (device switch). The output track
   * is untouched — callers do not renegotiate. */
  setSource(track: MediaStreamTrack): void {
    this.source = track;
    this.video.srcObject = new MediaStream([track]);
    void this.video.play().catch(() => {});
  }

  /** Camera toggle: also disables the raw camera (light off) and halts all
   * per-frame work — an off camera must cost nothing. */
  setEnabled(enabled: boolean): void {
    this.source.enabled = enabled;
    if (this.paused === !enabled) return;
    this.paused = !enabled;
    if (enabled) {
      this.schedule();
    } else {
      cancelAnimationFrame(this.rafId);
    }
  }

  /** Quality presets hint the *source* camera — the outgoing canvas track is
   * not backed by a camera, so capture constraints must land here. */
  async applySourceConstraints(constraints: MediaTrackConstraints): Promise<void> {
    await this.source.applyConstraints(constraints).catch(() => {});
  }

  /** Tear down loop, segmenter and output track. The source camera track is
   * left running — the caller owns it. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.rafId);
    this.video.srcObject = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    try {
      this.segmenter.close();
    } catch {
      /* already closed */
    }
  }

  private schedule(): void {
    if (this.stopped || this.paused) return;
    if ('requestVideoFrameCallback' in this.video) {
      this.video.requestVideoFrameCallback(this.onFrame);
    } else {
      this.rafId = requestAnimationFrame(this.onFrame);
    }
  }

  private readonly onFrame = (): void => {
    if (this.stopped || this.paused) return;
    try {
      this.processFrame();
    } catch (err) {
      console.error('[blur] pipeline failed', err);
      this.stop();
      this.opts.onFailure();
      return;
    }
    this.schedule();
  };

  private resize(w: number, h: number): void {
    this.out.width = w;
    this.out.height = h;
    this.person.width = w;
    this.person.height = h;
    const segH = Math.max(1, Math.round((h / w) * SEG_WIDTH));
    this.seg.width = SEG_WIDTH;
    this.seg.height = segH;
    this.maskCanvas.width = SEG_WIDTH;
    this.maskCanvas.height = segH;
    this.maskPixels = new ImageData(SEG_WIDTH, segH);
  }

  private processFrame(): void {
    const w = this.video.videoWidth;
    const h = this.video.videoHeight;
    if (!w || !h) return; // metadata hiccup — try again next frame
    if (w !== this.out.width || h !== this.out.height) this.resize(w, h);

    // Person mask at segmentation resolution (person = high confidence).
    this.segCtx.drawImage(this.video, 0, 0, this.seg.width, this.seg.height);
    this.segmenter.segmentForVideo(this.seg, performance.now(), (result) => {
      const mask = result.confidenceMasks?.[0];
      if (!mask) return;
      const confidence = mask.getAsFloat32Array();
      const px = this.maskPixels.data;
      for (let i = 0; i < confidence.length; i++) {
        px[i * 4 + 3] = confidence[i] * 255;
      }
      this.maskCtx.putImageData(this.maskPixels, 0, 0);
    });

    // Blurred background over the full frame, overscanned so the filter never
    // samples past the edges (which would leave a translucent border).
    const blurPx = Math.max(8, Math.round(w / 64));
    const ctx = this.outCtx;
    ctx.filter = `blur(${blurPx}px)`;
    ctx.drawImage(this.video, -blurPx, -blurPx, w + 2 * blurPx, h + 2 * blurPx);
    ctx.filter = 'none';

    // Sharp person on top, cut out by the (softened, upscaled) mask.
    const p = this.personCtx;
    p.clearRect(0, 0, w, h);
    p.globalCompositeOperation = 'source-over';
    p.drawImage(this.video, 0, 0, w, h);
    p.globalCompositeOperation = 'destination-in';
    p.filter = `blur(${EDGE_BLUR_PX}px)`;
    p.drawImage(this.maskCanvas, 0, 0, w, h);
    p.filter = 'none';
    ctx.drawImage(this.person, 0, 0);
  }
}

function must2d(
  canvas: HTMLCanvasElement,
  opts?: CanvasRenderingContext2DSettings,
): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d', opts);
  if (!ctx) throw new Error('2d canvas unavailable');
  return ctx;
}
