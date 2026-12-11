import { useEffect, useRef, useState } from "react";
import { readerPages } from "./engine";
import { documentId } from "./storage";
import { timeLeft } from "./timers";
import { QuickControls } from "./GestureSessionViews";
import { t } from "../i18n";

const timerWord = (seconds) =>
  seconds % 60 === 0 ? t("{n}-minute", { n: seconds / 60 }) : t("{n}-second", { n: seconds });

export function TimerCards({ timers, showFeedback = true }) {
  const [notice, setNotice] = useState("");
  if (!timers) return null;
  return (
    <section className="activity-timers" aria-label={t("Activity timers")}>
      {timers.timers.map((timer) => {
        const elapsed = timer.deadline <= timers.now;
        const finished = timer.state === "finished" || (timer.state === "running" && elapsed);
        const running = timer.state === "running" && !elapsed;
        return (
          <div key={timer.id} className={`activity-timer${finished ? " is-finished" : ""}`}>
            <b>{timerWord(timer.seconds)} {t("timer")}</b>
            <span>{timer.label}</span>
            <strong>
              {running
                ? t("{prefix}{left}", { prefix: timer.external ? t("Estimated ") : "", left: timeLeft(timer.deadline, timers.now) })
                : timer.state === "cancelled"
                  ? t("Cancelled")
                  : timer.external
                    ? t("Expected duration elapsed — check Clock")
                    : t("Timer finished")}
            </strong>
            {running && !timer.external && (
              <button
                type="button"
                disabled={timers.busy}
                onClick={() => void timers.cancel(timer.id)}
              >
                {t("Cancel timer for {label}", { label: timer.label })}
              </button>
            )}
            {timer.external && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    const r = await timers.manage();
                    setNotice(r?.summary || t("Could not open Clock."));
                  } catch (e) {
                    setNotice(e.message || String(e));
                  }
                }}
              >
                {t("Manage in Clock")}
              </button>
            )}
            {!running && (
              <button type="button" onClick={() => timers.dismiss(timer.id)}>
                {timer.external ? t("Hide timer estimate") : t("Dismiss timer")}
              </button>
            )}
            {timer.external && (
              <small>
                {t("Managed by your system Clock. This display cannot confirm its current state.")}
              </small>
            )}
          </div>
        );
      })}
      <p className="activity-announcement" role="status">
        {timers.timers
          .filter((t) => !t.external && t.state !== "cancelled" && t.deadline <= timers.now)
          .map((t) => t("{word} timer finished for {label}.", { word: timerWord(t.seconds), label: t.label }))
          .join(" ")}
      </p>
      {showFeedback && timers.error && (
        <div role="alert">
          <p>{timers.error}</p>
          <button type="button" onClick={timers.clearError}>
            {t("Dismiss timer message")}
          </button>
        </div>
      )}
      {showFeedback && notice && <p role="status">{notice}</p>}
    </section>
  );
}

function SourceEditor({ empty, title, children }) {
  const [open, setOpen] = useState(empty);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {children}
      <button type="button" onClick={() => setOpen(false)}>
        {t("Done editing")}
      </button>
    </details>
  );
}

