import { useCallback, useEffect, useState } from "react";
import { t } from "../i18n";
import {
  readEcosystemHealth,
  exportDiagnostics,
  androidPlatform,
  requestNotificationAccess,
} from "../brain/platform";
import { diagnosticReport, ecosystemHealth } from "../brain/ecosystemHealth";
import { turnTimelineExport } from "../brain/platform/turnTimeline";
import { Group } from "./Sheet";

export default function EcosystemHealth({
  sysInfo,
  pcState,
  pcVersion,
  tasks,
  onNavigate,
  onPair,
  onTest,
}) {
  const [native, setNative] = useState(null);
  const [message, setMessage] = useState("");
  const refresh = useCallback(async () => {
    const value = await readEcosystemHealth();
    setNative(value);
    if (!value?.ok)
      setMessage(t("Native health is unavailable. Reopen NEX on the phone and refresh."));
  }, []);
  useEffect(() => {
    let disposed = false;
    const read = () => {
      if (document.visibilityState !== "hidden")
        void readEcosystemHealth().then((value) => {
          if (!disposed) setNative(value);
        });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  const rows = ecosystemHealth(native, sysInfo, pcState, pcVersion);
  const repair = async (action) => {
    if (action === "refresh") return refresh();
    if (action === "keys") return onNavigate("keys");
    if (action === "pair") return onPair();
    if (action === "test") return onTest?.();
    const result =
      action === "notification_access"
        ? await requestNotificationAccess()
        : action === "accessibility"
          ? await androidPlatform.openAccessibilitySettings()
          : await androidPlatform.system.control(action);
    setMessage(result.summary);
  };
  return (
    <>
      <Group title={t("Ecosystem Health")}>
        {rows.map((row) => (
          <div className="sp-field" key={row.id}>
            <div className="sp-row">
              <span className="sp-label">{row.label}</span>
              <span
                className={`sp-lamp ${row.status === "ready" ? "sp-lamp--on" : "sp-lamp--warn"}`}
              >
                {row.status === "ready"
                  ? t("Ready")
                  : row.status === "attention"
                    ? t("Needs attention")
                    : row.status === "unknown"
                      ? t("Not verified")
                      : t("Unavailable")}
              </span>
            </div>
            <p className="sp-desc">{row.detail}</p>
            {row.repair && (
              <button className="sp-btn" onClick={() => void repair(row.repair)}>
                {row.repair === "refresh"
                  ? t("Refresh")
                  : row.repair === "test"
                    ? t("Run connection test")
                    : row.repair === "pair"
                      ? t("Open PC connection")
                      : row.repair === "keys"
                        ? t("Open API keys")
                        : t("Open {label} settings", { label: row.label.toLowerCase() })}
              </button>
            )}
          </div>
        ))}
      </Group>
      <Group title={t("Diagnostic export")}>
        <div className="sp-field">
          <p className="sp-desc">
            {t("Includes versions, timings, error categories and report-local task identifiers. Credentials, prompts, messages, screenshots and document contents are excluded.")}
          </p>
          <button
            className="sp-btn"
            onClick={async () => {
              // Last 20 per-turn timelines: no transcripts, no audio, no build SHA claim (see turnTimelineExport).
              const report = {
                ...diagnosticReport(
                  rows,
                  tasks || [],
                  native?.appVersion || "",
                  pcVersion || "",
                ),
                turn_timeline: turnTimelineExport(),
              };
              const result = await exportDiagnostics(JSON.stringify(report));
              setMessage(result.summary);
            }}
          >
            {t("Export diagnostics")}
          </button>
          {message && (
            <p className="sp-desc" role="status">
              {message}
            </p>
          )}
        </div>
      </Group>
    </>
  );
}
