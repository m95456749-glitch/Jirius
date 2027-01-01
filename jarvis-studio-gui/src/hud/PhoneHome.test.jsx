import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../hooks/useAssistant", () => ({ IS_MOBILE: true }));
vi.mock("../components/ResponseRenderer", () => ({ default: ({ text }) => <span>{text}</span> }));
vi.mock("../components/Sheet", () => ({
  default: ({ open, children }) => (open ? <section>{children}</section> : null),
}));
import PhoneHome, { Composer, LiveCallOrb } from "./PhoneHome";
import { weatherLine } from "./homeData";

import { getLanguage, setLanguage } from "../i18n";
let previousLanguage;
beforeEach(() => {
  previousLanguage = getLanguage();
  setLanguage("en");
});
afterEach(() => setLanguage(previousLanguage));

const text = (view) => JSON.stringify(view.toJSON());
function FakeOrb({ onClick, label }) {
  return <button type="button" className="orb" onClick={onClick} aria-label={label} />;
}

it("says the weather as a sentence that reads right for every kind of condition", () => {
  const w = (condition) => weatherLine({ temp: 24.6, condition, location: "Mumbai, Maharashtra" });
  expect(w("overcast")).toBe("It's 25° and overcast in Mumbai.");
  expect(w("light rain")).toBe("It's 25° in Mumbai, with light rain.");
  expect(w("thunderstorm")).toBe("It's 25° in Mumbai, with thunderstorms.");
  expect(weatherLine({ temp: 3, condition: "—", location: "—" })).toBe("It's 3°.");
  expect(weatherLine({ temp: null })).toBe("");
  expect(weatherLine(undefined)).toBe("");
});

// Focusing the box means a request is coming: the brain opens the model's connection then.
it("asks the brain to warm up when the ask box is focused", async () => {
  const onWarm = vi.fn();
  let view;
  await act(async () => {
    view = create(
      <Composer Core={FakeOrb} status="idle" onSend={vi.fn()} onListen={vi.fn()} onWarm={onWarm} />,
    );
  });
  await act(async () => view.root.findByProps({ "aria-label": "Ask NEX" }).props.onFocus());
  expect(onWarm).toHaveBeenCalledOnce();
});

// The bar's one button replaced the orb, the ask-bar mic and the tab-bar mic.
it("talks with the orb, sends what's typed, and stops while busy", async () => {
  const fns = { onSend: vi.fn(), onListen: vi.fn(), onStop: vi.fn() };
  const bar = (props) => <Composer Core={FakeOrb} status="idle" {...fns} {...props} />;
  let view;
  await act(async () => {
    view = create(bar());
  });
  const go = () =>
    view.root.find((n) => n.type === "button" && /orb|ph-go/.test(n.props.className || ""));
  expect(go().props["aria-label"]).toBe("Talk");
  await act(async () => go().props.onClick());
  expect(fns.onListen).toHaveBeenCalledOnce();

  await act(async () => view.update(bar({ status: "listening" })));
  expect(go().props["aria-label"]).toBe("Send now");
  expect(view.root.findByType("input").props.placeholder).toBe("Listening…");

  // a phone task running while the chat is idle shows Stop too
  for (const props of [{ status: "thinking" }, { status: "speaking" }, { status: "idle" }]) {
    await act(async () => view.update(bar({ ...props, busy: true })));
    expect(go().props["aria-label"]).toBe("Stop");
  }
  await act(async () => go().props.onClick());
  expect(fns.onStop).toHaveBeenCalledOnce();

  await act(async () => view.root.findByType("input").props.onChange({ target: { value: "hi" } }));
  expect(go().props["aria-label"]).toBe("Send");
  await act(async () => view.root.findByType("form").props.onSubmit({ preventDefault() {} }));
  expect(fns.onSend).toHaveBeenCalledWith("hi");
  await act(async () => view.unmount());
});