export default function ActivityView({ controls, compact = false }) {
  const { config, page, step } = controls;
  const pages = readerPages(config.reader);
  const steps = config.steps
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [restore, setRestore] = useState(0);
  const text = useRef(null);
  const bookmarks = controls.bookmarks.filter((b) => b.documentId === documentId(config.reader));
  useEffect(() => {
    if (text.current) text.current.scrollTop = 0;
  }, [page, config.reader, restore]);
  useEffect(() => {
    if (restore) text.current?.focus();
  }, [restore]);
  const activeTimer = controls.timers?.timers.some(
    (t) => t.state === "running" && t.deadline > controls.timers.now,
  );
  const activeTimerLabel = controls.timers?.timers.some(
    (timer) => timer.external && timer.state === "running" && timer.deadline > controls.timers.now,
  )
    ? t("Timer in Clock")
    : t("Timer running");
  const startTimer = () => {
    const label = steps.length
      ? t("Step {n}: {text}", { n: step + 1, text: steps[step].slice(0, 120) })
      : t("Activity");
    void controls.timers.start(config.timerSeconds, label, true);
  };
  return (
    <>
      {config.mode === "reading" && (
        <section aria-label={t("Read")} className="activity-content">
          {!compact && (
            <SourceEditor empty={!config.reader} title={config.reader ? t("Edit text") : t("Paste text")}>
              <button
                type="button"
                disabled={!controls.latestReply}
                onClick={() => controls.changeConfig({ reader: controls.latestReply })}
              >
                {t("Use latest Jirius reply")}
              </button>
              <label>
                {t("Reading text")}
                <textarea
                  rows={5}
                  maxLength={30000}
                  value={config.reader}
                  onChange={(e) => controls.changeConfig({ reader: e.target.value })}
                />
              </label>
            </SourceEditor>
          )}
          <div className="activity-meta">
            <span>
              {t("Page {n} of {total}", { n: pages.length ? page + 1 : 0, total: pages.length })}
            </span>
            <button
              type="button"
              aria-expanded={bookmarksOpen}
              onClick={() => setBookmarksOpen(!bookmarksOpen)}
            >
              {t("Bookmarks ({n})", { n: bookmarks.length })}
            </button>
          </div>
          {bookmarksOpen && (
            <div className="activity-bookmarks" aria-label={t("Bookmarks")}>
              {!bookmarks.length && <p>{t("No bookmarks for this text yet.")}</p>}
              {bookmarks.map((bookmark) => (
                <div key={bookmark.at} className="activity-bookmark">
                  <button
                    type="button"
                    onClick={() => {
                      controls.selectPage(bookmark.page);
                      setBookmarksOpen(false);
                      setRestore((n) => n + 1);
                    }}
                  >
                    {bookmark.name || t("Page {n}: {excerpt}", { n: bookmark.page + 1, excerpt: bookmark.excerpt })}
                  </button>
                  <label>
                    {t("Name for page {n}", { n: bookmark.page + 1 })}
                    <input
                      maxLength={80}
                      value={bookmark.name || ""}
                      onChange={(e) => controls.renameBookmark(bookmark.at, e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    aria-label={t("Remove bookmark for page {n}", { n: bookmark.page + 1 })}
                    onClick={() => controls.removeBookmark(bookmark.at)}
                  >
                    {t("Remove")}
                  </button>
                </div>
              ))}
            </div>
          )}
          <div
            ref={text}
            className="gesture-workspace__text activity-page"
            data-gesture-reader="panel"
            tabIndex={0}
            aria-label={t("Reading page {n}", { n: pages.length ? page + 1 : 0 })}
          >
            {pages[page] || t("No text yet")}
          </div>
          <QuickControls controls={controls} />
        </section>
      )}
      {config.mode === "cooking" && (
        <section className="activity-content" aria-label={t("Steps")}>
          {!compact && (
            <SourceEditor empty={!config.steps} title={config.steps ? t("Edit steps") : t("Add steps")}>
              <label>
                {t("Steps")}
                <textarea
                  rows={5}
                  maxLength={15000}
                  value={config.steps}
                  onChange={(e) => controls.changeConfig({ steps: e.target.value })}
                />
              </label>
            </SourceEditor>
          )}
          <p>
            {t("Step {n} of {total}", { n: steps.length ? step + 1 : 0, total: steps.length })}
          </p>
          <div className="gesture-workspace__text activity-page" tabIndex={0}>
            {steps[step] || t("No steps yet")}
          </div>
          <QuickControls controls={controls} />
          <div className="task-timer">
            <label>
              {t("Timer (minutes)")}
              <input
                type="number"
                min={0.1}
                max={1440}
                step={0.5}
                aria-label={t("Timer minutes")}
                value={config.timerSeconds / 60}
                onChange={(e) =>
                  controls.changeConfig({
                    timerSeconds: Number(e.target.value) * 60,
                  })
                }
              />
            </label>
            <button
              type="button"
              disabled={
                activeTimer || controls.timers?.busy || controls.blocked || controls.practice
              }
              onClick={() => controls.act("timer.start")}
            >
              {controls.timers?.busy
                ? t("Updating timer…")
                : activeTimer
                  ? activeTimerLabel
                  : t("Start {len} timer", {
                      len:
                        config.timerSeconds % 60 === 0
                          ? t("{n} min", { n: config.timerSeconds / 60 })
                          : t("{n} sec", { n: config.timerSeconds }),
                    })}
            </button>
            {activeTimer && (
              <button type="button" disabled={controls.timers?.busy} onClick={startTimer}>
                {t("Start another timer")}
              </button>
            )}
          </div>
        </section>
      )}
      {config.mode === "media" && (
        <section className="activity-bar" aria-label={t("Music controls")}>
          {[
            ["media.previous", "Previous track"],
            ["media.toggle", "Play / pause"],
            ["media.next", "Next track"],
            ["media.down", "Volume down"],
            ["media.up", "Volume up"],
          ].map(([action, label]) => (
            <button type="button" key={action} onClick={() => controls.act(action)}>
              {t(label)}
            </button>
          ))}
        </section>
      )}
      {config.mode === "phone" && (
        <section className="activity-content" aria-label={t("Phone controls")}>
          <p>{t("Control sound, flashlight and brightness. Keep Jirius visible for hand gestures.")}</p>
          <QuickControls controls={controls} />
        </section>
      )}
      <TimerCards timers={controls.timers} showFeedback={config.mode === "cooking"} />
    </>
  );
}
