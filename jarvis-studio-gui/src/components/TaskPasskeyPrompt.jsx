import { useState } from "react";
import Sheet, { Field } from "./Sheet";
import { t } from "../i18n";

export default function TaskPasskeyPrompt({ request, onRespond }) {
  const [passkey, setPasskey] = useState("");
  const cancel = () => { setPasskey(""); onRespond(null); };
  return (
    <Sheet open className="sp--assist-keep" title={t("Enter laptop task passkey")} onClose={cancel}>
      <form className="sp-sheet" onSubmit={(event) => {
        event.preventDefault();
        if (onRespond(passkey)) setPasskey("");
      }}>
        <p className="sp-lede">{t("Enter the passkey you set on your laptop for this task.")}</p>
        <p>{request.goal}</p>
        <Field label={t("Laptop task passkey")} hint={t("Required for each new phone task. This phone does not save it.")}>
          <input className="sp-input" type="password" value={passkey}
            autoComplete="off" autoCapitalize="none" spellCheck={false}
            minLength={8} maxLength={128} required autoFocus
            aria-label={t("Laptop task passkey")} onChange={(event) => setPasskey(event.target.value)} />
        </Field>
        <button className="sp-btn" type="submit" disabled={passkey.length < 8}>{t("Continue")}</button>
        <button className="sp-btn sp-btn--ghost" type="button" onClick={cancel}>{t("Cancel task")}</button>
      </form>
    </Sheet>
  );
}
