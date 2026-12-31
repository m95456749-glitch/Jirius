/* Turns: everything that puts a request in front of the in-app brain and shows its
 * reply in the chat — typed or spoken (`sendMessage`), attachments (`sendUpload`),
 * quick actions, saved-workflow checks/resumes, and commands the paired PC sends
 * (`phone.command`). One turn at a time, gated by the shared `busyRef`. Also the
 * modes that shape the next turn: PC command mode, the picked agent, "search the web". */

import { useCallback, useEffect, useRef, useState } from "react";
import { WorkflowJournal } from "../../brain/workflow";
import { webSpeechTTS } from "../../brain/platform/webspeech";
import { markLatency, finishLatencyTrace } from "../../brain/platform/latencyTrace";
import { timingLine } from "../../brain/turnTiming";
import { fileKind, PDF_CAP, textFile } from "../../brain/attachments";
import { publicChatError } from "../useChatActivity";
import { fileBase64, shrinkToJpeg } from "./media";
import { PC_COMMAND_WAIT_MS, settleOrStop } from "./shared";
import { CompanionMemoryStore } from "../../brain/conversation/longTermMemory";
import { makeKV } from "../../brain/memory/store";

/** Track W: wake the queued-utterance drain when a busy turn ends (event-driven; no timer). */
function notifyTurnIdle(turnIdleRef) {
  for (const listener of [...(turnIdleRef?.current ?? [])]) {
    try { listener(); } catch { /* a drain failure must not affect turn cleanup */ }
  }
}

