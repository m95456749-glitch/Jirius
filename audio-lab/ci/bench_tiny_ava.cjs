// Local exploratory tiny-ava v2 browser-worker inference, NOT a product engine.
// Uses the unmodified hash-pinned upstream worker except for its WASM path.
// Usage: NODE_PATH=/path/to/node_modules node bench_tiny_ava.cjs <assets-root> <worker.js> <output.wav> '<Persian text>' [voice]
// assets-root contains assets/tiny-ava-v2.onnx, assets/lexicon_en.tsv and assets/g2p/*.onnx.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const {performance} = require('perf_hooks');
const ort = require('onnxruntime-web'); // 1.20.1

const [root, worker, output, text, voice = 'mana'] = process.argv.slice(2);
if (!root || !worker || !output || !text || !['mana', 'parisa', 'voa_man', 'en_f2'].includes(voice)) {
  throw new Error('Expected assets-root worker.js output.wav text [mana|parisa|voa_man|en_f2]');
}
const checksums = {
  'assets/tiny-ava-v2.onnx': 'ee49d4f51882cd7acbcd28ce7ace570e47897018d03db410b6b883bcc818bed2',
  'assets/g2p/g2p_encoder.onnx': 'aa22db88525e657f1c1d44ba55ebb1e7e08d8693dcc6a5a22a5c053b518a600f',
  'assets/g2p/g2p_decoder.onnx': '8d6635098a78d9c3c6af4fb0d01f7b6a5f3d4396fc10b0e61959b384c237a4bc',
  'assets/lexicon_en.tsv': '3fc930345c6b3cabc533981c4b212fa309eec83913fcdbd42919338270d64b06',
};
function verify(file, expected) {
  const bytes = fs.readFileSync(file);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error(`SHA-256 mismatch: ${file}`);
  return bytes;
}
for (const [name, hash] of Object.entries(checksums)) verify(path.join(root, name), hash);
let source = verify(worker, 'c12b910d15156f0b6ad1377bc4a068bd6260cd9589d95147c543c7dbed189d81').toString('utf8');
const marker = 'ort.env.wasm.wasmPaths = ORT_CDN;';
if (!source.includes(marker)) throw new Error('Unexpected worker');
source = source.replace(marker, `ort.env.wasm.wasmPaths = ${JSON.stringify(path.dirname(require.resolve('onnxruntime-web')) + path.sep)};`);
let result, error;
const context = {
  ort, TextEncoder, TextDecoder, BigInt64Array, Float32Array, Uint8Array, BigInt, performance, Response,
  self: {}, importScripts: () => {}, caches: {open: () => {throw new Error('disabled');}},
  fetch: async name => {
    if (!Object.hasOwn(checksums, name)) throw new Error(`Unexpected request: ${name}`);
    return new Response(verify(path.join(root, name), checksums[name]));
  },
  postMessage: message => {
    if (message.type === 'done') result = message;
    if (message.type === 'error') error = message.message;
  },
};
vm.createContext(context); // Convenience for running the worker, not a security sandbox.
vm.runInContext(source, context, {filename: 'pinned-upstream-worker.js'});
(async () => {
  const start = performance.now();
  await context.self.onmessage({data: {type: 'speak', id: 1, text, voice, speed: 1}});
  if (!result) throw new Error(error || 'No finished audio');
  const audio = result.audio, rate = result.sampleRate;
  if (!audio.length || rate !== 24000) throw new Error('Invalid output');
  const pcm = Buffer.alloc(audio.length * 2);
  let peak = 0, energy = 0;
  for (let i = 0; i < audio.length; i++) {
    const x = audio[i];
    if (!Number.isFinite(x)) throw new Error('Non-finite audio sample');
    peak = Math.max(peak, Math.abs(x)); energy += x * x;
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(output, Buffer.concat([header, pcm]));
  console.log(JSON.stringify({stats: result.stats, peak, rms: Math.sqrt(energy / audio.length),
    wall_seconds_including_load: (performance.now() - start) / 1000,
    final_rss_bytes: process.memoryUsage().rss, scope: 'host only; no listening or Android test'}, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
