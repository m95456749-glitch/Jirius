#!/usr/bin/env python3
"""Summarize retained Android progress without treating missing logs as zero."""
import json, pathlib, re, statistics, sys
p=pathlib.Path(sys.argv[1]); p.mkdir(parents=True,exist_ok=True)
def text(name):
    f=p/name
    return f.read_text(encoding='utf-8',errors='replace') if f.exists() else None
log=text('stress-logcat.txt') or ''
entries=[tuple(map(int,x)) for x in re.findall(r'sequential_completed=(\d+) ms=(\d+) pss_kib=(\d+)',log)]
ordered=[x[0] for x in entries]; final=re.search(r'sequential=(\d+) ms=(\d+) pss_before_kib=(\d+) pss_after_kib=(\d+)',log)
result={'observed_successes':len(entries),'last_progress':max(ordered) if ordered else None,'contiguous_from_one':ordered==list(range(1,len(ordered)+1)),
        'instrumentation_complete':bool(re.search(r'OK \(1 test\)',text('instrumentation-stress.txt') or '')),
        'failed_count':'unknown unless instrumentation completed',
        'mean_ms':round(statistics.mean(x[1] for x in entries),2) if entries else None,
        'max_ms':max((x[1] for x in entries),default=None),
        'min_sampled_pss_kib':min((x[2] for x in entries),default=None),
        'max_sampled_pss_kib':max((x[2] for x in entries),default=None),
        'pss_before_kib':int(final.group(3)) if final else None,'pss_after_kib':int(final.group(4)) if final else None,
        'note':'PSS sampled after requests, not peak; a missing crash buffer does not establish no crash or ANR'}
if result['instrumentation_complete'] and ordered==list(range(1,101)) and final and int(final.group(1))==100: result['failed_count']=0
crash=text('logcat-crash.txt'); full=text('logcat-full.txt')
result['crash_buffer_available']=crash is not None
result['arvo_in_crash_buffer']=bool(re.search(r'org\.arvo\.audiolab',crash or '')) if crash is not None else None
result['anr_for_arvo_in_retained_log']=bool(re.search(r'ANR in org\.arvo\.audiolab',full or '')) if full is not None else None
(p/'stress-summary.json').write_text(json.dumps(result,indent=2)+'\n')
print('::notice::ANDROID STRESS SUMMARY '+json.dumps(result,separators=(',',':')))
