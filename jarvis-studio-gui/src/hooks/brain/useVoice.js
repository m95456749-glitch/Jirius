/* NEX's voice, both ways (WebView speech, platform/webspeech.ts + stt.ts).
 *
 * useSpeech — talking: mute, stop, and `speak` for lines outside a turn.
 * useVoice  — listening: push/tap-to-talk (mic → Groq Whisper / Vertex Chirp → brain),
 *             the phone's assistant button (AssistInbox.kt), and "Hey Nex". The wake
 *             word stays an app-global singleton (syncWakeWord): the effect only hands
 *             it the wanted config and never tears it down (CLAUDE.md rule 6). */

import { useCallback, useEffect, useRef, useState } from "react";
import { closeAssist, ensureMicrophonePermission, pollAssist } from "../../brain/platform";
import { prewarmEdgeSpeech, speakNativeLocal, stopTtsForCapture, webSpeechTTS } from "../../brain/platform/webspeech";
import {
  MicRecorder,
  endsOnJoiner,
  isNoiseTranscript,
  isFastExitCommand,
  joinChain,
  normalizePersianTranscript,
  transcribe,
} from "../../brain/platform/stt";
import { NativeAudioMicRecorder, NativeMicRecorder, transcribeNativeAudio } from "../../brain/platform/nativeSpeech";
import { requireCloudAudioReady, getCloudAudioProvider, CLOUD_AUDIO_SETTINGS_CHANGED } from "../../brain/platform/cloudAudioConsent";
import { loadSttSelection, selectSttProvider } from "../../brain/platform/sttProviderSelector";
import { beginLatencyTrace, markLatency, finishLatencyTrace } from "../../brain/platform/latencyTrace";
import { setVoiceCaptureLease } from "../../brain/platform/voiceCaptureLease";
import { emitWakeDiagnosticToast, syncWakeWord } from "../../brain/platform/wakeword";
import { saveStored } from "./storage";
import { companionPromptNote, detectEmotion } from "../../brain/conversation/companion";
import { CompanionMemoryStore, extractDurableFacts } from "../../brain/conversation/longTermMemory";
import { makeKV } from "../../brain/memory/store";
import { inTauri } from "../../brain/tools/httpClient";
import { watchNativeBarge } from "../../brain/platform/nativeBarge";
import { createUtteranceQueue, drainUtteranceQueue } from "../../brain/platform/utteranceQueue";
import { countWordLoss } from "../../brain/platform/wordLossCounters";

// Longest a single push-to-talk recording may run before it sends itself. Without
// a ceiling a forgotten second tap leaves listeningRef true, and isBusy() reads it,
// so "Hey Nex" goes quietly dead for the rest of the session.
const MAX_LISTEN_MS = 30_000;
const STT_WATCHDOG_MS = 20_000;
const FOLLOW_UP_IDLE_MS = 5_000;
const ENDPOINTING_DEBOUNCE_MS = 800;
const FOLLOW_UP_BOUNDARY_GRACE_MS = 200;
// Listening for the rest of a chain (see sendHeard): the speaker stopped mid-sentence, so
// the rest comes at once or not at all. The wake capture's own no-speech limit, not
// tap-to-talk's 8 s, which a false "…then." would sit through before being sent.
const CHAIN_NO_SPEECH_MS = 4_000;
// In an explicitly started foreground session, tolerate short pauses without
// uploading silence. Still cap inactivity and stop on background/explicit STOP.

const BUSY_WARNING = "Still working on your last request — STOP cancels it.";
const usesAndroidAudioRecord = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window &&
  /Android/i.test(typeof navigator !== "undefined" ? navigator.userAgent : "");

export function useSpeech({ setStatus, busyRef, listeningRef, listenStartingRef, pushWarning, storedRef }) {
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false); // read inside async sendMessage (state would be stale)

  const setMute = useCallback((next) => {
    const v = Boolean(next);
    mutedRef.current = v;
    setMutedState(v);
    if (v) webSpeechTTS.stop(); // muting mid-sentence cuts current speech
  }, []);
  const stopSpeech = useCallback(() => {
    webSpeechTTS.stop();
    setStatus("idle");
  }, [setStatus]);

  // Speak a line via device TTS (unless muted). Used by the greeting + anywhere we
  // talk outside the sendMessage flow. Never gets the status stuck.
  const speak = useCallback(
    async (text, voiceOptions = {}) => {
      // Not into an open mic: the assistant button can start recording before the greeting.
      if (mutedRef.current || !text || listeningRef.current || listenStartingRef.current) return;
      try {
        setStatus("speaking");
        const config = storedRef?.current || {};
        await webSpeechTTS.speak(text, {
          engine: config.tts === "gemini" || config.tts === "edge" ? config.tts : "android",
          apiKey: config.geminiKey,
          language: config.language === "en" ? "en" : "fa",
          voice: config.ttsVoice,
          ...voiceOptions,
        });
      } catch (error) {
        pushWarning?.("Speech playback failed: " + (error?.message || error));
      } finally {
        busyRef.current = false;
        listeningRef.current = false;
        listenStartingRef.current = false;
        if (!busyRef.current && !listeningRef.current) setStatus("idle");
      }
    },
    [setStatus, busyRef, listeningRef, listenStartingRef, pushWarning, storedRef],
  );

  return { muted, mutedRef, setMute, stopSpeech, speak };
}

