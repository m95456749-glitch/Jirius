/**
 * [PROVISIONAL_ASSETS] Procedurally synthesized, formant-shaped placeholders.
 * These are not studio recordings or human vocal performances. Replace with Delara
 * recordings during acoustic refinement. Peak is capped to avoid transient jumps.
 */
export type ProsodyAssetName = "chuckle_warm_1" | "chuckle_playful" | "chuckle_ironic" | "breath_sigh";

const DURATIONS: Record<ProsodyAssetName, number> = {
  chuckle_warm_1: 0.38,
  chuckle_playful: 0.46,
  chuckle_ironic: 0.4,
  breath_sigh: 0.42,
};

/** Build short soft, voiced/formant-like buffers on demand; avoids mobile asset URLs. */
export function createProsodyBuffer(context: AudioContext, name: ProsodyAssetName): AudioBuffer {
  const sampleRate = context.sampleRate;
  const length = Math.round(sampleRate * DURATIONS[name]);
  const buffer = context.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);
  const base = name === "chuckle_warm_1" ? 185 : name === "chuckle_playful" ? 220 : name === "chuckle_ironic" ? 205 : 220;
  const pulses = name === "breath_sigh" ? 1 : 3;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const phase = t / DURATIONS[name];
    const pulse = name === "breath_sigh" ? 1 : Math.pow(Math.max(0, Math.sin(Math.PI * pulses * phase)), 1.4);
    const envelope = Math.sin(Math.PI * phase) ** 1.2;
    const f0 = base * (name === "chuckle_ironic" ? 1 - 0.12 * phase : 1 + 0.08 * Math.sin(phase * Math.PI * 2));
    const voiced = Math.sin(2 * Math.PI * f0 * t) * 0.55 + Math.sin(2 * Math.PI * f0 * 2.1 * t) * 0.28 + Math.sin(2 * Math.PI * f0 * 3.2 * t) * 0.12;
    const noise = Math.sin(i * 12.9898) * 43758.5453;
    const breath = name === "breath_sigh" ? ((noise - Math.floor(noise)) * 2 - 1) * 0.14 : 0;
    const fade = Math.min(1, i / (sampleRate * 0.015), (length - 1 - i) / (sampleRate * 0.015));
    channel[i] = Math.max(-0.35, Math.min(0.35, (voiced * pulse + breath) * envelope * Math.max(0, fade) * 0.24));
  }
  // RMS target -16 dBFS is a practical proxy, not a standards-compliant LUFS measurement.
  const rms = Math.sqrt(channel.reduce((sum, sample) => sum + sample * sample, 0) / length);
  const scale = rms > 0 ? Math.min(3.2, 10 ** (-16 / 20) / rms) : 1;
  for (let i = 0; i < length; i++) channel[i] = Math.max(-0.89, Math.min(0.89, channel[i]! * scale));
  return buffer;
}
