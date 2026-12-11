import { lazy, Suspense, useState } from "react";
import ModalPanel from "./ModalPanel";
import Sheet, { ActionRow, Field, Group, More, Warn } from "./Sheet";
import { t } from "../i18n";

// jsQR is ~127 kB and is only reachable once the user actually taps "scan" during
// pairing — a one-time action most sessions never perform. Loading it on demand
// keeps it out of every cold start. The camera permission prompt and stream setup
// already make this screen non-instant, so the fetch hides inside that.
const QrScanner = lazy(() => import("./QrScanner"));

/* ANDROID FORK — Remote-PC pairing (Phase 3).
 *
 * Pairs the phone to the user's Windows PC so "do X on my PC" runs the whole task
 * on the PC's JARVIS backend over a WebSocket. Pairing is two steps: scan the QR the
 * desktop shows (Settings → Remote Access), then type the 6-digit PIN shown beside it.
 * The QR carries public identity material only (host, host_id/fingerprint/public_key,
 * one-use challenge id, scopes) — the PIN is kept OUT of the QR so a shoulder-surfer or
 * tailnet peer who only photographed the code can't complete the pairing.
 *
 * The QR advertises the PC's Tailscale address; brain/remote/pc.ts connects over it and
 * uses it from any network. Direct LAN fallback requires a TLS-protected link.
 *
 * Built from the shared Sheet pieces, so it reads like Settings and the dock's menus.
 */

// tone = the readout lamp (sp-readout--on/off/warn).
// Labels follow the language, so they are translated at render.
const STATE_META = {
  idle: { label: "Not paired", tone: "off" },
  connecting: { label: "Connecting…", tone: "off" },
  online: { label: "Online", tone: "on" },
  offline: { label: "Offline, retrying", tone: "off" },
  unauthorized: { label: "Identity rejected", tone: "warn" },
};

