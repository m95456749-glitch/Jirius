import { useEffect, useRef, useState } from "react";
import { Icon } from "./GestureIcon";
import { readerPages } from "./engine";
import {
  QUICK_ACTIONS,
  activityPrompt,
  PRIMARY_ACTIONS,
  SECONDARY_ACTIONS,
  actionLabel,
} from "./presentation";
import { t } from "../i18n";
import GestureGlyph from "./GestureGlyph";
import GestureFeedback from "./GestureFeedback";
import ActionButton from "./ActionButton";
import "./tasks.css";

const ACTION_ICONS = {
  "voice.listen": "mic",
  "voice.stop": "stop",
  "photo.capture": "camera",
  "routine.run": "play",
  "reader.speak": "volume",
  "reader.bookmark": "pin",
  "steps.repeat": "volume",
  "timer.start": "clock",
  "mic.mute": "mute",
  "mic.unmute": "mic",
  "phone.flashlightOn": "power",
  "phone.flashlightOff": "power",
  "phone.bright": "sun",
  "phone.dim": "moon",
  "phone.autoBrightness": "sun",
};
const actionIcon = (action) =>
  ACTION_ICONS[action] ||
  (action.endsWith(".previous")
    ? "arrowLeft"
    : action.endsWith(".next")
      ? "arrowRight"
      : action.endsWith(".down")
        ? "minus"
        : action.endsWith(".up")
          ? "plus"
          : action.endsWith(".mute")
            ? "mute"
            : "play");

