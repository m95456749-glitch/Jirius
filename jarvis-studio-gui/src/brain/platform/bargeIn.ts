/** Local, bounded AEC monitor for an explicitly started foreground call.
 * This is NOT STT and never uploads audio. Only confirmed speech opens its PCM
 * command buffer; ordinary assistant playback is discarded. AEC support is a
 * platform claim, not proof of acoustic performance on a particular phone. */
export class BargeInGate {
  private calibratedMs = 0;
  private floor = 0.008;
  private runMs = 0;
  private quietMs = 0;
  private speechMs = 0;
  triggered = false;
  tick(rms: number, ms: number): "start" | "end" | null {
    if (!Number.isFinite(rms) || ms <= 0) return null;
    if (this.calibratedMs < 320) {
      this.floor = Math.max(0.004, Math.min(0.04, this.floor * .7 + rms * .3));
      this.calibratedMs += ms;
      return null;
    }
    const loud = rms > Math.max(.025, this.floor * 3);
    if (!this.triggered) {
      this.runMs = loud ? this.runMs + ms : 0;
      if (!loud) this.floor = Math.max(.004, this.floor * .98 + rms * .02);
      if (this.runMs < 240) return null;
      this.triggered = true;
      return "start";
    }
    this.speechMs += ms;
    this.quietMs = loud ? 0 : this.quietMs + ms;
    return this.quietMs >= 1000 || this.speechMs >= 15_000 ? "end" : null;
  }
}

export function pcmWav(chunks: Float32Array[], rate: number): Blob {
  const length = chunks.reduce((n, chunk) => n + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const str = (at: number, text: string) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
  str(0, "RIFF"); view.setUint32(4, 36 + length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, "data"); view.setUint32(40, length * 2, true);
  let at = 44;
  for (const chunk of chunks) for (const sample of chunk) {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(at, Math.round(value * (value < 0 ? 32768 : 32767)), true); at += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export class BargeInCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private cancelled = false;
  private chunks: Float32Array[] = [];
  private ring: Float32Array[] = [];
  private ringSamples = 0;
  readonly gate = new BargeInGate();
  get triggered(): boolean { return this.gate.triggered; }

  async start(options: { onStart: () => void; onComplete: (blob: Blob) => void; onError: (error: Error) => void }): Promise<void> {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: { exact: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true },
      } });
      if (this.cancelled) { this.cancel(); return; }
      const tracks = this.stream.getAudioTracks();
      if (!tracks.length || tracks.some(t => t.getSettings().echoCancellation !== true))
        throw new Error("Barge-in disabled: verified echo cancellation is unavailable.");
      tracks.forEach(track => track.addEventListener("ended", () => { this.cancel(); options.onError(new Error("Barge-in microphone was interrupted.")); }, { once: true }));
      this.ctx = new AudioContext();
      await this.ctx.resume();
      if (this.cancelled) return;
      const ctx = this.ctx;
      const source = ctx.createMediaStreamSource(this.stream);
      // WebView-compatible local PCM callback; silent output avoids microphone feedback.
      // No recognition model or network runs here. The graph lives only during TTS.
      const processor = ctx.createScriptProcessor(1024, 1, 1);
      this.processor = processor;
      const silent = ctx.createGain(); silent.gain.value = 0;
      source.connect(processor); processor.connect(silent); silent.connect(ctx.destination);
      processor.onaudioprocess = event => {
        if (this.cancelled) return;
        const pcm = event.inputBuffer.getChannelData(0).slice();
        const ms = pcm.length * 1000 / ctx.sampleRate;
        const rms = Math.sqrt(pcm.reduce((sum, v) => sum + v * v, 0) / pcm.length);
        if (!this.triggered) {
          this.ring.push(pcm); this.ringSamples += pcm.length;
          while (this.ringSamples > ctx.sampleRate * .45 && this.ring.length > 1) this.ringSamples -= this.ring.shift()!.length;
        } else this.chunks.push(pcm);
        const state = this.gate.tick(rms, ms);
        if (state === "start") {
          this.chunks = this.ring; this.ring = []; this.ringSamples = 0;
          options.onStart();
        } else if (state === "end") {
          const blob = pcmWav(this.chunks, ctx.sampleRate);
          this.cancel(); options.onComplete(blob);
        }
      };
      this.timer = setTimeout(() => {
        const interrupted = this.triggered;
        this.cancel();
        if (interrupted) options.onError(new Error("Barge-in capture timed out."));
      }, 60_000);
    } catch (error) {
      this.cancel();
      options.onError(error instanceof Error ? error : new Error("Barge-in unavailable."));
    }
  }

  cancel(): void {
    this.cancelled = true;
    clearTimeout(this.timer);
    if (this.processor) { this.processor.onaudioprocess = null; this.processor.disconnect(); }
    this.processor = null;
    this.stream?.getTracks().forEach(t => t.stop()); this.stream = null;
    void this.ctx?.close().catch(() => {}); this.ctx = null;
    this.chunks = []; this.ring = []; this.ringSamples = 0;
  }
}
