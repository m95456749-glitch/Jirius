# API 34 assistant pipeline hotfix

- Build 3020003, version 3.2.0; application SDK 34/34/24 unchanged.
- Wake AudioRecord is released before the bundled janam playback. MediaPlayer's
  completion callback publishes a durable native handoff. A missing chime also
  advances the handoff rather than silently stranding it. When Android surfaces
  the app, the existing poll automatically starts NativeMicRecorder without a tap.
  A wake is consumed only after start succeeds, and native start now awaits the
  bridge acknowledgement rather than returning before Android accepts it.
- Native wake conversations use Android SpeechRecognizer (including subsequent
  turns), not a second PCM/cloud recorder. Separate Android recognizer consent and
  RECORD_AUDIO permission remain mandatory; no consent bypass was introduced.
- SpeechRecognizer gets silence hints 1800/1500 ms and minimum-input 3000 ms.
  Partial results remain display-only and cancel the initial no-speech watchdog.
  Vendor recognizers can ignore endpoint hints. Final results remain authoritative.
- Explicit live Edge voice mode accepts tool-free model deltas. Groq uses SSE
  stream=true; a sentence is queued as soon as its boundary arrives, or the first
  ten complete whitespace-delimited words when no boundary arrives. Edge's existing
  Dilara +6% decoder/AudioTrack PCM sink is unchanged. Ten words approximate a short
  opening chunk; they are not provider tokenizer tokens.
- Live routing is single-flight: hedging is disabled, and failure after emitted
  text is terminal instead of appending another model's response. Finalization
  does not repeat the opening sentence. Revised final text stops playback.
  Tool-bearing rounds do not emit live deltas; action execution/review is intact.
  Non-live speech callers retain the reviewed-final-answer gate. STOP and consent
  revocation still cancel synthesis/playback.
- The microphone FGS already returns START_STICKY on successful/enabled starts.
  Recents removal preserves a healthy engine, and schedules bounded recovery when
  one is missing; it never steals the active conversation microphone. A new LOW
  importance channel keeps an ongoing, silent, stoppable notification. The separate
  permission-gated wake-entry channel stays HIGH for permitted screen surfacing.

## Verification boundaries

Audio, dry-run, source contracts, full frontend/brain suite and Android Kotlin/ARM64
build checks cover the code paths. On-device Redmi tests for recognition endpointing,
lockscreen surfacing, first-audio latency and long background endurance remain needed.
Android/HyperOS may deny background UI launches or microphone restarts after process
 death, permission revocation, or force-stop. No notification can guarantee immunity
from OEM process eviction, and this patch does not bypass those OS policies.