it("opens on the greeting, then shows what was asked here and the answers", async () => {
  const restored = [
    { role: "user", text: "yesterday's question" },
    { role: "jarvis", text: "Yesterday's answer." },
    { role: "user", text: "and another" },
    { role: "jarvis", text: "Another old answer." },
  ];
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  let view;
  await act(async () => {
    view = create(home());
  });
  // the saved chat arrives after the screen opens: still the greeting
  await act(async () => view.update(home({ messages: restored })));
  expect(text(view)).toContain("Good");
  expect(text(view)).not.toContain("old answer");

  // an instant command answers without the status ever leaving idle
  const asked = [...restored, { role: "user", text: "what time is it" }];
  await act(async () => view.update(home({ status: "thinking", messages: asked })));
  expect(text(view)).toContain("what time is it");
  expect(text(view)).toContain("Thinking…");
  const answered = [...asked, { role: "jarvis", text: "It's 8:20 AM." }];
  await act(async () => view.update(home({ messages: answered })));
  expect(text(view)).toContain("It's 8:20 AM.");

  // a follow-up keeps what it follows on screen (it used to vanish)
  const followed = [
    ...answered,
    { role: "user", text: "and the date?" },
    { role: "jarvis", text: "Sunday the 30th." },
  ];
  await act(async () => view.update(home({ messages: followed })));
  expect(text(view)).toContain("It's 8:20 AM.");
  expect(text(view)).toContain("Sunday the 30th.");
  expect(text(view)).not.toContain("old answer");

  const clear = view.root.findAll((n) => n.type === "button" && n.children.includes("Clear"))[0];
  await act(async () => clear.props.onClick());
  expect(text(view)).not.toContain("It's 8:20 AM.");
  expect(text(view)).not.toContain("Sunday the 30th.");
  expect(text(view)).toContain("Good");

  // a new chat replaces the list: back to the greeting, then the next request shows
  const fresh = [{ role: "jarvis", text: "Standing by." }];
  await act(async () => view.update(home({ messages: fresh })));
  expect(text(view)).toContain("Good");
  await act(async () =>
    view.update(
      home({
        messages: [...fresh, { role: "user", text: "hello" }, { role: "jarvis", text: "Hi." }],
      }),
    ),
  );
  expect(text(view)).toContain("Hi.");
  await act(async () => view.unmount());
});

it("a saved chat of one exchange, restored at launch, stays off the home", async () => {
  const home = (props) => (
    <PhoneHome status="idle" messages={[]} onAsk={vi.fn()} runAction={vi.fn()} {...props} />
  );
  const saved = [
    { role: "user", text: "yesterday's question", finalized: true },
    { role: "jarvis", text: "Yesterday's answer.", finalized: true },
  ];
  let view;
  await act(async () => {
    view = create(home());
  });
  await act(async () => view.update(home({ messages: saved })));
  expect(text(view)).toContain("Good");
  const asked = [...saved, { role: "user", text: "what time is it" }];
  await act(async () =>
    view.update(home({ messages: [...asked, { role: "jarvis", text: "It's 8:20 AM." }] })),
  );
  expect(text(view)).toContain("It's 8:20 AM.");
  expect(text(view)).not.toContain("Yesterday's answer.");
  await act(async () => view.unmount());
});

it("the + holds a photo, a web search for the next request, and the routines on their own page", async () => {
  const more = {
    routines: [{ name: "movie night" }],
    runRoutine: vi.fn(),
    onPhoto: vi.fn(),
    searchNext: false,
    onSearchNext: vi.fn(),
    onOpenIdeas: vi.fn(),
  };
  const bar = (m = more) => (
    <Composer Core={FakeOrb} status="idle" onSend={vi.fn()} onListen={vi.fn()} more={m} />
  );
  let view;
  await act(async () => {
    view = create(bar());
  });
  const words = (n) => (typeof n === "string" ? n : n.children.map(words).join(""));
  const label = (n) => n.props["aria-label"] || words(n);
  const button = (re) => view.root.findAll((n) => n.type === "button" && re.test(label(n)))[0];
  const open = () => act(async () => button(/^More/).props.onClick());

  await open();
  await act(async () => button(/Search the web/).props.onClick());
  expect(more.onSearchNext).toHaveBeenCalledWith(true);
  expect(view.root.findAll((n) => n.type === "section")).toHaveLength(0); // the menu closed

  await open();
  expect(button(/Short replies/)).toBeUndefined();
  expect(button(/Movie night/)).toBeUndefined(); // routines are a page of their own
  await act(async () => button(/^Routines/).props.onClick());
  await act(async () => button(/Movie night/).props.onClick());
  expect(more.runRoutine).toHaveBeenCalledWith("movie night");
  await open();
  expect(button(/Movie night/)).toBeUndefined(); // reopening starts on the menu again
  await act(async () => button(/^Routines/).props.onClick());
  await act(async () => button(/Edit routines/).props.onClick());
  expect(more.onOpenIdeas).toHaveBeenCalledOnce();

  // while it's on, a chip in the bar says so and turns it off
  await act(async () => view.update(bar({ ...more, searchNext: true })));
  expect(view.root.findByProps({ "aria-label": "Ask NEX" }).props.placeholder).toBe(
    "Search the web for…",
  );
  await act(async () => button(/Turn it off/).props.onClick());
  expect(more.onSearchNext).toHaveBeenLastCalledWith(false);
  await act(async () => view.unmount());
});

