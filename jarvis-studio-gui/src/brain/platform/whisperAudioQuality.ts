/** Conservative pre-upload guard, not speech recognition or a distance classifier.
 * Inspect native PCM16 WAV without normalizing/amplifying the user's recording.
 * Compressed WebM/MP4 cannot be judged by byte size; their existing capture VAD
 * remains responsible for no-speech gating. Never reject them using a size guess.
 */
export async function requireUsableWhisperAudio(blob: Blob, signal?: AbortSignal): Promise<void> {
  const check = () => { if (signal?.aborted) throw new DOMException("Cancelled", "AbortError"); };
  check();
  const empty = "صدای قابل‌استفاده‌ای ضبط نشد؛ لطفاً دوباره صحبت کنید.";
  if (blob.size === 0) throw new Error(empty);
  if (blob.size < 12) return; // unknown encoded format; do not invent an energy estimate
  const header = new DataView(await blob.slice(0, 12).arrayBuffer());
  check();
  if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57415645) return;
  // Native command WAVs are under 1 MB. Keep inspection bounded even for imports.
  if (blob.size > 8 * 1024 * 1024) return;
  const view = new DataView(await blob.arrayBuffer());
  check();
  let pcm16 = false;
  let channels = 0;
  let dataAt = -1;
  let dataSize = 0;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const kind = view.getUint32(at);
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + size > view.byteLength) throw new Error(empty);
    if (kind === 0x666d7420 && size >= 16) {
      channels = view.getUint16(start + 2, true);
      pcm16 = view.getUint16(start, true) === 1 && view.getUint16(start + 14, true) === 16;
    } else if (kind === 0x64617461) { dataAt = start; dataSize = size; }
    at = start + size + (size % 2);
  }
  if (!pcm16 || channels < 1) return; // do not misread float/ADPCM/extended WAV as PCM16
  if (dataAt < 0 || dataSize < channels * 2 || dataSize % (channels * 2) !== 0) throw new Error(empty);
  let power = 0, peak = 0;
  for (let i = dataAt; i < dataAt + dataSize; i += 2) {
    const sample = view.getInt16(i, true) / 32768;
    power += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  const rms = Math.sqrt(power / (dataSize / 2));
  // About -80 dBFS RMS AND -66 dBFS peak: digital-floor audio, not an aggressive
  // "far speech" cutoff. No minimum duration: preserve short words and quiet speech.
  if (rms < 0.0001 && peak < 0.0005)
    throw new Error("صدای ضبط‌شده بیش از حد ضعیف است؛ میکروفون یا فاصلهٔ صحبت را بررسی کنید.");
  check();
}
