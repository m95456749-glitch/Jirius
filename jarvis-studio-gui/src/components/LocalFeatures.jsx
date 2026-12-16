import { t } from "../i18n";
import "./local-features.css";

export default function LocalFeatures({ onConnect, connected, onOpenActivity }) {
  return (
    <div className="local-features" role="status">
      <span>
        {connected
          ? t("Local features are available. AI features need a provider key.")
          : t("Backend disconnected. Reading, steps and local camera practice are available.")}
      </span>
      <div className="local-feature-actions">
        <button type="button" onClick={() => onOpenActivity("reading")}>{t("Read text")}</button>
        <button type="button" onClick={() => onOpenActivity("cooking")}>{t("Follow steps")}</button>
        <button type="button" onClick={onConnect}>{t("Set up AI")}</button>
      </div>
    </div>
  );
}
