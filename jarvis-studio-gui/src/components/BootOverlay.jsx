import { useEffect, useState } from "react";
import { t } from "../i18n";
import "./setup-progress.css";
import "../design/nx2/nx2.css";
import splashBg from "../design/nx2/assets/bg-splash.webp";
import splashLogo from "../design/nx2/assets/logo-wave.webp";

// How long the splash stays on screen after the backend connects, so it fades out.
const LEAVE_MS = 800;

// The startup logic (connection wait, the 40 s "needs attention" switch, continue and retry)
// is the same for both looks. `splash` only changes the frame: on the phone the NEX splash
// (design/nx2) wraps the same card; the desktop keeps its card.
export default function BootOverlay({
  connected,
  onContinue,
  localAssistant = false,
  splash = false,
}) {
  const [secs, setSecs] = useState(0);
  // boot: on screen while connecting. leaving: connected, fading out (phone splash only).
  // hidden: gone. A later disconnect brings it back to boot, as before.
  const [phase, setPhase] = useState(connected ? "hidden" : "boot");
  const [wasConnected, setWasConnected] = useState(connected);
  // A change of `connected` is handled during render (React's pattern for state that follows a
  // prop), so the splash never paints one stale frame.
  if (wasConnected !== connected) {
    setWasConnected(connected);
    if (connected) setPhase((p) => (p === "boot" && splash ? "leaving" : "hidden"));
    else setPhase("boot");
  }
  useEffect(() => {
    if (phase !== "leaving") return;
    const timer = setTimeout(() => setPhase("hidden"), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  useEffect(() => {
    if (connected) return;
    const start = Date.now();
    const timer = setInterval(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [connected]);
  if (phase === "hidden") return null;
  const leaving = phase === "leaving";
  const native = Boolean(window.__TAURI_INTERNALS__);
  const card = (
    <div className="setup-card" role="dialog" aria-modal="true" aria-labelledby="boot-title">
      <div className="setup-kicker">
        {secs < 40 ? t("Starting") : t("Connection needs attention")}
      </div>
      {!splash && (
        <h1 id="boot-title" className="setup-title">
          NEX
        </h1>
      )}
      <p className="setup-sub" role="status">
        {secs < 40
          ? t("Connecting to the assistant…")
          : localAssistant
            ? t("The local assistant could not finish startup. Retry or use reading and steps.")
            : t("The desktop backend has not connected. You can retry or use local activities.")}
      </p>
      <button type="button" className="setup-retry" onClick={onContinue}>
        {t("Continue with local features")}
      </button>
      <button type="button" className="setup-retry" onClick={() => window.location.reload()}>
        {t("Retry startup")}
      </button>
      <details className="setup-foot">
        <summary>{t("Connection help")}</summary>
        <p>
          {localAssistant
            ? t(
                "The assistant runs in this app. Retry startup if local configuration could not load; you can still use reading and steps.",
              )
            : native
              ? t(
                  "Restart NEX if the backend is unavailable. Backend diagnostics are in the app's backend.log.",
                )
              : t(
                  "This desktop preview needs its backend running on this computer. Reading and steps work without it. The Android preview runs its assistant in the browser.",
                )}
        </p>
      </details>
    </div>
  );
  if (!splash) {
    return <div className="setup-overlay">{card}</div>;
  }
  return (
    <div className={`setup-overlay nx2-splash${leaving ? " leaving" : ""}`}>
      <img className="nx2-splash-bg" src={splashBg} alt="" />
      <div className="nx2-splash-center">
        <img className="nx2-splash-logo" src={splashLogo} alt="" />
        <h1 id="boot-title" className="nx2-splash-word" dir="ltr">
          NEX
        </h1>
        <p className="nx2-splash-tag">{t("Your Personal AI Assistant")}</p>
      </div>
      {card}
    </div>
  );
}
