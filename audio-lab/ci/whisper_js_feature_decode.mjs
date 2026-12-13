// Host-only decode of supplied float32 tensors with transformers.js; no remote models.
// node whisper_js_feature_decode.mjs <transformers-entry> <model-dir> <feature-dir> <output-json>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
const [entry, modelDir, featureDir, output] = process.argv.slice(2);
if (!entry || !modelDir || !featureDir || !output) throw Error('Expected entry model-dir feature-dir output');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
for (const [file, expected] of Object.entries({
  'encoder_model_quantized.onnx':'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
  'decoder_model_merged_quantized.onnx':'6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0',
})) if (sha(fs.readFileSync(path.join(modelDir,'onnx',file))) !== expected) throw Error('Model hash mismatch');
const rows=JSON.parse(fs.readFileSync(path.join(featureDir,'features.json'),'utf8'));
if (!Array.isArray(rows) || !rows.length || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error('Invalid feature metadata');
const {env,pipeline,Tensor} = await import(pathToFileURL(path.resolve(entry)).href);
env.allowRemoteModels=false;
env.localModelPath=path.dirname(path.resolve(modelDir))+path.sep;
const p=await pipeline('automatic-speech-recognition',path.basename(path.resolve(modelDir)),{quantized:true,local_files_only:true});
const forced=p.tokenizer.get_decoder_prompt_ids({language:'persian',task:'transcribe',no_timestamps:true});
const results=[];
for (const row of rows) {
  if (!/^[A-Za-z0-9_-]+$/.test(row.id)) throw Error('Invalid ID');
  const bytes=fs.readFileSync(path.join(featureDir,row.id+'.f32'));
  if (sha(bytes)!==row.features_sha256 || bytes.length!==80*3000*4) throw Error('Feature mismatch');
  const data=new Float32Array(80*3000);
  for (let i=0;i<data.length;i++) {
    data[i]=bytes.readFloatLE(i*4);
    if (!Number.isFinite(data[i])) throw Error('Non-finite feature');
  }
  const begin=performance.now();
  const generated=await p.model.generate(new Tensor('float32',data,[1,80,3000]),
    {forced_decoder_ids:forced,num_beams:1,return_timestamps:false});
  const ids=Array.from(generated[0]);
  results.push({id:row.id,mode:'baseline',wav_sha256:row.wav_sha256,features_sha256:row.features_sha256,
    token_ids:ids,tokens:ids.length,eos:ids.at(-1)===50257,seconds:(performance.now()-begin)/1000});
  console.log(`${row.id}: tokens=${ids.length} eos=${ids.at(-1)===50257}`);
}
fs.writeFileSync(output,JSON.stringify({forced_decoder_ids:forced,results},null,2)+'\n');