it("starts and ends a live call with an accessible compact phone button", async () => {
  const start = vi.fn(),
    stop = vi.fn();
  let view;
  await act(async () => {
    view = create(<LiveCallOrb status="idle" onStart={start} onStop={stop} />);
  });
  const button = () => view.root.findByType("button");
  expect(button().props["aria-pressed"]).toBe(false);
  await act(async () => button().props.onClick());
  expect(start).toHaveBeenCalledTimes(1);
  await act(async () =>
    view.update(
      <LiveCallOrb
        active
        status="listening"
        onStart={start}
        onStop={stop}
        transcript="سلام"
        paused
      />,
    ),
  );
  expect(button().props["aria-pressed"]).toBe(true);
  expect(text(view)).toContain("سلام");
  await act(async () => button().props.onClick());
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => view.unmount());
});

it("keeps the live-call control in the composer footer, outside the text form and scrolling home", async () => {
  let view;
  const call = <LiveCallOrb status="idle" onStart={vi.fn()} onStop={vi.fn()} />;
  await act(async () => {
    view = create(<Composer Core={FakeOrb} status="idle" onSend={vi.fn()} callControl={call} />);
  });
  const dock = view.root.findByProps({ className: "live-call live-call--idle" });
  expect(dock.parent.parent.props.className).toBe("ph-bar ph-bar--idle");
  expect(view.root.findByType("form").findAllByType(LiveCallOrb)).toHaveLength(0);
  await act(async () => view.update(<PhoneHome status="idle" onAsk={vi.fn()} />));
  expect(view.root.findAllByType(LiveCallOrb)).toHaveLength(0);
  await act(async () => view.unmount());
});

it("reserves the same label/transcript rows before and after starting a call", async () => {
  let view;
  const props = { onStart: vi.fn(), onStop: vi.fn() };
  await act(async () => { view = create(<LiveCallOrb status="idle" {...props} />); });
  const structure = () => view.toJSON().children.map(n => [n.type, n.props.className]);
  const idle = structure();
  for (const status of ["listening", "thinking", "speaking"]) {
    await act(async () => view.update(<LiveCallOrb active status={status} transcript={"یک متن طولانی ".repeat(50)} {...props} />));
    expect(structure()).toEqual(idle);
    expect(view.root.findByType("button").props["aria-pressed"]).toBe(true);
  }
  await act(async () => view.unmount());
});

it("removes the large sphere and keeps one compact phone action accessible", async () => {
  let view;
  await act(async () => { view = create(<LiveCallOrb active paused status="speaking" onStart={vi.fn()} onStop={vi.fn()} />); });
  expect(view.root.findAll(n => n.props.className === "live-call-core")).toHaveLength(0);
  expect(view.root.findAllByType("svg")).toHaveLength(1);
  expect(view.toJSON().props.className).toContain("is-paused");
  expect(view.root.findByType("button").props["aria-label"]).toBe("پایان تماس صوتی");
  await act(async () => view.unmount());
});

// The design's large orb sits above the greeting on the idle screen only. It is decorative, so
// the one talk control stays the bar's orb, and it never appears over an answer.
it("shows the hero orb above the greeting on the idle screen only", async () => {
  const home = (props) => <PhoneHome status="speaking" messages={[]} onAsk={vi.fn()} onSend={vi.fn()} {...props} />;
  let view;
  await act(async () => { view = create(home()); });
  const hero = view.root.findByProps({ className: "ph-hero" });
  expect(hero.findByProps({ "aria-hidden": "true" }).props["data-status"]).toBe("speaking");
  expect(view.root.findAll((n) => n.props.className?.includes?.("nx2-orb--hero") && n.type === "button")).toHaveLength(0);
  // a request made here: the answer replaces the greeting, and the hero with it
  const asked = [{ role: "user", text: "a new question" }];
  await act(async () => view.update(home({ status: "thinking", messages: asked })));
  expect(view.root.findAllByProps({ className: "ph-hero" })).toHaveLength(0);
});
