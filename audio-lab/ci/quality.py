#!/usr/bin/env python3
"""Small exploratory, single-speaker-per-language host benchmark; not a test-set claim."""
import hashlib, json, pathlib, subprocess, sys, unicodedata, zipfile
import pyarrow.parquet as pq

out=pathlib.Path(sys.argv[1]); out.mkdir(parents=True,exist_ok=True)
fa_zip=pathlib.Path(sys.argv[2]); en_parquet=pathlib.Path(sys.argv[3]); binary=sys.argv[4]; model=sys.argv[5]
strategy=sys.argv[6] if len(sys.argv)>6 else 'greedy'
correct_only=len(sys.argv)>7 and sys.argv[7]=='correct'
assert strategy in ('greedy','beam5')
assert hashlib.sha256(fa_zip.read_bytes()).hexdigest()=='1c3bedc0c65fd20d0d1c885293beba2d7ab5dcd4281e50d6e81698fa7f0a6c7b'
assert hashlib.sha256(en_parquet.read_bytes()).hexdigest()=='4e69a06fa5edc90921e5e7e39a7084881f8b3ed9c805c574f4f39c6fde27c603'
# Deterministically selected to include names, a number and a colloquial sentence.
fa_ids=['106-10','110-58','114-27','122-36','231-30','279-68']
items=[]
def convert(data, name):
    source=out/(name+'.source'); source.write_bytes(data)
    wav=out/(name+'.wav'); pcm=out/(name+'.pcm')
    subprocess.run(['ffmpeg','-v','error','-y','-i',str(source),'-ac','1','-ar','16000','-c:a','pcm_s16le',str(wav)],check=True)
    subprocess.run(['ffmpeg','-v','error','-y','-i',str(wav),'-f','s16le',str(pcm)],check=True)
    return pcm,hashlib.sha256(wav.read_bytes()).hexdigest()
with zipfile.ZipFile(fa_zip) as z:
    for id in fa_ids:
        pcm,sha=convert(z.read(id+'.wav'),'fa-'+id)
        items.append(dict(id=id,input='fa',reference=z.read(id+'.txt').decode().strip(),pcm=str(pcm),wav_sha256=sha))
table=pq.read_table(en_parquet,columns=['audio','text','id']).to_pylist()
for row in table[:6]:
    pcm,sha=convert(row['audio']['bytes'],'en-'+row['id'])
    items.append(dict(id=row['id'],input='en',reference=row['text'],pcm=str(pcm),wav_sha256=sha))
# Normalize case, Arabic/Persian codepoints, punctuation and joiners, not spelling or numerals.
def words(s):
    s=unicodedata.normalize('NFKC',s).lower().translate(str.maketrans({'ي':'ی','ك':'ک','\u200c':' '}))
    return ''.join(c if (c.isalnum() or c.isspace()) else ' ' for c in s).split()
def distance(a,b):
    d=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        n=[i]
        for j,y in enumerate(b,1): n.append(min(n[-1]+1,d[j]+1,d[j-1]+(x!=y)))
        d=n
    return d[-1]
requests=[(item,mode) for item in items for mode in ((item['input'],) if correct_only else ('fa','en','auto'))]
p=subprocess.run([binary,model],input=''.join(f'{mode} {i["pcm"]} {strategy}\n' for i,mode in requests),text=True,encoding='utf-8',errors='replace',stdout=subprocess.PIPE,stderr=(out/'whisper-stderr.log').open('w'),check=True)
lines=p.stdout.splitlines(); assert len(lines)==len(requests)
engine_log=(out/'whisper-stderr.log').read_text(encoding='utf-8',errors='replace')
peak=next((int(line.split('=',1)[1]) for line in engine_log.splitlines() if line.startswith('BENCHMARK_MAX_RSS_KIB=')),None)
assert peak is not None
results=[]
for (item,mode),line in zip(requests,lines):
    lang,detected,ms,text=line.split('\t',3); assert lang==mode
    ref=words(item['reference']); hyp=words(text); assert ref
    results.append({**item,'mode':mode,'detected_or_forced_language':detected,'milliseconds':int(ms),'hypothesis':text.strip(),'errors':distance(ref,hyp),'reference_words':len(ref)})
summary={}
for source in ('fa','en'):
    for mode in ('fa','en','auto'):
        rows=[r for r in results if r['input']==source and r['mode']==mode]
        if not rows: continue
        errors=sum(r['errors'] for r in rows); count=sum(r['reference_words'] for r in rows)
        summary[f'{source}/{mode}']={'samples':len(rows),'errors':errors,'reference_words':count,'wer':round(errors/count,4),'mean_decode_ms':round(sum(r['milliseconds'] for r in rows)/len(rows),1),'language_ids':{l:sum(r['detected_or_forced_language']==l for r in rows) for l in sorted({r['detected_or_forced_language'] for r in rows})}}
report={'host_engine_peak_rss_kib':peak,'strategy':strategy,'model_sha256':hashlib.sha256(pathlib.Path(model).read_bytes()).hexdigest(),'scope':'HOST x86_64, 6 utterances per language, one reader each, not representative','normalization':'NFKC, lowercase, Arabic yeh/kaf normalized, ZWNJ as space, punctuation removed; numbers not normalized','summary':summary,'results':results}
(out/'quality.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
print('HOST_ENGINE_PEAK_RSS_KIB='+str(peak))
print(json.dumps(summary,ensure_ascii=False))
for r in results:
    if (r['input']=='fa' and r['id'] in ('106-10','231-30','279-68') and r['mode'] in ('fa','auto')) or (r['input']=='en' and r['id'].endswith('0000') and r['mode'] in ('en','auto')):
        print('EXAMPLE '+json.dumps({k:r[k] for k in ('id','input','mode','reference','hypothesis','detected_or_forced_language','errors','reference_words')},ensure_ascii=False))