export function useChatTurns({
  turnIdleRef,
  brainRef,
  busyRef,
  userInteractedRef,
  mutedRef,
  voiceMarksRef,
  companionNoteRef,
  phoneTaskStopRef,
  turnAbortRef,
  storedRef,
  pcRef,
  pcCommandRef,
  setStatus,
  beginChat,
  pushWarning,
  sendConfig,
}) {
  // While the Remote Desktop live view is open, every command (typed OR spoken)
  // is meant for the PC on screen — so it goes STRAIGHT to the desktop's own
  // NEX as a task, bypassing the phone brain's routing entirely. The phone
  // LLM deciding whether to forward was exactly how "open Windows Explorer"
  // got a "web-based tasks only" refusal: the desktop can do it, the phone
  // model just never handed it over. A mode flag, not a prop, so the mic
  // transcription path routes identically to the text bar.
  const pcCommandModeRef = useRef(false);
  const setPcCommandMode = useCallback((on) => {
    pcCommandModeRef.current = Boolean(on);
  }, []);

  // The agent row (brain/agents.ts): the picked agent gets what the user types or says
  // while agent mode is on. Not saved — a restart is back on Auto. Composed turns (a
  // routine run, a photo, a shared link: the ones with a `display`) stay with Auto.
  const [activeAgent, setActiveAgent] = useState("auto");
  const activeAgentRef = useRef("auto");

  // `display` is what the user's bubble shows when it isn't what the brain gets — a
  // routine run sends its steps but reads "Run bedtime". It's saved with the turn.
  // `photo` is a JPEG data URL the user attached (see sendUpload). `action` is an already
  // decided tool call (a shared link): it goes to dispatch with no model turn.
  // The last few requests' timings (brain/turnTiming.ts), shown in the Tasks sheet.
  const [turnTimings, setTurnTimings] = useState([]);
  // The home bar's "Search the web": it applies to the next request, typed or spoken, and
  // then switches itself off. The brain is asked in so many words (which also offers it
  // web_search); the user's bubble shows only what they said.
  const [searchNext, setSearchNextState] = useState(false);
  const searchNextRef = useRef(false);
  const setSearchNext = useCallback((on) => {
    searchNextRef.current = Boolean(on);
    setSearchNextState(Boolean(on));
  }, []);
  const sendMessage = useCallback(
    async (text, display, photo, targetPc = false, action, file) => {
      let t = (text || "").trim();
      const voice = voiceMarksRef.current;
      voiceMarksRef.current = null;
      const spokenCue = companionNoteRef?.current || "";
      if (companionNoteRef) companionNoteRef.current = null;
      if (!t) return;
      // Refused, not accepted: the caller (wake delivery) must not report success.
      if (busyRef.current || !brainRef.current) return false;
      // Only a plain request: a routine run, a photo or a shared link has its own display.
      if (searchNextRef.current && !display && !action) {
        display = t;
        t = `Search the web for this: ${t}`;
        setSearchNext(false);
      }
      const sentAt = Date.now();
      phoneTaskStopRef.current = false;
      // This turn's own STOP (useTaskStops fires it): it cancels the model call in flight,
      // and the turn runs nothing new after it.
      const stop = new AbortController();
      turnAbortRef.current = stop;
      userInteractedRef.current = true;
      busyRef.current = true;
      setStatus("thinking");
      const onPc = !action && (targetPc || pcCommandModeRef.current);
      const spec =
        action || (onPc ? { type: "pc_task", goal: t, kind: "auto", picked: true } : null);
      // History keeps that a file was attached, never what it said (attachments.ts).
      let chat;
      try {
      chat = await beginChat(
        file ? `${t} [file attached: ${file.name}]` : t,
        display || (onPc ? `💻 On your PC: ${t}` : undefined),
        photo,
      );
      } catch (error) {
        if (turnAbortRef.current === stop) turnAbortRef.current = null;
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
        pushWarning(publicChatError(error));
        if (voice) throw error;
        return false;
      }
      const displayReply = async (text) => {
        if (!chat.showReply) { await chat.finish(text); return; }
        chat.showReply(text); // synchronous React update; no artificial typing timer
        void chat.finish(text).catch(() => pushWarning("پاسخ نمایش داده شد، اما ذخیرهٔ تاریخچه ناموفق بود."));
      };
      let spoken;
      let approvedReply;
      const request = { ...chat.request, signal: stop.signal };
      // Compact local companion memory for a spoken turn: durable facts the user shared
      // earlier, ranked for this request. Empty when nothing is stored or off-device.
      let companionNote = spokenCue;
      if (voice) {
        try {
          const store = new CompanionMemoryStore(makeKV());
          const memoryBlock = store.context(t, Date.now());
          companionNote = [memoryBlock, companionNote].filter(Boolean).join("\n\n");
        } catch { /* memory is best-effort; a turn never fails on it */ }
      }
      // Prepare the separately consented bridge alongside the model. Voice mode
      // streams tool-free prose; actions retain the final approved-answer gate.
      const initialSpeechConfig = storedRef.current;
      let firstAudioBreadcrumbLogged = false;
      const onFirstAudio = (at) => {
        if (!voice || firstAudioBreadcrumbLogged) return;
        firstAudioBreadcrumbLogged = true;
        // Native status-poll observation is a lower-precision proxy for DAC start;
        // protected Kotlin internals do not expose the actual AudioTrack write edge.
        markLatency("dac_first_write");
        // The trace closes at real playback end (below), not at first audio, so playback_end is kept.
        const sttMs = Number.isFinite(voice.transcribedAt) && Number.isFinite(voice.heardAt)
          ? Math.max(0, voice.transcribedAt - voice.heardAt) : null;
        // The streaming route overlaps model generation and Edge synthesis. Report the
        // observable end-to-first-audio interval honestly instead of inventing a split.
        const afterSendMs = Math.max(0, at - sentAt);
        console.info(`[NEX: T stt=${sttMs ?? "n/a"}ms firstAudioAfterSend=${afterSendMs}ms]`);
      };
      const preparedOptions = {
        engine: "edge",
        liveDeltas: Boolean(voice),
        language: initialSpeechConfig.language === "en" ? "en" : "fa",
        voice: initialSpeechConfig.ttsVoice,
        onFirstAudio,
      };
      const preparedEdge = !mutedRef.current && initialSpeechConfig.tts === "edge" && !stop.signal.aborted
        ? webSpeechTTS.beginStream(preparedOptions, stop.signal).catch(() => null)
        : Promise.resolve(null);
      let preparationUsed = false;
      let earlyStarted = false;
      let earlyPlayback;
      let deltaWrites = Promise.resolve();
      const pushDelta = (delta) => {
        if (!voice || stop.signal.aborted || mutedRef.current) return;
        markLatency("llm_first_delta");
        deltaWrites = deltaWrites.then(async () => {
          const stream = await preparedEdge;
          if (!stream || stop.signal.aborted || mutedRef.current) return;
          preparationUsed = true;
          stream.push?.(delta);
          setStatus("speaking");
        }).catch(() => {});
      };
      const approve = (text) => {
        approvedReply = text;
        if (!voice || !chat.showReply || earlyPlayback || stop.signal.aborted || mutedRef.current) return;
        earlyPlayback = (async () => {
          await deltaWrites;
          const stream = await preparedEdge;
          const config = storedRef.current;
          if (!stream || stop.signal.aborted || mutedRef.current || config.tts !== "edge" ||
              config.ttsVoice !== preparedOptions.voice ||
              (config.language === "en" ? "en" : "fa") !== preparedOptions.language) return;
          chat.showReply(text);
          earlyStarted = true;
          preparationUsed = true;
          setStatus("speaking");
          try { await stream.finish(text); }
          catch (error) { await stream.cancel(); throw error; }
        })().then(() => ({}), error => ({ error })); // observe errors immediately
      };
      try {
        // The user may stop while beginChat persists the user message. Do not
        // start an action/model request after that asynchronous boundary.
        markLatency("llm_req");
        const work = stop.signal.aborted ? Promise.resolve("Stopped.") : spec
          ? brainRef.current
              .executeAction(spec, request)
              .then((result) => result.summary || "No confirmation came back.")
          : brainRef.current.ask(
              t,
              display,
              photo ? [photo.slice(photo.indexOf(",") + 1)] : undefined,
              storedRef.current.agentMode === true && !display ? activeAgentRef.current : "auto",
              { ...request,
                ...(!mutedRef.current && storedRef.current.tts === "edge" ? {
                  onReplyDelta: pushDelta,
                  onReplyStreamReset: () => { void preparedEdge.then(stream => stream?.reset()); },
                  onReplyApproved: approve,
                } : {}),
                ...(voice ? { spoken: true } : {}),
                ...(companionNote ? { companionNote } : {}),
                ...(file ? { file } : {}) },
            );
        const out = await settleOrStop(work, stop.signal);
        markLatency("llm_done");
        if (out.stopped) work.catch(() => {}); // still winding down; its answer is dropped
        spoken = out.stopped ? "Stopped." : out.value;
        await displayReply(spoken);
      } catch (err) {
        await deltaWrites;
        await (await preparedEdge)?.cancel();
        spoken = stop.signal.aborted ? "Stopped." : publicChatError(err);
        await displayReply(spoken);
      }
      if (earlyPlayback && (stop.signal.aborted || approvedReply !== spoken)) {
        await (await preparedEdge)?.cancel();
      }
      const answeredAt = Date.now();
      // A stopped turn is not read out: STOP means quiet.
      const speaks = !mutedRef.current && Boolean(spoken) && !stop.signal.aborted;
      try {
        // Speech first: the timing line reads the whole journal, and the answer shouldn't
        // wait on diagnostics.
        const speakingAt = speaks ? Date.now() : undefined;
        let speech;
        if (speaks) {
          setStatus("speaking");
          const speechConfig = storedRef.current;
          const speechOptions = {
            engine: speechConfig.tts === "gemini" || speechConfig.tts === "edge" ? speechConfig.tts : "android",
            apiKey: speechConfig.geminiKey,
            language: speechConfig.language === "en" ? "en" : "fa",
            voice: speechConfig.ttsVoice,
            onFirstAudio,
          };
          speech = (async () => {
            const prepared = await preparedEdge;
            if (earlyPlayback) {
              const early = await earlyPlayback;
              if (earlyStarted) {
                if (early.error) throw early.error;
                return; // same approved answer already streamed; never replay it
              }
            }
            const sameSettings = speechOptions.engine === "edge" &&
              speechOptions.language === preparedOptions.language &&
              speechOptions.voice === preparedOptions.voice;
            const stream = approvedReply === spoken && sameSettings ? prepared : null;
            preparationUsed = Boolean(stream);
            if (prepared && !stream) await prepared.cancel();
            if (stop.signal.aborted || mutedRef.current) {
              await stream?.cancel();
              return;
            }
            if (!stream) return webSpeechTTS.speak(spoken, speechOptions);
            try {
              await stream.finish(spoken);
            } catch (error) {
              const audioWasDispatched = typeof stream.hasDispatched === "function"
                ? stream.hasDispatched()
                : true; // unknown stream state is treated conservatively as potentially audible
              await stream.cancel();
              if (stop.signal.aborted) return;
              if (voice || audioWasDispatched) throw error; // never replay partly dispatched audio
              // Existing speak owns consent-aware fallback, but only before any audio dispatch.
              return webSpeechTTS.speak(spoken, speechOptions);
            }
          })();
        }
        try {
          // The request's own journal run carries its model/tool/review split.
          const run = new WorkflowJournal()
            .list()
            .filter((r) => (r.metrics?.started_at_ms ?? 0) >= sentAt)
            .sort((a, b) => a.metrics.started_at_ms - b.metrics.started_at_ms)[0];
          const line = timingLine(
            { ...voice, text: t, sentAt, answeredAt, speakingAt },
            run?.metrics,
          );
          setTurnTimings((prev) => [...prev, line].slice(-8));
        } catch {
          /* Timing is diagnostics only. */
        }
        let speechFailed = null;
        try {
          await speech;
        } catch (error) {
          speechFailed = error;
          if (voice) throw error; // foreground voice session must stop rather than re-open silently
          pushWarning("Speech playback failed: " + (error?.message || error));
        } finally {
          // Diagnostics only: close the per-turn trace when this turn's speech really ends.
          if (speech) {
            markLatency("playback_end");
            finishLatencyTrace(true, speechFailed ? { outcome: "tts_error", errorCode: "tts_playback_error" } : {});
          }
        }
      } finally {
        if (!preparationUsed) await (await preparedEdge)?.cancel();
        if (turnAbortRef.current === stop) turnAbortRef.current = null;
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
      }
    },
    [
      turnIdleRef,
      beginChat,
      setSearchNext,
      voiceMarksRef,
      companionNoteRef,
      busyRef,
      brainRef,
      phoneTaskStopRef,
      turnAbortRef,
      userInteractedRef,
      setStatus,
      storedRef,
      mutedRef,
      pushWarning,
    ],
  );

  const checkWorkflowTask = useCallback(
    async (task) => {
      if (busyRef.current || !brainRef.current)
        throw new Error("Wait for the current task to finish.");
      busyRef.current = true;
      try {
        return await brainRef.current.checkWorkflow(task.workflowId);
      } finally {
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
      }
    },
    [turnIdleRef, busyRef, brainRef],
  );

  const resumeWorkflowTask = useCallback(
    async (task, token) => {
      if (busyRef.current || !brainRef.current)
        throw new Error("Wait for the current task to finish.");
      busyRef.current = true;
      phoneTaskStopRef.current = false;
      const stop = new AbortController();
      turnAbortRef.current = stop;
      setStatus("thinking");
      let chat;
      try {
        chat = await beginChat(`Continue saved task: ${task.goal}`);
      } catch (error) {
        if (turnAbortRef.current === stop) turnAbortRef.current = null;
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
        throw error;
      }
      try {
        const reply = await brainRef.current.resumeWorkflow(task.workflowId, token, {
          ...chat.request,
          signal: stop.signal,
        });
        await chat.finish(reply);
        return reply;
      } catch (error) {
        await chat.finish(publicChatError(error));
        throw new Error(publicChatError(error), { cause: error });
      } finally {
        if (turnAbortRef.current === stop) turnAbortRef.current = null;
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
      }
    },
    [turnIdleRef, beginChat, busyRef, brainRef, phoneTaskStopRef, turnAbortRef, setStatus],
  );

  // ── Commands from the paired PC (desktop phone_link.py) ────────────────────────
  // "Set an alarm on my phone", said at the PC or sent to it on WhatsApp — maybe from
  // someone else's phone the user allowed. The link already proved it's the paired PC
  // (pc.ts verifies every host message). It runs as a turn limited to FROM_PC_TOOLS and
  // is shown in the chat; the answer goes back on the same link, `ok` from the tools'
  // own results. Not spoken: nobody may be holding the phone.
  const pcCommandsSeenRef = useRef(new Set());
  const runPcCommand = useCallback(
    async (data) => {
      const pc = pcRef.current;
      const id = typeof data?.id === "string" ? data.id.slice(0, 64) : "";
      const text = typeof data?.text === "string" ? data.text.trim().slice(0, 500) : "";
      if (!pc || !id || !text || pcCommandsSeenRef.current.has(id)) return;
      pcCommandsSeenRef.current.add(id);
      const answer = (ok, reply) => void pc.signalConfirmed("phone.result", { id, ok, reply });
      if (storedRef.current?.pcCommands === false) {
        answer(
          false,
          "This phone is set not to take requests from the PC (Settings ▸ PC & WhatsApp).",
        );
        return;
      }
      // One turn at a time: give one in progress a little while to finish.
      const until = Date.now() + PC_COMMAND_WAIT_MS;
      while (busyRef.current && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (busyRef.current || !brainRef.current) {
        answer(false, "The phone is busy with another request — try again in a moment.");
        return;
      }
      busyRef.current = true;
      setStatus("thinking");
      let chat;
      try {
        chat = await beginChat(text, `💻 From your PC: ${text}`, undefined, true);
      } catch (error) {
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
        throw error;
      }
      phoneTaskStopRef.current = false;
      let ok = false;
      let reply;
      try {
        const res = await brainRef.current.askFromPc(text, chat.request);
        ok = res.ok;
        reply = res.reply;
      } catch (err) {
        reply = publicChatError(err);
      } finally {
        busyRef.current = false;
notifyTurnIdle(turnIdleRef);
        setStatus("idle");
      }
      await chat.finish(reply);
      answer(ok, reply);
    },
    [turnIdleRef, beginChat, pcRef, storedRef, busyRef, brainRef, setStatus, phoneTaskStopRef],
  );
  useEffect(() => {
    pcCommandRef.current = runPcCommand;
  }, [runPcCommand, pcCommandRef]);

  // A photo for NEX to look at, from the chat's attach button.
  // A photo, a PDF (read by Gemini) or a text file (read here). One place for the chat's
  // paperclip and the home bar's +.
  const sendUpload = useCallback(
    async (file, prompt) => {
      if (busyRef.current || !file) return;
      const kind = fileKind(file.name || "", file.type || "");
      if (kind === "pdf" || kind === "text") {
        if (kind === "pdf" && file.size > PDF_CAP) {
          pushWarning(`${file.name} is too big to read (the limit is 10 MB).`);
          return;
        }
        let attached;
        try {
          attached =
            kind === "pdf"
              ? { name: file.name, kind, data: await fileBase64(file) }
              : textFile(file.name, await file.text());
        } catch {
          pushWarning(`Couldn't open ${file.name || "that file"}.`);
          return;
        }
        const ask = prompt || "Summarise this file.";
        await sendMessage(
          ask,
          `📄 ${file.name}${prompt ? ` — ${prompt}` : ""}`,
          undefined,
          false,
          undefined,
          attached,
        );
        return;
      }
      if (kind !== "image") {
        pushWarning(
          "I can read photos, PDFs and text files (txt, md, csv, json), but not that kind of file.",
        );
        return;
      }
      let photo;
      try {
        photo = await shrinkToJpeg(file);
      } catch {
        pushWarning(
          /hei[cf]/i.test(file.type)
            ? "I can't open HEIC photos — pick a JPEG or PNG, or a screenshot of it."
            : `Couldn't open ${file.name || "that photo"}.`,
        );
        return;
      }
      await sendMessage(
        prompt || "What's in this photo?",
        prompt ? `📷 ${prompt}` : "📷 Photo",
        photo,
      );
    },
    [sendMessage, pushWarning, busyRef],
  );

  // Quick-action buttons fire a command without echoing a user bubble. On mobile we
  // just treat it as a normal turn (the brain decides whether to act/answer).
  const sendCommand = useCallback(
    (text) => {
      void sendMessage(text);
    },
    [sendMessage],
  );

  // Picking an agent turns agent mode on (the row only shows while it's on).
  const pickAgent = useCallback(
    (id) => {
      activeAgentRef.current = id;
      setActiveAgent(id);
      if (storedRef.current.agentMode !== true) void sendConfig({ agent_mode: true });
    },
    [sendConfig, storedRef],
  );

  const runAction = useCallback(
    async (spec) => {
      if (!spec?.type || !brainRef.current) return;
      const chat = await beginChat(`Run ${spec.type}`, "Run a quick tool");
      try {
        const result = await brainRef.current.executeAction(spec, chat.request);
        await chat.finish(result.summary);
        if (!result.ok && result.summary) pushWarning(result.summary);
        return result;
      } catch (error) {
        const summary = publicChatError(error);
        await chat.finish(summary);
        pushWarning(summary);
        return { ok: false, summary };
      }
    },
    [beginChat, pushWarning, brainRef],
  );

  return {
    sendMessage,
    sendUpload,
    sendCommand,
    runAction,
    checkWorkflowTask,
    resumeWorkflowTask,
    setPcCommandMode,
    activeAgent,
    pickAgent,
    turnTimings,
    searchNext,
    setSearchNext,
  };
}