function SourceEditor({ initialOpen, children, summary }) {
  const [open, setOpen] = useState(initialOpen);
  return (
    <details className="gesture-source" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

export function QuickControls({ controls, actions: selectedActions, onAction }) {
  const cfg = controls.config;
  const pages = readerPages(cfg.reader);
  const steps = cfg.steps
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const primary =
    selectedActions ||
    PRIMARY_ACTIONS[cfg.mode] ||
    (cfg.mode === "custom"
      ? [
          ...new Set(
            Object.values(cfg.bindings.custom).filter(
              (action) => !["none", "feedback"].includes(action),
            ),
          ),
        ]
      : QUICK_ACTIONS[cfg.mode]) ||
    [];
  const secondary = selectedActions ? [] : SECONDARY_ACTIONS[cfg.mode] || [];
  const actions = [...primary, ...secondary];
  if (!actions.length) return null;
  const unavailable = controls.availability?.[cfg.mode]?.ready === false;
  const renderAction = (action, main) => {
    const empty =
      (action.startsWith("reader.") && !pages.length) ||
      (action.startsWith("steps.") && !steps.length) ||
      (action === "routine.run" && !cfg.routineName);
    const boundary =
      (action === "reader.previous" && controls.page <= 0) ||
      (action === "reader.next" && controls.page >= pages.length - 1) ||
      (action === "steps.previous" && controls.step <= 0) ||
      (action === "steps.next" && controls.step >= steps.length - 1);
    const label =
      action === "timer.start"
        ? t("Start {n} min timer", { n: Math.round((cfg.timerSeconds / 60) * 10) / 10 })
        : action === "voice.listen" && controls.listening
          ? t("Finish listening")
          : actionLabel(action);
    return (
      <ActionButton
        key={action}
        controls={controls}
        action={action}
        label={label}
        icon={actionIcon(action)}
        primary={
          main &&
          (action.endsWith(".toggle") ||
            ["photo.capture", "reader.speak", "steps.repeat", "voice.listen"].includes(action))
        }
        disabled={
          (controls.supported === false && !/^(reader|steps|voice)\./.test(action)) ||
          (action === "photo.capture" && !controls.status.running) ||
          controls.practice ||
          controls.blocked ||
          unavailable ||
          empty ||
          boundary
        }
        onClick={onAction ? () => onAction(action) : undefined}
      />
    );
  };
  return (
    <div className="gesture-quick task-action-set" role="group" aria-label={t("Touch controls")}>
      <div className="task-actions">{primary.map((action) => renderAction(action, true))}</div>
      {secondary.length > 0 && (
        <div className="task-secondary-actions">
          {secondary.map((action) => renderAction(action, false))}
        </div>
      )}
    </div>
  );
}

export function CameraView({ controls, target, simple = false }) {
  const video = useRef(null);
  const running = controls.status.running;
  useEffect(() => {
    const element = video.current;
    if (running && element) controls.camera.preview?.(element);
    return () => {
      if (element) element.srcObject = null;
    };
  }, [running, controls.camera]);
  return (
    <div className={`gesture-camera ${running ? "is-live" : ""}`} aria-label={t("Camera view")}>
      {running && controls.camera.preview ? (
        <video
          ref={video}
          autoPlay
          playsInline
          muted
          style={{ transform: controls.config.mirror ? "scaleX(-1)" : "none" }}
        />
      ) : (
        <div className="gesture-camera__placeholder">
          <GestureGlyph pose={target || "OPEN_PALM"} size={92} />
          <strong>
            {controls.status.starting
              ? t("Opening camera…")
              : running
                ? simple
                  ? t("Camera on")
                  : t("Keep your whole hand in view")
                : t("Your camera is off")}
          </strong>
          {!simple && (
            <span>
              {running
                ? t("Use the floating camera preview on your phone. You can move or collapse it.")
                : t("Recognition runs on your device.")}
            </span>
          )}
        </div>
      )}
      <div className="gesture-camera__badge">
        <span className={running ? "is-live" : ""} />
        {running
          ? controls.practice
            ? t("Practice · no actions")
            : controls.paused
              ? t("Paused · camera on")
              : t("Camera on")
          : t("Camera off")}
      </div>
      {running && controls.camera.preview && (
        <span className="gesture-camera__framing" aria-hidden="true" />
      )}
    </div>
  );
}

export function ActivityContent({
  controls,
  editable = false,
  routines = [],
  location = "workspace",
  simple = false,
}) {
  const { config: cfg, page = 0, step = 0 } = controls;
  const pages = readerPages(cfg.reader);
  const steps = cfg.steps
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const readiness = controls.availability?.[cfg.mode];
  const change = controls.changeConfig;
  return (
    <>
      {readiness?.detail && (
        <div className="gesture-connection" data-ready={readiness.ready}>
          <Icon name={readiness.ready ? "check" : "info"} size={17} />
          <div>
            <p>{readiness.detail}</p>
            {readiness.setup && readiness.ready !== true && (
              <button type="button" onClick={readiness.setup}>
                {readiness.setupLabel || "Set up connection"}
                <Icon name="arrowRight" size={15} />
              </button>
            )}
          </div>
        </div>
      )}
      {cfg.mode === "reading" && (
        <section className="gesture-content" aria-label={t("Reading session")}>
          {pages.length > 0 && (
            <>
              <div className="gesture-section-title">
                <strong>{t("Your reading")}</strong>
                <span>
                  {t("Page {n} of {total}", { n: page + 1, total: pages.length })}
                </span>
              </div>
              <div
                className="gesture-workspace__text gesture-reader"
                data-gesture-reader={location}
                tabIndex={0}
              >
                {pages[page]}
              </div>
            </>
          )}
          {editable && (
            <SourceEditor
              key="reader-source"
              initialOpen={!pages.length}
              summary={pages.length ? t("Change reading text") : t("Add something to read")}
            >
              <label>
                {t("Reading text")}
                <textarea
                  aria-label={t("Reading text")}
                  rows={4}
                  value={cfg.reader}
                  maxLength={30000}
                  placeholder={t("Paste an article, a note, or a reply…")}
                  onChange={(e) => change({ reader: e.target.value })}
                />
              </label>
              <button
                type="button"
                disabled={!controls.latestReply}
                onClick={() => change({ reader: controls.latestReply })}
              >
                <Icon name="chat" size={16} />
                {t("Use latest reply")}
              </button>
            </SourceEditor>
          )}
        </section>
      )}
      {cfg.mode === "cooking" && (
        <section className="gesture-content" aria-label={t("Instruction session")}>
          {steps.length > 0 && (
            <>
              <div className="gesture-section-title">
                <strong>{t("Your next step")}</strong>
                <span>
                  {t("{n} of {total}", { n: step + 1, total: steps.length })}
                </span>
              </div>
              <p className="gesture-step">{steps[step]}</p>
              <progress aria-label={t("Steps completed")} value={step + 1} max={steps.length} />
            </>
          )}
          {editable && (
            <SourceEditor
              key="steps-source"
              initialOpen={!steps.length}
              summary={steps.length ? t("Edit instructions & timer") : t("Add your steps")}
            >
              <label>
                {t("One step per line")}
                <textarea
                  aria-label={t("Instructions")}
                  value={cfg.steps}
                  maxLength={15000}
                  rows={4}
                  placeholder={t("Prepare ingredients\nMix together\nCook for five minutes")}
                  onChange={(e) => change({ steps: e.target.value })}
                />
              </label>
              <label>
                {t("Timer (minutes)")}
                <input
                  aria-label={t("Timer minutes")}
                  type="number"
                  min={0.1}
                  max={1440}
                  step={0.5}
                  value={cfg.timerSeconds / 60}
                  onChange={(e) => change({ timerSeconds: Number(e.target.value) * 60 })}
                />
              </label>
            </SourceEditor>
          )}
        </section>
      )}
      {cfg.mode === "routines" && editable && (
        <section className="gesture-content">
          <label>
            {t("Routine to run")}
            <select
              aria-label={t("Saved routine")}
              value={cfg.routineName}
              onChange={(e) => change({ routineName: e.target.value })}
            >
              <option value="">{t("Choose a saved routine")}</option>
              {routines.map((r) => (
                <option value={r.name} key={r.id || r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          {!routines.length && (
            <p className="gesture-muted">
              {t("Save a routine in Jirius first. You can still practice the gesture here.")}
            </p>
          )}
        </section>
      )}
      {!simple && !["reading", "cooking", "routines", "custom"].includes(cfg.mode) && (
        <p className="gesture-activity-hint">{activityPrompt(cfg.mode)}</p>
      )}
      <QuickControls controls={controls} />
      {!simple && !controls.status.running && (QUICK_ACTIONS[cfg.mode] || []).length > 0 && (
        <p className="gesture-muted gesture-touch-hint">
          {cfg.mode === "photo"
            ? t("Start the camera to take a photo.")
            : t("These buttons work with the camera off. Start the camera when you want gestures.")}
        </p>
      )}
      {!simple && controls.practice && (
        <p className="gesture-muted gesture-touch-hint">
          {t("Touch actions are off while you practice.")}
        </p>
      )}
      {!simple && controls.status.running && !controls.practice && (
        <p className="gesture-muted gesture-touch-hint">
          {t("You can tap these controls too. Keep Jirius visible.")}
        </p>
      )}
    </>
  );
}

// The hook keeps English keys so its tests stay language-independent; the
// status line is where they become words the user reads, so translate there.
const STATUS_RULES = [
  [/^Form your pose: capturing in (\d+) seconds\.\.\.$/, "Form your pose: capturing in {n} seconds..."],
  [/^Hold still: (\d+) \/ 8 frames\.$/, "Hold still: {n} / 8 frames."],
  [/^Page (\d+)\.$/, "Page {n}."],
  [/^Step (\d+)\.$/, "Step {n}."],
  [/^Saved pose (.+)\. Choose its action on the gesture card\.$/, "Saved pose {name}. Choose its action on the gesture card."],
  [/^too similar to (.+)$/, "too similar to {name}"],
];

function translateStatus(text) {
  if (!text) return "";
  for (const [pattern, key] of STATUS_RULES) {
    const match = pattern.exec(text);
    if (match) return t(key, { n: match[1], name: match[1] });
  }
  return t(text);
}

export function SessionFeedback({ controls }) {
  return (
    <>
      <GestureFeedback controls={controls} />
      {controls.message &&
        !/^(Camera is off\.|Lower your hand|Practice only\.|Gestures paused\.|Camera is off:)/.test(
          controls.message,
        ) && (
          <p className="gesture-result" role="status">
            {translateStatus(controls.message)}
          </p>
        )}
      {!controls.message &&
        !controls.status.running &&
        controls.status.summary &&
        !/^(Camera is off\.|Webcam is off\.)$/.test(controls.status.summary) && (
          <p className="gesture-result" role="status">
            {translateStatus(controls.status.summary)}
          </p>
        )}
    </>
  );
}
