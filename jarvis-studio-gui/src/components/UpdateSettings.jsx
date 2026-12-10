import { ActionRow, Field, Toggle } from "./Sheet";
import { t } from "../i18n";

export default function UpdateSettings({ updater, onCloseSettings }) {
  const { state, busy, act, open, check } = updater;
  return <>
    <Field label={t("Jirius {version}", { version: state.currentVersion || "…" })} hint={state.currentCode ? t("Build {code}", { code: state.currentCode }) : undefined} />
    <ActionRow icon="refresh" title={t("Check now")} disabled={busy} desc={state.checkedAt ? t("Last checked {when}", { when: new Date(state.checkedAt).toLocaleString() }) : t("Check GitHub for a newer release")} onClick={() => { onCloseSettings(); void check(); }} />
    {state.release && <ActionRow icon="download" title={t("Jirius {version} available", { version: state.release.versionName })} desc={state.phase === "ready" ? t("Downloaded and ready to install") : t("View features and update")} onClick={() => { onCloseSettings(); open(); }} />}
    <Toggle label={t("Check for updates automatically")} checked={state.automatic !== false} onChange={(automatic) => void act("preferences", { automatic })} hint={t("Check when Jirius opens and periodically in the background.")} />
    <Toggle label={t("Automatically download on Wi-Fi")} checked={state.autoDownload === true} onChange={(autoDownload) => void act("preferences", { autoDownload })} hint={t("Prepare updates on Wi-Fi. Installation always asks for your confirmation.")} />
    {state.error && <Field label={t("Update status")} hint={state.error} />}
  </>;
}