export function useVoice({
  stored,
  setStored,
  secretsReady,
  setStatus,
  status,
  busyRef,
  brainRef,
  listeningRef,
  listenStartingRef,
  voiceMarksRef,
  companionNoteRef,
  turnAbortRef,
  sendMessage,
  pushWarning,
  warmUp,
  turnIdleRef,
}) {
  const [privacyRevision, setPrivacyRevision] = useState(0);
  // Track W: utterances refused while a turn was busy. Drained on idle, never dropped silently.
  const utteranceQueueRef = useRef(null);
  if (utteranceQueueRef.current === null) utteranceQueueRef.current = createUtteranceQueue();
  const [liveTranscript, setLiveTranscript] = useState("");
  const [liveTranscriptInterim, setLiveTranscriptInterim] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const bargeMonitorRef = useRef(null);
  const bargePendingRef = useRef(null);
  const bargeAvailableRef = useRef(true);
  const micRef = useRef(null); // MicRecorder (push-to-talk)
  const listenGenerationRef = useRef(0);
  // Hard ceiling on one push-to-talk recording (see startListen).
  const listenTimerRef = useRef(undefined);
  const endpointDebounceRef = useRef(undefined);
  const followUpIdleTimerRef = useRef(undefined);
  const followUpSpeechSeenRef = useRef(false);
  const finishListenRef = useRef(null);
  // The first part of a chain the speaker paused in, while the mic records the rest.
  const chainRef = useRef(null);
  // Explicit foreground-only conversation session. Never persisted and no wake word.
  const [continuousVoice, setContinuousVoice] = useState(false);
  const continuousRef = useRef(false);
  const voiceTurnRef = useRef(false);
  const transcriptionAbortRef = useRef(null);
  const voskReleaseRef = useRef(null);
  const activeSttProviderRef = useRef("android");

  // ── Voice input (push-to-talk → mic → Groq Whisper → brain) ────────────────
  // `autoSend`: send when the speaker stops (tap-to-talk, assistant button). Hold-to-talk
  // callers leave it off and call finishListen on release. `chain`: the first part of a
  // chain cut by a pause; finishListen sends it with what this recording hears.
  // Ownership of the native capture lease. Acquire marks it held before the native call, since a
  // failed acquire may still have taken it. Release clears the flag before the native call, so a
  // second release from another path (silent end, effect cleanup, manual stop, unmount) is a no-op.
  // A failed release re-marks it held so the next release path can retry.
  const leaseHeldRef = useRef(false);
  const acquireCaptureLease = () => {
    leaseHeldRef.current = true;
    return setVoiceCaptureLease(true);
  };
  const releaseCaptureLease = () => {
    if (!leaseHeldRef.current) return Promise.resolve();
    leaseHeldRef.current = false;
    return setVoiceCaptureLease(false).catch((error) => {
      leaseHeldRef.current = true;
      throw error;
    });
  };

  const startListen = useCallback(
    async ({ autoSend, chain, nativeWake = false, followUp = false } = {}) => {
      if (busyRef.current || listeningRef.current || listenStartingRef.current) return false;
      if (!secretsReady) {
        pushWarning("کلیدهای امن هنوز در حال بارگذاری هستند؛ چند لحظه صبر کنید.");
        return false;
      }
      const generation = ++listenGenerationRef.current;
      beginLatencyTrace();
      clearTimeout(endpointDebounceRef.current);
      endpointDebounceRef.current = undefined;
      if (followUp) {
        clearTimeout(followUpIdleTimerRef.current);
        followUpSpeechSeenRef.current = false;
      }
      listenStartingRef.current = true;
      try {
        // Android input is always the app-owned AudioRecord path. STT remains subject
        // to the user's explicit destination/consent; Google RecognitionService is never
        // an implicit fallback from this capture path.
        const selection = await loadSttSelection();
        const isTauriAndroid = usesAndroidAudioRecord();
        let provider = selectSttProvider(selection, {
          nativeWake: nativeWake || (continuousRef.current && !bargeAvailableRef.current),
          voskAvailable: import.meta.env.VITE_VOSK_OFFLINE === "1",
        });
        if (provider === "vosk" && !continuousRef.current) provider = "android";
        if (isTauriAndroid && provider === "android") {
          const authorizedProvider = await requireCloudAudioReady(stored);
          if (authorizedProvider === "android")
            throw new Error("برای مسیر مستقل ضبط، در تنظیمات صدا Groq/Google Cloud یا STT آفلاین Vosk را انتخاب و مجاز کنید؛ SpeechRecognizer سیستمی در این مسیر استفاده نمی‌شود.");
          provider = authorizedProvider;
        }
        if (provider === "groq" || provider === "google") {
          const authorizedProvider = await requireCloudAudioReady(stored);
          if (authorizedProvider !== provider) throw new Error("مقصد STT با تنظیمات تأییدشده هماهنگ نیست.");
        }
        activeSttProviderRef.current = provider;
        if (generation !== listenGenerationRef.current) return false;
        const permission = await ensureMicrophonePermission();
        if (generation !== listenGenerationRef.current) return false;
        if (!permission.ok) throw new Error(permission.summary || "Microphone permission is required.");
        // Wait for a confirmed native stop; never open a microphone on a failed bridge.
        if (!(await stopTtsForCapture())) throw new Error("Couldn't stop audio playback.");
        if (generation !== listenGenerationRef.current) return false;
        // Await actual native AudioRecord release for EVERY foreground capture.
        await acquireCaptureLease();
        if (generation !== listenGenerationRef.current) return false;
        await micRef.current?.release?.();
        if (generation !== listenGenerationRef.current) return false;
        micRef.current = usesAndroidAudioRecord()
          ? new NativeAudioMicRecorder()
          : provider === "android"
          ? new NativeMicRecorder(stored.language, (partial) => {
              if (partial) {
                markLatency("vad_first_voice");
                followUpSpeechSeenRef.current = true;
                clearTimeout(followUpIdleTimerRef.current);
                followUpIdleTimerRef.current = undefined;
              }
              setLiveTranscript(partial);
              setLiveTranscriptInterim(Boolean(partial));
            })
          : new MicRecorder();
        setLiveTranscript("");
        setLiveTranscriptInterim(false);
        const onMicReady = () => {
          try { if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(35); }
          catch { /* haptics are an optional cue; mic readiness must not depend on them */ }
        };
        // Track step 1: where this capture came from. Wake handoff, follow-up, or a user tap/assistant start.
        const captureSource = nativeWake ? "wake" : followUp ? "follow_up" : "manual";
        await micRef.current.start({
          source: captureSource,
          followUp: continuousRef.current,
          ...((provider === "android" || usesAndroidAudioRecord()) ? { onReady: onMicReady } : {}),
          onFirstVoice: () => markLatency("vad_first_voice"),
          // Never send provisional audio for remote preview transcription. Native
          // recognizer interim callbacks can update the UI locally; only the final
          // transcript enters the model pipeline.
          voiceProcessing: true, // request AGC/NS/AEC for tap-to-talk as well as live calls
          shouldContinue: () => generation === listenGenerationRef.current,
          onInterrupted: () => {
            if (generation !== listenGenerationRef.current) return;
            listenGenerationRef.current++;
            clearTimeout(listenTimerRef.current);
            listeningRef.current = false;
            micRef.current?.cancel();
            transcriptionAbortRef.current?.abort();
            continuousRef.current = false;
            setContinuousVoice(false);
            setStatus("idle");
            pushWarning("دسترسی میکروفن قطع شد؛ مجوز میکروفن را در تنظیمات Android بررسی کنید. Microphone access stopped. Check Android microphone permissions and try again.");
          },
        });
        if (generation !== listenGenerationRef.current) {
          await micRef.current.stop();
          return false;
        }
        markLatency("mic_open");
        listeningRef.current = true;
        chainRef.current = chain || null;
        setStatus("listening");
        // The user talks for a few seconds: time enough to open the model's connection.
        warmUp?.();
        if (autoSend)
          micRef.current.onSpeechEnd(
            (end) => {
              markLatency("vad_endpoint");
              // Android's isFinal is occasionally premature around a natural pause.
              // Debounce that explicit final only; keep the established WebView VAD
              // endpointing latency unchanged.
              clearTimeout(endpointDebounceRef.current);
              const debounceMs = nativeWake || micRef.current instanceof NativeMicRecorder
                ? ENDPOINTING_DEBOUNCE_MS : 0;
              if (!debounceMs) {
                endpointDebounceRef.current = undefined;
                void finishListenRef.current?.({ auto: true, end });
                return;
              }
              endpointDebounceRef.current = setTimeout(() => {
                endpointDebounceRef.current = undefined;
                void finishListenRef.current?.({ auto: true, end });
              }, debounceMs);
            },
            continuousRef.current ? 6_000 : chain ? CHAIN_NO_SPEECH_MS : undefined,
          );
        // Tap-to-talk needs a second tap to send. If it never comes, listeningRef
        // stays true — and since isBusy() reads it, "Hey Nex" goes silently dead
        // for the rest of the session. Send what we have instead of hanging.
        clearTimeout(listenTimerRef.current);
        listenTimerRef.current = setTimeout(() => {
          // A broken/silent analyser cannot trigger a paid transcription loop.
          void finishListenRef.current?.(continuousRef.current
            ? { auto: true, end: { heard: false, silenceMs: MAX_LISTEN_MS } }
            : undefined);
        }, MAX_LISTEN_MS);
        if (followUp && continuousRef.current && !followUpSpeechSeenRef.current) {
          const disarmIfStillSilent = () => {
            if (generation !== listenGenerationRef.current || !continuousRef.current || !listeningRef.current) return;
            // Native ASR supplies partials; WebView VAD tracks this flag internally.
            // The short boundary grace lets an onset already reaching either path win.
            const heard = followUpSpeechSeenRef.current || Boolean(micRef.current?.heardSpeech);
            if (heard) {
              followUpIdleTimerRef.current = undefined;
              return;
            }
            followUpIdleTimerRef.current = setTimeout(async () => {
              if (generation !== listenGenerationRef.current || !continuousRef.current || !listeningRef.current) return;
              const speechArrived = followUpSpeechSeenRef.current || Boolean(micRef.current?.heardSpeech);
              if (speechArrived) {
                followUpIdleTimerRef.current = undefined;
                return;
              }
              // Invalidate this capture before closing hardware so a queued result at
              // the timeout boundary cannot dispatch a stale/duplicate user turn.
              listenGenerationRef.current++;
              continuousRef.current = false;
              setContinuousVoice(false);
              listeningRef.current = false;
              clearTimeout(listenTimerRef.current);
              setLiveTranscript("");
              setLiveTranscriptInterim(false);
              setStatus("idle");
              try {
                if (micRef.current instanceof NativeAudioMicRecorder || micRef.current instanceof NativeMicRecorder) await micRef.current.cancel();
                else await micRef.current?.stop();
              } catch { /* close is best-effort; release the lease below regardless */ }
              await releaseCaptureLease().catch(() => {});
            }, FOLLOW_UP_BOUNDARY_GRACE_MS);
          };
          followUpIdleTimerRef.current = setTimeout(disarmIfStillSilent, FOLLOW_UP_IDLE_MS);
        }
        return true;
      } catch (e) {
        if (generation !== listenGenerationRef.current) return false;
        finishLatencyTrace();
        pushWarning("Couldn't access the microphone: " + (e?.message || e));
        listeningRef.current = false;
        try { await micRef.current?.release?.(); } catch { micRef.current?.cancel?.(); }
        if (!continuousRef.current) void releaseCaptureLease().catch(() => {});
        setStatus("idle");
        return false;
      } finally {
        listenStartingRef.current = false;
      }
      // vertexSaJson is read above but was missing here, so a Vertex-only user (who
      // never gets a Groq key) kept the pre-hydration closure all session and the mic
      // refused to start.
    },
    [
      secretsReady,
      stored,
      pushWarning,
      busyRef,
      listeningRef,
      listenStartingRef,
      setStatus,
      warmUp,
    ],
  );

  const cancelListen = useCallback(async () => {
    bargeMonitorRef.current?.cancel();
    bargeMonitorRef.current = null;
    bargePendingRef.current?.resolve(null);
    bargePendingRef.current = null;
    setLiveTranscript("");
    listenGenerationRef.current++;
    clearTimeout(listenTimerRef.current);
    clearTimeout(followUpIdleTimerRef.current);
    followUpIdleTimerRef.current = undefined;
    const wasListening = listeningRef.current;
    listeningRef.current = false;
    chainRef.current = null; // cancelled: the first part goes too
    if (wasListening && micRef.current) {
      try {
        if (micRef.current instanceof NativeAudioMicRecorder || micRef.current instanceof NativeMicRecorder) await micRef.current.cancel();
        else await micRef.current.stop();
      } catch {
        /* Discard, never transcribe. */
      }
    }
    if (!continuousRef.current)
      void releaseCaptureLease().catch(() => {});
    if (wasListening && !busyRef.current) setStatus("idle");
  }, [listeningRef, busyRef, setStatus]);

  // Every spoken request goes out here: tap-to-talk, the assistant button and "Hey
  // Jarvis". `heard` (when it was heard, for the turn timings) also marks it as said
  // aloud, so the reply stays short (`spoken`, brain/index.ts). One that a pause ended
  // (`cut`) on a joiner — "turn on the torch and" — was cut mid-chain, not finished
  // (2026-12-04, "chained commands hardly work"): the mic opens again at once, as for
  // tap-to-talk, and finishListen sends both parts as one request. A second tap or a
  // released hold is the user's own end and isn't second-guessed.
  const drainQueuedUtterances = useCallback(async () => {
    const status = await drainUtteranceQueue(utteranceQueueRef.current, async (queued) => {
      voiceMarksRef.current = queued.heard;
      if (companionNoteRef) companionNoteRef.current = queued.companionNote;
      return await sendMessage(queued.text);
    });
    if (status === "error") pushWarning?.("A queued voice message could not be sent. It is still waiting.");
  }, [sendMessage, voiceMarksRef, companionNoteRef, pushWarning]);

  useEffect(() => {
    const listeners = turnIdleRef?.current;
    if (!listeners) return undefined;
    const onIdle = () => { void drainQueuedUtterances(); };
    listeners.add(onIdle);
    return () => { listeners.delete(onIdle); };
  }, [turnIdleRef, drainQueuedUtterances]);

  const sendHeard = useCallback(
    async (text, heard, cut) => {
      if (cut && endsOnJoiner(text)) {
        if (await startListen({ autoSend: true, chain: text })) return;
        text = joinChain(text, ""); // the mic wouldn't open: the first part alone
      }
      if (!text) {
        setStatus((cur) => (cur === "thinking" ? "idle" : cur));
        return;
      }
      // Read the utterance once: the companion cue shapes the reply's warmth/brevity,
      // and any durable fact the user just shared is kept in local long-term memory.
      let companionNote = "";
      try {
        const reading = detectEmotion(text);
        companionNote = companionPromptNote(reading);
        // Durable facts the user shared ("اسم من ...", "X دوست دارم") are kept locally.
        const store = new CompanionMemoryStore(makeKV());
        for (const fact of extractDurableFacts(text)) store.remember(fact.text, fact.kind, fact.updatedAtMs);
        // Prime the native conversational engine so the Dilara reply gets the matching
        // prosody (and the native turn state leaves LISTENING). Fire-and-forget: a
        // missing bridge must never delay or fail the turn.
        if (inTauri()) {
          void import("@tauri-apps/api/core")
            .then(({ invoke }) => invoke("plugin:phone|companion", { action: "observe", text, kind: "fact" }))
            .catch(() => {});
        }
      } catch { /* memory is best-effort; never block a voice turn on it */ }
      voiceMarksRef.current = heard;
      if (companionNoteRef) companionNoteRef.current = companionNote || null;
      const ours = continuousRef.current;
      if (ours) voiceTurnRef.current = true;
      try {
        return await sendMessage(text); // appends the user bubble + asks the brain; false = refused
      } finally {
        if (ours) voiceTurnRef.current = false;
      }
    },
    [startListen, sendMessage, setStatus, voiceMarksRef, companionNoteRef],
  );

  // WebView-callable continuation entry point. Reuses the same permission, lease,
  // recognizer and six-second endpointing path as the initial live-call turn.
  const startFollowUpListening = useCallback(
    () => startListen({ autoSend: true, followUp: true }),
    [startListen],
  );

  // Stop recording, transcribe, and send the recognised text as a turn. `end`: how the
  // speaker stopped, when the recording ended by itself (MicRecorder.onSpeechEnd).
  const finishListen = useCallback(
    async ({ auto, end, providedBlob } = {}) => {
      if (!providedBlob && (!listeningRef.current || !micRef.current)) return;
      if (providedBlob && !continuousRef.current) return;
      const generation = listenGenerationRef.current;
      const activeProvider = activeSttProviderRef.current;
      clearTimeout(endpointDebounceRef.current);
      endpointDebounceRef.current = undefined;
      clearTimeout(followUpIdleTimerRef.current);
      followUpIdleTimerRef.current = undefined;
      if (liveTranscript.trim()) followUpSpeechSeenRef.current = true;
      const heardAt = Date.now();
      const chain = chainRef.current;
      chainRef.current = null;
      clearTimeout(listenTimerRef.current);
      listeningRef.current = false;
      setStatus("thinking");
      // The user has finished speaking: open the Edge TTS socket now, in parallel with
      // transcription and the model call, so TLS is off the first-sentence path.
      if (stored.tts === "edge") {
        prewarmEdgeSpeech?.({
          engine: "edge",
          language: stored.language === "en" ? "en" : "fa",
          voice: stored.ttsVoice,
        });
      }
      let blob = providedBlob || null;
      try {
        if (!providedBlob) blob = await micRef.current.stop();
      } catch {
        /* ignore */
      }
      markLatency("stop_complete");
      if (generation !== listenGenerationRef.current) return;
      let text = "";
      let failed = false;
      // A session with no detected speech must not upload silence or loop forever.
      const silent = Boolean(end && !end.heard && (chain || continuousRef.current));
      const localConversation = activeProvider === "vosk" && continuousRef.current;
      if (blob && !silent) {
        const independentCapture = "audioRecordCapture" in blob;
        const abort = new AbortController();
        transcriptionAbortRef.current = abort;
        let watchdogFired = false;
        const awaitStt = (work) => {
          let watchdog;
          const timeout = new Promise((_, reject) => {
            watchdog = setTimeout(() => {
              watchdogFired = true;
              reject(new Error("خطای ارتباط؛ دوباره تلاش کن"));
              abort.abort();
            }, STT_WATCHDOG_MS);
          });
          return Promise.race([work, timeout]).finally(() => clearTimeout(watchdog));
        };
        let nativeFallbackAttempted = false;
        try {
          if ("nativeError" in blob) throw blob.nativeError;
          if ("nativeTranscript" in blob) {
            text = blob.nativeTranscript;
            markLatency("stt_resp");
          } else if (localConversation) {
            const { transcribeVoskOffline, releaseVoskOffline } = await import("../../brain/platform/voskOffline");
            if (abort.signal.aborted || generation !== listenGenerationRef.current) return;
            voskReleaseRef.current = releaseVoskOffline;
            markLatency("stt_req");
            text = await awaitStt(transcribeVoskOffline(blob, abort.signal));
            markLatency("stt_resp");
          } else {
            markLatency("stt_req");
            text = await awaitStt(transcribe(blob, {
              groqKey: stored.groqKey,
              vertexSaJson: stored.vertexSaJson,
              language: stored.language,
              signal: abort.signal,
              allowNativeFallback: !independentCapture,
            }));
            markLatency("stt_resp");
          }
          if (!text.trim() && activeProvider !== "android" && !independentCapture && !abort.signal.aborted) {
            // Reuse the already captured blob; never open a second microphone.
            nativeFallbackAttempted = true;
            text = await awaitStt(transcribeNativeAudio(blob, stored.language || "fa", abort.signal));
          }
          if (!text.trim()) throw new Error("Speech recognition returned no transcript.");
        } catch (e) {
          if (independentCapture && !localConversation && import.meta.env.VITE_VOSK_OFFLINE === "1" && blob && !abort.signal.aborted && generation === listenGenerationRef.current) {
            try {
              const { transcribeVoskOffline, releaseVoskOffline } = await import("../../brain/platform/voskOffline");
              voskReleaseRef.current = releaseVoskOffline;
              text = await awaitStt(transcribeVoskOffline(blob, abort.signal));
              if (!text.trim()) throw new Error("Offline Vosk returned no transcript.", { cause: e });
            } catch (fallbackError) {
              failed = true;
              if (!abort.signal.aborted || watchdogFired) pushWarning(fallbackError?.message || e?.message || "Cloud and offline speech recognition failed.");
            }
          } else if (activeProvider !== "android" && !independentCapture && blob && !nativeFallbackAttempted && !abort.signal.aborted && generation === listenGenerationRef.current) {
            try {
              text = await awaitStt(transcribeNativeAudio(blob, stored.language || "fa", abort.signal));
              if (!text.trim()) throw new Error("Native fallback returned no transcript.", { cause: e });
            } catch (fallbackError) {
              failed = true;
              if (!abort.signal.aborted || watchdogFired) pushWarning(fallbackError?.message || e?.message || "Speech recognition failed; retry the request.");
            }
          } else {
            failed = true;
            if (!abort.signal.aborted || watchdogFired) pushWarning(e?.message || "تبدیل صوت ناموفق بود؛ اتصال شبکه را بررسی کنید.");
          }
        } finally {
          if (transcriptionAbortRef.current === abort) transcriptionAbortRef.current = null;
          // Explicitly drop the large recording while the async turn may await TTS.
          // eslint-disable-next-line no-useless-assignment
          blob = null;
        }
      }
      if (failed && generation === listenGenerationRef.current) {
        // Track W: this utterance was lost at STT. One content-free count per failed result.
        countWordLoss("word_lost_stt_error");
        finishLatencyTrace(true, { outcome: "stt_error", errorCode: "stt_provider_error", source: chain ? "follow_up" : "manual" });
        continuousRef.current = false;
        setContinuousVoice(false);
        setStatus("idle");
        void releaseCaptureLease().catch(() => {});
        return; // Keep the actionable Persian error; do not overwrite it or send an empty turn.
      }
      // A stop/background event during upload invalidates the result before it reaches the brain.
      if (generation !== listenGenerationRef.current) { finishLatencyTrace(true, { outcome: "cancelled", errorCode: "cancelled" }); return; }
      if (text.trim()) setLiveTranscript(text);
      setLiveTranscriptInterim(false);
      // Six seconds without speech ends the call quietly, without upload or retry.
      // A chained partial phrase must still be sent exactly once below.
      if (continuousRef.current && silent && !chain) {
        finishLatencyTrace(true, { outcome: "follow_up_idle", source: "follow_up" });
        continuousRef.current = false;
        setContinuousVoice(false);
        // Release the foreground capture lease so the native wake service can re-arm.
        // Its TTS-finished resume is intentionally blocked while this lease is active.
        void releaseCaptureLease().catch(() => {});
        setStatus("idle");
        return;
      }
      // Every Persian voice path maps Arabic ي/ك to ی/ک before the bubble and model see it
      // (one-shot tap-to-talk previously skipped this; English is never touched).
      if ((stored.language || "fa") === "fa") text = normalizePersianTranscript(text);
      const farewell = text.replace(/[ً-ٰٟ]/g, "").replace(/‌/g, " ").replace(/[.!؟?،]/g, "").trim();
      if (isFastExitCommand(farewell)) {
        // Local fast path: invalidate the conversation first, release capture, and
        // acknowledge without sendHeard/sendMessage or any model/network request.
        continuousRef.current = false;
        setContinuousVoice(false);
        voiceTurnRef.current = false;
        busyRef.current = false;
        listenGenerationRef.current++;
        clearTimeout(listenTimerRef.current);
        try { micRef.current?.cancel?.(); } catch { /* already finalized; best-effort close */ }
        setStatus("speaking");
        try {
          await speakNativeLocal("فعلاً، مراقب خودت باش", "fa");
        } catch {
          // Speech failure must not keep the mic lease/session alive.
        } finally {
          await releaseCaptureLease().catch(() => {});
          setStatus("idle");
        }
        return;
      }
      if (continuousRef.current && /^(?:فعلا خداحافظ|خداحافظ|خدا حافظ|بسته شو|تمومه|فعلا کافیه|فعلا|خروج|کافیه|خسته نباشی)$/.test(farewell)) {
        // Give a short explicit acknowledgement; sendMessage owns normal TTS completion.
        try { await sendMessage("خدانگهدار"); } catch { /* still close and release the mic */ }
        continuousRef.current = false;
        setContinuousVoice(false);
        void releaseCaptureLease().catch(() => {});
        setStatus("idle");
        return;
      }
      // Ordinary conversation can legitimately be a short greeting or thank-you.
      if ((auto || chain) && !continuousRef.current && isNoiseTranscript(text)) text = "";
      // A chain's first part goes with what came after it, or alone without its joiner.
      if (chain) text = joinChain(chain, text);
      try {
        const heardMeta = { heardAt, transcribedAt: Date.now(), silenceMs: end?.silenceMs ?? 0 };
        const accepted = await sendHeard(text, heardMeta, auto);
        // Track W: a busy-refused utterance is queued and sent when the busy turn ends. Never silently dropped.
        if (accepted === false && text) {
          const outcome = utteranceQueueRef.current.enqueue({ text, heard: heardMeta, companionNote: null });
          if (outcome === "queued") pushWarning?.("Your voice message is waiting and will be sent when the current reply finishes.");
          else if (outcome === "overflow") pushWarning?.("Too many voice messages are waiting. Please repeat this one after the reply.");
        }
      } catch (error) {
        // A confirmed barge-in intentionally stops AudioTrack. Preserve its PCM
        // command instead of treating that expected playback interruption as STOP.
        if (!bargePendingRef.current) {
          if (error?.edgeTtsFailure) {
            // Partial Edge audio is not a completed reply: do not reopen STT on the
            // silence that follows. End the voice turn cleanly and let the user retry.
            continuousRef.current = false;
            setContinuousVoice(false);
            void releaseCaptureLease().catch(() => {});
            pushWarning("Speech stopped before the reply finished. Please retry the request.");
            if (!busyRef.current) setStatus("idle");
            return;
          }
          if (!continuousRef.current) throw error;
          continuousRef.current = false;
          setContinuousVoice(false);
          pushWarning("Voice conversation stopped: " + (error?.message || error));
          if (!busyRef.current) setStatus("idle");
          return;
        }
      }
      if (!continuousRef.current || generation !== listenGenerationRef.current) {
        if (!continuousRef.current) void releaseCaptureLease().catch(() => {});
        return;
      }
      if (failed || silent || !text.trim()) {
        continuousRef.current = false;
        setContinuousVoice(false);
        pushWarning("Voice conversation stopped after silence or an error. Start it again to continue.");
        return;
      }
      const pendingBarge = bargePendingRef.current;
      if (pendingBarge) {
        const interrupted = await pendingBarge.promise;
        if (bargePendingRef.current === pendingBarge) bargePendingRef.current = null;
        if (!continuousRef.current || generation !== listenGenerationRef.current) return;
        if (interrupted) {
          await finishListenRef.current?.({ auto: true, providedBlob: interrupted, end: { heard: true, silenceMs: 1000 } });
          return;
        }
      }
      // sendMessage resolves only after native playback reports completion and its PCM
      // queue has drained. The capture lease/stop acknowledgement are the handoff barriers;
      // a fixed post-completion timer only delays the user's first word. A chain may
      // already have started a new recording, so do not open another one here.
      if (!listeningRef.current && continuousRef.current && !(await startFollowUpListening())) {
        continuousRef.current = false;
        setContinuousVoice(false);
      }
    },
    [
      startFollowUpListening,
      sendMessage,
      busyRef,
      stored.groqKey,
      stored.vertexSaJson,
      stored.language,
      stored.tts,
      stored.ttsVoice,
      sendHeard,
      pushWarning,
      listeningRef,
      setStatus,
      liveTranscript,
    ],
  );

  useEffect(() => {
    if (!continuousVoice) return undefined;
    const renew = setInterval(() => { void acquireCaptureLease().catch(() => {
      bargeMonitorRef.current?.cancel();
      bargePendingRef.current?.resolve(null);
      bargeAvailableRef.current = false;
    }); }, 15_000);
    return () => {
      clearInterval(renew);
      void (async () => {
        micRef.current?.cancel();
        await stopTtsForCapture();
        if (!continuousRef.current) await releaseCaptureLease();
      })().catch(() => {});
    };
  }, [continuousVoice]);

  useEffect(() => {
    if (!continuousVoice || status !== "speaking" || !bargeAvailableRef.current) return undefined;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return undefined;
    let disposed = false;
    let monitor;
    const generation = listenGenerationRef.current;
    void import("../../brain/platform/bargeIn").then(({ BargeInCapture }) => {
      if (disposed || !continuousRef.current || generation !== listenGenerationRef.current) return;
      monitor = new BargeInCapture();
      bargeMonitorRef.current = monitor;
      let pending;
      void monitor.start({
        onStart: () => {
          if (!continuousRef.current || generation !== listenGenerationRef.current) { monitor.cancel(); return; }
          let resolve;
          const promise = new Promise(r => { resolve = r; });
          pending = { promise, resolve };
          bargePendingRef.current = pending;
          // Confirm native stop before any captured command can be submitted.
          pending.stopped = stopTtsForCapture().catch(() => false);
          void pending.stopped.then(stopped => {
            if (!stopped) { monitor.cancel(); pending.resolve(null); }
          });
        },
        onComplete: async blob => {
          const stopped = pending && await pending.stopped;
          if (stopped && continuousRef.current && generation === listenGenerationRef.current) pending.resolve(blob);
          else pending?.resolve(null);
          if (bargeMonitorRef.current === monitor) bargeMonitorRef.current = null;
        },
        onError: () => {
          pending?.resolve(null);
          if (bargeMonitorRef.current === monitor) bargeMonitorRef.current = null;
          if (!disposed && continuousRef.current) {
            bargeAvailableRef.current = false;
            pushWarning("قطع پاسخ با صدا در این دستگاه آماده نیست؛ حذف اکو تأیید نشد یا میکروفون قطع شد. از دکمهٔ توقف استفاده کنید.");
          }
        },
      });
    }).catch(() => { bargeAvailableRef.current = false; });
    return () => {
      disposed = true;
      // Keep an already triggered bounded capture through the speaking→idle edge.
      if (!monitor?.triggered) { monitor?.cancel(); if (bargeMonitorRef.current === monitor) bargeMonitorRef.current = null; }
    };
  }, [continuousVoice, status, pushWarning]);

  // Native barge-in: on the native wake path the main ASR owns the microphone, so the
  // renderer can't open a second BargeInCapture. The Kotlin AndroidBargeInMonitor holds
  // the VOICE_COMMUNICATION mic + hardware AEC/NS instead; while NEX speaks we ask it to
  // start and poll `companion state` for a confirmed barge. A confirmed barge stops
  // AudioTrack (stopTtsForCapture) and lets the loop return to LISTENING.
  useEffect(() => {
    if (!continuousVoice || status !== "speaking" || bargeAvailableRef.current) return undefined;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return undefined;
    if (!inTauri()) return undefined;
    let disposed = false;
    const generation = listenGenerationRef.current;
    let watcher = null;
    let invokeRef = null;
    let started = false;
    void import("@tauri-apps/api/core").then(async ({ invoke }) => {
      if (disposed) return;
      invokeRef = invoke;
      try {
        const reply = await invoke("plugin:phone|companion", { action: "barge", text: "start", kind: "fact" });
        started = Boolean(reply?.active);
      } catch { started = false; }
      if (!started || disposed) return;
      watcher = watchNativeBarge({
        state: () => invoke("plugin:phone|companion", { action: "state", text: "", kind: "fact" }),
        onBarge: () => {
          if (!continuousRef.current || generation !== listenGenerationRef.current) return;
          let resolve;
          const promise = new Promise(r => { resolve = r; });
          const pending = { promise, resolve };
          bargePendingRef.current = pending;
          pending.stopped = stopTtsForCapture().catch(() => false);
          void pending.stopped.then(() => pending.resolve(null));
        },
      });
    }).catch(() => {});
    return () => {
      disposed = true;
      watcher?.stop();
      if (started && invokeRef) void invokeRef("plugin:phone|companion", { action: "barge", text: "stop", kind: "fact" }).catch(() => {});
    };
  }, [continuousVoice, status]);

  // Error/silence exits also end the session; release the local model on every exit.
  useEffect(() => {
    if (!continuousVoice) {
      voskReleaseRef.current?.();
      voskReleaseRef.current = null;
    }
  }, [continuousVoice]);

  // startListen's auto-send timer needs finishListen, which is defined after it.
  useEffect(() => {
    finishListenRef.current = finishListen;
  }, [finishListen]);

  const stopContinuousVoice = useCallback(() => {
    if (!continuousRef.current) return;
    continuousRef.current = false;
    setContinuousVoice(false);
    transcriptionAbortRef.current?.abort();
    voskReleaseRef.current?.();
    voskReleaseRef.current = null;
    if (voiceTurnRef.current) turnAbortRef?.current?.abort();
    void cancelListen();
    webSpeechTTS.stop();
    if (!busyRef.current) setStatus("idle");
  }, [cancelListen, busyRef, setStatus, turnAbortRef]);

  const startContinuousVoice = useCallback(async (nativeWake = false) => {
    if (continuousRef.current || busyRef.current || listeningRef.current || listenStartingRef.current) return false;
    // A native wake handoff must open the recognizer even while the WebView is hidden
    // (screen off or locked): the microphone foreground service already heard the wake
    // and the native recognizer needs no visible page. Other (tap / assistant) starts
    // still require a visible page.
    if (!nativeWake && typeof document !== "undefined" && document.visibilityState === "hidden") return false;
    continuousRef.current = true;
    // One main ASR microphone only: don't start a parallel barge-in recorder in
    // a native wake conversation while the assistant is speaking.
    bargeAvailableRef.current = nativeWake !== true;
    setContinuousVoice(true);
    if (!(await startListen({ autoSend: true, nativeWake }))) {
      continuousRef.current = false;
      setContinuousVoice(false);
      await releaseCaptureLease().catch(() => {});
      return false;
    }
    return true;
  }, [busyRef, listeningRef, listenStartingRef, startListen]);

  // Privacy changes invalidate recording and any upload, even while a dialog is open.
  useEffect(() => {
    const changed = () => {
      transcriptionAbortRef.current?.abort();
      if (continuousRef.current) stopContinuousVoice();
      else void cancelListen();
      syncWakeWord(null);
      setPrivacyRevision((n) => n + 1);
    };
    if (typeof window === "undefined") return undefined;
    window.addEventListener(CLOUD_AUDIO_SETTINGS_CHANGED, changed);
    return () => window.removeEventListener(CLOUD_AUDIO_SETTINGS_CHANGED, changed);
  }, [cancelListen, stopContinuousVoice]);

  // Never continue recording when the app is backgrounded or the hook unmounts.
  useEffect(() => {
    const turnAbortController = turnAbortRef?.current;
    const generationAtSetup = listenGenerationRef.current;
    const generationRef = listenGenerationRef;
    const visibility = () => {
      if (document.visibilityState !== "hidden") return;
      if (continuousRef.current) stopContinuousVoice();
      else if (listeningRef.current || listenStartingRef.current || transcriptionAbortRef.current) {
        transcriptionAbortRef.current?.abort();
        void cancelListen();
        if (!busyRef.current) setStatus("idle");
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      continuousRef.current = false;
      transcriptionAbortRef.current?.abort();
      bargeMonitorRef.current?.cancel();
      bargePendingRef.current?.resolve(null);
      bargePendingRef.current = null;
      voskReleaseRef.current?.();
      voskReleaseRef.current = null;
      if (voiceTurnRef.current) turnAbortController?.abort();
      generationRef.current = Math.max(generationRef.current, generationAtSetup) + 1;
      clearTimeout(listenTimerRef.current);
      clearTimeout(followUpIdleTimerRef.current);
      followUpIdleTimerRef.current = undefined;
      if (listeningRef.current || listenStartingRef.current) {
        listeningRef.current = false;
        micRef.current?.cancel?.();
      }
    };
  }, [listeningRef, listenStartingRef, stopContinuousVoice, turnAbortRef, cancelListen, busyRef, setStatus]);

  // Tap-to-talk: tap to start; it sends when you stop talking, or on a second tap.
  const triggerListen = useCallback(() => {
    if (listeningRef.current) finishListen();
    else startListen({ autoSend: true });
  }, [startListen, finishListen, listeningRef]);

  // A voice request that comes while NEX is busy (the assistant button, "Hey Nex"):
  // a reply being spoken stops, so the request can be heard; a turn still working says
  // so, and the request is dropped, never queued. True once NEX is free to listen.
  const freeToListen = useCallback(async () => {
    webSpeechTTS.stop(); // over a spoken reply: stop talking and listen
    if (busyRef.current) await new Promise((resolve) => setTimeout(resolve, 200));
    if (busyRef.current) pushWarning(BUSY_WARNING);
    return !busyRef.current;
  }, [busyRef, pushWarning]);

  // The phone's assistant button (AssistInbox.kt): NEX comes forward already listening,
  // as a sheet over the app the user was in (`assistCompact`). The sheet is polled from
  // the first frame; the press waits for the Keystore keys, or a cold start would say
  // there's no voice key. Native drops a press after 20 s, and so does this.
  const [assistCompact, setAssistCompact] = useState(false);
  const assistPressRef = useRef(0);
  useEffect(() => {
    const tick = async () => {
      // Native leaves the sheet whenever NEX leaves the screen (MainActivity.onStop).
      if (document.visibilityState !== "visible") return setAssistCompact(false);
      const { pressed, compact } = await pollAssist();
      setAssistCompact(compact);
      if (pressed) assistPressRef.current = Date.now();
      if (!assistPressRef.current || !secretsReady || !brainRef.current) return;
      const fresh = Date.now() - assistPressRef.current < 20_000;
      assistPressRef.current = 0;
      if (!fresh) return;
      if (await freeToListen()) void startListen({ autoSend: true });
    };
    void tick();
    const id = setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [secretsReady, startListen, freeToListen, brainRef]);

  // Leave the sheet: `full` opens the whole app, otherwise back to the app it covered.
  const leaveAssist = useCallback(async (full = false) => {
    setAssistCompact(await closeAssist(full));
  }, []);

  // ── "Hey Nex" wake word (on-device openWakeWord via tauri-plugin-phone) ──
  // Runs whenever the toggle is on and a transcription credential exists. The
  // native engine listens locally for free; on detection we record the command,
  // transcribe it (Groq Whisper or Vertex Chirp) and hand it to the brain.
  const [wakeTriggered, setWakeTriggered] = useState(0);
  // Set inside the wake sync effect: delivers one wake command through the same
  // sendHeard/continuation path the clip flow uses. onNativeWake reaches it by ref.
  const deliverWakeRef = useRef(null);
  const nativeWakeResultRef = useRef(null);
  const processedWakeSeqRef = useRef(new Set());
  const nativeWakeSeqRef = useRef(0);

  // Native streaming callbacks drive provisional transcript text and a low-cost RMS pulse.
  // Finals replace interim text; the recognizer remains the source of truth for submission.
  useEffect(() => {
    if (!inTauri()) return undefined;
    let disposed = false;
    const stops = [];
    void import("@tauri-apps/api/core").then(async ({ addPluginListener }) => {
      const register = async (event, handler) => {
        const stop = await addPluginListener("phone", event, handler);
        if (disposed) stop();
        else stops.push(stop);
      };
      await register("nex:stt_interim", payload => {
        if (disposed) return;
        const interim = typeof payload?.interimText === "string" ? payload.interimText : "";
        if (interim) {
          followUpSpeechSeenRef.current = true;
          clearTimeout(followUpIdleTimerRef.current);
          followUpIdleTimerRef.current = undefined;
        }
        setLiveTranscript(interim);
        setLiveTranscriptInterim(Boolean(interim));
      });
      await register("nex:stt_final", payload => {
        if (disposed) return;
        const finalText = typeof payload?.finalText === "string" ? payload.finalText : "";
        if (finalText) {
          followUpSpeechSeenRef.current = true;
          clearTimeout(followUpIdleTimerRef.current);
          followUpIdleTimerRef.current = undefined;
          setLiveTranscript(finalText);
        }
        setLiveTranscriptInterim(false);
        if (continuousRef.current) setStatus("thinking");
      });
      await register("nex:audio_level", payload => {
        if (disposed) return;
        const rms = Number(payload?.rms);
        // SpeechRecognizer reports dBFS-like RMS; normalize with bounded UI updates.
        setAudioLevel(Number.isFinite(rms) ? Math.max(0, Math.min(1, (rms + 12) / 36)) : 0);
      });
    }).catch(() => {});
    return () => { disposed = true; stops.forEach(stop => stop()); };
  }, [setStatus]);

  // Native STT completion is pushed immediately as well as retained for polling. The
  // sequence de-duplication below makes either delivery order safe.
  useEffect(() => {
    if (!inTauri()) return undefined;
    let disposed = false;
    let unlisten = () => {};
    void import("@tauri-apps/api/core")
      .then(({ addPluginListener }) => addPluginListener("phone", "native-speech-finished", (state) => {
        if (!disposed && state?.done === true && String(state?.id || "").startsWith("wake-"))
          void nativeWakeResultRef.current?.(state);
      }))
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {}); // Polling remains the durable fallback if event setup fails.
    return () => {
      disposed = true;
      unlisten();
    };
  }, []);
  // Route pushed native wake finals into the same request-scoped wake handler as
  // durable polling. This preserves the native conversation lease and continuation.
  useEffect(() => {
    if (!inTauri()) return undefined;
    let disposed = false;
    let unlisten = () => {};
    const seen = new Set();
    const handleResult = async (payload) => {
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      const id = typeof payload?.id === "string" ? payload.id : "";
      // Only wake-originated native results use this event for handoff. Manual native
      // recordings are owned and finalized by NativeMicRecorder's request-scoped poll.
      if (disposed || !text || !id.startsWith("wake-")) return;
      const seq = Number(payload?.seq) || Number(id.slice(5)) || 0;
      const key = `wake:${seq}:${id}`;
      if (seen.has(key) || (seq > 0 && processedWakeSeqRef.current.has(seq))) return;
      seen.add(key);
      if (seen.size > 256) seen.delete(seen.values().next().value);
      // Funnel push delivery through the same acknowledgement, conversation lease,
      // TTS completion and follow-up path as durable wake polling. Never sendMessage
      // directly here: that bypass used to terminate the conversation after turn one.
      await nativeWakeResultRef.current?.({ ...payload, id, seq, text, done: true, ok: true });
    };
    const onWindowResult = (event) => { void handleResult(event.detail); };
    window.addEventListener("native-speech-result", onWindowResult);
    void import("@tauri-apps/api/core")
      .then(({ addPluginListener }) => addPluginListener("phone", "native-speech-result", handleResult))
      .then((stop) => { if (disposed) stop(); else unlisten = stop; })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten();
      window.removeEventListener("native-speech-result", onWindowResult);
    };
  }, []);
  useEffect(() => {
    const handleWakeAutoCommand = (event) => {
      const detail = event?.detail;
      const seq = Number(detail?.seq) || 0;
      const text = typeof detail?.text === "string" ? detail.text.trim() : "";
      if (!text) return;
      const deliver = async () => {
        if (!deliverWakeRef.current) { setTimeout(deliver, 150); return; }
        if (seq > 0 && processedWakeSeqRef.current.has(seq)) {
          window.__NEX_WAKE_AUTO_ACKED = seq;
          return;
        }
        if (seq > 0) processedWakeSeqRef.current.add(seq);
        try {
          await deliverWakeRef.current(text, { heardAt: Date.now(), transcribedAt: Date.now() });
          if (seq > 0) window.__NEX_WAKE_AUTO_ACKED = seq;
        } catch (error) {
          if (seq > 0) processedWakeSeqRef.current.delete(seq);
          pushWarning("فرمان بیدارباش پس از بازگشت برنامه اجرا نشد: " + (error?.message || error));
        }
      };
      void deliver();
    };
    window.addEventListener("nex-wake-auto-command", handleWakeAutoCommand);
    const pending = window.__NEX_WAKE_AUTO_COMMAND;
    if (pending) handleWakeAutoCommand({ detail: pending });
    return () => window.removeEventListener("nex-wake-auto-command", handleWakeAutoCommand);
  }, [pushWarning]);
  const alwaysOn = stored.wakeWord !== false; // default ON once a key exists
  // The wake singleton keeps the callbacks it was started with, so it reaches these
  // through a ref that always holds the current ones.
  const wakeHandlersRef = useRef(null);
  useEffect(() => {
    wakeHandlersRef.current = { sendHeard, freeToListen, startContinuousVoice, startFollowUpListening };
  }, [sendHeard, freeToListen, startContinuousVoice, startFollowUpListening]);
  const setAlwaysOnMode = useCallback(
    (on) => {
      setStored((prev) => {
        const next = { ...prev, wakeWord: Boolean(on) };
        saveStored(next);
        return next;
      });
    },
    [setStored],
  );

  useEffect(() => {
    // Secure hydration is asynchronous on a cold launch/update. An empty initial
    // React snapshot is not proof of a deleted key: do not shut down the singleton.
    if (!secretsReady) return undefined;
    const groqKey = (stored.groqKey || "").trim();
    const saJson = (stored.vertexSaJson || "").trim();
    // Hand the desired state to the app-global singleton (brain/platform/wakeword).
    // We deliberately do NOT create/destroy the engine here or tear it down on
    // cleanup: the wake engine is an Android foreground service meant to outlive the
    // React tree, and coupling it to this effect's mount/unmount was the actual bug
    // (StrictMode + rapid startup re-renders tore its async native boot down
    // mid-flight, so start_wake_word never dispatched). syncWakeWord() is idempotent
    // by config signature — calling it every render is fine — and turns the engine
    // off itself when the toggle/keys go away (opts=null below).
    // A wake-originated turn returns microphone ownership to the native wake service
    // after reply playback; only a cut-off joiner keeps the foreground mic for its tail.
    const deliverWakeCommand = async (text, heard, onDeliverySettled) => {
      let deliverySettled = false;
      const reportDelivery = (ok) => {
        if (deliverySettled) return;
        deliverySettled = true;
        onDeliverySettled?.(ok);
      };
      setLiveTranscript(text);
      // Hidden WebViews never open a foreground conversation microphone.
      const foreground = typeof document !== "undefined" && document.visibilityState === "visible";
      const generation = listenGenerationRef.current;
      if (foreground) {
        continuousRef.current = true;
        bargeAvailableRef.current = true;
        setContinuousVoice(true);
      }
      // Reserve the app mic while this reply is prepared. TTS completion asks the
      // service to resume; releasing this lease below completes that handoff.
      let commandDelivered = false;
      const captureLease = foreground
        ? acquireCaptureLease().then(() => true, (error) => {
            pushWarning("میکروفون مکالمه آماده نشد؛ پاسخ همین فرمان ادامه پیدا می‌کند: " + (error?.message || error));
            return false;
          })
        : Promise.resolve(false);
      try {
        if (generation !== listenGenerationRef.current) {
          emitWakeDiagnosticToast("[WAKE 4] Dropped: listen generation changed");
          if (foreground) void captureLease.then((ready) => ready && releaseCaptureLease()).catch(() => {});
          reportDelivery(false);
          return false;
        }
        const chatHandlerAvailable = typeof wakeHandlersRef.current?.sendHeard === "function";
        if (!chatHandlerAvailable) {
          emitWakeDiagnosticToast("[WAKE 4] Dropped: chat handler unavailable");
        }
        try {
          if (!chatHandlerAvailable) throw new Error("Wake command delivery handler is unavailable.");
          const accepted = await wakeHandlersRef.current.sendHeard(text, heard, true);
          commandDelivered = accepted !== false;
          emitWakeDiagnosticToast(commandDelivered
            ? "[WAKE 4] Command delivered to chat"
            : "[WAKE 4] Dropped: chat busy, command not accepted");
        } catch (error) {
          emitWakeDiagnosticToast("[WAKE 4] Dropped: chat handler rejected command");
          if (!bargePendingRef.current) throw error;
        }
        const captureReady = await captureLease;
        reportDelivery(commandDelivered); // resolves after sendMessage settles: for a spoken reply that is after its playback completes (useChatTurns), not at ACK
        if (foreground && !captureReady) {
          continuousRef.current = false;
          setContinuousVoice(false);
          return;
        }
        if (!continuousRef.current || generation !== listenGenerationRef.current) {
          if (foreground && captureReady) void releaseCaptureLease().catch(() => {});
          return;
        }
        const pending = bargePendingRef.current;
        if (pending) {
          const blob = await pending.promise;
          if (bargePendingRef.current === pending) bargePendingRef.current = null;
          if (!continuousRef.current || generation !== listenGenerationRef.current) return;
          if (blob) {
            await finishListenRef.current?.({ auto: true, providedBlob: blob, end: { heard: true, silenceMs: 1000 } });
            return;
          }
        }
        // sendHeard can already open a recorder for a cut-off joiner. Otherwise hold
        // the conversation lease through reply playback, then reopen STT immediately
        // after the awaited native completion barrier. Do not return to wake-word mode here.
        if (foreground && continuousRef.current && generation === listenGenerationRef.current && !listeningRef.current) {
          if (!(await wakeHandlersRef.current?.startFollowUpListening?.())) {
            continuousRef.current = false;
            setContinuousVoice(false);
            await releaseCaptureLease();
          }
        }
        reportDelivery(commandDelivered);
        return commandDelivered;
      } catch (error) {
        reportDelivery(false);
        console.warn("Wake reply delivery failed; retaining the listening session.", error);
        if (foreground && continuousRef.current && generation === listenGenerationRef.current) {
          await new Promise(resolve => setTimeout(resolve, 150));
          if (continuousRef.current && generation === listenGenerationRef.current) {
            // Keep the session only if its follow-up mic actually reopens. Otherwise end it
            // here, as the success path below does, so the conversation lease is released
            // instead of being renewed forever by the continuous-voice interval.
            if (!(await wakeHandlersRef.current?.startFollowUpListening?.())) {
              continuousRef.current = false;
              setContinuousVoice(false);
              await releaseCaptureLease().catch(() => {});
            }
          }
        }
        return false;
      }
    };
    deliverWakeRef.current = deliverWakeCommand;
    const wanted =
      alwaysOn
        ? {
            groqKey,
            // Retained observer for legacy already-running sessions only. New wake
            // commands arrive as AudioRecord PCM clips and use the transcribe callback below.
            onNativeWake: async (native) => {
              const nativeText = typeof native?.text === "string" ? native.text.trim() : "";
              const completedWithText = native?.done === true && nativeText.length > 0;
              // The completed Android recognizer owns the last microphone session. Clear
              // stale JS flags before dispatch so neither push nor polling loses its final.
              if (completedWithText) {
                // The native wake STT result is the active turn's authoritative input.
                // Clear stale capture/turn flags before sendHeard -> sendMessage, whose
                // ordinary busy guard would otherwise silently discard this transcript.
                busyRef.current = false;
                listeningRef.current = false;
                listenStartingRef.current = false;
              } else if (busyRef.current || listeningRef.current || listenStartingRef.current) {
                return false;
              }
              const seq = Number(native?.seq) || 0;
              if (seq > 0 && nativeWakeSeqRef.current !== seq) {
                nativeWakeSeqRef.current = seq;
                setWakeTriggered(n => n + 1);
              }
              if (!native || native.done !== true) {
                if (native?.partial) setLiveTranscript(native.partial);
                if (native?.listening) setStatus("listening");
                return false; // Keep polling; native recording is already underway.
              }
              if (seq > 0 && processedWakeSeqRef.current.has(seq)) return true;
              const recognized = (stored.language || "fa") === "fa"
                ? normalizePersianTranscript(nativeText)
                : nativeText;
              if (seq > 0) processedWakeSeqRef.current.add(seq);
              // Acknowledge the completed wake on Android before delivering the turn. This
              // clears pendingNativeSpeechId/handoffPending and releases the native STT lease;
              // if this IPC fails, retained polling remains available and can retry delivery.
              if (inTauri()) {
                try {
                  const { invoke } = await import("@tauri-apps/api/core");
                  await invoke("plugin:phone|native_speech", {
                    action: "cancel", id: `wake-${seq}`, language: stored.language || "fa", audio: "",
                  });
                } catch {
                  if (seq > 0) processedWakeSeqRef.current.delete(seq);
                }
              }
              if (native.error && !recognized) throw new Error(native.error);
              if (!recognized || isNoiseTranscript(recognized)) return true;
              setStatus("thinking");
              await deliverWakeRef.current?.(recognized, { heardAt: Date.now(), transcribedAt: Date.now() });
              return true;
            },
            vertexSaJson: saJson,
            transcribe: async (blob, o) => {
              const selection = await loadSttSelection();
              const offlineEnabled = import.meta.env.VITE_VOSK_OFFLINE === "1";
              if (selection.experimentalEnabled && selection.provider === "vosk" && offlineEnabled) {
                emitWakeDiagnosticToast("[WAKE 2] STT started: Vosk offline");
                const { transcribeVoskOffline } = await import("../../brain/platform/voskOffline");
                return transcribeVoskOffline(blob, o?.signal);
              }
              try {
                const provider = await getCloudAudioProvider();
                emitWakeDiagnosticToast(`[WAKE 2] STT started: ${provider || "unselected provider"}`);
                return await transcribe(blob, {
                  groqKey, vertexSaJson: saJson, language: stored.language,
                  allowNativeFallback: false, ...o,
                });
              } catch (error) {
                if (!offlineEnabled || o?.signal?.aborted) throw error;
                const { transcribeVoskOffline } = await import("../../brain/platform/voskOffline");
                return transcribeVoskOffline(blob, o?.signal);
              }
            },
            isBusy: () => busyRef.current || listeningRef.current,
            // While the tap-to-talk mic is open it is already recording what's said.
            onBusy: async () =>
              !listeningRef.current &&
              !listenStartingRef.current &&
              Boolean(await wakeHandlersRef.current?.freeToListen()) &&
              !listeningRef.current,
            onStatus: (s) => {
              if (s === "listening" || s === "thinking") setStatus(s);
              else setStatus((cur) => (cur === "listening" || cur === "thinking" ? "idle" : cur));
            },
            onCommand: (text, heard) => {
              setWakeTriggered((n) => n + 1);
              return new Promise((resolve) => {
                void deliverWakeCommand(text, heard, resolve);
              });
            },
            deferRearm: () => Boolean(continuousRef.current && !listeningRef.current),
            onError: (msg) => pushWarning(`Wake word: ${msg}`),
            onFatal: (msg) => pushWarning(`“Hey Nex” stopped: ${msg}`),
          }
        : null;
    nativeWakeResultRef.current = wanted?.onNativeWake || null;
    let current = true;
    if (!wanted) {
      syncWakeWord(null);
      if (alwaysOn) pushWarning("بیدارباش غیرفعال است: کلید Groq یا حساب Vertex برای تبدیل گفتار تنظیم نشده است. تنظیمات صدا را بررسی کنید.");
    }
    else void (async () => {
      try {
        const selection = await loadSttSelection();
        const offlineReady = selection.experimentalEnabled && selection.provider === "vosk" && import.meta.env.VITE_VOSK_OFFLINE === "1";
        const provider = offlineReady ? "vosk" : await requireCloudAudioReady({ groqKey, vertexSaJson: saJson });
        if (!current) return;
        if (provider === "android") throw new Error("System recognition is disabled in the independent wake path.");
        if (provider !== "vosk" && !groqKey && !saJson) {
          syncWakeWord(null);
          pushWarning("بیدارباش غیرفعال است: کلید Groq یا حساب Vertex برای تبدیل گفتار تنظیم نشده است. تنظیمات صدا را بررسی کنید.");
          return;
        }
        const permission = await ensureMicrophonePermission();
        if (!current) return;
        if (!permission.ok) {
          syncWakeWord(null);
          pushWarning(permission.summary || "Microphone permission is required.");
          return;
        }
        // On Android this only starts/polls PhonePlugin's native microphone FGS;
        // WakeWordListener deliberately does not open a WebAudio/getUserMedia stream.
        syncWakeWord(wanted);
      } catch {
        if (current) {
          syncWakeWord(null);
          pushWarning("بیدارباش آماده نیست: ارائه‌دهندهٔ تبدیل گفتار، کلید و رضایت ارسال صدا را در تنظیمات بررسی کنید.");
        }
      }
    })();
    return () => { current = false; }; // singleton owns native lifecycle
  }, [
    startListen,
    privacyRevision,
    secretsReady,
    alwaysOn,
    stored.groqKey,
    stored.vertexSaJson,
    stored.language,
    pushWarning,
    busyRef,
    listeningRef,
    listenStartingRef,
    setStatus,
  ]);

  return {
    startListen,
    cancelListen,
    finishListen,
    triggerListen,
    continuousVoice,
    liveTranscript,
    liveTranscriptInterim,
    audioLevel,
    startFollowUpListening,
    startContinuousVoice,
    stopContinuousVoice,
    assistCompact,
    leaveAssist,
    wakeTriggered,
    alwaysOn,
    setAlwaysOnMode,
  };
}
