// Host-only Whisper tiny ONNX experiment. No network and no product integration.
// node bench_whisper_onnx.mjs <transformers.js-entry> <model-dir> <manifest.json> <output.json>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const [entry, model, manifest, output] = process.argv.slice(2);
if (!entry || !model || !manifest || !output) throw new Error('Expected entry model-dir manifest.json output.json');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
for (const [file, hash] of Object.entries({
  'onnx/encoder_model_quantized.onnx': 'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
  'onnx/decoder_model_merged_quantized.onnx': '6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0',
})) {
  if (sha256(fs.readFileSync(path.join(model, file))) !== hash) throw new Error(`Unexpected model: ${file}`);
}
function readWave(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV');
  let fmt, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = bytes.toString('ascii', offset, offset + 4), len = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + len > bytes.length) throw new Error('Truncated WAV');
    if (name === 'fmt ') fmt = bytes.subarray(start, start + len);
    if (name === 'data') data = bytes.subarray(start, start + len);
    offset = start + len + (len % 2);
  }
  if (!fmt || fmt.length < 16 || fmt.readUInt16LE(0) !== 1 || fmt.readUInt16LE(2) !== 1 ||
      fmt.readUInt32LE(4) !== 16000 || fmt.readUInt16LE(14) !== 16 || !data || !data.length || data.length % 2) {
    throw new Error('Expected nonempty mono PCM16 16kHz WAV');
  }
  const samples = new Float32Array(data.length / 2);
  for (let i = 0; i < samples.length; ++i) samples[i] = data.readInt16LE(i * 2) / 32768;
  return samples;
}
const rows = JSON.parse(fs.readFileSync(manifest, 'utf8'));
if (!Array.isArray(rows) || !rows.length || new Set(rows.map(x => x.id)).size !== rows.length) throw new Error('Invalid manifest');
const inputs = rows.map(row => {
  if (typeof row.id !== 'string' || !row.id || typeof row.wav !== 'string' || typeof row.reference !== 'string' || !row.reference.trim()) throw new Error('Invalid manifest row');
  const bytes = fs.readFileSync(path.resolve(path.dirname(manifest), row.wav));
  const samples = readWave(bytes);
  return { row, samples, hash: sha256(bytes) };
});
const { env, pipeline } = await import(pathToFileURL(path.resolve(entry)).href);
env.allowRemoteModels = false;
env.allowLocalModels = true;
const modelDir = path.resolve(model);
env.localModelPath = path.dirname(modelDir) + path.sep;
const started = performance.now();
const transcriber = await pipeline('automatic-speech-recognition', path.basename(modelDir), { quantized: true, local_files_only: true });
const load_seconds = (performance.now() - started) / 1000;
const results = [];
for (const { row, samples, hash } of inputs) {
  const start = performance.now();
  const prediction = await transcriber(samples, { language: 'persian', task: 'transcribe', num_beams: 1, return_timestamps: false });
  if (!prediction || typeof prediction.text !== 'string') throw new Error(`Invalid output for ${row.id}`);
  results.push({id: row.id, wav_sha256: hash, reference: row.reference, hypothesis: prediction.text.trim(),
    audio_seconds: samples.length / 16000, decode_seconds: (performance.now() - start) / 1000});
  console.error(`decoded ${row.id}`);
}
const report = {engine: 'Xenova Whisper tiny ONNX quantized, transformers.js', language: 'persian', task: 'transcribe', num_beams: 1,
  scope: 'host only; not the existing ggml q5_1 engine and not an Android test', load_seconds,
  peak_rss_kib_linux: process.resourceUsage().maxRSS, results};
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({engine: report.engine, load_seconds, peak_rss_kib_linux: report.peak_rss_kib_linux,
  audio_seconds: results.reduce((a, b) => a + b.audio_seconds, 0), decode_seconds: results.reduce((a, b) => a + b.decode_seconds, 0)}, null, 2));
