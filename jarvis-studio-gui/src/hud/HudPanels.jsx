/* HudPanels.jsx — the menus that open over the home screen: Skills, Capabilities,
   Device (the desktop's Power), Memory and the chat, plus the agent row. The home
   screen's own cards are widgets.jsx. Each menu is a Sheet: full screen on a phone. */

import { useState, useEffect, useRef, useCallback, memo } from "react";
import { IS_MOBILE } from "../hooks/useAssistant";
import ResponseRenderer from "../components/ResponseRenderer";
import ChatToolActivity from "../components/ChatToolActivity";
import Icon from "../components/Icon";
import StateMessage from "../components/StateMessage";
import Sheet, { ActionRow, Field, Group, HeaderButton, Toggle } from "../components/Sheet";
import { useAndroidBack } from "../hooks/useAndroidBack";
import { digestEnabled, setDigestEnabled } from "../brain/memory/digest";
import { agentById, agentsFor } from "../brain/agents";
import { t, getLanguage } from "../i18n";
import { LiveCallOrb } from "./PhoneHome";
import { RoutinesWidget } from "./widgets";

/* ───────── Skills — quick tools, with their results shown in place ───────── */
export function SkillsOverlay({
  onOpenHandsFree,
  open,
  onClose,
  recordings = {},
  runAction,
  allowedDirs = [],
  onSaveDirs,
}) {
  const [qrText, setQrText] = useState("");
  const [qr, setQr] = useState(null); // {imageUrl, text}
  const [clip, setClip] = useState(null); // ToolResult
  const [dirPath, setDirPath] = useState("");
  const [newDir, setNewDir] = useState("");

  // The phone's runAction resolves to the tool's result; the desktop's is
  // fire-and-forget (the backend shows the outcome itself), so close there.
  const run = async (spec) => {
    const r = await runAction(spec);
    if (r === undefined) onClose();
    return r;
  };
  const makeQr = async () => {
    const t = qrText.trim();
    if (!t) return;
    const r = await run({ type: "qr_code", text: t });
    if (r?.ok && r.data?.imageUrl) setQr({ imageUrl: r.data.imageUrl, text: t });
  };
  const listDir = () => dirPath.trim() && run({ type: "list_dir", path: dirPath.trim() });
  const addDir = () => {
    const d = newDir.trim().replace(/^["']|["']$/g, "");
    if (d && !allowedDirs.includes(d)) onSaveDirs([...allowedDirs, d]);
    setNewDir("");
  };

  return (
    <Sheet
      open={open}
      title={t("Skills")}
      sub={t("Quick tools NEX can run for you right now")}
      onClose={onClose}
    >
      <div className="sp-sheet">
        <Group title={t("Activities")}>
          <ActionRow
            icon="skills"
            title={t("Read text")}
            desc={t("Read and save bookmarks without an AI key.")}
            onClick={() => {
              onClose();
              onOpenHandsFree?.("reading");
            }}
          />
          <ActionRow
            icon="skills"
            title={t("Follow steps")}
            desc={t("Keep your place in a recipe or instructions.")}
            onClick={() => {
              onClose();
              onOpenHandsFree?.("cooking");
            }}
          />
          <ActionRow
            icon="hand"
            title={t("All activities & gestures")}
            desc={t("Music, setup, practice and your own poses.")}
            onClick={() => {
              onClose();
              onOpenHandsFree?.();
            }}
          />
        </Group>
        <Group title={t("QR code")}>
          <Field hint={t("Anyone who scans it gets this link or text.")}>
            <div className="sp-inline">
              <input
                className="sp-input"
                value={qrText}
                placeholder={t("Link or text")}
                onChange={(e) => setQrText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && makeQr()}
                aria-label={t("QR code contents")}
              />
              <button type="button" className="sp-btn" onClick={makeQr} disabled={!qrText.trim()}>
                {t("Make")}
              </button>
            </div>
          </Field>
          {qr && (
            <div className="sp-field skill-qr">
              <img src={qr.imageUrl} alt={t("QR code for {text}", { text: qr.text })} width="200" height="200" />
              <span className="sp-desc">{qr.text}</span>
            </div>
          )}
        </Group>

        {IS_MOBILE && (
          <Group title={t("Clipboard")}>
            <ActionRow
              icon="clipboard"
              title={t("Read clipboard")}
              desc={t("Shows the last thing you copied.")}
              onClick={async () => setClip(await run({ type: "clipboard" }))}
            />
            {clip && (
              <div className="sp-field">
                <span className={`sp-desc ${clip.ok === false ? "skill-err" : "skill-out"}`}>
                  {clip.summary}
                </span>
              </div>
            )}
          </Group>
        )}

        {!IS_MOBILE && (
          <>
            <Group title={t("Recording")}>
              {[
                ["audio", "Microphone"],
                ["video", "Webcam"],
                ["screen", "Screen"],
              ].map(([media, label]) => (
                <Toggle
                  key={media}
                  label={t(label)}
                  checked={Boolean(recordings[media])}
                  onChange={(on) => runAction({ type: "record", media, do: on ? "start" : "stop" })}
                />
              ))}
              <div className="sp-field">
                <span className="sp-desc">
                  {t("Runs until you switch it off. Saved to your NEX storage folder.")}
                </span>
              </div>
            </Group>
            <Group title={t("Quick tools")}>
              <ActionRow
                icon="camera"
                title={t("Take a screenshot")}
                onClick={() => run({ type: "screenshot" })}
              />
              <Field label={t("List an approved folder")}>
                <div className="sp-inline">
                  <input
                    className="sp-input sp-mono"
                    value={dirPath}
                    placeholder="C:\Users\you\Documents"
                    onChange={(e) => setDirPath(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && listDir()}
                  />
                  <button
                    type="button"
                    className="sp-btn"
                    disabled={!dirPath.trim()}
                    onClick={listDir}
                  >
                    {t("List")}
                  </button>
                </div>
              </Field>
            </Group>
            <Group title={t("Folders NEX can read")}>
              <Field hint={t("It can list these and read files inside, asking you each time. It can never run, write, move or delete anything.")}>
                <div className="dirlist">
                  {allowedDirs.length === 0 && (
                    <StateMessage variant="empty" icon="folder" title={t("No folders yet")}>
                      {t("Add one to let NEX read files from it.")}
                    </StateMessage>
                  )}
                  {allowedDirs.map((d) => (
                    <div key={d} className="dirlist-row">
                      <span className="dirlist-path" title={d}>
                        {d}
                      </span>
                      <button
                        className="dirlist-rm"
                        aria-label={t("Remove {path}", { path: d })}
                        onClick={() => onSaveDirs(allowedDirs.filter((x) => x !== d))}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="sp-inline">
                  <input
                    className="sp-input sp-mono"
                    value={newDir}
                    placeholder="C:\Users\you\Documents"
                    onChange={(e) => setNewDir(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addDir()}
                  />
                  <button type="button" className="sp-btn" onClick={addDir}>
                    {t("Add")}
                  </button>
                </div>
              </Field>
            </Group>
          </>
        )}
      </div>
    </Sheet>
  );
}

/* ───────── Capabilities — what to ask, with examples that fill the chat box ───────── */
// `say` is an example request. Tapping it puts it in the chat box to edit or send,
// never sends straight away: "Remind me at 6 pm" would really set a reminder.
const MOBILE_CAPABILITIES = [
  {
    group: "Talk and remember",
    items: [
      { t: "Answer questions and explain things", say: "Explain how a heat pump works" },
      { t: "Remember things you tell it", say: "What do you remember about me?" },
      {
        t: "Look at a photo you send",
        note: "Tap the paperclip in the chat. Needs a Gemini or Vertex AI key.",
      },
      {
        t: "Short, chatty replies",
        note: "Turn on conversation mode with the speech-bubble button at the top of Chat.",
      },
    ],
  },
  {
    group: "On this phone",
    items: [
      { t: "Open apps and websites", say: "Open YouTube" },
      {
        t: "Do tasks inside other apps",
        say: "Open Spotify and play lofi beats",
        note: "Needs app control: tap it on the home screen's Needs you card.",
      },
      { t: "Set media volume or mute", say: "Set the volume to 30%" },
      { t: "Read your clipboard", say: "What's on my clipboard?" },
    ],
  },
  {
    group: "Out in the world",
    items: [
      { t: "Weather and forecasts", say: "Will it rain tomorrow?" },
      { t: "News headlines", say: "What's in the tech news today?" },
      { t: "Places nearby and directions", say: "Find a pharmacy near me" },
      { t: "Search the web", say: "Search the web for budget wireless earbuds" },
    ],
  },
  {
    group: "Agenda and alarms",
    items: [
      { t: "Reminders with a real alarm", say: "Remind me at 6 pm to call Mum" },
      { t: "Timers and alarms in your Clock app", say: "Set a timer for 10 minutes" },
      { t: "Today's agenda", say: "What's on my agenda today?" },
    ],
  },
  {
    group: "Your PC",
    items: [
      {
        t: "Run tasks on your paired Windows PC",
        say: "On my PC, open Notepad",
        note: "Pair it in Settings ▸ Devices.",
      },
    ],
  },
  {
    group: "This screen",
    items: [{ t: "Restyle the home screen", say: "Make the accent colour amber" }],
  },
];

const CAPABILITIES = [
  {
    group: "Conversation",
    items: [
      "Answer questions, explain, advise",
      "Render charts, tables, schedules and flowcharts",
      "Translate text, typed or from the camera",
      "Talk by wake word, Ctrl+Space, always-on listening, native voice, or chat",
      "Conversation mode: short, natural back-and-forth",
      "Speak with a British neural voice (offline Piper, or ElevenLabs)",
      "Attach an image or document in chat and ask about it",
    ],
  },
  {
    group: "Memory",
    items: [
      "Remember durable facts about you across sessions",
      "Recall recent conversation context",
      "Forget facts on request",
    ],
  },
  {
    group: "Your computer",
    items: [
      "Open and close apps and folders",
      "Search the web and open links",
      "Volume up and down, exact volume, mute, media keys",
      "Lock the screen",
      "Read your clipboard on request",
    ],
  },
  {
    group: "Web browser",
    items: [
      "Autopilot: give a whole task, like “play lofi on YouTube”, and it clicks and types until it's done",
      "You hear the outcome, not the steps",
      "Reads and summarises a page",
    ],
  },
  {
    group: "Desktop autopilot",
    items: [
      "Drives desktop apps by their named controls (asks once)",
      "Focuses or launches the right window itself",
      "Kill switch: slam the mouse into the top-left corner, press Stop, or say “disarm”",
    ],
  },
  { group: "Power (asks first)", items: ["Shut down, restart, sleep, hibernate, log off"] },
  {
    group: "Create and capture",
    items: [
      "Screenshots and QR codes",
      "Generate images (needs a Gemini key)",
      "Record audio, webcam or screen until you stop",
      "Make PDFs from text, and open files it created",
    ],
  },
  {
    group: "Read",
    items: [
      "Read and summarise PDFs",
      "List approved folders and read approved text files (asks first)",
      "Look at your screen and answer questions about it",
    ],
  },
  {
    group: "Out in the world",
    items: [
      "Current weather and a multi-day forecast",
      "Nearby places: food, cafés, pharmacies, ATMs, fuel",
      "Directions and travel time",
      "Latest news headlines by topic",
    ],
  },
  {
    group: "Clock, reminders and routines",
    items: [
      "Alarms and timers in your Clock app",
      "One-off reminders (agenda plus a real alarm)",
      "Recurring routines and spoken briefings",
      "Manage your daily agenda",
    ],
  },
  {
    group: "Learns and adapts",
    items: [
      "Playbooks: named multi-step recipes you teach it",
      "Restyle the HUD: colour, background, density",
      "Show, hide or rearrange panels by voice",
    ],
  },
  { group: "Apps", items: ["Spotify: play, pause, next, previous, play a song"] },
];

// Everything an item says, for the search box — both the English source and its Persian
// rendering, so a Persian query finds an item described in English.
const capText = (it) => {
  const fields = typeof it === "string" ? [it] : [it.t, it.say, it.note].filter(Boolean);
  return fields.map((s) => `${s}\n${t(s)}`).join(" ").toLowerCase();
};
const groupText = (g) => `${g}\n${t(g)}`.toLowerCase();

/** Ideas. On a phone your routines live here too: the home shows two of them to run. */
export function CapabilitiesOverlay({ open, onClose, onTry, status, runAction, onSend }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const all = IS_MOBILE ? MOBILE_CAPABILITIES : CAPABILITIES;
  const caps = q
    ? all
        .map((c) =>
          groupText(c.group).includes(q)
            ? c
            : { ...c, items: c.items.filter((it) => capText(it).includes(q)) },
        )
        .filter((c) => c.items.length)
    : all;
  return (
    <Sheet
      open={open}
      title={IS_MOBILE ? t("Ideas") : t("Capabilities")}
      sub={t("Things you can ask, in plain words, by voice or in chat")}
      onClose={onClose}
    >
      <div className="sp-sheet">
        <label className="sp-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Search what NEX can do…")}
            aria-label={t("Search capabilities")}
          />
        </label>
        {!q && IS_MOBILE && runAction && (
          <div className="ph-routines">
            <RoutinesWidget status={status} runAction={runAction} onSend={onSend} />
          </div>
        )}
        {!q && onTry && IS_MOBILE && (
          <p className="sp-lede">{t("Tap an example to put it in the chat box.")}</p>
        )}
        {caps.length === 0 && (
          <div className="sp-none">
            <span>{t("Nothing matches “{query}”.", { query })}</span>
            {onTry && (
              <button type="button" className="btn btn--sm" onClick={() => onTry(query.trim())}>
                <Icon name="send" size={13} />
                {t("Ask NEX anyway")}
              </button>
            )}
          </div>
        )}
        {caps.map((c) => (
          <Group key={c.group} title={t(c.group)}>
            {c.items.map((it) => {
              const item = typeof it === "string" ? { t: it } : it;
              const body = (
                <>
                  <span className="sp-label">{t(item.t)}</span>
                  {item.say && <span className="cap-say">“{t(item.say)}”</span>}
                  {item.note && <span className="sp-desc">{t(item.note)}</span>}
                </>
              );
              return item.say && onTry ? (
                <button
                  type="button"
                  key={item.t}
                  className="sp-field cap-row"
                  onClick={() => onTry(t(item.say))}
                  aria-label={t("{label}. Try: {say}", { label: t(item.t), say: t(item.say) })}
                >
                  <span className="cap-text">{body}</span>
                  <Icon name="chat" size={18} className="cap-go" />
                </button>
              ) : (
                <div key={item.t} className="sp-field cap-row">
                  <span className="cap-text">{body}</span>
                </div>
              );
            })}
          </Group>
        ))}
      </div>
    </Sheet>
  );
}

/* ───────── Memory overlay — everything NEX has stored, with forget ─────────
   Port of the desktop's MemoryOverlay. The phone has no "learned routines" tab:
   verified workflows live in the Playbooks list with their status. */
const MEM_KINDS = [
  {
    key: "facts",
    kind: "fact",
    label: "About you",
    color: "var(--ac)",
    note: "NEX reads these before every reply.",
  },
  {
    key: "playbooks",
    kind: "playbook",
    label: "Playbooks",
    color: "#6ee7a8",
    note: "Step-by-step recipes NEX learned for tasks. Not your routines: those are on the home screen. A playbook runs on its own only after three verified successes.",
  },
  {
    key: "conversations",
    kind: "conversation",
    label: "Saved chats",
    color: "#8fa9bd",
    note: "Past conversations. Open one to pick up where you left off.",
  },
  // Phone only: the phone's brain learns them (learnedPhrasings.ts).
  ...(IS_MOBILE
    ? [
        {
          key: "phrasings",
          kind: "phrasing",
          label: "Learned phrasings",
          color: "#e8b86e",
          note: "Ways you say a quick command that NEX learned from its AI model's answers. Once the model has answered one the same way twice, it runs instantly with no model. Forget one if it does the wrong thing.",
        },
      ]
    : []),
];
const PLAYBOOK_STATUS = {
  draft: "Reference",
  candidate: "Learning",
  promoted: "Verified",
  disabled: "Disabled",
};

const memTitle = (key, x) =>
  key === "facts"
    ? x.text
    : key === "conversations"
      ? x.title
      : key === "phrasings"
        ? x.said
        : x.name;

function memDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(getLanguage() === "fa" ? "fa-IR" : "en-GB", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

export function MemoryOverlay({
  open,
  onClose,
  memory,
  currentCount = 0,
  onRemember,
  onForget,
  onOpenConversation,
  onOpenChat,
}) {
  const [tab, setTab] = useState("facts");
  const [draft, setDraft] = useState("");
  const [digestOn, setDigestOn] = useState(digestEnabled);
  const [armed, setArmed] = useState(null); // id awaiting its confirming second tap
  const [focus, setFocus] = useState(null); // id picked on the timeline
  const [query, setQuery] = useState("");
  const mainRef = useRef(null);
  const m = memory || {};
  const lists = {
    facts: [...(m.facts || [])].reverse(),
    playbooks: m.playbooks || [],
    conversations: m.conversations || [],
    phrasings: m.phrasings || [],
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  // Without this, Android's back button left the app from Memory.
  useAndroidBack(open, onClose);

  // Scroll only the list pane — scrollIntoView would also scroll the HUD's
  // overflow:hidden ancestors and shift the whole stage sideways.
  useEffect(() => {
    const main = mainRef.current;
    const el = focus && main?.querySelector(`[data-mem="${CSS.escape(focus)}"]`);
    if (main && el) {
      main.scrollTo({ top: el.offsetTop - main.clientHeight / 3, behavior: "smooth" });
    }
  }, [focus, tab]);

  // Timeline: every dated memory as a tick between the oldest one and now.
  const now = m.now || 0; // set by listMemory (render must stay pure)
  const dated = MEM_KINDS.flatMap((k) => lists[k.key].filter((x) => x.ts).map((x) => ({ x, k })));
  const t0 = Math.min(now - 86400000, ...dated.map((d) => d.x.ts));
  const at = (ts) => `${((ts - t0) / (now - t0)) * 100}%`;

  const pick = (key) => {
    setTab(key);
    setFocus(null);
    setArmed(null);
    mainRef.current?.scrollTo(0, 0);
  };
  const forgetBtn = (kind, id, label = "Forget") => (
    <button
      type="button"
      className={`memx-forget ${armed === id ? "is-armed" : ""}`}
      onClick={() => {
        if (armed !== id) return setArmed(id);
        setArmed(null);
        onForget(kind, id);
      }}
      onBlur={() => armed === id && setArmed(null)}
    >
      {armed === id ? t("Confirm") : t(label)}
    </button>
  );
  const remember = (e) => {
    e.preventDefault();
    if (draft.trim()) {
      onRemember(draft.trim());
      setDraft("");
    }
  };
  const row = (id) => ({ "data-mem": id, className: focus === id ? "is-focus" : "" });
  const cur = MEM_KINDS.find((k) => k.key === tab);
  const q = query.trim().toLowerCase();
  const memText = (key, x) =>
    [memTitle(key, x), x.steps, x.does, ...(x.triggers || [])]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  const list = q ? lists[tab].filter((x) => memText(tab, x).includes(q)) : lists[tab];
  const hits = q
    ? Object.fromEntries(
        MEM_KINDS.map((k) => [
          k.key,
          lists[k.key].filter((x) => memText(k.key, x).includes(q)).length,
        ]),
      )
    : null;

  return (
    <div className={`memx ${open ? "open" : ""}`} aria-hidden={!open}>
      <div className="memx-scrim" onClick={onClose} />
      <section className="memx-panel" role="dialog" aria-label={t("Memory")}>
        <header className="memx-hd">
          <div className="memx-hd-txt">
            <span className="memx-kicker">{t("MEMORY")}</span>
            <h2 className="memx-title">{IS_MOBILE ? t("Memory") : t("What NEX knows")}</h2>
            <p className="memx-loc">{t("Kept on this phone and your paired PC.")}</p>
          </div>
          <div className="memx-hd-tools">
            <label className="memx-search">
              <Icon name="search" size={15} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Search memory…")}
                aria-label={t("Search memory")}
              />
            </label>
            <button className="memx-close" onClick={onClose} aria-label={t("Close memory")}>
              <Icon name="close" size={18} />
            </button>
          </div>
        </header>

        <div className="memx-tl" aria-hidden="true">
          <div className="memx-tl-track">
            {dated.map(({ x, k }) => (
              <button
                key={`${k.key}-${x.id}`}
                tabIndex={-1}
                className="memx-tick"
                style={{ left: at(x.ts), "--kc": k.color }}
                title={`${k.label} · ${memDate(x.ts)} — ${memTitle(k.key, x)}`}
                onClick={() => {
                  setTab(k.key);
                  setFocus(x.id);
                  setArmed(null);
                }}
              />
            ))}
          </div>
          <div className="memx-tl-axis">
            {/* Before the first snapshot `now` is 0 and t0 a day before the epoch,
                which printed "Dec 31, 1969". */}
            <span>{memDate(now && t0)}</span>
            <span>{t("Today")}</span>
          </div>
        </div>

        <div className="memx-body">
          <nav className="memx-nav" aria-label={t("Memory sections")}>
            {MEM_KINDS.map((k) => (
              <button
                key={k.key}
                className={`memx-navbtn ${tab === k.key ? "is-on" : ""}`}
                aria-current={tab === k.key}
                onClick={() => pick(k.key)}
                style={{ "--kc": k.color }}
              >
                <span className="memx-sw" />
                <span className="memx-navl">{t(k.label)}</span>
                <span className="memx-count">
                  {!memory
                    ? "–"
                    : hits
                      ? `${hits[k.key]}/${lists[k.key].length}`
                      : lists[k.key].length}
                </span>
              </button>
            ))}
            <p className="memx-navnote">
              {t("Forgetting is permanent. You can also say “forget that…”.")}
            </p>
          </nav>

          <div className="memx-main" ref={mainRef}>
            {IS_MOBILE && (
              <p className="memx-lede">
                {t(
                  "What NEX knows. Facts and routines are shared with your paired PC, and forgetting one there or here is permanent on both.",
                )}
              </p>
            )}
            <div className="memx-sec-hd">
              <h3>{t(cur.label)}</h3>
              <p>{t(cur.note)}</p>
            </div>

            {tab === "facts" && !q && (
              <form className="memx-add" onSubmit={remember}>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  aria-label={t("New fact")}
                  placeholder={t("Something NEX should always know — e.g. I'm vegetarian")}
                  maxLength={300}
                />
                <button type="submit" disabled={!draft.trim()}>
                  {t("Remember")}
                </button>
              </form>
            )}
            {tab === "facts" && !q && (
              <label className="memx-digest">
                <input
                  type="checkbox"
                  checked={digestOn}
                  onChange={(e) => {
                    setDigestEnabled(e.target.checked);
                    setDigestOn(e.target.checked);
                  }}
                />
                <span>
                  {t(
                    "Each night, keep what's worth remembering from your chats (your own words only, up to five facts)",
                  )}
                </span>
              </label>
            )}

            {tab === "conversations" && currentCount > 0 && !q && (
              <div className="memx-row memx-row--current">
                <span className="memx-text">{t("This conversation")}</span>
                <span className="memx-meta">
                  {t("{n} messages", { n: currentCount })}
                </span>
                <button type="button" className="memx-open" onClick={onOpenChat}>
                  {t("Open")}
                </button>
              </div>
            )}

            {!memory && <p className="memx-empty">{t("Reading memory…")}</p>}
            {memory && q && list.length === 0 && (
              <p className="memx-empty">
                {t("Nothing in {label} matches “{query}”.", {
                  label: t(cur.label).toLowerCase(),
                  query,
                })}
                {MEM_KINDS.filter((k) => k.key !== tab && hits[k.key]).map((k) => (
                  <button
                    key={k.key}
                    type="button"
                    className="memx-jump"
                    onClick={() => pick(k.key)}
                  >
                    {t("{n} in {label}", { n: hits[k.key], label: t(k.label) })}
                  </button>
                ))}
              </p>
            )}
            {memory && !q && list.length === 0 && (
              <p className="memx-empty">
                {t(
                  {
                    facts: "Nothing yet. Tell NEX “remember that…”, or add something above.",
                    playbooks: "No playbooks. Teach one by saying “learn a playbook called…”.",
                    conversations:
                      "No saved chats. Starting a new chat saves the current one here.",
                    phrasings:
                      "Nothing learned yet. When the AI model answers a quick command said your own way, NEX notes it here.",
                  }[tab],
                )}
              </p>
            )}

            <ul className="memx-list">
              {tab === "facts" &&
                list.map((f) => (
                  <li key={f.id} {...row(f.id)}>
                    <div className="memx-row">
                      <span className="memx-text">{f.text}</span>
                      <span className="memx-meta">{memDate(f.ts)}</span>
                      {forgetBtn("fact", f.id)}
                    </div>
                  </li>
                ))}

              {tab === "playbooks" &&
                list.map((p) => (
                  <li key={p.id} {...row(p.id)}>
                    <div className="memx-card">
                      <div className="memx-row">
                        <span className="memx-name">{p.name}</span>
                        <span className="memx-badge">
                          {t(PLAYBOOK_STATUS[p.status] || p.status)}
                        </span>
                        <span className="memx-meta">{memDate(p.ts)}</span>
                        {forgetBtn("playbook", p.id, "Remove")}
                      </div>
                      {p.triggers.length > 0 && (
                        <div className="memx-trig">
                          <span>{t("When you say")}</span>
                          {p.triggers.map((t) => (
                            <em key={t}>{t}</em>
                          ))}
                        </div>
                      )}
                      {p.steps && <p className="memx-steps">{p.steps}</p>}
                    </div>
                  </li>
                ))}

              {tab === "phrasings" &&
                list.map((p) => (
                  <li key={p.id} {...row(p.id)}>
                    <div className="memx-row">
                      <span className="memx-text">
                        “{p.said}” → {p.does}
                      </span>
                      <span className="memx-badge">{p.learned ? t("Learned") : t("Seen once")}</span>
                      <span className="memx-meta">{memDate(p.ts)}</span>
                      {forgetBtn("phrasing", p.id)}
                    </div>
                  </li>
                ))}

              {tab === "conversations" &&
                list.map((c) => (
                  <li key={c.id} {...row(c.id)}>
                    <div className="memx-row">
                      <span className="memx-text">{c.title}</span>
                      <span className="memx-meta">
                        {t("{n} messages", { n: c.count })} · {memDate(c.ts)}
                      </span>
                      {forgetBtn("conversation", c.id, "Delete")}
                      <button
                        type="button"
                        className="memx-open"
                        onClick={() => onOpenConversation(c.id)}
                      >
                        {t("Open")}
                      </button>
                    </div>
                  </li>
                ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}

/* ───────── Device (phone) / Power (desktop) ───────── */
/** "WIFI" / "4G" / "OFFLINE" … from deviceTelemetry → a readout for the Wi-Fi row. */
function networkReadout(label) {
  if (!label) return null;
  if (label === "WIFI") return { text: t("On Wi-Fi"), tone: "on" };
  if (/^[2-5]G$/.test(label)) return { text: t("On {net}", { net: label }), tone: "on" };
  if (label === "OFFLINE") return { text: t("Offline"), tone: "warn" };
  return null;
}

export function PowerOverlay({ open, onClose, runAction, d = {}, appControlOn, onOpenAppControl }) {
  const [note, setNote] = useState(null); // result of an action that stays in the sheet
  // Rows that open an Android settings screen leave NEX — close first.
  const openSettings = (target) => {
    onClose();
    runAction({ type: "system", target });
  };
  const power = (command) => {
    onClose();
    runAction({ type: "power", command });
  };

  if (!IS_MOBILE) {
    return (
      <Sheet
        open={open}
        title={t("Power")}
        sub={t("Lock, sleep, restart…")}
        onClose={onClose}
      >
        <div className="sp-sheet">
          <Group title={t("This PC")}>
            <ActionRow icon="lock" title={t("Lock")} onClick={() => power("lock")} />
            <ActionRow icon="moon" title={t("Sleep")} onClick={() => power("sleep")} />
          </Group>
          <Group title={t("Asks before it runs")}>
            <ActionRow icon="restart" title={t("Restart")} onClick={() => power("restart")} />
            <ActionRow
              icon="moon"
              title={t("Hibernate")}
              desc={t("Saves your session, then powers off.")}
              onClick={() => power("hibernate")}
            />
            <ActionRow icon="logout" title={t("Log off")} onClick={() => power("logoff")} />
            <ActionRow
              icon="power"
              title={t("Shut down")}
              danger
              onClick={() => power("shutdown")}
            />
          </Group>
        </div>
      </Sheet>
    );
  }

  const net = networkReadout(d.linkLabel);
  const pct = d.batteryPct;
  const battery =
    pct == null
      ? null
      : {
          text: `${Math.round(pct)}%${d.charging ? `, ${t("charging")}` : ""}`,
          tone: pct < 20 && !d.charging ? "warn" : "on",
        };

  return (
    <Sheet
      open={open}
      title={t("Device")}
      sub={t("Wi-Fi, sound, battery and app control")}
      onClose={onClose}
    >
      <div className="sp-sheet">
        <Group title={t("Connections")}>
          <ActionRow
            icon="wifi"
            title={t("Wi-Fi")}
            readout={net?.text}
            tone={net?.tone}
            leaves
            onClick={() => openSettings("wifi")}
          />
          <ActionRow
            icon="bluetooth"
            title={t("Bluetooth")}
            leaves
            onClick={() => openSettings("bluetooth")}
          />
        </Group>
        <Group title={t("Sound")}>
          <ActionRow
            icon="volumeOff"
            title={t("Mute media")}
            desc={t("Sets music and video volume to zero. Calls and alarms still ring.")}
            onClick={async () => setNote(await runAction({ type: "power", command: "mute" }))}
          />
          {note?.summary && (
            <div className="sp-field">
              <span className={`sp-desc ${note.ok === false ? "skill-err" : "skill-out"}`}>
                {note.summary}
              </span>
            </div>
          )}
          <ActionRow
            icon="volume"
            title={t("Sound settings")}
            leaves
            onClick={() => openSettings("sound")}
          />
        </Group>
        <Group title={t("Battery")}>
          <ActionRow
            icon="battery"
            title={t("Battery settings")}
            readout={battery?.text}
            tone={battery?.tone}
            leaves
            onClick={() => openSettings("battery")}
          />
        </Group>
        <Group title={t("Phone")}>
          <ActionRow
            icon="hand"
            title={t("App control")}
            desc={t("Lets NEX tap and type in other apps. Turn on NEX in Accessibility.")}
            readout={appControlOn == null ? undefined : appControlOn ? t("On") : t("Off")}
            tone={appControlOn ? "on" : "warn"}
            leaves
            onClick={() => {
              onClose();
              if (onOpenAppControl) onOpenAppControl();
              else runAction({ type: "open_a11y_settings" });
            }}
          />
          <ActionRow
            icon="settings"
            title={t("All settings")}
            leaves
            onClick={() => openSettings("settings")}
          />
        </Group>
        <p className="sp-desc sp-sheet-note">
          {t("Android doesn't let apps shut down or restart the phone.")}
        </p>
      </div>
    </Sheet>
  );
}

/* ───────── Conversation ───────── */
// One message, memoized: during streaming only the live message's object identity
// changes (useWebSocket replaces just that entry), so finalized messages skip both
// re-render and ResponseRenderer's re-parse. runAction is a stable useCallback.
const AGENT_SAYS = { handover: "hands this to", ask: "asks", answer: "answers" };
const agentSays = (kind) => t(AGENT_SAYS[kind] || "→");

// One agent talking to another (brain/agents.ts agentMessage): the phone handing work
// to the PC's agents and what they hand back, in both agents' colours.
function AgentMessage({ m }) {
  const from = agentById(m.from);
  const to = agentById(m.to);
  const who = (a) => (
    <span className="agentmsg-who" style={{ "--agent": a.color }}>
      <span className="agent-dot" aria-hidden="true" />
      {t("{name} agent", { name: a.name })}
      {a.pc && a.id !== "research" ? t(" (PC)") : ""}
    </span>
  );
  return (
    <div
      className={`cv-msg cv-msg--agents agentmsg--${m.kind}`}
      style={{ "--from": from.color, "--to": to.color }}
    >
      <div className="agentmsg-hd">
        {who(from)}
        <span className="agentmsg-says">{agentSays(m.kind)}</span>
        {who(to)}
      </div>
      <div className="cv-bubble agentmsg-bubble" dir="auto">
        {m.text}
        {m.items?.length > 0 && (
          <ul className="agentmsg-items">
            {m.items.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const ChatMessage = memo(function ChatMessage({
  m,
  pos = "start",
  runAction,
  onCopy,
  onSetupProvider,
  onOpenTasks,
  onStopTask,
}) {
  if (m.role === "agents") return <AgentMessage m={m} />;
  if (m.streaming && !m.text && !m.toolActivity?.length) return null;
  const user = m.role === "user";
  return (
    <div className={`cv-msg cv-msg--${user ? "user" : "jarvis"} cv-msg--${pos}`}>
      <span className="sp-sr">{user ? t("You:") : t("NEX:")}</span>
      {!user && pos === "start" && (
        <div className="cv-who" aria-hidden="true">
          <span className="cv-orb" />
          NEX
        </div>
      )}
      <div className={`cv-bubble${m.streaming ? " cv-bubble--live" : ""}${m.interim ? " cv-bubble--interim" : ""}`} dir="auto">
        {user ? (
          <>
            {m.image && <img className="cv-photo" src={m.image} alt={t("Attached photo")} />}
            {m.text}
          </>
        ) : (
          <>
            <ChatToolActivity
              rows={m.toolActivity}
              finished={m.finalized === true}
              onOpenTasks={onOpenTasks}
              onStopTask={onStopTask}
            />
            {m.activityUnavailable && (
              <p className="chat-tools-overview">
                {t("Saved tool activity is no longer available.")}
              </p>
            )}
            <ResponseRenderer text={m.text} actions={m.actions} runAction={runAction} />
          </>
        )}
      </div>
      {!user && onSetupProvider && (
        <div className="cv-provider-setup">
          <button type="button" className="sp-btn sp-btn--primary" onClick={onSetupProvider}>
            {t("Set up an AI provider")}
          </button>
          <p>
            {t(
              "Your conversation stays here. Close Settings to return, then resend your request.",
            )}
          </p>
        </div>
      )}
      {!user && !m.streaming && m.text && onCopy && (
        <button
          type="button"
          className="cv-copy"
          onClick={() => onCopy(m.text)}
          aria-label={t("Copy reply")}
        >
          <Icon name="copy" size={14} />
          {t("Copy")}
        </button>
      )}
    </div>
  );
});

// Where a message sits in a run from one speaker: the first of a run carries the
// speaker label and extra space above; the rest tuck in under it.
function chatPos(messages, i) {
  const prev = messages[i - 1];
  const m = messages[i];
  const same = prev && prev.role === m.role && m.role !== "agents";
  return same ? "cont" : "start";
}

// Relative "time ago" for the history list (ts is epoch seconds).
function timeAgo(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return t("just now");
  const m = Math.floor(s / 60);
  if (m < 60) return t("{n} min ago", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("{n} h ago", { n: h });
  const d = Math.floor(h / 24);
  if (d < 7) return d === 1 ? t("yesterday") : t("{n} days ago", { n: d });
  return t("{n} wk ago", { n: Math.floor(d / 7) });
}

// Starters for an empty chat: one tap sends it. The first three run at once with no AI
// model (directCommands.ts), so they stay English as the command and are labelled
// in the current language (same pattern as PhoneHome's STARTERS).
const STARTERS = [
  { say: "Turn on the flashlight", label: "Turn on the flashlight" },
  { say: "Set a timer for 5 minutes", label: "Set a timer for 5 minutes" },
  { say: "Open YouTube", label: "Open YouTube" },
  { say: "What can you do?", label: "What can you do?" },
];

/** The agent row (brain/agents.ts): one chip per agent, each in its own colour; the PC's
 *  agents only while a PC is paired. Scrolls sideways. */
export function AgentRow({ active = "auto", pcPaired, onPick }) {
  const rowRef = useRef(null);
  // Keep the picked chip in view when the row is narrower than it.
  useEffect(() => {
    const row = rowRef.current;
    const chip = row?.querySelector(".is-on");
    if (chip)
      row.scrollLeft = Math.max(0, chip.offsetLeft - (row.clientWidth - chip.offsetWidth) / 2);
  }, [active]);
  return (
    <div className="agent-row" role="radiogroup" aria-label={t("Agent")} ref={rowRef}>
      {agentsFor(pcPaired).map((a) => (
        <button
          key={a.id}
          type="button"
          role="radio"
          aria-checked={active === a.id}
          className={`agent-chip${active === a.id ? " is-on" : ""}`}
          style={{ "--agent": a.color }}
          title={t("{hint} — or type @{handle}", { hint: t(a.hint), handle: a.handle })}
          onClick={() => onPick?.(a.id)}
        >
          <span className="agent-dot" aria-hidden="true" />
          {a.name}
          {a.pc && a.id !== "research" && <span className="agent-pc">PC</span>}
        </button>
      ))}
    </div>
  );
}

export function ChatOverlay({
  onOpenTasks,
  onStopTask,
  providerRequired = false,
  onSetupProvider,
  open,
  onClose,
  status,
  messages = [],
  onSend,
  onWarm,
  onStop,
  onUpload,
  runAction,
  onNotify,
  conversations = [],
  onNewChat,
  onOpenConversation,
  onDeleteConversation,
  onRefreshConversations,
  onClearConversations,
  prefill, // {text, n}: text to drop into the box (from Capabilities); n makes repeats count
  onListen, // phone: the composer's mic (the HUD's mic button is hidden under this sheet)
  continuousVoice,
  onStartContinuousVoice,
  onStopContinuousVoice,
  liveTranscript = "",
  liveTranscriptInterim = false,
  conversationMode,
  onConversationMode,
  agentMode = false, // the agent row (brain/agents.ts) and the header's Agents switch
  activeAgent = "auto",
  pcPaired = false,
  onPickAgent,
  onToggleAgents,
}) {
  const [draft, setDraft] = useState("");
  const [histOpen, setHistOpen] = useState(false);
  const [histQuery, setHistQuery] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDel, setConfirmDel] = useState(null); // id awaiting its confirming second tap
  const bodyRef = useRef(null);
  const fileRef = useRef(null);
  const inputRef = useRef(null);

  // A Capabilities example lands in the box, ready to edit or send. Adjusted while
  // rendering (not in an effect) so the box never paints with the old draft first.
  const [seenPrefill, setSeenPrefill] = useState(prefill);
  if (prefill !== seenPrefill) {
    setSeenPrefill(prefill);
    if (prefill?.text) {
      setDraft(prefill.text);
      setHistOpen(false);
    }
  }
  useEffect(() => {
    if (open && prefill?.text) inputRef.current?.focus();
  }, [open, prefill]);

  const startNewChat = () => {
    onNewChat?.();
    setHistOpen(false);
  };
  const showHistory = () => {
    setConfirmClear(false);
    setConfirmDel(null);
    setHistQuery("");
    onRefreshConversations?.();
    setHistOpen(true);
  };
  const openConv = (id) => {
    onOpenConversation?.(id);
    setHistOpen(false);
  };
  // Two taps so a stray one can't wipe the whole archive.
  const clearAll = () => {
    if (!confirmClear) return setConfirmClear(true);
    onClearConversations?.();
    setConfirmClear(false);
  };

  const pickFile = (e) => {
    const file = e.target.files?.[0];
    if (file && onUpload) onUpload(file, draft.trim());
    setDraft("");
    e.target.value = ""; // allow re-selecting the same file
  };

  // The composer grows with what is typed, up to a few lines.
  useEffect(() => {
    const el = inputRef.current;
    if (!el?.style) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, [draft, open, histOpen]);

  // Follow the newest message — unless you scrolled up to read; then a "Latest" pill
  // brings you back instead of yanking the page on every streamed token.
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el?.addEventListener) return;
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      stick.current = near;
      setAtBottom(near);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [open, histOpen]);
  useEffect(() => {
    stick.current = true;
  }, [open, histOpen]);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    if (messages.at(-1)?.role === "user") stick.current = true;
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, status, open, histOpen]);
  const jumpToLatest = () => {
    const el = bodyRef.current;
    if (el?.scrollTo) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  // Mid-reply (thinking/working, speaking it, or a message still streaming): Stop
  // replaces Send. The brain drops a message sent mid-reply, so the draft stays put.
  const busy =
    status === "thinking" ||
    status === "working" ||
    status === "speaking" ||
    messages.some((m) => m.streaming);

  const send = (text = draft) => {
    const body = text.trim();
    if (!body || busy) return;
    onSend(body);
    setDraft("");
  };
  const copy = useCallback(
    (text) => {
      navigator.clipboard
        ?.writeText(text)
        .then(() => onNotify?.(t("Copied")))
        .catch(() => {});
    },
    [onNotify],
  );
  const hq = histQuery.trim().toLowerCase();
  const shownConvs = hq
    ? conversations.filter((c) => (c.title || "").toLowerCase().includes(hq))
    : conversations;

  if (histOpen) {
    return (
      <Sheet
        open={open}
        title={t("Recent chats")}
        onClose={onClose}
        onBack={() => setHistOpen(false)}
        backLabel={t("Conversation")}
      >
        <div className="sp-sheet">
          <h2 className="sp-page-title">{t("Recent chats")}</h2>
          <button type="button" className="sp-btn cv-newchat" onClick={startNewChat}>
            <Icon name="plus" size={16} />
            {t("New chat")}
          </button>
          {conversations.length > 0 && (
            <label className="sp-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                value={histQuery}
                onChange={(e) => setHistQuery(e.target.value)}
                placeholder={t("Search saved chats…")}
                aria-label={t("Search saved chats")}
              />
            </label>
          )}
          {conversations.length === 0 ? (
            <StateMessage variant="empty" icon="history" title={t("No saved chats yet")}>
              {t("Start a new chat and the current one is saved here.")}
            </StateMessage>
          ) : shownConvs.length === 0 ? (
            <p className="sp-none">{t("No saved chat matches “{query}”.", { query: histQuery })}</p>
          ) : (
            <Group title={t("Saved chats")}>
              {shownConvs.map((c) => (
                <div key={c.id} className="sp-field cv-hist-row">
                  <button type="button" className="cv-hist-open" onClick={() => openConv(c.id)}>
                    <span className="sp-label">{c.title}</span>
                    <span className="sp-desc">
                      {timeAgo(c.ts)}
                      {c.count ? `, ${t("{n} messages", { n: c.count })}` : ""}
                    </span>
                  </button>
                  {/* Two taps, as on the desktop: a stray one can't lose a chat. */}
                  <button
                    type="button"
                    className={`cv-hist-del${confirmDel === c.id ? " is-armed" : ""}`}
                    aria-label={
                      confirmDel === c.id
                        ? t("Tap again to delete “{title}”", { title: c.title })
                        : t("Delete “{title}”", { title: c.title })
                    }
                    onClick={() => {
                      if (confirmDel !== c.id) return setConfirmDel(c.id);
                      setConfirmDel(null);
                      onDeleteConversation?.(c.id);
                    }}
                    onBlur={() => confirmDel === c.id && setConfirmDel(null)}
                  >
                    {confirmDel === c.id ? t("Delete?") : <Icon name="trash" size={17} />}
                  </button>
                </div>
              ))}
            </Group>
          )}
          {conversations.length > 0 && (
            <button
              type="button"
              className={`sp-btn sp-btn--danger cv-clearall ${confirmClear ? "is-armed" : ""}`}
              onClick={clearAll}
              onBlur={() => setConfirmClear(false)}
            >
              {confirmClear ? t("Tap again to delete all") : t("Delete all saved chats")}
            </button>
          )}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      title={t("Conversation")}
      sub={
        messages.length
          ? t("{n} messages in this chat", { n: messages.length })
          : t("A new chat")
      }
      onClose={onClose}
      className="sp--chat"
      bodyRef={bodyRef}
      actions={
        <>
          {!IS_MOBILE && onStartContinuousVoice && onStopContinuousVoice && (
            <HeaderButton
              icon="mic"
              label={continuousVoice ? t("Stop voice conversation") : t("Start voice conversation (online)")}
              pressed={Boolean(continuousVoice)}
              onClick={continuousVoice ? onStopContinuousVoice : onStartContinuousVoice}
            />
          )}
          {onConversationMode && (
            <HeaderButton
              icon="talk"
              label={
                conversationMode
                  ? t("Conversation mode on: short, natural replies")
                  : t("Conversation mode: short, natural replies")
              }
              pressed={Boolean(conversationMode)}
              onClick={() => onConversationMode(!conversationMode)}
            />
          )}
          {onToggleAgents && (
            <HeaderButton
              icon="route"
              label={
                agentMode
                  ? t("Agents on: pick one below")
                  : t("Agents: pick who handles a request")
              }
              pressed={agentMode}
              onClick={onToggleAgents}
            />
          )}
          <HeaderButton icon="history" label={t("Recent chats")} onClick={showHistory} />
          <HeaderButton
            icon="plus"
            label={t("New chat (saves this one)")}
            onClick={startNewChat}
          />
        </>
      }
      footer={
        <div className="cv-foot-stack">
          {IS_MOBILE && onStartContinuousVoice && onStopContinuousVoice && (
            <LiveCallOrb
              active={continuousVoice}
              status={status}
              onStart={onStartContinuousVoice}
              onStop={onStopContinuousVoice}
              paused={!open}
            />
          )}
          {agentMode && <AgentRow active={activeAgent} pcPaired={pcPaired} onPick={onPickAgent} />}
          <div className="cv-compose">
            {onUpload && (
              <>
                {/* The phone takes any file and sorts it after (useBrain sendUpload): Android
                    reports .md and .csv as octet-stream, so a type filter would grey them out. */}
                <input
                  ref={fileRef}
                  type="file"
                  accept={IS_MOBILE ? undefined : "image/*,.pdf,.txt,.md,.csv,.json,.log"}
                  onChange={pickFile}
                  hidden
                />
                <button
                  type="button"
                  className="cv-attach"
                  aria-label={t(IS_MOBILE ? "Attach a photo or file" : "Attach an image or document")}
                  title={t(IS_MOBILE ? "Attach a photo or file" : "Attach an image or document")}
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                >
                  <Icon name="paperclip" size={20} />
                </button>
              </>
            )}
            <textarea
              ref={inputRef}
              rows={1}
              className="sp-input cv-input"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={onWarm}
              onKeyDown={(e) => {
                // Enter sends; Shift+Enter (or a composing IME) keeps typing.
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent?.isComposing) return;
                e.preventDefault?.();
                send();
              }}
              placeholder={
                agentMode && activeAgent !== "auto"
                  ? t("Message the {name} agent", { name: agentById(activeAgent).name })
                  : t("Message NEX (@ for agents)")
              }
              aria-label={t("Message NEX")}
            />
            {busy && onStop ? (
              <button
                type="button"
                className="cv-send cv-send--stop"
                aria-label={t("Stop")}
                onClick={onStop}
              >
                <Icon name="stop" size={18} />
              </button>
            ) : IS_MOBILE && onListen && (status === "listening" || !draft.trim()) ? (
              // Empty box → talk instead; tapping again while listening sends what was said.
              <button
                type="button"
                className={`cv-send ${status === "listening" ? "cv-send--listening" : ""}`}
                aria-label={status === "listening" ? t("Stop and send") : t("Talk")}
                onClick={onListen}
              >
                <Icon name={status === "listening" ? "stop" : "mic"} size={19} />
              </button>
            ) : (
              <button
                type="button"
                className="cv-send"
                aria-label={t("Send")}
                disabled={!draft.trim()}
                onClick={() => send()}
              >
                <Icon name="send" size={19} />
              </button>
            )}
          </div>
        </div>
      }
    >
      <div className="cv" aria-live="polite">
        {messages.map((m, i) => (
          <ChatMessage
            key={m.id}
            m={m}
            pos={chatPos(messages, i)}
            runAction={runAction}
            onCopy={copy}
            onOpenTasks={onOpenTasks}
            onStopTask={onStopTask}
            onSetupProvider={
              providerRequired &&
              m === messages.at(-1) &&
              messages.some((item) => item.role === "user")
                ? onSetupProvider
                : undefined
            }
          />
        ))}
        {liveTranscript.trim() && !messages.some((m) => m.role === "user" && m.text?.trim() === liveTranscript.trim()) && (
          <div className="cv-msg cv-msg--user cv-msg--start" aria-live="polite">
            <span className="sp-sr">{t("You:")}</span>
            <div className={`cv-bubble${liveTranscriptInterim ? " cv-bubble--interim" : ""}`} dir="auto">
              {liveTranscript}
            </div>
          </div>
        )}
        {/* Until you've said something — the launch greeting alone used to hide these. */}
        {!messages.some((m) => m.role === "user") && (
          <div className="cv-empty">
            {messages.length === 0 && (
              <>
                <span className="cv-hero" aria-hidden="true">
                  <span className="cv-orb cv-orb--hero" />
                </span>
                <p className="cv-empty-title">{t("Standing by, sir.")}</p>
              </>
            )}
            <p className="sp-desc">
              {t("Ask me anything — type below, tap the mic, or say “Hey Jarvis”.")}
            </p>
            <div className="cv-starters">
              {STARTERS.map((s) => (
                <button
                  key={s.say}
                  type="button"
                  className="cv-starter"
                  onClick={() => send(s.say)}
                >
                  <Icon name="chevRight" size={14} />
                  {t(s.label)}
                </button>
              ))}
            </div>
          </div>
        )}
        {status === "thinking" && (
          <div
            className={`cv-msg cv-msg--jarvis ${messages.at(-1)?.role === "jarvis" ? "cv-msg--cont" : "cv-msg--start"}`}
          >
            <span className="sp-sr">{t("NEX is thinking")}</span>
            <div className="cv-typing" aria-hidden="true">
              <span className="cv-orb cv-orb--live" />
              <span className="cv-typing-label">{t("Thinking")}</span>
              <span className="cv-dots">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        )}
        {!atBottom && (
          <button type="button" className="cv-jump" onClick={jumpToLatest}>
            <Icon name="arrowDown" size={15} />
            {t("Latest")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
