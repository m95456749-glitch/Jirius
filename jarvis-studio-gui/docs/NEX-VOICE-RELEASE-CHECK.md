# NEX Persian voice integration — release checks

## Contract

- Persian system persona uses warm conversational phrasing, occasional contextual fillers and backchannels, without automatic agreement, fake action confirmations or internal reasoning.
- SSE is restricted to eligible tool-free turns. Hedge requests keep speculative text private; only the winning route publishes its complete response. EOF without a successful provider finish is not a completed answer. Output-limit answers are rejected by the chat model step.
- Audible synthesis starts only after turn checks/review and history persistence, and after the UI displays the same approved answer. This deliberately does **not** play a speculative first sentence while the model is still generating.
- Whole-document speech sanitization runs before sentence segmentation so fenced code cannot leak through line-by-line sanitization. Markdown decoration, emoji and formatting tags are removed; Persian U+200C half-spaces are preserved and normalized. Comma clauses shorter than four words are merged with following prose in both JS and native splitters; Persian half-spaces count as part of a word.
- Edge still requires separate secure consent. Without consent, the existing local fallback remains. Revocation aborts active speech. Dilara/Farid selection is passed to native synthesis.
- Native text queue is bounded to 64 KiB accepted UTF-8 per utterance; PCM queue is bounded to 512 KiB. There is one Edge synthesis worker and one PCM playback worker, not one thread per sentence. Blocking capacity waits avoid busy loops and unbounded prefetch. Native Edge synthesis may queue up to the existing PCM limit without waiting for every AudioTrack write, allowing synthesis to overlap playback on the same track. Cancellation clears queued text, interrupts synthesis, and uses existing player/worker cleanup.

## Reproducible JavaScript checks

From `jarvis-studio-gui`:

```
npm run test:audio
npm run typecheck
npm run test:contracts
git diff --check
```

`test:audio` runs core-independent audio/privacy/persona/transport suites without the Rust/WASM setup. It does not replace the default full test suite or Android build. Current focused result: 100 tests passed; contract result: 10 golden fixtures passed.

The Kotlin Edge protocol, queue and PCM test sources were also compiled and executed with a standalone Kotlin assertion runner: 14 tests passed. This is not a Gradle/JUnit Android integration build. The previous Gradle attempt could not download its distribution in this environment; full Android compilation remains a CI requirement.

## Device validation still required before release

On Redmi 13X, test both Persian voices, long replies, repeated turns, STOP during consent lookup/synthesis/playback, consent revocation, network loss, and screen/background lifecycle. Observe AudioTrack underruns, thread cleanup and thermal behavior under sustained use.

Sub-500 ms first **audible** speech and gapless playback are performance targets, not validated guarantees. Edge network connection, service synthesis, MP3 decode and Android focus/output latency remain outside a local queue's control. The present sequential sentence synthesis overlaps with queued playback but may underrun on slow networks; it does not insert artificial inter-sentence sleeps. Measure from final answer approval to first audible PCM separately from model generation/review time. Do not bypass the final-answer gate to meet a latency target.

## Low-latency endpoint and preparation

Tap-to-talk now ends after seven 100 ms quiet ticks (700 ms). Wake capture uses
700 ms too (observed at 720 ms with 80 ms chunks). Resumed speech no longer adds
a two-second tail. Short breaths survive; pauses >=700 ms may split a multi-part
request. Existing no-speech limits, wake-tail grace and max recording duration stay
unchanged. The VAD does not finalize on the first loud tick of a resumed word.

Edge authorization/bridge preparation runs alongside model generation, without
sending transcript text or starting synthesis. Only the approved, displayed final
reply can finish that prepared stream. Unused preparation is cancelled; settings,
STOP and mute are checked before playback. Sentence synthesis/playback retain the
bounded native overlap documented above. This is not speculative speech generation
before answer review, and does not guarantee a particular end-to-end network latency.

Endpoint validation: 13 standalone Kotlin wake/pre-roll/VAD tests passed, plus the
STT and React preparation-order regression suites included in `test:audio`.
