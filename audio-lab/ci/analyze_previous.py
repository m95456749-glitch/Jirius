#!/usr/bin/env python3
"""Analyze unmodified artifacts from run 49059467897; no new inference."""
import json, pathlib, re, statistics, sys, unicodedata
root=pathlib.Path(sys.argv[1]); out=pathlib.Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
def one(pattern):
    files=list(root.rglob(pattern))
    if len(files)!=1: raise ValueError(f'expected exactly one {pattern}, found {len(files)}')
    return files[0]
def normalize(s):
    s=unicodedata.normalize('NFKC',s).lower().translate(str.maketrans({'ي':'ی','ك':'ک','\u200c':' '}))
    return ' '.join(''.join(c if c.isalnum() or c.isspace() else ' ' for c in s).split())
def distance(a,b):
    d=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        n=[i]
        for j,y in enumerate(b,1): n.append(min(n[-1]+1,d[j]+1,d[j-1]+(x!=y)))
        d=n
    return d[-1]
assert normalize('كی\u200cها، يک!') == 'کی ها یک'
log=one('stress-logcat.txt').read_text(encoding='utf-8',errors='replace')
entries=[tuple(map(int,m)) for m in re.findall(r'sequential_completed=(\d+) ms=(\d+) pss_kib=(\d+)',log)]
final=re.search(r'sequential=(\d+) ms=(\d+) pss_before_kib=(\d+) pss_after_kib=(\d+)',log)
assert [i for i,_,_ in entries]==list(range(1,101)), f'incomplete/duplicate stress records: {len(entries)}'
assert final and int(final.group(1))==100
instrumentation=one('instrumentation-stress.txt').read_text(encoding='utf-8',errors='replace')
assert re.search(r'OK \(1 test\)',instrumentation)
times=[x[1] for x in entries]; pss=[x[2] for x in entries]
stress={'source_run':49059467897,'successful_nonnull_results':len(entries),'failed_before_completion':0,'total_ms':int(final.group(2)),'mean_ms':round(statistics.mean(times),2),'max_ms':max(times),'pss_before_kib':int(final.group(3)),'pss_after_kib':int(final.group(4)),'pss_sampled_min_kib':min(pss),'pss_sampled_max_kib':max(pss),'caveat':'after-each-request PSS, not peak; non-null only, no accuracy assertion; no independent allocation counter'}
report=json.loads(one('quality.json').read_text(encoding='utf-8'))
rows=report['results']; assert len(rows)==88
refs={}
for r in rows:
    key=r['id']; val=(r['reference'],r['speaker_id'],r['wav_sha256'])
    assert key not in refs or refs[key]==val
    refs[key]=val
assert len(refs)==22
results=[]
for r in rows:
    ref=normalize(r['reference']); hyp=normalize(r['hypothesis']); assert ref
    rc=ref.replace(' ',''); hc=hyp.replace(' ','')
    we=distance(ref.split(),hyp.split()); ce=distance(rc,hc)
    assert we==r['errors'] and len(ref.split())==r['reference_words']
    results.append({'id':r['id'],'speaker_id':r['speaker_id'],'mode':r['mode'],'strategy':r['strategy'],'reference':r['reference'],'hypothesis':r['hypothesis'],'word_errors':we,'reference_words':len(ref.split()),'char_errors':ce,'reference_chars':len(rc)})
def summ(group):
    w=sum(x['word_errors'] for x in group); wn=sum(x['reference_words'] for x in group); c=sum(x['char_errors'] for x in group); cn=sum(x['reference_chars'] for x in group)
    return {'samples':len(group),'word_errors':w,'reference_words':wn,'wer':round(w/wn,6),'char_errors':c,'reference_chars':cn,'cer':round(c/cn,6)}
summary={}; speakers={}
for strategy in ('greedy','beam5'):
 for mode in ('fa','auto'):
    name=f'{strategy}/{mode}'; group=[r for r in results if r['strategy']==strategy and r['mode']==mode]
    summary[name]=summ(group)
    speakers[name]={str(s):summ([r for r in group if r['speaker_id']==s]) for s in sorted({r['speaker_id'] for r in group},key=str)}
quality={'source_run':49059467897,'dataset':'Neyshekar v6, 22 selected read-speech clips, 19 speakers','reference_validation':'22 IDs/reference strings/speaker IDs/audio hashes consistent across four conditions; NOT listened to, transcript accuracy remains unverified','normalization':'NFKC lower; Arabic yeh/kaf to Persian; ZWNJ to space; punctuation removed; numbers not normalized; CER excludes whitespace','summary':summary,'by_speaker':speakers,'results':results}
(out/'stress-summary.json').write_text(json.dumps(stress,ensure_ascii=False,indent=2)+'\n')
(out/'persian-quality-analysis.json').write_text(json.dumps(quality,ensure_ascii=False,indent=2)+'\n')
print('STRESS_ANALYSIS '+json.dumps(stress,separators=(',',':')))
print('PERSIAN_ANALYSIS '+json.dumps(summary,separators=(',',':')))
