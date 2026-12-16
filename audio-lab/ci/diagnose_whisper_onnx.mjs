// Host-only controlled diagnostics on previously prepared 16kHz PCM WAVs.
// No network, no product modification. Output contains references/transcripts: keep private.
// node diagnose_whisper_onnx.mjs <transformers.js-entry> <model-dir> <manifest> <output>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const [entry, modelDir, manifest, output] = process.argv.slice(2);
if (!entry || !modelDir || !manifest || !output) throw Error('Expected entry, model directory, manifest, output');
const sha = data => crypto.createHash('sha256').update(data).digest('hex');
for (const [file, hash] of Object.entries({
  'onnx/encoder_model_quantized.onnx': 'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
  'onnx/decoder_model_merged_quantized.onnx': '6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0',
})) if (sha(fs.readFileSync(path.join(modelDir, file))) !== hash) throw Error(`Model hash mismatch: ${file}`);

function readWave(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') throw Error('Not WAV');
  let fmt, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', offset, offset + 4), n = bytes.readUInt32LE(offset + 4), start = offset + 8;
    if (start + n > bytes.length) throw Error('Truncated WAV');
    if (id === 'fmt ') fmt = bytes.subarray(start, start + n);
    if (id === 'data') data = bytes.subarray(start, start + n);
    offset = start + n + n % 2;
  }
  if (!fmt || fmt.length < 16 || fmt.readUInt16LE(0) !== 1 || fmt.readUInt16LE(2) !== 1 || fmt.readUInt32LE(4) !== 16000 || fmt.readUInt16LE(14) !== 16 || !data || !data.length || data.length % 2) throw Error('Expected mono PCM16 at 16kHz');
  return Float32Array.from({length: data.length / 2}, (_, i) => data.readInt16LE(i * 2) / 32768);
}
const rows = JSON.parse(fs.readFileSync(manifest, 'utf8'));
if (!Array.isArray(rows) || !rows.length || new Set(rows.map(r => r.id)).size !== rows.length) throw Error('Invalid manifest');
const inputs = rows.map(row => {
  if (typeof row.id !== 'string' || !row.id || typeof row.wav !== 'string' || typeof row.reference !== 'string') throw Error('Invalid row');
  const bytes = fs.readFileSync(path.resolve(path.dirname(manifest), row.wav));
  return {row, samples: readWave(bytes), hash: sha(bytes)};
});
const { env, pipeline } = await import(pathToFileURL(path.resolve(entry)).href);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = path.dirname(path.resolve(modelDir)) + path.sep;
const t0 = performance.now();
const p = await pipeline('automatic-speech-recognition', path.basename(path.resolve(modelDir)), { quantized: true, local_files_only: true });
const load_seconds = (performance.now() - t0) / 1000;
const eos = p.model.generation_config.eos_token_id;
const forced = p.tokenizer.get_decoder_prompt_ids({language:'persian', task:'transcribe', no_timestamps:true});
const suppress = p.model.generation_config.suppress_tokens;
const originalProcessors = p.model._get_logits_processor.bind(p.model);
let applySuppression = false;
p.model._get_logits_processor = function(config, inputLength, processors) {
  const list = originalProcessors(config, inputLength, processors);
  if (applySuppression) {
    // The v2.17.2 implementation leaves suppress_tokens commented out. Apply it
    // only after the forced language/task/no-timestamps prompt; never suppress EOS.
    list.push((ids, logits) => {
      if (ids.length >= 4) for (const token of suppress) if (token !== eos) logits.data[token] = -Infinity;
    });
  }
  return list;
};
const modes = [
  {name: 'baseline', opts: {}, suppression: false},
  {name: 'suppress_config_tokens', opts: {}, suppression: true},
  {name: 'cap64', opts: {max_new_tokens:64}, suppression: false},
  {name: 'no_repeat_3', opts: {no_repeat_ngram_size:3}, suppression: false},
];
const results = [];
for (const {row, samples, hash} of inputs) {
  for (const mode of modes) {
    applySuppression = mode.suppression;
    let tokens;
    const t = performance.now();
    const prediction = await p(samples, {language:'persian', task:'transcribe', num_beams:1, return_timestamps:false,
      ...mode.opts, chunk_callback: chunk => { tokens = Array.from(chunk.tokens); }});
    if (!tokens || typeof prediction?.text !== 'string') throw Error(`Missing output for ${row.id}`);
    results.push({id:row.id, reference:row.reference, wav_sha256:hash, mode:mode.name, hypothesis:prediction.text.trim(),
      audio_seconds:samples.length/16000, decode_seconds:(performance.now()-t)/1000,
      token_count:tokens.length, first_tokens:tokens.slice(0, 8), last_token:tokens.at(-1),
      ended_with_eos:tokens.at(-1) === eos, hit_default_max_length:tokens.length >= 448,
      token_ids:tokens});
    console.error(`decoded ${row.id} ${mode.name} tokens=${tokens.length} eos=${tokens.at(-1) === eos}`);
  }
}
const report = {scope:'controlled diagnostic, selected clips; host only; alternatives are not validated fixes',
  engine:'Xenova Whisper tiny quantized ONNX; transformers.js 2.17.2', load_seconds,
  peak_rss_kib_linux:process.resourceUsage().maxRSS, eos_token_id:eos, forced_decoder_ids:forced,
  default_max_length:p.model.generation_config.max_length, suppression_contains_eos:suppress.includes(eos),
  modes, results};
fs.writeFileSync(output, JSON.stringify(report, null, 2)+'\n');
console.log(JSON.stringify({load_seconds, peak_rss_kib_linux:report.peak_rss_kib_linux, eos, forced, results:results.length}));