export default function MobileRemotePC({
  pcConfig,
  pcState,
  onPair,
  onUnpair,
  onViewScreen,
  onSendTask,
  taskBusy = false,
  onClose,
  tvConfig,
  onTvPair,
  onTvUnpair,
}) {
  const [tvHost, setTvHost] = useState(tvConfig?.host ?? "");
  const [tvBusy, setTvBusy] = useState(false);
  const [tvResult, setTvResult] = useState(null);
  const connectTv = async () => {
    setTvBusy(true);
    setTvResult(null);
    try {
      setTvResult(await onTvPair(tvHost));
    } finally {
      setTvBusy(false);
    }
  };
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const [task, setTask] = useState("");
  // After a valid QR scan we hold the parsed pairing config here and ask for the
  // 6-digit PIN shown on the PC (which is deliberately NOT in the QR) before pairing.
  const [pendingPair, setPendingPair] = useState(null);
  const [pin, setPin] = useState("");
  const [confirmUnpair, setConfirmUnpair] = useState(false); // two taps: re-pairing needs the PC

  const paired = Boolean(
    pcConfig?.host && pcConfig?.hostId && pcConfig?.hostFingerprint && pcConfig?.hostPublicKey,
  );
  const online = pcState === "online";
  const meta = STATE_META[pcState] || STATE_META.idle;

  // Parse the scanned QR (public identity material only — no PIN, no token). On
  // success we stage the config and ask for the on-screen PIN before pairing.
  const handleScanned = (text) => {
    setScanning(false);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      setScanError(
        t("That QR code isn't a Jirius pairing code — try the one shown in the Jirius window."),
      );
      return;
    }
    const payload = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : parsed;
    const hostId = payload?.host_id || payload?.hostId;
    const hostFingerprint = payload?.host_fingerprint || payload?.hostFingerprint;
    const hostPublicKey = payload?.host_public_key || payload?.hostPublicKey;
    const challengeId = payload?.challenge_id || payload?.pairingChallengeId;
    const expiresAt = Number(payload?.expires_at || payload?.expiresAt || 0);
    const scopes = Array.isArray(payload?.scopes) ? payload.scopes : [];
    if (
      payload?.kind !== "aura.pairing" ||
      !payload?.host ||
      !hostId ||
      !hostFingerprint ||
      !hostPublicKey ||
      !challengeId ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt * 1000 <= Date.now() ||
      !scopes.includes("tasks")
    ) {
      setScanError(t("That QR code is missing the PC address or pairing code — try again."));
      return;
    }
    setScanError("");
    // Stage the config; pairing needs the on-screen PIN too (not in the QR).
    setPin("");
    setPendingPair({
      host: String(payload.host),
      altHost: payload.altHost ? String(payload.altHost) : "",
      port: payload.port ? String(payload.port) : "8765",
      secure: Boolean(payload.secure),
      hostId: String(hostId),
      hostFingerprint: String(hostFingerprint),
      hostPublicKey: String(hostPublicKey),
      pairingChallengeId: String(challengeId),
      deviceName: "Aura Android",
    });
  };

  const confirmPin = () => {
    const clean = pin.replace(/\D/g, "");
    if (clean.length !== 6) {
      setScanError(t("Enter the 6-digit PIN shown on your PC."));
      return;
    }
    setScanError("");
    onPair({ ...pendingPair, pin: clean });
    setPendingPair(null);
    setPin("");
  };

  if (scanning) {
    return (
      <Suspense fallback={<ModalPanel title={t("Scan the QR code")}>{t("Starting the camera…")}</ModalPanel>}>
        <QrScanner onResult={handleScanned} onCancel={() => setScanning(false)} />
      </Suspense>
    );
  }

  if (pendingPair) {
    const ready = pin.replace(/\D/g, "").length === 6;
    return (
      <Sheet
        open
        title={t("Enter pairing PIN")}
        onClose={onClose}
        onBack={() => setPendingPair(null)}
        backLabel={t("Remote PC & TV")}
      >
        <div className="sp-sheet">
          <h2 className="sp-page-title">{t("Enter the PIN")}</h2>
          <p className="sp-lede">
            {t("Your PC shows a 6-digit PIN next to the code you just scanned. It expires in about two minutes.")}
          </p>
          <Group>
            <div className="sp-field">
              <input
                className="sp-input rpc-pin"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="123456"
                aria-label={t("Pairing PIN")}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                onKeyDown={(e) => e.key === "Enter" && ready && confirmPin()}
              />
            </div>
          </Group>
          {scanError && <Warn>{scanError}</Warn>}
          <button
            type="button"
            className="sp-btn sp-btn--primary rpc-wide"
            disabled={!ready}
            onClick={confirmPin}
          >
            {t("Pair this PC")}
          </button>
        </div>
      </Sheet>
    );
  }

  const address = paired ? `${pcConfig.host}:${pcConfig.port || 8765}` : "";
  return (
    <Sheet open title={t("Remote PC & TV")} onClose={onClose}>
      <div className="sp-sheet">
        <p className="sp-lede">
          {t("Hand whole tasks to your Windows PC, and control an Android TV on this Wi-Fi, from here or by voice.")}
        </p>

        <Group title={t("PC")}>
          <div className="sp-field sp-row">
            <span className="rpc-name">
              <span className="sp-label">{paired ? t("Windows PC") : t("No PC paired")}</span>
              {paired && <span className="sp-desc sp-mono">{address}</span>}
            </span>
            {paired && <span className={`sp-readout sp-readout--${meta.tone}`}>{t(meta.label)}</span>}
          </div>
          {paired && (
            <ActionRow
              icon="monitor"
              title={t("View and control the screen")}
              desc={
                online
                  ? t("Live screen, with control approved on this phone.")
                  : t("Available once the PC is online.")
              }
              disabled={!online}
              onClick={onViewScreen}
            />
          )}
          {paired && onSendTask && (
            <ActionRow
              icon="camera"
              title={t("Get a screenshot")}
              desc={t("Approve the capture on this phone. The image appears in chat.")}
              disabled={taskBusy || pcState === "unauthorized"}
              onClick={() => onSendTask("take a screenshot")}
            />
          )}
          {paired && onSendTask && (
            <Field
              label={t("Send a task to your PC")}
              hint={
                pcState === "unauthorized"
                  ? t("Scan a fresh pairing code to reconnect this phone.")
                  : online
                    ? t("Confirm on this phone when asked. Progress and the result appear in chat.")
                    : t("Jirius will try to reconnect before sending. Keep the PC and Tailscale on.")
              }
            >
              <form onSubmit={(event) => {
                event.preventDefault();
                if (task.trim() && !taskBusy && pcState !== "unauthorized") onSendTask(task.trim());
              }}>
                <textarea
                  className="sp-input"
                  rows={3}
                  value={task}
                  onChange={(event) => setTask(event.target.value)}
                  placeholder={t("Open Notepad and write a shopping list")}
                  aria-label={t("Task for your Windows PC")}
                />
                <button
                  type="submit"
                  className="sp-btn"
                  disabled={!task.trim() || taskBusy || pcState === "unauthorized"}
                >
                  {taskBusy ? t("Finish the current request first") : t("Send to PC")}
                </button>
              </form>
            </Field>
          )}
          <ActionRow
            icon="camera"
            title={paired ? t("Scan a new pairing code") : t("Scan the code on your PC")}
            desc={t("On the PC: Jirius, Settings, Remote Access.")}
            onClick={() => {
              setScanError("");
              setScanning(true);
            }}
          />
          {scanError && (
            <div className="sp-field">
              <Warn>{scanError}</Warn>
            </div>
          )}
          <div className="sp-field">
            <More label={t("How pairing works")}>
              {t("The code carries the PC's address and an expiring identity challenge, never a password. When Tailscale is set up it includes that address too, so Jirius reaches the PC from any network. Keep Tailscale connected on both devices.")}
              {paired && pcConfig.hostFingerprint && (
                <> {t("This PC's identity: {f}", { f: pcConfig.hostFingerprint.slice(0, 24) })}…</>
              )}
            </More>
          </div>
        </Group>
        {paired && (
          <button
            type="button"
            className={`sp-btn sp-btn--danger rpc-wide ${confirmUnpair ? "is-armed" : ""}`}
            onClick={() => {
              if (!confirmUnpair) return setConfirmUnpair(true);
              onUnpair();
              onClose();
            }}
            onBlur={() => setConfirmUnpair(false)}
          >
            {confirmUnpair ? t("Tap again to unpair") : t("Unpair this PC")}
          </button>
        )}

        {/* The user's TV — network ADB from this phone; nothing is installed on the TV. */}
        <Group title={t("TV")}>
          <div className="sp-field sp-row">
            <span className="sp-label">
              {tvConfig ? tvConfig.model || t("Android TV") : t("No TV set up")}
            </span>
            {tvConfig && <span className="sp-readout sp-readout--on">{tvConfig.host}</span>}
          </div>
          <Field
            label={t("TV's IP address")}
            hint={t("On the TV: Settings, Network shows it. Two routers at home? Add the TV's Tailscale address after a comma; Jirius uses whichever answers.")}
          >
            <div className="sp-inline">
              <input
                className="sp-input sp-mono"
                type="text"
                inputMode="text"
                placeholder="192.168.0.50"
                aria-label={t("TV's IP address")}
                value={tvHost}
                onChange={(e) => setTvHost(e.target.value.trim())}
              />
              <button
                type="button"
                className="sp-btn"
                disabled={tvBusy || !tvHost}
                onClick={connectTv}
              >
                {tvBusy ? t("Waiting…") : tvConfig ? t("Reconnect") : t("Connect")}
              </button>
            </div>
          </Field>
          {tvBusy && (
            <div className="sp-field">
              <span className="sp-desc">
                {t("If the TV asks “Allow USB debugging?”, tick Always allow and press OK.")}
              </span>
            </div>
          )}
          {tvResult && (
            <div className="sp-field">
              <span className={`sp-desc ${tvResult.ok ? "skill-out" : "skill-err"}`}>
                {tvResult.summary}
              </span>
            </div>
          )}
          <div className="sp-field">
            <More label={t("First time on this TV")}>
              {t("On the TV: Settings, Device Preferences, About. Click Build 7 times, then turn on USB debugging in Developer options. Then enter its IP above and tap Connect.")}
            </More>
          </div>
        </Group>
        {tvConfig && (
          <button
            type="button"
            className="sp-btn sp-btn--danger rpc-wide"
            onClick={() => {
              onTvUnpair();
              setTvResult(null);
            }}
          >
            {t("Forget this TV")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
