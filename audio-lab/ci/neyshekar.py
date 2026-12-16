#!/usr/bin/env python3
"""Reproducible small multi-speaker evaluation; all inference is on the host."""
import hashlib, json, pathlib, subprocess, sys, unicodedata
import pyarrow.parquet as pq

source, binary, model, dest = map(pathlib.Path, sys.argv[1:5])
dest.mkdir(parents=True, exist_ok=True)
assert hashlib.sha256(source.read_bytes()).hexdigest() == '17e367fb26aee6ab676abff20e28d9d449173e31ea4625eb45c371729c040945'
# Chosen before inference from the public pinned test-shard preview; diverse
# speakers plus additional colloquial/name/numeral examples, not a random sample.
ids = [11,49,141,245,259,308,337,371,376,391,518,947,1376,1424,1507,1603,1835,1854,1909,753,389,615]
rows = pq.read_table(source, columns=['id','text','speaker_id','audio','duration']).to_pylist()
indexed = {r['id']:r for r in rows if r['id'] in ids}
assert set(indexed) == set(ids)
items=[]
for sample_id in ids:
    r=indexed[sample_id]
    raw=dest/f'{sample_id}.source'; raw.write_bytes(r['audio']['bytes'])
    wav=dest/f'{sample_id}.wav'; pcm=dest/f'{sample_id}.pcm'
    subprocess.run(['ffmpeg','-v','error','-y','-i',str(raw),'-ac','1','-ar','16000','-c:a','pcm_s16le',str(wav)],check=True)
    subprocess.run(['ffmpeg','-v','error','-y','-i',str(wav),'-f','s16le',str(pcm)],check=True)
    items.append({'id':sample_id,'speaker_id':r['speaker_id'],'reference':r['text'],'duration':r['duration'],'wav_sha256':hashlib.sha256(wav.read_bytes()).hexdigest(),'pcm':str(pcm)})

def words(s):
    s=unicodedata.normalize('NFKC',s).lower().translate(str.maketrans({'ي':'ی','ك':'ک','\u200c':' '}))
    return ''.join(c if c.isalnum() or c.isspace() else ' ' for c in s).split()
def distance(a,b):
    d=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        n=[i]
        for j,y in enumerate(b,1): n.append(min(n[-1]+1,d[j]+1,d[j-1]+(x!=y)))
        d=n
    return d[-1]
requests=[(i,lang,strategy) for i in items for strategy in ('greedy','beam5') for lang in ('fa','auto')]
with (dest/'engine.log').open('w') as log:
    p=subprocess.run([str(binary),str(model)],input=''.join(f'{lang} {i["pcm"]} {strategy}\n' for i,lang,strategy in requests),text=True,encoding='utf-8',errors='replace',stdout=subprocess.PIPE,stderr=log,check=True)
lines=p.stdout.splitlines(); assert len(lines)==len(requests)
engine_log=(dest/'engine.log').read_text(encoding='utf-8',errors='replace')
peak=next((int(line.split('=',1)[1]) for line in engine_log.splitlines() if line.startswith('BENCHMARK_MAX_RSS_KIB=')),None)
assert peak is not None
results=[]
for (item,mode,strategy),line in zip(requests,lines):
    actual,detected,ms,hyp=line.split('\t',3); assert actual==mode
    ref=words(item['reference']); assert ref
    results.append({**item,'mode':mode,'strategy':strategy,'detected_or_forced_language':detected,'milliseconds':int(ms),'hypothesis':hyp.strip(),'errors':distance(ref,words(hyp)),'reference_words':len(ref)})
summary={}
for strategy in ('greedy','beam5'):
    for mode in ('fa','auto'):
        group=[r for r in results if r['mode']==mode and r['strategy']==strategy]
        errors=sum(r['errors'] for r in group); count=sum(r['reference_words'] for r in group)
        summary[f'{strategy}/{mode}']={'samples':len(group),'speakers':len({r['speaker_id'] for r in group}),'errors':errors,'reference_words':count,'wer':round(errors/count,4),'mean_decode_ms':round(sum(r['milliseconds'] for r in group)/len(group),1),'language_ids':{l:sum(r['detected_or_forced_language']==l for r in group) for l in sorted({r['detected_or_forced_language'] for r in group})}}
report={'host_engine_peak_rss_kib':peak,'dataset':'Neyshekar v6 test shard 0, selected prior to inference; read speech, includes informal text, not spontaneous conversation','source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'model_sha256':hashlib.sha256(model.read_bytes()).hexdigest(),'normalization':'NFKC/lowercase, Arabic yeh/kaf, ZWNJ as space; punctuation removed, numbers not normalized','summary':summary,'results':results}
(dest/'quality.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print('HOST_ENGINE_PEAK_RSS_KIB='+str(peak))
print(json.dumps(summary,ensure_ascii=False))
for r in results:
    if r['id'] in (141,376,753,389) and r['strategy']=='greedy': print('EXAMPLE '+json.dumps({k:r[k] for k in ('id','mode','reference','hypothesis','detected_or_forced_language','errors','reference_words')},ensure_ascii=False))
