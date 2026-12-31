import { useState, useEffect } from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import {
  androidPlatform,
  getGrantedFolder,
  pickGrantedFolder,
  requestCalendarPermission,
  requestNotificationAccess,
} from "../brain/platform";
import { modelClassFor } from "../brain/modelPolicy";
import * as quota from "../brain/quota";
import { normalizeWakeSensitivity } from "../brain/platform/wakeword";
import { clearVoiceDiagnostics, formatSanitizedVoiceLog, getVoiceDiagnostics, subscribeVoiceDiagnostics, summarizeLatestTurn } from "../brain/platform/voiceDiagnostics";
import { formatTurnTimelineText, turnTimelineExport } from "../brain/platform/turnTimeline";
import {
  loadSkills,
  parseSkillFile,
  saveSkills,
  MAX_SKILLS,
  MAX_SKILL_FILE_CHARS,
} from "../brain/skillStore";
import { loadCloudAudioPrivacy, setCloudAudioConsent, setCloudAudioProvider } from "../brain/platform/cloudAudioConsent";
import { loadSttSelection, saveSttSelection } from "../brain/platform/sttProviderSelector";
import { loadGeminiTtsConsent, setGeminiTtsConsent } from "../brain/platform/geminiTtsConsent";
import { loadEdgeTtsConsent, setEdgeTtsConsent } from "../brain/platform/edgeTtsConsent";
import { inTauri } from "../brain/tools/httpClient";
import Icon from "./Icon";
import EcosystemHealth from "./EcosystemHealth";
import UpdateSettings from "./UpdateSettings";
import StateMessage from "./StateMessage";
import GestureControls from "./GestureControls";
import { ActionRow, Field, Group, More, Toggle, WIDE_QUERY, Warn } from "./Sheet";
import { useAndroidBack } from "../hooks/useAndroidBack";
import { t } from "../i18n";

// Fallback model groups — used only until the backend's per-key discovery arrives
// via sysInfo.available_models (Phase 3), which lists ONLY models the active keys
// can actually serve (Vertex curated / Gemini-key / Groq / local Ollama). Kept
// deliberately tiny; the live discovered list supersedes it.
const FALLBACK_GROUPS = [
  { label: "Auto", opts: [{ value: "auto", label: "Auto — pick the best model per request" }] },
];

const MOBILE_FALLBACK_GROUPS = [
  { label: "Auto", opts: [{ value: "auto", label: "Auto — pick the best free-tier model" }] },
];

const TTS_OPTS = [
  { value: "piper", label: "Piper — offline neural voice, free", short: "Piper" },
  { value: "elevenlabs", label: "ElevenLabs — premium cloud, needs a key", short: "ElevenLabs" },
  { value: "chirp", label: "Google Chirp 3 HD — on your GCP credits", short: "Chirp 3 HD" },
  { value: "edge-tts", label: "Edge TTS — online", short: "Edge TTS" },
  { value: "pyttsx3", label: "pyttsx3 — offline, robotic", short: "pyttsx3" },
  { value: "off", label: "Off", short: "Off" },
];

const PROVIDER_NAME = {
  auto: "Auto",
  vertex: "Vertex AI",
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM",
  mistral: "Mistral",
  offline: "Offline",
};

// The phone's index: the everyday pages, then the rest folded under one Advanced row.
const MOBILE_SECTIONS = [
  ["", ["language", "voice", "keys", "models", "linked", "interface"]],
  ["Advanced", ["location", "calendar", "files", "skills", "routing", "gestures", "diagnostics"]],
];

/** Module-level labels are translated where they are rendered, so a language change
 *  re-renders them (t() at module load would freeze the first language). */
const ADVANCED_IDS = MOBILE_SECTIONS[1][1];

const isGemini = (m) => /^(gemini|gemma)/i.test(m || "");

/* ── Building blocks (shared ones live in Sheet.jsx) ─────────────────────────── */

/** Two-click Remove for a saved key (the first click arms, the second deletes). */
function RemoveKey({ name, configured, onSave }) {
  const [armed, setArmed] = useState(false);
  if (!configured) return null;
  return (
    <button
      type="button"
      className={`key-remove ${armed ? "key-remove--armed" : ""}`}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onSave({ [name]: "" }); // an empty value deletes the stored secret
      }}
      onBlur={() => setArmed(false)}
      title={t("Delete this saved key")}
    >
      {armed ? t("Confirm remove") : t("Remove")}
    </button>
  );
}

