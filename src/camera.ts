// The viewfinder (WebView camera stream) and full-resolution capture.

interface PhotoCapabilitiesLike {
  imageWidth?: { max?: number };
}
interface ImageCaptureLike {
  takePhoto(settings?: Record<string, unknown>): Promise<Blob>;
  getPhotoCapabilities?(): Promise<PhotoCapabilitiesLike>;
}
declare const ImageCapture: { new (track: MediaStreamTrack): ImageCaptureLike } | undefined;

export type CameraError = "denied" | "missing" | "busy" | "failed";

export class Camera {
  stream: MediaStream | null = null;
  track: MediaStreamTrack | null = null;
  private capture: ImageCaptureLike | null = null;
  front = false;
  torch = false;

  constructor(public video: HTMLVideoElement) {}

  async start(front: boolean): Promise<void> {
    this.stop();
    this.front = front;
    if (!navigator.mediaDevices?.getUserMedia) throw "missing" as CameraError;
    const base = { facingMode: front ? "user" : { ideal: "environment" } };
    const tries: MediaTrackConstraints[] = [
      { ...base, width: { ideal: 4032 }, height: { ideal: 3024 }, aspectRatio: { ideal: 4 / 3 } },
      { ...base, width: { ideal: 1920 }, height: { ideal: 1440 } },
      base,
    ];
    let lastErr: unknown = null;
    for (const video of tries) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
        break;
      } catch (e) {
        lastErr = e;
        const name = (e as DOMException)?.name;
        if (name === "NotAllowedError" || name === "SecurityError") throw "denied" as CameraError;
        if (name === "NotFoundError") throw "missing" as CameraError;
        if (name === "NotReadableError") throw "busy" as CameraError;
      }
    }
    if (!this.stream) {
      console.warn("camera", lastErr);
      throw "failed" as CameraError;
    }
    this.track = this.stream.getVideoTracks()[0] ?? null;
    this.capture = null;
    try {
      if (typeof ImageCapture !== "undefined" && this.track && !front) this.capture = new ImageCapture(this.track);
    } catch {
      this.capture = null;
    }
    this.video.srcObject = this.stream;
    this.video.classList.toggle("mirror", front);
    await this.video.play().catch(() => {});
    await new Promise<void>((resolve) => {
      if (this.video.videoWidth > 0) return resolve();
      const done = () => resolve();
      this.video.addEventListener("loadedmetadata", done, { once: true });
      setTimeout(done, 3000);
    });
    this.torch = false;
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    this.capture = null;
    this.video.srcObject = null;
  }

  get running(): boolean {
    return !!this.track && this.track.readyState === "live";
  }

  torchSupported(): boolean {
    const caps = (this.track?.getCapabilities?.() ?? {}) as { torch?: boolean };
    return !!caps.torch;
  }

  async setTorch(on: boolean): Promise<boolean> {
    if (!this.track || !this.torchSupported()) return false;
    try {
      await this.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      this.torch = on;
      return true;
    } catch {
      return false;
    }
  }

  /** The current frame from the video stream, upright. */
  private frame(): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = this.video.videoWidth;
    c.height = this.video.videoHeight;
    c.getContext("2d")!.drawImage(this.video, 0, 0);
    return c;
  }

  /**
   * A full-resolution photo, upright. Uses the camera's still capture when the WebView
   * offers it (often 12 MP or more), otherwise the video frame. Still captures come in
   * the sensor's orientation, so the right turn is found by comparing with the frame.
   */
  async shoot(): Promise<HTMLCanvasElement> {
    const frame = this.frame();
    if (!this.capture) return frame;
    try {
      const blob = await Promise.race([
        this.capture.takePhoto(this.torch ? { fillLightMode: "flash" } : undefined),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 7000)),
      ]);
      const bmp = await createImageBitmap(blob);
      if (bmp.width * bmp.height <= frame.width * frame.height) {
        bmp.close();
        return frame;
      }
      const turn = bestTurn(bmp, frame);
      const c = document.createElement("canvas");
      const swap = turn === 90 || turn === 270;
      c.width = swap ? bmp.height : bmp.width;
      c.height = swap ? bmp.width : bmp.height;
      const ctx = c.getContext("2d")!;
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate((turn * Math.PI) / 180);
      ctx.drawImage(bmp, -bmp.width / 2, -bmp.height / 2);
      bmp.close();
      return c;
    } catch (e) {
      console.warn("still capture failed, using the video frame", e);
      return frame;
    }
  }
}

function grey(src: CanvasImageSource, sw: number, sh: number, turn: number, w: number, h: number): Float32Array {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.translate(w / 2, h / 2);
  ctx.rotate((turn * Math.PI) / 180);
  const swap = turn === 90 || turn === 270;
  const dw = swap ? h : w;
  const dh = swap ? w : h;
  ctx.drawImage(src, 0, 0, sw, sh, -dw / 2, -dh / 2, dw, dh);
  const d = ctx.getImageData(0, 0, w, h).data;
  const out = new Float32Array(w * h);
  let mean = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
    mean += out[i];
  }
  mean /= out.length;
  for (let i = 0; i < out.length; i++) out[i] -= mean;
  return out;
}

/** Which rotation of the still matches the live frame best (0, 90, 180 or 270 degrees). */
function bestTurn(bmp: ImageBitmap, frame: HTMLCanvasElement): number {
  const portrait = frame.height > frame.width;
  const w = portrait ? 24 : 32;
  const h = portrait ? 32 : 24;
  const ref = grey(frame, frame.width, frame.height, 0, w, h);
  const stillPortrait = bmp.height > bmp.width;
  const candidates = stillPortrait === portrait ? [0, 180] : [90, 270];
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const t of candidates) {
    const g = grey(bmp, bmp.width, bmp.height, t, w, h);
    let dot = 0;
    let n1 = 0;
    let n2 = 0;
    for (let i = 0; i < g.length; i++) {
      dot += g[i] * ref[i];
      n1 += g[i] * g[i];
      n2 += ref[i] * ref[i];
    }
    const score = dot / Math.sqrt(n1 * n2 + 1e-6);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

/** Scales a canvas so its longer side is at most `max` pixels. */
export function scaled(src: HTMLCanvasElement, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(src.width, src.height));
  if (k === 1) return src;
  const c = document.createElement("canvas");
  c.width = Math.round(src.width * k);
  c.height = Math.round(src.height * k);
  const ctx = c.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

export function toJpeg(c: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the photo"))), "image/jpeg", quality),
  );
}
