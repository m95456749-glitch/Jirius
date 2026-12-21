/**
 * [PROVISIONAL_ASSETS] Procedurally synthesized, formant-shaped placeholders.
 * These are not studio recordings or human vocal performances. Replace with Delara
 * recordings during acoustic refinement. Peak is capped to avoid transient jumps.
 */
export type ProsodyAssetName = "chuckle_warm_1" | "chuckle_warm_2" | "chuckle_ironic" | "breath_sigh";

const DURATIONS: Record<ProsodyAssetName, number> = {
  chuckle_warm_1: 0.38,
  chuckle_warm_2: 0.46,
  chuckle_ironic: 0.4,
  breath_sigh: 0.42,
};

/** Build short soft, voiced/formant-like buffers on demand; avoids mobile asset URLs. */
export function createProsodyBuffer(context: AudioContext, name: ProsodyAssetName): AudioBuffer {
  const sampleRate = context.sampleRate;
  const length = Math.round(sampleRate * DURATIONS[name]);
  const buffer = context.createBuffer(1, length, sampleRate);
  const channel = buffer.getChannelData(0);
  const base = name === "chuckle_warm_1" ? 185 : name === "chuckle_warm_2" ? 205 : name === "chuckle_ironic" ? 165 : 125;
  const pulses = name === "breath_sigh" ? 1 : 3;
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const phase = t / DURATIONS[name];
    const pulse = name === "breath_sigh" ? 1 : Math.pow(Math.max(0, Math.sin(Math.PI * pulses * phase)), 1.4);
    const envelope = Math.sin(Math.PI * phase) ** 1.2;
    const f0 = base * (name === "chuckle_ironic" ? 1 - 0.12 * phase : 1 + 0.08 * Math.sin(phase * Math.PI * 2));
    const voiced = Math.sin(2 * Math.PI * f0 * t) * 0.55 + Math.sin(2 * Math.PI * f0 * 2.1 * t) * 0.28 + Math.sin(2 * Math.PI * f0 * 3.2 * t) * 0.12;
    const breath = name === "breath_sigh" ? (Math.random() * 2 - 1) * 0.14 : 0;
    channel[i] = Math.max(-0.35, Math.min(0.35, (voiced * pulse + breath) * envelope * 0.24));
  }
  return buffer;
}