/** A secret: name, whether one is stored, and a write-only field to replace it. */
function KeyField({
  label,
  note,
  configured,
  status,
  value,
  onChange,
  placeholder,
  multiline,
  removeName,
  onSave,
}) {
  const Input = multiline ? "textarea" : "input";
  return (
    <div className="sp-field sp-key">
      <div className="sp-key-hd">
        <span className="sp-label">{label}</span>
        <span className={`sp-lamp ${configured ? "sp-lamp--on" : ""}`}>
          {status || (configured ? t("Connected") : t("Not set"))}
        </span>
        {removeName && <RemoveKey name={removeName} configured={configured} onSave={onSave} />}
      </div>
      {note && <div className="sp-desc">{t(note)}</div>}
      <Input
        className="sp-input sp-mono"
        type={multiline ? undefined : "password"}
        rows={multiline ? 2 : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={configured ? t("Saved. Paste a new key to replace it") : t(placeholder)}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

/* ── Routing + quota readouts ──────────────────────────────────────────────── */

/**
 * Free-tier route health.
 *
 * NEX benches a model+key after a 429 and skips it until it recovers, which is
 * what stops the free tier dead-ending on rate limits. Without this panel that is
 * entirely invisible: "I've used up the free quota, back in about 4 minutes" is
 * unverifiable, and a route benched for a day off one bad window has no way back
 * short of re-saving your keys. Read-only apart from the reset.
 */
function QuotaPanel() {
  const [snap, setSnap] = useState(() => quota.snapshot());
  // Countdowns go stale on their own, so re-read while the panel is open.
  useEffect(() => {
    const t = setInterval(() => setSnap(quota.snapshot()), 5000);
    return () => clearInterval(t);
  }, []);

  const benched = snap.benched ?? [];
  const remaining = Object.entries(snap.remaining ?? {});

  const label = (s) => {
    if (s < 60) return `${s}s`;
    if (s < 3600) return t("{n} min", { n: Math.round(s / 60) });
    if (s < 86400) return t("{n}h", { n: Math.round(s / 3600) });
    return t("tomorrow");
  };

  return (
    <Group title={t("Rate limits")}>
      <div className="sp-field">
        {benched.length === 0 ? (
          <div className="sp-status">
            <span className="sp-lamp sp-lamp--on">{t("All routes available")}</span>
          </div>
        ) : (
          <>
            <div className="sp-status">
              <span className="sp-lamp sp-lamp--warn">
                {t("{n} resting after a rate limit", { n: benched.length })}
              </span>
              <button
                type="button"
                className="sp-btn sp-btn--quiet"
                onClick={() => {
                  quota.clear();
                  setSnap(quota.snapshot());
                }}
              >
                {t("Clear all")}
              </button>
            </div>
            <div className="sp-table">
              {benched.map((b) => (
                <div className="quota-row" key={`${b.route}`}>
                  <span className="quota-route">{b.route.split("\u001f").join(" / ")}</span>
                  <span className="quota-eta">{t("back in {time}", { time: label(b.secondsLeft) })}</span>
                </div>
              ))}
            </div>
          </>
        )}
        {remaining.length > 0 && (
          <div className="sp-desc">
            {t("Reported remaining: ") +
              remaining.map(([k, v]) => `${k.split("\u001f").pop()} ${v}`).join(", ")}
          </div>
        )}
        <More>
          {t(
            "A route is one model on one key. After a rate limit NEX rests that route and uses the next one instead of failing. Clearing only helps if you've fixed the cause.",
          )}
        </More>
      </div>
    </Group>
  );
}

/**
 * Smart routing (brain/modelRanker.ts). Every model the keys reach is ranked from
 * benchmarks (an LLM with Google Search only estimates the ones the catalog lacks);
 * each request goes to the weakest model that is still good enough, falling through
 * to the next on failure. Re-ranked on its own whenever a key is added or removed.
 */
const TIER_LABEL = { fast: "Fast", mid: "Everyday", flagship: "Flagship" };
const SOURCE_LABEL = { benchmark: "Benchmark", llm: "Estimated", guess: "Unscored" };

function RoutingSection({ routing, onRerank }) {
  const r = routing || {};
  const models = r.models || [];
  const c = r.counts || {};
  return (
    <Group title={t("Model ranking")}>
      <div className="sp-field">
        <div className="sp-status">
          <span className={`sp-lamp ${models.length ? "sp-lamp--on" : ""}`}>
            {r.in_progress
              ? t("Ranking…")
              : models.length
                ? t("{n} models ranked", { n: models.length })
                : t("Not ranked yet")}
          </span>
          {onRerank && (
            <button
              type="button"
              className="sp-btn sp-btn--quiet"
              disabled={!!r.in_progress}
              onClick={onRerank}
              title={t(
                "Re-read every provider's models and look up the ones without benchmark data again",
              )}
            >
              {r.in_progress ? t("Ranking…") : t("Re-rank")}
            </button>
          )}
        </div>
        {/* The last ranking run's own outcome already carries the counts, so it
            replaces the computed summary instead of repeating it. */}
        {models.length === 0 && !r.in_progress ? (
          <div className="sp-desc">
            {t(
              "NEX ranks your models once it can see them. Until then it uses its built-in Gemini and Groq tiers.",
            )}
          </div>
        ) : (
          !r.in_progress && (
            <div className="sp-desc">
              {r.last_result ||
                t("{n} of {total} scored from benchmarks", {
                  n: c.benchmark || 0,
                  total: models.length,
                }) +
                  (c.llm ? `, ${t("{n} estimated", { n: c.llm })}` : "") +
                  (c.guess ? `, ${t("{n} not scored yet", { n: c.guess })}` : "") +
                  "."}
            </div>
          )
        )}
      </div>
      {models.length > 0 && (
        <div className="route-list">
          {models.map((m, i) => (
            <div className="route-row" key={`${m.provider}/${m.model}`} title={m.basis || ""}>
              <span className="route-n">{i + 1}</span>
              <span className="route-id">{m.model}</span>
              <span className={`route-tier route-tier--${m.tier}`}>
                {t(TIER_LABEL[m.tier] || m.tier)}
              </span>
              <span className="route-score">{m.score}</span>
              <span className={`route-note route-src--${m.source}`}>
                {m.provider},{" "}
                {t((SOURCE_LABEL[m.source] || m.source).toLowerCase())}
                {m.basis ? ` (${m.basis})` : ""}
                {!m.tools ? `. ${t("Chat only, no tool calling")}` : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="sp-field">
        <More>
          {t(
            "Each request gets the weakest tier that can handle it: quick chat goes to Fast, everyday commands to Everyday, hard reasoning to Flagship. If that model fails or hits a rate limit, the next one in line takes over, then stronger tiers, then weaker. The ranking refreshes on its own when you add or remove a key.",
          )}
          <br />
          <br />
          {t("Scores come from the Artificial Analysis Intelligence Index ({catalog} snapshot).", {
            catalog: r.catalog || "benchmark",
          })}{" "}
          {t("Models it doesn't cover are estimated by {by} with Google Search when you press Re-rank.", {
            by: r.estimated_by || "an LLM",
          })}
        </More>
      </div>
    </Group>
  );
}

/** Privacy controls save immediately, independently of the settings form. */
function GeminiTtsPrivacy({ language, selected, hasGeminiKey }) {
  const fa = language === "fa";
  const [consented, setConsented] = useState(false);
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    setConsented(await loadGeminiTtsConsent());
    setAvailable(true);
  };
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const value = await loadGeminiTtsConsent();
        if (!active) return;
        setConsented(value);
        setAvailable(true);
      } catch {
        if (!active) return;
        setAvailable(false);
        setError(fa
          ? "خواندن رضایت امن ممکن نیست؛ ارسال متن به سرویس ابری مسدود می‌ماند."
          : "Secure consent cannot be read; cloud text upload remains blocked.");
      } finally {
        if (active) setBusy(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [fa]);
  const update = async (granted) => {
    setBusy(true);
    setError("");
    try {
      await setGeminiTtsConsent(granted);
      await refresh();
    } catch (reason) {
      try { await refresh(); } catch { setAvailable(false); }
      setError((fa
        ? "تغییر رضایت تأیید نشد؛ ارسال ابری در این نشست مسدود است. دوباره تلاش کنید: "
        : "Consent change was not confirmed; cloud synthesis is blocked this session. Retry: ") +
        (reason?.message || reason));
    } finally {
      setBusy(false);
    }
  };
  return <Group title={fa ? "رضایت جداگانهٔ صدای Gemini" : "Separate Gemini TTS consent"}>
    <p className="sp-desc">{fa
      ? "فقط وقتی «Gemini آنلاین» انتخاب شده و این اجازه روشن است، متن پاسخ دستیار برای ساخت صدا به Google Gemini فرستاده می‌شود؛ صدای میکروفن شما در این مسیر ارسال نمی‌شود. ممکن است از سهمیه یا هزینهٔ کلید Gemini استفاده شود. اجازه به‌طور پیش‌فرض خاموش است؛ لغو آن درخواست و پخش جاری را متوقف می‌کند، اما متن قبلاً ارسال‌شده قابل بازپس‌گیری نیست."
      : "Only when Gemini online voice is selected and this permission is on, the assistant's reply text is sent to Google Gemini for speech synthesis; microphone recordings are not sent by this route. Gemini quota or billing may apply. Off by default. Revoking stops the current request and playback, but cannot retract text already sent."}</p>
    <label className="sp-field">
      <input type="checkbox" checked={consented} disabled={busy || !available}
        onChange={(event) => void update(event.target.checked)} />
      {fa ? "اجازهٔ ارسال متن پاسخ به Gemini برای ساخت گفتار" : "Allow sending assistant reply text to Gemini for speech"}
    </label>
    {selected && !consented && <Warn>{fa
      ? "تا وقتی اجازهٔ جداگانه را روشن نکنید، صدا روی گوشی ساخته می‌شود."
      : "Speech stays on the phone until this separate permission is enabled."}</Warn>}
    {selected && consented && !hasGeminiKey && <Warn>{fa
      ? "برای صدای Gemini، ابتدا کلید Gemini را در بخش کلیدهای API ثبت کنید."
      : "Add a Gemini API key in API Keys to use Gemini voice."}</Warn>}
    {error && <p role="alert">{error}</p>}
  </Group>;
}

/** Separate, immediate Keystore-backed permission for Edge reply-text synthesis. */
function EdgeTtsPrivacy({ language, selected }) {
  const fa = language === "fa";
  const [consented, setConsented] = useState(false);
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    setConsented(await loadEdgeTtsConsent());
    setAvailable(true);
  };
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const value = await loadEdgeTtsConsent();
        if (!active) return;
        setConsented(value);
        setAvailable(true);
      } catch {
        if (!active) return;
        setAvailable(false);
        setError(fa
          ? "خواندن رضایت امن ممکن نیست؛ ارسال متن به سرویس Edge مسدود می‌ماند."
          : "Secure consent cannot be read; Edge text upload remains blocked.");
      } finally {
        if (active) setBusy(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [fa]);
  const update = async (granted) => {
    setBusy(true);
    setError("");
    try {
      await setEdgeTtsConsent(granted);
      await refresh();
    } catch (reason) {
      try { await refresh(); } catch { setAvailable(false); }
      setError((fa
        ? "تغییر رضایت تأیید نشد؛ ارسال Edge در این نشست مسدود است. دوباره تلاش کنید: "
        : "Consent change was not confirmed; Edge synthesis is blocked this session. Retry: ") +
        (reason?.message || reason));
    } finally {
      setBusy(false);
    }
  };
  return <Group title={fa ? "رضایت جداگانهٔ صدای Microsoft Edge" : "Separate Microsoft Edge TTS consent"}>
    <p className="sp-desc">{fa
      ? "فقط وقتی صدای آنلاین Microsoft Edge انتخاب شده و این اجازه روشن است، متن پاسخ دستیار برای ساخت گفتار به سرویس Microsoft Edge Read Aloud فرستاده می‌شود؛ صدای میکروفن از این مسیر ارسال نمی‌شود. پردازش تابع سیاست‌های سرویس Microsoft است. اجازه به‌طور پیش‌فرض خاموش است؛ لغو آن درخواست و پخش جاری را متوقف می‌کند، اما متن قبلاً ارسال‌شده قابل بازپس‌گیری نیست."
      : "Only when Microsoft Edge online voice is selected and this permission is on, the assistant's reply text is sent to Microsoft Edge Read Aloud for speech synthesis; microphone audio is not sent by this route. Processing is subject to Microsoft's service policies. Off by default. Revoking stops the current request and playback, but cannot retract text already sent."}</p>
    <label className="sp-field">
      <input type="checkbox" checked={consented} disabled={busy || !available}
        onChange={(event) => void update(event.target.checked)} />
      {fa ? "اجازهٔ ارسال متن پاسخ به Microsoft Edge برای ساخت گفتار" : "Allow sending assistant reply text to Microsoft Edge for speech"}
    </label>
    {selected && !consented && <Warn>{fa
      ? "تا وقتی اجازهٔ جداگانه را روشن نکنید، پاسخ با صدای روی گوشی خوانده می‌شود."
      : "Replies stay on the phone until this separate permission is enabled."}</Warn>}
    {error && <p role="alert">{error}</p>}
  </Group>;
}

function CloudAudioPrivacy({ language }) {
  const fa = language === "fa";
  const [provider, setProvider] = useState("");
  const [sttSelection, setSttSelection] = useState({ provider: "android", experimentalEnabled: false });
  const [consents, setConsents] = useState({ groq: false, google: false, android: false });
  const [busy, setBusy] = useState(true);
  const [available, setAvailable] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    const result = await loadCloudAudioPrivacy();
    setProvider(result.provider || "");
    setSttSelection(await loadSttSelection());
    setConsents({ groq: result.groq, google: result.google, android: result.android });
    setAvailable(true);
  };
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await loadCloudAudioPrivacy();
        if (!active) return;
        setProvider(result.provider || "");
        setSttSelection(await loadSttSelection());
        setConsents({ groq: result.groq, google: result.google, android: result.android });
        setAvailable(true);
      } catch {
        if (!active) return;
        setAvailable(false);
        setError(fa
          ? "خواندن تنظیمات امن ممکن نیست؛ وضعیت رضایت نامعلوم است و ارسال صوت مسدود می‌شود."
          : "Secure settings cannot be read; consent status is unknown and audio upload is blocked.");
      } finally {
        if (active) setBusy(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [fa]);
  const update = async (operation) => {
    setBusy(true); setError("");
    try { await operation(); await refresh(); }
    catch (e) {
      // A failed write blocks cloud audio for this session; keep readable controls
      // available so the same change can be retried rather than implying success.
      try { await refresh(); } catch { setAvailable(false); }
      setError((fa ? "تغییر تأیید نشد و ارسال صوت در این نشست مسدود است؛ دوباره تلاش کنید. تنظیم قبلی ممکن است پس از راه‌اندازی مجدد باقی بماند: " : "Change not confirmed; audio upload is blocked this session. Retry; the previous setting may remain after restart: ") + (e?.message || e));
    }
    finally { setBusy(false); }
  };
  return <Group title={fa ? "حریم خصوصی صوت آنلاین" : "Online audio privacy"}>
    <p className="sp-desc">{fa
      ? "برای تبدیل گفتار، فایل صوتی به شرکت انتخاب‌شده فرستاده و مطابق سیاست آن شرکت پردازش می‌شود. انتخاب مقصد و اجازهٔ هر شرکت جداست. تغییر یا لغو اجازه ضبط و درخواست جاری را متوقف می‌کند؛ داده‌ای که قبلاً ارسال شده قابل بازپس‌گیری نیست."
      : "Speech audio is sent to the selected company and processed under its policies. Selection and each company's consent are separate. Changing or revoking permission stops the current recording and request; audio already sent cannot be recalled."}</p>
    <Field label={fa ? "موتور تشخیص گفتار (آزمایشی)" : "Speech recognition engine (experimental)"}>
      <select aria-label={fa ? "موتور تشخیص گفتار" : "Speech recognition engine"} value={sttSelection.provider}
        disabled={busy || !available} onChange={(e) => {
          const value = e.target.value;
          void update(async () => { await saveSttSelection(value); setSttSelection(await loadSttSelection()); });
        }}>
        <option value="android">Android Native (default)</option>
        <option value="groq">Groq Whisper (opt-in)</option>
        <option value="google">Google Cloud Speech (opt-in)</option>
        <option value="vosk" disabled={import.meta.env.VITE_VOSK_OFFLINE !== "1"}>Vosk offline (experimental build only)</option>
      </select>
    </Field>
    <p className="sp-desc">{fa ? "Android Native پیش‌فرض است. Groq، Google و Vosk فقط پس از انتخاب صریح فعال می‌شوند؛ رضایت صوت/اعتبارنامه جداگانه لازم است. در خطا یا نتیجهٔ خالی، مسیر آزمایشی آزاد و به Android Native برمی‌گردد. Vosk در این build فعال نیست مگر نسخهٔ آزمایشی معتبر ساخته شود." : "Android Native is the default. Groq, Google and Vosk require explicit selection; cloud consent/credentials are separate. On experimental errors or empty output, the experimental path is released and Android Native is attempted with the captured audio. Vosk is disabled unless a validated experimental build is used."}</p>
    <Field label={fa ? "مقصد تبدیل گفتار" : "Speech transcription destination"}>
      <select aria-label={fa ? "مقصد تبدیل گفتار" : "Speech transcription destination"} value={provider} disabled={busy || !available}
        onChange={(e) => { const v = e.target.value; void update(() => setCloudAudioProvider(v || null)); }}>
        <option value="">{fa ? "هیچ‌کدام" : "None"}</option>
        <option value="android">Android Native (Google)</option><option value="groq">Groq Whisper</option><option value="google">Google Cloud Speech-to-Text</option>
      </select>
    </Field>
    {[["groq", "Groq"], ["google", "Google"], ["android", "Android Native (Google)"]].map(([id, name]) => <label className="sp-field" key={id}>
      <input type="checkbox" checked={consents[id]} disabled={busy || !available} onChange={(e) => {
        const checked = e.target.checked; void update(() => setCloudAudioConsent(id, checked));
      }} /> {fa ? `اجازهٔ ارسال صوت به ${name}` : `Allow sending audio to ${name}`}
    </label>)}
    <p className="sp-desc">{fa ? "Android Native ممکن است از اینترنت و سرویس Google استفاده کند؛ آفلاین بودن فارسی تضمین نیست. با فعال‌کردن اجازهٔ Android، خطای ۴۰۳ یا شبکهٔ Groq خودکار به آن منتقل می‌شود. بازخوانی همان ضبط نیازمند Android 13+ و پشتیبانی موتور است؛ در غیر این صورت Android Native را انتخاب و دوباره صحبت کنید." : "Android Native may use Google/network services; offline Persian is not guaranteed. Android permission also enables automatic fallback on Groq 403/network errors. Replaying the same recording needs Android 13+ and service support; otherwise select Android Native and speak again."}</p>
    {error && <p role="alert">{error}</p>}
  </Group>;
}

/* ── Settings ──────────────────────────────────────────────────────────────── */

export default function Settings({
  updater,
  initialPage, // open on this page (the home screen's Status rows link straight in)
  sysInfo,
  onClose,
  onSave,
  onSetLocation,
  onRefreshModels,
  onRerankModels,
  onRepairSetup,
  onOpenCustomize,
  gestureControls,
  onOpenHandsFree,
  pcState,
  pcVersion,
  tasks,
  onPair,
  language = "fa",
  onLanguage,
}) {
  // Re-discover models when the panel opens so the dropdown is current (e.g. a
  // local Ollama model pulled since launch, or a key just added in another client).
  // Cheap — the backend skips the network when credentials are unchanged.
  useEffect(() => {
    onRefreshModels && onRefreshModels();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once per open, not per sysInfo change

  // ponytail: read once on open; resizing across the breakpoint mid-session keeps the first layout.
  const [wide] = useState(() => window.matchMedia?.(WIDE_QUERY).matches ?? false);
  const [page, setPage] = useState(initialPage || (wide ? "models" : null));
  const [query, setQuery] = useState(""); // the index's search box, as on the desktop
  const [advancedOpen, setAdvancedOpen] = useState(
    () => IS_MOBILE && ADVANCED_IDS.includes(initialPage),
  );

  // Android back: leave the page first, then close Settings.
  useAndroidBack(true, () => (!wide && page ? setPage(null) : onClose()));

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Prefer the backend's per-key discovered list; fall back to the curated set
  // until it lands. Both share the {label, opts:[{value,label}]} shape.
  const modelGroups =
    Array.isArray(sysInfo.available_models) && sysInfo.available_models.length
      ? sysInfo.available_models
      : IS_MOBILE
        ? MOBILE_FALLBACK_GROUPS
        : FALLBACK_GROUPS;
  const allValues = modelGroups.flatMap((g) =>
    g.opts.filter((o) => o.selectable !== false).map((o) => o.value),
  );
  // Local (Ollama) models discovered by the backend — the offline-mode picker.
  const localOpts = modelGroups.find((g) => /ollama|local/i.test(g.label))?.opts ?? [];
  // "" means no override, which the brain treats exactly like "auto".
  const [model, setModel] = useState((sysInfo.model_override ?? sysInfo.model) || "auto");
  // Provider EDITION: vertex | gemini | groq (| offline on desktop). Keep the
  // reported mode verbatim — coercing vertex→gemini silently kicked mobile users
  // off their Vertex AI (GCP credit) tier every time they saved Settings.
  const [providerMode, setProviderMode] = useState(
    sysInfo.provider_mode || (IS_MOBILE ? "auto" : "groq"),
  );
  const [wakeWordOn, setWakeWordOn] = useState(sysInfo.wake_word !== false);
  const [wakeSensitivity, setWakeSensitivity] = useState(
    normalizeWakeSensitivity(sysInfo.wake_sensitivity),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [autoSwitch, setAutoSwitch] = useState(sysInfo.auto_switch_models !== false);
  const [offlineModel, setOfflineModel] = useState(sysInfo.offline_model ?? "");
  const [ollamaUrl, setOllamaUrl] = useState(sysInfo.ollama_url ?? "http://localhost:11434");
  const [locInput, setLocInput] = useState("");
  const [grantedFolder, setGrantedFolderState] = useState(() => getGrantedFolder());
  const chooseFolder = async () => {
    const res = await pickGrantedFolder();
    if (res.ok && res.folder) setGrantedFolderState(res.folder);
  };
  const pinnedLoc = sysInfo.manual_location; // {lat,lon,label} or null = automatic
  const pinLocation = () => {
    const p = locInput.trim();
    if (p && onSetLocation) {
      onSetLocation({ place: p });
      setLocInput("");
    }
  };
  const [tts, setTts] = useState(sysInfo.tts ?? "piper");
  const [ttsVoice, setTtsVoice] = useState(sysInfo.tts_voice ?? "fa-IR-DilaraNeural");
  const [dirs, setDirs] = useState(sysInfo.allowed_dirs ?? []);
  const [newDir, setNewDir] = useState("");
  const [storageDir, setStorageDir] = useState(sysInfo.storage_dir ?? "");
  const [vertexSaJson, setVertexSaJson] = useState("");
  const [groqKey, setGroqKey] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [openrouterKey, setOpenrouterKey] = useState("");
  const [mistralKey, setMistralKey] = useState("");
  const [nvidiaKey, setNvidiaKey] = useState("");
  const [tavilyKey, setTavilyKey] = useState("");
  const [keenableKey, setKeenableKey] = useState("");
  const [elevenKey, setElevenKey] = useState("");
  const [mapsKey, setMapsKey] = useState("");
  const [sysAlerts, setSysAlerts] = useState(!!sysInfo.system_alerts);
  const [calendarSync, setCalendarSync] = useState(sysInfo.calendar_sync !== false);
  const [pcCommands, setPcCommands] = useState(sysInfo.pc_commands !== false);
  const [waMode, setWaMode] = useState(sysInfo.wa_mode || "off");
  const [waAllowed, setWaAllowed] = useState(sysInfo.wa_allowed || "");
  const [autopilotModel, setAutopilotModel] = useState(sysInfo.autopilot_model ?? "");
  const [autopilotThinking, setAutopilotThinking] = useState(
    (sysInfo.autopilot_thinking ?? -1) === 0 ? "off" : "dynamic",
  );
  const [autopilotVision, setAutopilotVision] = useState(sysInfo.autopilot_vision !== false);
  const [ovlEnabled, setOvlEnabled] = useState(sysInfo.overlay?.enabled !== false);
  const [ovlApps, setOvlApps] = useState(sysInfo.overlay?.apps ?? []);
  // Preserve whatever mode is in effect (it can be changed by voice via
  // set_overlay) so saving Settings doesn't silently reset it to "except".
  const [ovlMode] = useState(sysInfo.overlay?.mode ?? "except");
  const [newApp, setNewApp] = useState("");
  const [skills, setSkills] = useState(() => loadSkills());
  const [skillMessage, setSkillMessage] = useState("");
  const [importingSkill, setImportingSkill] = useState(false);

  const importSkill = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImportingSkill(true);
    try {
      if (file.size > MAX_SKILL_FILE_CHARS * 4) throw new Error(t("The skill file is too large."));
      const imported = parseSkillFile(file.name, await file.text());
      const current = loadSkills();
      if (current.length >= MAX_SKILLS) throw new Error(t("You have reached the 50-skill limit."));
      const next = [...current, imported];
      saveSkills(next);
      setSkills(next);
      setSkillMessage(
        t("Imported “{name}”. Review its instructions, then enable it.", { name: imported.name }),
      );
    } catch (error) {
      setSkillMessage(error?.message || t("Could not import this skill."));
    } finally {
      input.value = "";
      setImportingSkill(false);
    }
  };

  const changeSkills = (next) => {
    try {
      saveSkills(next);
      setSkills(next);
      setSkillMessage(t("Skill library saved."));
    } catch (error) {
      setSkillMessage(error?.message || t("Could not save the skill library."));
    }
  };

  const addApp = () => {
    const a = newApp
      .trim()
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (a && !ovlApps.includes(a)) setOvlApps([...ovlApps, a]);
    setNewApp("");
  };
  const removeApp = (a) => setOvlApps(ovlApps.filter((x) => x !== a));

  const addDir = () => {
    const d = newDir.trim().replace(/^["']|["']$/g, "");
    if (d && !dirs.includes(d)) setDirs([...dirs, d]);
    setNewDir("");
  };
  const removeDir = (d) => setDirs(dirs.filter((x) => x !== d));

  const buildCfg = () => {
    // Image models are intentionally not chat models. A hand-typed image id must
    // not sneak around the disabled entry in the model picker.
    const chatModel = modelClassFor(model) === "image" ? "auto" : model;
    const cfg = {
      model_override: chatModel,
      tts,
      ...(IS_MOBILE ? { tts_voice: ttsVoice } : {}),
      allowed_dirs: dirs,
      system_alerts: sysAlerts,
      calendar_sync: calendarSync,
      overlay: { enabled: ovlEnabled, mode: ovlMode, apps: ovlApps },
      autopilot_model: autopilotModel.trim(),
      autopilot_thinking: autopilotThinking === "off" ? 0 : -1,
      autopilot_vision: autopilotVision,
      provider_mode: providerMode,
    };
    cfg.auto_switch_models = autoSwitch;
    if (IS_MOBILE) cfg.wake_word = wakeWordOn;
    if (IS_MOBILE) cfg.wake_sensitivity = wakeSensitivity;
    if (IS_MOBILE) {
      cfg.pc_commands = pcCommands;
      cfg.wa_mode = waMode;
      cfg.wa_allowed = waAllowed;
    }
    // Offline-only fields — sent just for the offline edition so switching modes
    // doesn't trigger needless model re-discovery.
    if (providerMode === "offline") {
      cfg.offline_model = offlineModel.trim();
      cfg.ollama_url = ollamaUrl.trim();
    }
    if (storageDir.trim()) cfg.storage_dir = storageDir.trim();
    if (vertexSaJson.trim()) cfg.vertex_sa_json = vertexSaJson.trim();
    if (groqKey.trim()) cfg.groq_api_key = groqKey.trim();
    if (geminiKey.trim()) cfg.gemini_api_key = geminiKey.trim();
    if (openrouterKey.trim()) cfg.openrouter_api_key = openrouterKey.trim();
    if (mistralKey.trim()) cfg.mistral_api_key = mistralKey.trim();
    if (nvidiaKey.trim()) cfg.nvidia_api_key = nvidiaKey.trim();
    if (tavilyKey.trim()) cfg.tavily_api_key = tavilyKey.trim();
    if (keenableKey.trim()) cfg.keenable_api_key = keenableKey.trim();
    if (elevenKey.trim()) cfg.elevenlabs_api_key = elevenKey.trim();
    if (mapsKey.trim()) cfg.google_maps_key = mapsKey.trim();
    return cfg;
  };
  const cfgNow = JSON.stringify(buildCfg());
  const [cfgOnOpen] = useState(cfgNow);
  const dirty = cfgNow !== cfgOnOpen;

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      if ((await onSave(buildCfg())) === false) {
        setSaveError(t("Some settings could not be saved. Check the warning and try again."));
        return;
      }
      onRefreshModels && onRefreshModels();
      onClose();
    } catch (error) {
      setSaveError(error?.message || t("Could not save settings. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const geminiSelected = isGemini(model);
  const nativeAudio = /native-audio/.test(model);
  const imageModelSelected = modelClassFor(model) === "image";

  /* ── Pages ── */

  const desktopModelsPage = (
    <>
      <Group title={t("Provider")}>
        <Field>
          <select
            className="sp-input"
            value={providerMode}
            onChange={(e) => setProviderMode(e.target.value)}
            aria-label={t("AI provider")}
          >
            <option value="vertex">
              {t("Vertex AI — Gemini on your Google Cloud credits")}
            </option>
            <option value="gemini">{t("Gemini API key — with Groq as fallback")}</option>
            <option value="offline">{t("Offline — a local Ollama model, no cloud")}</option>
          </select>
          {providerMode === "vertex" &&
            (sysInfo.has_vertex_sa ? (
              <div className="sp-desc">
                {t(
                  "Billed to your Google Cloud project through your gcloud login. Login detected.",
                )}
              </div>
            ) : (
              <Warn>
                {t("No gcloud login found. Run ")}
                <code>gcloud auth application-default login</code>.
              </Warn>
            ))}
          {providerMode === "gemini" &&
            (sysInfo.has_gemini_key ? (
              <div className="sp-desc">{t("Gemini runs on your API key. Vertex stays off.")}</div>
            ) : (
              <Warn>{t("Add a Gemini key in API keys.")}</Warn>
            ))}
        </Field>
        {providerMode === "offline" && (
          <>
            <Field
              label={t("Local model")}
              hint={t("Slower and less capable than the cloud tiers. Commands still work.")}
            >
              <select
                className="sp-input"
                value={offlineModel}
                onChange={(e) => setOfflineModel(e.target.value)}
              >
                <option value="">{t("Auto — first installed model")}</option>
                {localOpts.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
                ))}
              </select>
              {localOpts.length === 0 && (
                <Warn>
                  {t("No local models at {url}. Install Ollama, then pull one, e.g. ", {
                    url: ollamaUrl,
                  })}
                  <code>ollama pull llama3.1</code>.
                </Warn>
              )}
            </Field>
            <Field label={t("Ollama address")}>
              <input
                type="text"
                className="sp-input sp-mono"
                value={ollamaUrl}
                onChange={(e) => setOllamaUrl(e.target.value)}
                placeholder="http://localhost:11434"
              />
            </Field>
          </>
        )}
      </Group>

      <Group title={t("Chat model")}>
        <Field>
          <select
            className="sp-input"
            value={allValues.includes(model) ? model : "__custom"}
            onChange={(e) => {
              if (e.target.value !== "__custom") setModel(e.target.value);
            }}
            aria-label={t("Chat model")}
          >
            {modelGroups.map((g) => (
              <optgroup key={g.label} label={t(g.label)}>
                {g.opts.map((o) => (
                  <option key={o.value} value={o.value} disabled={o.selectable === false}>
                    {t(o.label)}
                  </option>
                ))}
              </optgroup>
            ))}
            {!allValues.includes(model) && (
              <option value="__custom">{t("Custom: {model}", { model })}</option>
            )}
          </select>
          {geminiSelected && sysInfo.has_vertex_sa && (
            <div className="sp-desc">
              {t("Served through Vertex AI on your Google Cloud credits.")}
            </div>
          )}
          {geminiSelected && !sysInfo.has_vertex_sa && !sysInfo.has_gemini_key && (
            <Warn>
              {t(
                "This is a Gemini model. Add a Gemini key in API keys, or sign in to Vertex with gcloud.",
              )}
            </Warn>
          )}
          {imageModelSelected && (
            <Warn>
              {t(
                "Image models only make images, so saving keeps Auto for chat. Ask NEX for an image and it uses this model on its own.",
              )}
            </Warn>
          )}
          {nativeAudio && (
            <div className="sp-desc">
              {t(
                "Native-audio models talk through Google's Live API: full-duplex voice with barge-in, no Whisper or TTS. Typed messages use a Gemini text model. Needs Vertex or a Gemini key.",
              )}
            </div>
          )}
          <details className="sp-more" open={!allValues.includes(model)}>
            <summary>{t("Use a model ID")}</summary>
            <input
              type="text"
              className="sp-input sp-mono"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={t("exact model id")}
              spellCheck={false}
            />
          </details>
          <More>
            {t(
              "In Auto, each request goes to the weakest ranked model that can handle it, across every provider you have a key for. The order is under Routing. Image requests skip chat and go straight to an image-only Gemini model.",
            )}
          </More>
        </Field>
        <Toggle
          label={t("Fall back when a model is unavailable")}
          checked={autoSwitch}
          onChange={setAutoSwitch}
          hint={
            autoSwitch
              ? t(
                  "If your model is rate-limited or down, the next one in the routing order answers, and the reply says so.",
                )
              : t(
                  "Only this model is used. Several keys for it still rotate. When it runs out, the turn fails and says so.",
                )
          }
        />
      </Group>
    </>
  );

  // Phone: the provider list is Auto plus every provider you have a key for, and
  // the model list is exactly what those keys reach (sysInfo.reachable_models). An
  // option's value carries its provider ("groq::llama-…"): the same id can be
  // served by two providers, and picking a model picks its provider too.
  const keyedProviders = ["gemini", "vertex", "groq", "openrouter", "nvidia", "mistral"].filter(
    (p) => (p === "vertex" ? sysInfo.has_vertex_sa : sysInfo[`has_${p}_key`]),
  );
  const reachable = (sysInfo.reachable_models || []).filter(
    (g) => providerMode === "auto" || g.provider === providerMode,
  );
  const modelValue = model === "auto" ? "auto" : `${providerMode}::${model}`;
  const modelListed = reachable.some((g) =>
    g.models.some((m) => `${g.provider}::${m}` === modelValue),
  );
  const providerName = PROVIDER_NAME[providerMode] || providerMode;
  const pickProvider = (next) => {
    setProviderMode(next);
    // A model the new provider can't serve would silently stop routing.
    const stays =
      next === "auto" ||
      (sysInfo.reachable_models || []).some((g) => g.provider === next && g.models.includes(model));
    if (!stays) setModel("auto");
  };
  const fallbackHint =
    model !== "auto"
      ? autoSwitch
        ? t("If {model} is rate-limited or down, another {provider} model answers first, then other providers. The reply says so.", {
            model,
            provider: providerName,
          })
        : t("Only {model} is used. Several keys for it still rotate. When it runs out, the turn fails and says so.", {
            model,
          })
      : autoSwitch
        ? t("If every {provider} model is rate-limited or down, another provider answers, and the reply says so.", {
            provider: providerName,
          })
        : t("Only {provider} models are used. When they're all out, the turn fails and says so.", {
            provider: providerName,
          });

  const mobileModelsPage = (
    <>
      <p className="sp-hint">{t("Groq: select llama-3.3-70b-versatile when listed for your key. Google Gemini uses its own API key. DeepSeek-family models can use the existing OpenRouter API route when a free, tool-capable model is listed. Availability, speed and free quotas are not guaranteed; no paid model is enabled automatically.")}</p>
      <Group title={t("Provider")}>
        <Field
          hint={
            providerMode === "auto"
              ? t("Each request goes to the best model across all your keys.")
              : t("Chat and phone tasks use {provider}. Voice input isn't affected.", {
                  provider: providerName,
                })
          }
        >
          <select
            className="sp-input"
            value={providerMode}
            onChange={(e) => pickProvider(e.target.value)}
            aria-label={t("AI provider")}
          >
            <option value="auto">{t("Auto")}</option>
            {keyedProviders.map((p) => (
              <option key={p} value={p}>
                {t(PROVIDER_NAME[p])}
              </option>
            ))}
            {providerMode !== "auto" && !keyedProviders.includes(providerMode) && (
              <option value={providerMode}>{t("{provider} (no key)", { provider: providerName })}</option>
            )}
          </select>
          {["openrouter", "nvidia", "mistral"].includes(providerMode) && (
            <Warn>
              {t(
                "{provider}'s free models run on shared capacity and are often busy, so replies can be slow or fail.",
                { provider: providerName },
              )}
            </Warn>
          )}
        </Field>
      </Group>

      <Group title={t("Chat model")}>
        <Field
          hint={
            model !== "auto"
              ? t("Every request goes to {model} on {provider}.", { model, provider: providerName })
              : providerMode === "auto"
                ? t(
                    "NEX picks the model for each request: a quick one for small talk, a stronger one for real work.",
                  )
                : t("NEX picks the best {provider} model for each request.", {
                    provider: providerName,
                  })
          }
        >
          <select
            className="sp-input"
            value={modelListed || model === "auto" ? modelValue : "__custom"}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "__custom") return;
              if (v === "auto") return setModel("auto");
              const [p, ...rest] = v.split("::");
              setProviderMode(p);
              setModel(rest.join("::"));
            }}
            aria-label={t("Chat model")}
          >
            <option value="auto">
              {providerMode === "auto"
                ? t("Auto")
                : t("Auto — best {provider} model", { provider: providerName })}
            </option>
            {reachable.map((g) => (
              <optgroup key={g.provider} label={t(PROVIDER_NAME[g.provider])}>
                {g.models.map((m) => (
                  <option key={m} value={`${g.provider}::${m}`}>
                    {m}
                  </option>
                ))}
              </optgroup>
            ))}
            {!modelListed && model !== "auto" && (
              <option value="__custom">{t("{model} (not reachable)", { model })}</option>
            )}
          </select>
          {reachable.length === 0 && (
            <div className="sp-desc">
              {t("Models appear here once your keys' model lists load.")}
            </div>
          )}
          {!modelListed && model !== "auto" && (
            <Warn>
              {t("None of your keys list {model} any more. Pick another model or Auto.", { model })}
            </Warn>
          )}
        </Field>
        {!(providerMode === "auto" && model === "auto") && (
          <Toggle
            label={t("Fall back when unavailable")}
            checked={autoSwitch}
            onChange={setAutoSwitch}
            hint={fallbackHint}
          />
        )}
        <div className="sp-field">
          <More>
            {t(
              "Auto sends each request to the weakest ranked model that can handle it; the order is under Routing. If that model is rate-limited, the next one takes over. Image requests skip chat and go straight to an image-only Gemini model.",
            )}
          </More>
        </div>
      </Group>
    </>
  );

  const modelsPage = IS_MOBILE ? mobileModelsPage : desktopModelsPage;

  const routingPage = (
    <>
      <RoutingSection routing={sysInfo.routing} onRerank={onRerankModels} />
      <QuotaPanel />
    </>
  );

  const multiKeyHint = t(
    "Free-tier limits count per key. Paste several, one per line, and NEX rotates through them.",
  );
  const keysPage = (
    <>
      <p className="sp-lede">
        {IS_MOBILE
          ? t(
              "Keys stay on this device. A saved key is never shown again; paste a new one to replace it.",
            )
          : t(
              "Keys are stored in app data, outside the project folder. A saved key is never shown again.",
            )}
      </p>
      {IS_MOBILE && providerMode === "vertex" ? (
        <Group title={t("Vertex AI")}>
          <KeyField
            label={t("Service account JSON")}
            configured={sysInfo.has_vertex_sa}
            status={
              sysInfo.vertex_project
                ? t("Project {id}", { id: sysInfo.vertex_project })
                : undefined
            }
            note={t("Runs Gemini chat on your Google Cloud credits.")}
            value={vertexSaJson}
            onChange={setVertexSaJson}
            placeholder={t("Paste the whole JSON file")}
            multiline
          />
          <KeyField
            label="Groq"
            configured={sysInfo.has_groq_key}
            note={t(
              "Optional. Uses Whisper for “Hey Nex” and voice input instead of Chirp. Chat stays on Vertex.",
            )}
            value={groqKey}
            onChange={setGroqKey}
            placeholder="gsk_…"
            removeName="groq_api_key"
            onSave={onSave}
          />
        </Group>
      ) : (
        <Group title={t("Chat and voice")}>
          <KeyField
            label="Groq"
            configured={sysInfo.has_groq_key}
            note={t("Voice input and chat.")}
            value={groqKey}
            onChange={setGroqKey}
            placeholder={t("gsk_…  one per line")}
            multiline
            removeName="groq_api_key"
            onSave={onSave}
          />
          <KeyField
            label={IS_MOBILE ? t("Google") : t("Gemini")}
            configured={sysInfo.has_gemini_key}
            value={geminiKey}
            onChange={setGeminiKey}
            placeholder={t(
              IS_MOBILE ? "AIza… or AQ.…  one per line" : "AIza…  one per line",
            )}
            multiline
            removeName="gemini_api_key"
            onSave={onSave}
          />
          <div className="sp-field">
            <div className="sp-desc">{multiKeyHint}</div>
          </div>
        </Group>
      )}
      {IS_MOBILE && (
        <Group title={t("Extra free providers")}>
          {[
            ["OpenRouter", "openrouter", openrouterKey, setOpenrouterKey, "sk-or-…"],
            ["NVIDIA NIM", "nvidia", nvidiaKey, setNvidiaKey, "nvapi-…"],
            ["Mistral", "mistral", mistralKey, setMistralKey, t("Mistral API key")],
          ].map(([label, id, value, set, hint]) => (
            <KeyField
              key={id}
              label={t(label)}
              configured={sysInfo[`has_${id}_key`]}
              value={value}
              onChange={set}
              placeholder={hint}
              removeName={`${id}_api_key`}
              onSave={onSave}
            />
          ))}
          <div className="sp-field">
            <div className="sp-desc">
              {t(
                "More free quota. Their free models are found and ranked alongside Gemini and Groq.",
              )}
            </div>
            <Warn>
              {t(
                "Whatever a fallback answers includes what's on screen during a phone task. Mistral's free tier trains on the data it's sent.",
              )}
            </Warn>
          </div>
        </Group>
      )}
      {IS_MOBILE && (
        <Group title={t("Web search backup")}>
          <KeyField
            label="Tavily"
            configured={sysInfo.has_tavily_key}
            note={t(
              "Used only when Gemini search can't answer — no key, or every key rate-limited.",
            )}
            value={tavilyKey}
            onChange={setTavilyKey}
            placeholder="tvly-…"
            removeName="tavily_api_key"
            onSave={onSave}
          />
          <KeyField
            label="Keenable"
            configured={sysInfo.has_keenable_key}
            note={t(
              "Used only when Gemini search can't answer, and after Tavily if a Tavily key is set. Search requests are logged under Keenable's default data policy; only an Enterprise zero-data-retention agreement differs.",
            )}
            value={keenableKey}
            onChange={setKeenableKey}
            placeholder={t("Keenable API key")}
            removeName="keenable_api_key"
            onSave={onSave}
          />
        </Group>
      )}
      {!IS_MOBILE && (
        <Group title={t("Voice and places")}>
          <KeyField
            label="ElevenLabs"
            configured={sysInfo.has_elevenlabs_key}
            note={t("Premium text-to-speech.")}
            value={elevenKey}
            onChange={setElevenKey}
            placeholder={t("ElevenLabs API key")}
          />
          <KeyField
            label={t("Google Maps")}
            configured={sysInfo.has_google_maps_key || sysInfo.places_source === "google"}
            status={
              !sysInfo.has_google_maps_key && sysInfo.places_source === "google"
                ? t("Via Vertex")
                : undefined
            }
            note={
              sysInfo.places_source === "google"
                ? t("Accurate nearby places and distances. Active.")
                : t(
                    "Accurate nearby places and distances, instead of OpenStreetMap. On Vertex, enabling “Places API (New)” in your project is enough.",
                  )
            }
            value={mapsKey}
            onChange={setMapsKey}
            placeholder="AIza…"
          />
        </Group>
      )}
    </>
  );

  const voicePage = (
    <>
      <CloudAudioPrivacy language={language} />
      {IS_MOBILE && inTauri() && (
        <>
          <Group title={language === "fa" ? "صدای پاسخ" : "Reply voice"}>
            <Field label={language === "fa" ? "موتور گفتار" : "Speech engine"}>
              <select className="sp-input" value={tts} onChange={(event) => setTts(event.target.value)}>
                <option value="android">{language === "fa" ? "Android — روی گوشی، خصوصی" : "Android — on-device, private"}</option>
                <option value="gemini">{language === "fa" ? "Gemini — آنلاین، صدای عصبی" : "Gemini — online neural voice"}</option>
                <option value="edge">{language === "fa" ? "Microsoft Edge — آنلاین" : "Microsoft Edge — online"}</option>
              </select>
              <p className="sp-desc">{tts === "gemini"
                ? (language === "fa"
                  ? "Gemini فقط با اجازهٔ جداگانه و کلید Gemini استفاده می‌شود؛ در غیر این صورت پاسخ روی گوشی خوانده می‌شود."
                  : "Gemini is used only with separate consent and a Gemini API key; otherwise replies stay on-device.")
                : tts === "edge"
                  ? (language === "fa"
                    ? "Microsoft Edge فقط با اجازهٔ جداگانه استفاده می‌شود؛ بدون آن، پاسخ با موتور Android روی گوشی خوانده می‌شود."
                    : "Microsoft Edge is used only with separate consent; without it, Android reads the reply on-device.")
                  : (language === "fa"
                    ? "متن پاسخ روی گوشی به گفتار تبدیل می‌شود."
                    : "Reply text is synthesized on the phone.")}</p>
            </Field>
            {tts === "edge" && language === "fa" && (
              <Field label="صدای فارسی Microsoft Edge">
                <select className="sp-input" value={ttsVoice} onChange={(event) => setTtsVoice(event.target.value)}>
                  <option value="fa-IR-DilaraNeural">Dilara — صدای زن</option>
                  <option value="fa-IR-FaridNeural">Farid — صدای مرد</option>
                </select>
              </Field>
            )}
            {tts === "edge" && language === "en" && (
              <p className="sp-desc">English uses Emma Multilingual Neural.</p>
            )}
          </Group>
          <GeminiTtsPrivacy language={language} selected={tts === "gemini"} hasGeminiKey={sysInfo.has_gemini_key} />
          <EdgeTtsPrivacy language={language} selected={tts === "edge"} />
        </>
      )}
      <Group>
        {IS_MOBILE ? (
          <>
            <Toggle
              label={t("“Hey Nex” wake word")}
              checked={wakeWordOn}
              onChange={setWakeWordOn}
              hint={t(
                "Listens on the phone itself. Nothing is sent until it hears the wake word.",
              )}
            />
            <Field label={t("Wake word sensitivity: {n}", { n: wakeSensitivity })}>
              <input
                aria-label={t("Wake word sensitivity")}
                type="range"
                min="0"
                max="100"
                step="5"
                value={wakeSensitivity}
                onChange={(event) => setWakeSensitivity(Number(event.target.value))}
                disabled={!wakeWordOn}
                style={{ width: "100%" }}
              />
              <p className="sp-desc">
                {t(
                  "Higher catches quieter speech but can trigger more often. Lower is stricter. Default: 60. Applies when you save changes.",
                )}
              </p>
            </Field>
            <div className="sp-field">
              <More>
                {t(
                  "Needs microphone permission. Speech-to-text uses Cloud Speech-to-Text on Vertex, or Groq Whisper on Groq and Gemini. Replies stay on the phone by default; Gemini voice sends reply text only after separate consent.",
                )}
              </More>
            </div>
          </>
        ) : (
          <Field label={t("Voice")}>
            <select className="sp-input" value={tts} onChange={(e) => setTts(e.target.value)}>
              {TTS_OPTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
            {tts === "piper" && (
              <div className="sp-desc">
                {t(
                  "Private and unlimited. The 60 MB voice downloads the first time NEX speaks.",
                )}
              </div>
            )}
            {tts === "elevenlabs" &&
              (sysInfo.has_elevenlabs_key ? (
                <div className="sp-desc">
                  {t(
                    "The most natural voice, but the free tier is about 10k characters a month.",
                  )}
                </div>
              ) : (
                <Warn>{t("ElevenLabs needs a key. Add it in API keys.")}</Warn>
              ))}
          </Field>
        )}
        <div className="sp-field sp-row">
          <span className="sp-label">{t("Wake phrase")}</span>
          <span className="sp-value">{t("Hey Nex (bundled model)")}</span>
        </div>
        <p className="sp-desc">
          {t(
            "The bundled wake-word model supports “Hey Nex”; “Hey NEX” is not supported.",
          )}
        </p>
      </Group>
      {IS_MOBILE && (
        <Group>
          <ActionRow
            icon="mic"
            title={t("Make NEX your phone's assistant")}
            desc={t(
              "In the screen that opens, set Digital assistant app to NEX. Your assistant gesture then pops NEX up over the app you're in, already listening, in place of your current assistant.",
            )}
            onClick={() => void androidPlatform.system.control("assistant")}
          />
        </Group>
      )}
      {gestureControls && (
        <Group>
          <ActionRow
            icon="camera"
            title={t("Open activities")}
            desc={t(
              "Read, follow steps and set up gestures in the Activities workspace.",
            )}
            onClick={() => onOpenHandsFree ? onOpenHandsFree() : setPage("gestures")}
          />
        </Group>
      )}
    </>
  );

  const automationPage = (
    <>
      <Group title={t("Autopilot")}>
        <Field
          label={t("Model")}
          hint={
            sysInfo.autopilot_model_active
              ? t(
                  "Drives multi-step browser and desktop tasks. Now using {model}.",
                  { model: sysInfo.autopilot_model_active },
                )
              : t("Drives multi-step browser and desktop tasks. Leave blank for auto.")
          }
        >
          <input
            type="text"
            className="sp-input sp-mono"
            value={autopilotModel}
            onChange={(e) => setAutopilotModel(e.target.value)}
            placeholder="auto, a model id, or ollama:llama3.1"
            spellCheck={false}
          />
        </Field>
        <Field
          label={t("Step reasoning")}
          hint={t(
            "Dynamic thinks harder on tricky steps. Off is quickest but picks worse moves on hard pages.",
          )}
        >
          <select
            className="sp-input"
            value={autopilotThinking}
            onChange={(e) => setAutopilotThinking(e.target.value)}
          >
            <option value="dynamic">{t("Dynamic (recommended)")}</option>
            <option value="off">{t("Off")}</option>
          </select>
        </Field>
        <Toggle
          label={t("Look at screenshots when stuck")}
          checked={autopilotVision}
          onChange={setAutopilotVision}
        />
      </Group>
      <Group title={t("Alerts")}>
        <Toggle
          label={t("Speak up about system load")}
          checked={sysAlerts}
          onChange={setSysAlerts}
          hint={t(
            "High CPU, full memory or a low battery. Agenda reminders and timers aren't affected.",
          )}
        />
      </Group>
      <Group title={t("Status pill")}>
        <Toggle
          label={t("Show over other apps")}
          checked={ovlEnabled}
          onChange={setOvlEnabled}
          hint={t(
            "A small pill above the taskbar shows whether NEX is listening or working, with a stop button.",
          )}
        />
        {ovlEnabled && (
          <Field label={t("Hide it in these apps")}>
            <div className="dirlist">
              {ovlApps.length === 0 && (
                <StateMessage variant="empty" icon="info" title={t("Shown in every app")}>
                  {t("Add an app's process name, like chrome or code.")}
                </StateMessage>
              )}
              {ovlApps.map((a) => (
                <div key={a} className="dirlist-row">
                  <span className="dirlist-path" title={a}>
                    {a}
                  </span>
                  <button
                    className="dirlist-rm"
                    aria-label={t("Show in {app} again", { app: a })}
                    onClick={() => removeApp(a)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
            <div className="sp-inline">
              <input
                type="text"
                className="sp-input sp-mono"
                value={newApp}
                placeholder="chrome"
                onChange={(e) => setNewApp(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addApp()}
              />
              <button type="button" className="sp-btn" onClick={addApp}>
                {t("Hide")}
              </button>
            </div>
          </Field>
        )}
      </Group>
    </>
  );

  const locationPage = (
    <Group>
      <div className="sp-field sp-row">
        <span className="sp-label">{t("Current")}</span>
        <span className="sp-value">
          {pinnedLoc?.label ? pinnedLoc.label.split(",")[0] : t("Automatic")}
        </span>
      </div>
      <Field
        label={pinnedLoc?.label ? t("Pin somewhere else") : t("Pin a place")}
        hint={
          IS_MOBILE
            ? t(
                "Uses GPS when allowed, otherwise your IP. Pin your area if weather or distances are off.",
              )
            : t(
                "Uses browser GPS or your IP. A pin overrides it everywhere. You can also say “set my location to…”.",
              )
        }
      >
        <div className="sp-inline">
          <input
            type="text"
            className="sp-input"
            value={locInput}
            placeholder={t("Tehran, Tehran")}
            onChange={(e) => setLocInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && pinLocation()}
          />
          <button
            type="button"
            className="sp-btn"
            onClick={pinLocation}
            disabled={!locInput.trim()}
          >
            {t("Pin")}
          </button>
        </div>
        {pinnedLoc?.label && (
          <button
            type="button"
            className="sp-link"
            onClick={() => onSetLocation && onSetLocation({ clear: true })}
          >
            {t("Go back to automatic")}
          </button>
        )}
      </Field>
    </Group>
  );

  const linkedPage = (
    <Group title={t("Your PC")}>
      {IS_MOBILE && onPair && (
        <ActionRow
          icon="monitor"
          title={t("Pair a PC or set up your TV")}
          desc={t(
            "Scan your Windows PC's code, or find your Android TV on this Wi-Fi.",
          )}
          onClick={onPair}
        />
      )}
      <Toggle
        label={t("Let my PC ask this phone to do things")}
        checked={pcCommands}
        onChange={setPcCommands}
        hint={t(
          "“Set an alarm on my phone”, said at the PC or sent to it on WhatsApp (also from a number you allowed there): alarms, timers, reminders, the flashlight, ringer, Do Not Disturb, volume and music. Never messages or calls anyone, and never reads the phone. NEX needs to be open, or recently used, to answer.",
        )}
      />
    </Group>
  );

  // WhatsApp on this phone (WhatsAppInbox.kt): answers listed contacts through
  // WhatsApp's own notifications, e.g. while the PC is off.
  const whatsappGroup = (
    <Group title={t("WhatsApp on this phone")}>
      <Field
        label={t("Answer WhatsApp here")}
        hint={t(
          "Messages that start with “Jarvis” from the contacts below get an answer through WhatsApp's notification, with nothing opening on screen. With your PC's WhatsApp on too, “when my PC is offline” lets the PC answer while this phone is connected to it.",
        )}
      >
        <select className="sp-input" value={waMode} onChange={(e) => setWaMode(e.target.value)}>
          <option value="off">{t("Off")}</option>
          <option value="pc_off">{t("When my PC is offline")}</option>
          <option value="always">{t("Always")}</option>
        </select>
      </Field>
      {waMode !== "off" && (
        <>
          <Field
            label={t("Who may command NEX")}
            hint={t(
              "Contact names exactly as saved, or numbers, separated by commas. Groups and everyone else are ignored.",
            )}
          >
            <textarea
              className="sp-input"
              rows={2}
              value={waAllowed}
              placeholder={t("My work number, +98 912 345 6789")}
              onChange={(e) => setWaAllowed(e.target.value)}
              spellCheck={false}
            />
          </Field>
          {sysInfo.wa_access === false && (
            <div className="sp-field">
              <Warn>{t("NEX needs notification access to see WhatsApp messages.")}</Warn>
              <button
                type="button"
                className="sp-btn"
                onClick={() => void requestNotificationAccess()}
              >
                {t("Turn on notification access")}
              </button>
            </div>
          )}
          <div className="sp-field">
            <More label={t("Talking to NEX from your own WhatsApp")}>
              {t(
                "WhatsApp never notifies you about your own messages, so your “Message yourself” chat can't reach NEX on this phone (the PC's linked WhatsApp can). To chat with it here, give NEX its own number — WhatsApp Business with a second number on this phone works — and list your main number above. NEX answers only while Android lets it run: when it has been in the background a while, a “tap to run” notification appears instead, and opening NEX answers it. It can set alarms, timers and reminders, flip the phone's switches, play music and look things up — it never messages anyone else or reads your phone.",
              )}
            </More>
          </div>
        </>
      )}
    </Group>
  );

  const calendarPage = (
    <Group>
      <Toggle
        label={t("Add agenda items to my phone's calendar")}
        checked={calendarSync}
        onChange={(on) => {
          setCalendarSync(on);
          // Ask here, not mid-action: at the moment NEX is adding an
          // event it is also launching the calendar, and the permission
          // dialog would lose that race.
          if (on) void requestCalendarPermission();
        }}
        hint={t(
          "Items show up in Google Calendar and on your other devices. Turn off to keep the agenda inside NEX.",
        )}
      />
      <div className="sp-field">
        <More label={t("If you decline calendar permission")}>
          {t(
            "NEX opens the calendar's own new-event screen instead, so you can still add the item yourself.",
          )}
        </More>
      </div>
    </Group>
  );

  const filesPage = IS_MOBILE ? (
    <Group>
      <div className="sp-field sp-row">
        <span className="sp-label">{t("Folder")}</span>
        <span className="sp-value sp-mono">{grantedFolder ? grantedFolder.name : t("None")}</span>
      </div>
      <Field
        hint={t(
          "NEX can list this folder and read the text files in it. It can never write, move or delete anything.",
        )}
      >
        <button type="button" className="sp-btn" onClick={chooseFolder}>
          {grantedFolder ? t("Change folder") : t("Choose folder")}
        </button>
      </Field>
    </Group>
  ) : (
    <>
      <Group title={t("Where NEX saves things")}>
        <Field hint={t("Images, recordings and documents go into subfolders here.")}>
          <input
            type="text"
            className="sp-input sp-mono"
            value={storageDir}
            onChange={(e) => setStorageDir(e.target.value)}
            placeholder="C:\Users\you\NEX"
            spellCheck={false}
          />
        </Field>
      </Group>
      <Group title={t("Folders NEX can read")}>
        <Field
          hint={t(
            "It can list these and read files inside, asking you each time. It can never run, write, move or delete anything.",
          )}
        >
          <div className="dirlist">
            {dirs.length === 0 && (
              <StateMessage variant="empty" icon="folder" title={t("No folders yet")}>
                {t("Add one to let NEX read files from it.")}
              </StateMessage>
            )}
            {dirs.map((d) => (
              <div key={d} className="dirlist-row">
                <span className="dirlist-path" title={d}>
                  {d}
                </span>
                <button
                  className="dirlist-rm"
                  aria-label={t("Remove {path}", { path: d })}
                  onClick={() => removeDir(d)}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
          </div>
          <div className="sp-inline">
            <input
              type="text"
              className="sp-input sp-mono"
              value={newDir}
              placeholder="C:\Users\you\Documents"
              onChange={(e) => setNewDir(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addDir()}
              spellCheck={false}
            />
            <button type="button" className="sp-btn" onClick={addDir}>
              {t("Add")}
            </button>
          </div>
        </Field>
      </Group>
    </>
  );

  const skillsPage = (
    <>
      <Group title={t("Import a skill")}>
        <Field label={t("Choose skill file")}>
          <input
            aria-label={t("Choose skill file")}
            className="sp-input"
            type="file"
            accept=".md,.markdown,.txt,.json,text/markdown,text/plain,application/json"
            onChange={importSkill}
            disabled={importingSkill}
          />
          <p className="sp-desc">
            {t(
              "Import English instructions from Markdown, text or JSON. Skills are saved immediately on this device. Review each import before enabling it.",
            )}
          </p>
          <p className="sp-desc">
            {t(
              "Optional keywords limit a skill to matching requests. Without keywords, an enabled skill provides general guidance. Up to three matching skills are used per request.",
            )}
          </p>
          <a
            className="sp-link"
            href={
              "data:text/markdown;charset=utf-8," +
              encodeURIComponent(
                "---\nname: Research Helper\ndescription: Compare reliable sources\nkeywords: research, sources\n---\nPrefer primary sources. State uncertainty and cite your sources.",
              )
            }
            download="jarvis-skill-template.md"
          >
            {t("Download example skill")}
          </a>
          {skillMessage && (
            <p className="sp-desc" role="status" aria-live="polite">
              {skillMessage}
            </p>
          )}
        </Field>
      </Group>
      <Group title={t("Your skills ({n})", { n: skills.length })}>
        {!skills.length ? (
          <StateMessage icon="spark" title={t("No custom skills yet")}>
            {t(
              "Import a skill for a reusable writing style, research method or checklist.",
            )}
          </StateMessage>
        ) : (
          skills.map((skill) => (
            <div className="skill-entry" key={skill.id}>
              <div className="skill-entry-info">
                <div className="sp-label">{skill.name}</div>
                <div className="sp-desc">{skill.description || skill.sourceName}</div>
                <div className="sp-desc">
                  {skill.keywords.length
                    ? t("Keywords: {words}", { words: skill.keywords.join(", ") })
                    : t("General guidance")}
                </div>
                <details>
                  <summary>{t("Review instructions")}</summary>
                  <pre>{skill.content}</pre>
                </details>
                <label className="sp-check">
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={(event) =>
                      changeSkills(
                        skills.map((item) =>
                          item.id === skill.id ? { ...item, enabled: event.target.checked } : item,
                        ),
                      )
                    }
                  />
                  {t("Use this skill")}
                </label>
              </div>
              <button
                type="button"
                className="dirlist-rm"
                aria-label={t("Remove skill {name}", { name: skill.name })}
                onClick={() => changeSkills(skills.filter((item) => item.id !== skill.id))}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))
        )}
      </Group>
      <Group title={t("About skills")}>
        <p className="sp-desc">
          {t(
            "Skills guide replies; they do not add tools or permissions. Imported scripts are never executed. Up to 50 skills are stored locally, with 12,000 instruction characters per skill.",
          )}
        </p>
      </Group>
    </>
  );

  const diagnosticsPage = (
    <>
      {IS_MOBILE && (
        <Group title={t("Ecosystem beta")}>
          <Toggle
            label={t("Foundation preview")}
            checked={sysInfo.ecosystem_beta === true}
            onChange={(value) => void onSave({ ecosystem_beta: value })}
            hint={t(
              "Enables conversation task cards, Ecosystem Health and private diagnostics. Device acceptance is pending; later milestones remain unavailable.",
            )}
          />
        </Group>
      )}
      {IS_MOBILE && (
        <Group title={t("Updates")}>
          {updater && <UpdateSettings updater={updater} onCloseSettings={onClose} />}
          <Toggle
            label={t("Include beta updates")}
            checked={sysInfo.update_channel === "beta"}
            onChange={(value) => void onSave({ update_channel: value ? "beta" : "stable" })}
            hint={t(
              "Stable is the default. Beta also checks prereleases; installing remains your choice. Existing installers and app data are retained.",
            )}
          />
        </Group>
      )}
      <VoiceDiagnosticsPanel />
      {IS_MOBILE && sysInfo.ecosystem_beta === true && (
        <EcosystemHealth
          sysInfo={sysInfo}
          pcState={pcState || "idle"}
          pcVersion={pcVersion}
          tasks={tasks}
          onNavigate={setPage}
          onPair={onPair}
          onTest={onRepairSetup}
        />
      )}
      <Group title={t("Now")}>
        <div className="sp-field sp-row">
          <span className="sp-label">{t("Provider")}</span>
          <span className="sp-value">
            {t(
              PROVIDER_NAME[sysInfo.provider_mode || sysInfo.provider] ||
                sysInfo.provider_mode ||
                sysInfo.provider,
            )}
          </span>
        </div>
        {sysInfo.ram != null && (
          <div className="sp-field sp-row">
            <span className="sp-label">{t("Memory available")}</span>
            <span className="sp-value sp-mono">{sysInfo.ram} GB</span>
          </div>
        )}
      </Group>
      <Group title={IS_MOBILE ? t("Connection") : t("Components")}>
        <Field
          hint={
            IS_MOBILE
              ? t("Checks the network and whether your keys can reach Groq and Gemini.")
              : t(
                  "Re-downloads the browser engine, speech model or voice if a feature says it needs setup. Progress shows on the main screen.",
                )
          }
        >
          <button
            type="button"
            className="sp-btn"
            onClick={() => {
              if (onRepairSetup) onRepairSetup();
              onClose();
            }}
            disabled={!onRepairSetup}
          >
            {IS_MOBILE ? t("Run connection test") : t("Repair components")}
          </button>
        </Field>
      </Group>
    </>
  );

  function VoiceDiagnosticsPanel() {
  const [events, setEvents] = useState(() => getVoiceDiagnostics());
  useEffect(() => subscribeVoiceDiagnostics(setEvents), []);
  const summary = summarizeLatestTurn(events);
  const sinceFailure = summary.firstFailed ? Math.max(0, performance.now() - summary.firstFailed.monotonicMs) : null;
  return (
    <Group title="Voice diagnostics">
      <p className="sp-desc">In-memory, sanitized timeline. Process restart clears this information.</p>
      <p className="sp-desc">LAST_SUCCESSFUL_STAGE: {summary.lastSuccessfulStage ?? "none"}<br />FIRST_FAILED_STAGE: {summary.firstFailed ? `${summary.firstFailed.stage} (${summary.firstFailed.reasonCode})` : "no failure recorded"}{sinceFailure !== null ? ` · ${Math.round(sinceFailure)} ms ago` : ""}</p>
      <div className="sp-desc" style={{ maxHeight: 220, overflow: "auto", whiteSpace: "pre-wrap", fontFamily: "monospace" }}>
        {summary.timeline.map((event) => `${event.monotonicMs.toFixed(1)} ${event.turnId ?? "-"} ${event.source} ${event.stage} ${event.status} ${event.reasonCode}${event.phase ? ` phase=${event.phase}` : ""}${event.disposition ? ` disposition=${event.disposition}` : ""}${event.outcome ? ` outcome=${event.outcome}` : ""}`).join("\n") || "No events recorded."}
      </div>
      <button type="button" className="sp-btn" onClick={() => { try { void navigator.clipboard.writeText(formatSanitizedVoiceLog(events)).catch(() => {}); } catch { /* optional clipboard */ } }}>Copy sanitized log</button>
      <button type="button" className="sp-btn" onClick={() => { try { void navigator.clipboard.writeText(formatTurnTimelineText()).catch(() => {}); } catch { /* optional clipboard */ } }}>Copy turn summary</button>
      <button type="button" className="sp-btn" onClick={() => { try { void navigator.clipboard.writeText(JSON.stringify(turnTimelineExport(), null, 2)).catch(() => {}); } catch { /* optional clipboard */ } }}>Copy turn timeline (JSON)</button>
      <button type="button" className="sp-btn" onClick={clearVoiceDiagnostics}>Clear</button>
    </Group>
  );
}

/* ── Index: every page with its live readout ── */

  const keyFlags = IS_MOBILE
    ? [
        "vertex_sa",
        "groq_key",
        "gemini_key",
        "openrouter_key",
        "nvidia_key",
        "mistral_key",
        "tavily_key",
        "keenable_key",
      ]
    : ["groq_key", "gemini_key", "elevenlabs_key", "google_maps_key"];
  const keyCount = keyFlags.filter((k) => sysInfo[`has_${k}`]).length;
  const rankedCount = sysInfo.routing?.models?.length ?? 0;
  const restingCount = quota.snapshot().benched?.length ?? 0;

  // tone: "on" = configured/active, "off" = inactive, "warn" = needs attention.
  // Every page; the nav groups them below.
  const pages = [
    [
      {
        id: "language",
        title: t("Language"),
        icon: "globe",
        desc: t("The interface and assistant language."),
        words: "language locale persian farsi english زبان فارسی",
        value: language === "en" ? "English" : "فارسی",
        tone: "on",
        body: (
          <Group title={t("Language")}>
            <Field label={t("Interface language")}>
              <select
                className="sp-input"
                value={language}
                onChange={(e) => onLanguage && onLanguage(e.target.value)}
              >
                <option value="fa">فارسی</option>
                <option value="en">{t("English")}</option>
              </select>
            </Field>
            <div className="sp-desc">
              {t("NEX speaks and answers in the language you choose here.")}
            </div>
          </Group>
        ),
      },
      {
        id: "models",
        title: t("Intelligence"),
        icon: "spark",
        desc: t("Where NEX thinks, and with which model."),
        words: "model provider llm vertex gemini groq auto level مدل ارائه‌دهنده هوش",
        value: model !== "auto" ? model : PROVIDER_NAME[providerMode] || providerMode,
        tone: "on",
        body: modelsPage,
      },
      IS_MOBILE && {
        id: "skills",
        title: t("Skills"),
        icon: "spark",
        desc: t("Import, review and enable reusable English guidance."),
        words: "skills import upload markdown json instructions مهارت",
        value: t("{n} enabled", { n: skills.filter((skill) => skill.enabled).length }),
        tone: skills.some((skill) => skill.enabled) ? "on" : "off",
        body: skillsPage,
      },
      {
        id: "routing",
        title: t("Routing & Quota"),
        icon: "route",
        desc: t("How requests are spread across your models and keys."),
        words: "rate limit benched rank quota محدودیت نوبت",
        value: restingCount
          ? t("{n} resting", { n: restingCount })
          : rankedCount
            ? t("{n} ranked", { n: rankedCount })
            : t("Not ranked"),
        tone: restingCount ? "warn" : rankedCount ? "on" : "off",
        body: routingPage,
      },
      {
        id: "keys",
        title: t("API Keys"),
        icon: "key",
        desc: IS_MOBILE
          ? t("Credentials for model providers. Encrypted on this phone.")
          : t("Credentials for model providers and services."),
        words: "groq gemini openrouter nvidia mistral tavily keenable credentials کلید",
        value: keyCount ? t("{n} connected", { n: keyCount }) : t("None"),
        tone: keyCount ? "on" : "warn",
        body: keysPage,
      },
    ],
    [
      {
        id: "voice",
        title: t("Voice"),
        icon: "volume",
        desc: t("How NEX sounds, wakes up and speaks up on its own."),
        words: "wake word speech tts hey jarvis صدا بیدار",
        value: IS_MOBILE
          ? wakeWordOn
            ? t("Wake word on")
            : t("Wake word off")
          : TTS_OPTS.find((o) => o.value === tts)?.short || tts,
        tone: (IS_MOBILE ? wakeWordOn : tts !== "off") ? "on" : "off",
        body: voicePage,
      },
      gestureControls && {
        id: "gestures",
        title: t("Activities & gestures"),
        icon: "camera",
        desc: t(
          "Control NEX with your hands. Try a pose, practice and choose its action.",
        ),
        words: "hand gesture camera practice motion hands free recognition poses read reading steps activities ژست دست دوربین",
        value: gestureControls.status.running ? t("Camera on") : t("Camera off"),
        tone: gestureControls.status.running ? "on" : "off",
        body: <GestureControls controls={gestureControls} onOpen={onOpenHandsFree} />,
      },
      onOpenCustomize && {
        id: "interface",
        title: t("Interface"),
        icon: "layout",
        desc: t("The home screen's look and layout."),
        words: "home screen customize theme iron man look cards top bar toolbar header buttons صفحه اصلی ظاهر",
        value: "",
        tone: null,
        body: (
          <Group title={t("Home screen")}>
            <ActionRow
              icon="palette"
              title={t("Customize the home screen")}
              desc={t(
                "Theme, colours, Modern or Iron Man, background, and which cards show.",
              )}
              onClick={onOpenCustomize}
            />
            {IS_MOBILE && (
              <ActionRow
                icon="layout"
                title={t("Edit top bar")}
                desc={t("Choose buttons, their order, status and labels.")}
                onClick={onOpenCustomize}
              />
            )}
          </Group>
        ),
      },
      !IS_MOBILE && {
        id: "automation",
        title: t("Autopilot"),
        icon: "cursor",
        desc: t("The operator that drives the browser and desktop for multi-step tasks."),
        words: "operator browser desktop agent خلبان",
        value: autopilotModel.trim() || t("Auto"),
        tone: "on",
        body: automationPage,
      },
      {
        id: "location",
        title: t("Location"),
        icon: "pin",
        desc: t("Where you are, for the weather and places nearby."),
        words: "city gps pin weather مکان شهر",
        value: pinnedLoc?.label ? pinnedLoc.label.split(",")[0] : t("Automatic"),
        tone: "on",
        body: locationPage,
      },
      {
        id: "calendar",
        title: t("Calendar"),
        icon: "calendar",
        desc: t("Your agenda, and whether it syncs with the phone's calendar."),
        words: "agenda events sync تقویم دستور کار",
        value: calendarSync ? t("Syncing") : t("In app only"),
        tone: calendarSync ? "on" : "off",
        body: calendarPage,
      },
      IS_MOBILE && {
        id: "linked",
        title: t("Devices"),
        icon: "phone",
        desc: t("Your PC, your TV, and WhatsApp."),
        words: "pc windows whatsapp paired remote tv television pair دستگاه",
        value: waMode !== "off" ? t("WhatsApp on") : pcCommands ? t("PC can ask") : t("Off"),
        tone: pcCommands || waMode !== "off" ? "on" : "off",
        body: (
          <>
            {linkedPage}
            {whatsappGroup}
          </>
        ),
      },
      {
        id: "files",
        title: t("Files"),
        icon: "folder",
        desc: t("Where NEX keeps files, and what it may read."),
        words: "storage folder documents پوشه فایل",
        value: IS_MOBILE
          ? grantedFolder?.name || t("No folder")
          : t("{n} folders", { n: dirs.length }),
        tone: (IS_MOBILE ? grantedFolder : dirs.length) ? "on" : "off",
        body: filesPage,
      },
    ],
    [
      {
        id: "diagnostics",
        title: t("Ecosystem Health"),
        icon: "wrench",
        desc: t("Connections, permissions, readiness and private diagnostics."),
        words: "health diagnostics permissions background compatibility version debug سلامت",
        value: "",
        tone: null,
        body: diagnosticsPage,
      },
    ],
  ]
    .flat()
    .filter(Boolean);
  // The desktop's Settings groups, in its order; the phone's are MOBILE_SECTIONS.
  const byId = Object.fromEntries(pages.map((pg) => [pg.id, pg]));
  const sections = (
    IS_MOBILE
      ? MOBILE_SECTIONS
      : [
          ["General", ["language"]],
          ["Intelligence", ["models", "keys", "routing", "automation", "skills"]],
          ["Experience", ["voice", "gestures", "interface", "files", "location", "calendar"]],
          ["Connections", ["linked"]],
          ["System", ["diagnostics"]],
        ]
  )
    .map(([label, ids]) => ({
      label: t(label),
      items: ids.map((id) => byId[id]).filter(Boolean),
    }))
    .filter((g) => g.items.length);

  const current = pages.find((p) => p.id === page);
  const q = query.trim().toLowerCase();
  const shownSections = q
    ? sections
        .map((g) => ({
          ...g,
          items: g.items.filter((p) => `${p.title} ${p.desc} ${p.words}`.toLowerCase().includes(q)),
        }))
        .filter((g) => g.items.length)
    : sections;
  const drilled = !wide && current;

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div
        className={`sp ${wide ? "sp--wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("Settings")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sp-hdr">
          {drilled ? (
            <button type="button" className="sp-back" onClick={() => setPage(null)}>
              <Icon name="chevronLeft" size={18} />
              <span>{t("Settings")}</span>
            </button>
          ) : (
            <h2 className="sp-title">{t("Settings")}</h2>
          )}
          <button
            type="button"
            className="sp-close"
            onClick={onClose}
            aria-label={t("Close settings")}
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        {/* On the phone each page starts at the top, not at the index's scroll. */}
        <div className="sp-body" key={wide ? "wide" : page || "index"}>
          {(wide || !current) && (
            <nav className="sp-nav" aria-label={t("Settings sections")}>
              <label className="sp-search sp-nav-search">
                <Icon name="search" size={16} />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("Search settings…")}
                  aria-label={t("Search settings")}
                />
              </label>
              {shownSections.length === 0 && (
                <p className="sp-none">{t("No setting matches “{query}”.", { query })}</p>
              )}
              {shownSections.map((group) => {
                // Search shows matching Advanced pages without the fold.
                const fold = IS_MOBILE && group.label === t("Advanced") && !q;
                return (
                  <div className="sp-nav-block" key={group.label || "main"}>
                    {group.label && !fold && <div className="sp-nav-label">{group.label}</div>}
                    <div className="sp-nav-group">
                      {fold && (
                        <button
                          type="button"
                          className="sp-nav-row"
                          aria-expanded={advancedOpen}
                          onClick={() => setAdvancedOpen((open) => !open)}
                        >
                          <Icon name="settings" size={18} className="sp-nav-ico" />
                          <span className="sp-nav-title">{t("Advanced")}</span>
                          <Icon
                            name={advancedOpen ? "chevronUp" : "chevronDown"}
                            size={16}
                            className="sp-nav-chev"
                          />
                        </button>
                      )}
                      {(!fold || advancedOpen) &&
                        group.items.map((p) => (
                          <button
                            type="button"
                            key={p.id}
                            className={`sp-nav-row ${p.id === page ? "is-current" : ""}`}
                            aria-current={p.id === page ? "page" : undefined}
                            onClick={() =>
                              p.id === "gestures" && onOpenHandsFree
                                ? onOpenHandsFree()
                                : setPage(p.id)
                            }
                          >
                            <Icon name={p.icon} size={18} className="sp-nav-ico" />
                            <span className="sp-nav-title">{p.title}</span>
                            {p.value && (
                              <span
                                className={`sp-readout ${p.tone ? `sp-readout--${p.tone}` : ""}`}
                              >
                                {p.value}
                              </span>
                            )}
                            {!wide && (
                              <Icon name="chevronRight" size={16} className="sp-nav-chev" />
                            )}
                          </button>
                        ))}
                    </div>
                  </div>
                );
              })}
            </nav>
          )}
          {current && (
            <div className="sp-page" key={current.id}>
              {current.id !== "gestures" && <h2 className="sp-page-title">{current.title}</h2>}
              {current.id !== "gestures" && current.desc && (
                <p className="sp-page-desc">{current.desc}</p>
              )}
              {current.body}
            </div>
          )}
        </div>

        <footer className="sp-foot">
          <span className="sp-foot-note" aria-live="polite">
            {saveError || (dirty ? t("Unsaved changes") : "")}
          </span>
          <button
            type="button"
            className={`sp-btn ${dirty ? "sp-btn--primary" : ""}`}
            onClick={handleSave}
            disabled={saving}
          >
            {saving ? t("Saving…") : t("Save changes")}
          </button>
        </footer>
      </div>
    </div>
  );
}
