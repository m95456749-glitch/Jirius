/* What the home screen says and runs, apart from how it looks: the readiness rows (what a
   request depends on), running a routine, and the greeting and weather in words. */

import { getLanguage, t } from "../i18n";

const PC_READOUT = {
  idle: ["Not paired", "off"],
  connecting: ["Connecting…", "off"],
  online: ["Online", "on"],
  offline: ["Offline", "off"],
  unauthorized: ["Pairing rejected", "warn"],
};

/** What a request depends on, one row each; `need`/`go` word the ones that can need the user
 *  (the phone home shows those as a line: "App control is off" … "Allow"). */
export function readinessRows({
  sysInfo = {},
  appControlOn,
  pcConfig,
  pcState,
  tvConfig,
  onOpenSettings,
  onOpenRemote,
  onOpenAppControl,
}) {
  const wake = sysInfo.wake_word !== false;
  const ranked = sysInfo.routing?.models?.length ?? 0;
  const pinned = sysInfo.model_override !== "auto" && sysInfo.model_override;
  const [pcText, pcTone] = pcConfig ? PC_READOUT[pcState] || PC_READOUT.offline : PC_READOUT.idle;
  const rows = [
    {
      icon: "mic",
      label: t("Voice"),
      value: wake ? t("Wake word on") : t("Mic button only"),
      tone: wake ? "on" : "off",
      onClick: () => onOpenSettings("voice"),
    },
    {
      icon: "hand",
      label: t("App control"),
      value: appControlOn == null ? t("Checking…") : appControlOn ? t("On") : t("Off, tap to allow"),
      tone: appControlOn ? "on" : appControlOn === false ? "warn" : "off",
      onClick: onOpenAppControl,
      need: t("App control is off"),
      go: t("Allow"),
    },
    {
      icon: "spark",
      label: t("Model"),
      value: pinned || (ranked ? t("Auto · {n} models", { n: ranked }) : t("Auto")),
      tone: "on",
      onClick: () => onOpenSettings("models"),
    },
    {
      icon: "monitor",
      label: t("PC"),
      value: t(pcText),
      tone: pcTone,
      onClick: onOpenRemote,
      need: t("Your PC rejected the pairing"),
      go: t("Pair again"),
    },
    {
      icon: "tv",
      label: t("TV"),
      value: tvConfig ? tvConfig.model || t("Set up") : t("Not set up"),
      tone: tvConfig ? "on" : "off",
      onClick: onOpenRemote,
    },
  ];
  return rows;
}

/** Run a saved routine the way a timed one runs: its steps become an ordinary turn
 *  (routines.ts), so each step still reports its own real result. */
export async function runRoutine(runAction, onSend, name) {
  const res = await runAction({ type: "routine", do: "run", name });
  if (res?.ok) onSend(res.summary, t("Run {name}", { name }));
  return res;
}

export function greeting(h) {
  return h < 5
    ? t("Good evening")
    : h < 12
      ? t("Good morning")
      : h < 17
        ? t("Good afternoon")
        : t("Good evening");
}

// The weather's conditions (wmoCodes.ts) are either a description or a thing that's falling.
const DESCRIBES = /^(clear|mainly clear|partly cloudy|overcast)$/;

/** The weather as one sentence: "It's 25° and overcast in Mumbai." */
export function weatherLine(w) {
  if (w?.temp == null || !Number.isFinite(Number(w.temp))) return "";
  const temp = `${Math.round(Number(w.temp))}°`;
  const city = w.location && w.location !== "—" ? w.location.split(",")[0].trim() : "";
  const where = city ? (getLanguage() === "en" ? ` in ${city}` : ` در ${city}`) : "";
  const c = String(w.condition || "")
    .trim()
    .toLowerCase();
  if (!c || c === "—") return t("It's {temp}{where}.", { temp, where });
  if (DESCRIBES.test(c)) return t("It's {temp} and {c}{where}.", { temp, c, where });
  return t("It's {temp}{where}, with {c}.", {
    temp,
    where,
    c: c === "thunderstorm" ? "thunderstorms" : c,
  });
}
