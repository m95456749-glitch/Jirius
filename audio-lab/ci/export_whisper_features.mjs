// Export the exact transformers.js input features, locally, for an independent ONNX runtime check.
// Usage: node export_whisper_features.mjs <transformers.js-entry> <model-dir> <manifest.json> <output-dir>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [entry, model, manifest, output] = process.argv.slice(2);
if (!entry || !model || !manifest || !output) throw Error('Expected entry model manifest output-dir');
const {env, AutoProcessor} = await import(pathToFileURL(path.resolve(entry)).href);
env.allowRemoteModels = false;
env.localModelPath = path.dirname(path.resolve(model)) + path.sep;
const processor = await AutoProcessor.from_pretrained(path.basename(path.resolve(model)), {local_files_only:true});
const rows = JSON.parse(fs.readFileSync(manifest, 'utf8'));
if (!Array.isArray(rows) || !rows.length || new Set(rows.map(x => x.id)).size !== rows.length) throw Error('Invalid manifest');
fs.mkdirSync(output, {recursive:true});
const info = [];
for (const row of rows) {
  if (!/^[A-Za-z0-9_-]+$/.test(row.id)) throw Error('Invalid id');
  const bytes = fs.readFileSync(path.resolve(path.dirname(manifest), row.wav));
  if (bytes.toString('ascii',0,4) !== 'RIFF' || bytes.toString('ascii',8,12) !== 'WAVE') throw Error('Not WAV');
  let fmt, data;
  for (let pos=12; pos+8<=bytes.length;) {
    const name=bytes.toString('ascii',pos,pos+4), len=bytes.readUInt32LE(pos+4), start=pos+8;
    if (start+len>bytes.length) throw Error('Truncated WAV');
    if (name==='fmt ') fmt=bytes.subarray(start,start+len);
    if (name==='data') data=bytes.subarray(start,start+len);
    pos=start+len+len%2;
  }
  if (!fmt || fmt.length<16 || fmt.readUInt16LE(0)!==1 || fmt.readUInt16LE(2)!==1 || fmt.readUInt32LE(4)!==16000 || fmt.readUInt16LE(14)!==16 || !data || !data.length || data.length%2) throw Error('Expected mono PCM16 16kHz');
  const samples=Float32Array.from({length:data.length/2},(_,i)=>data.readInt16LE(i*2)/32768);
  const feature=(await processor(samples)).input_features;
  if (JSON.stringify(feature.dims)!=='[1,80,3000]') throw Error('Unexpected shape');
  const out=Buffer.alloc(feature.data.length*4);
  for (let i=0;i<feature.data.length;i++) out.writeFloatLE(feature.data[i],i*4);
  fs.writeFileSync(path.join(output,row.id+'.f32'),out);
  info.push({id:row.id, wav_sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
    features_sha256:crypto.createHash('sha256').update(out).digest('hex'), shape:feature.dims, samples:samples.length});
}
fs.writeFileSync(path.join(output,'features.json'),JSON.stringify(info,null,2)+'\n');
console.log(`Exported ${info.length} feature tensors`);
