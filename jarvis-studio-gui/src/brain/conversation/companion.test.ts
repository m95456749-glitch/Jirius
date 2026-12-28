import { describe, expect, it } from "vitest";
import {
  companionPromptNote,
  detectEmotion,
  emotionLabel,
  normalizePersian,
  prosodyFor,
  PROSODY,
} from "./companion";
import {
  CompanionMemoryStore,
  extractDurableFacts,
  MAX_MEMORY_CHARS,
  MAX_MEMORY_ITEMS,
  memoryContextBlock,
  rememberMemory,
  selectMemories,
  type MemoryItem,
  type MemoryKV,
} from "./longTermMemory";
import { pollDelayMsFor } from "../platform/wakeword";

describe("Persian emotion reading for the companion", () => {
  it("reads a sad, grieving message and keeps the greeting neutral", () => {
    expect(detectEmotion("سلام").emotion).toBe("neutral");
    expect(detectEmotion("سلام").brevity).toBe(true);
    const sad = detectEmotion("دلم گرفته، خیلی ناراحتم که امروز اون اتفاق افتاد");
    expect(sad.emotion).toBe("sad");
    expect(sad.intensity).toBeGreaterThan(0);
  });

  it("reads excitement and focuses on urgent wording", () => {
    expect(detectEmotion("قبول شدم! خیلی خوشحالم").emotion).toBe("happy");
    expect(detectEmotion("این کار فوریه، سریع انجامش بده").emotion).toBe("focused");
    expect(detectEmotion("کلافه شدم، اعصابم خرد شد").emotion).toBe("angry");
    expect(detectEmotion("نگرانم که نتیجه چی بشه").emotion).toBe("anxious");
  });

  it("does not misread a negated feeling as the feeling", () => {
    expect(detectEmotion("عصبانی نیستم").emotion).toBe("neutral");
    expect(detectEmotion("ناراحت نیستم").emotion).toBe("neutral");
  });

  it("folds Persian letters and strips diacritics/ZWNJ when normalizing", () => {
    expect(normalizePersian("سَلامٌ دُنيای من")).toBe("سلام دنیای من");
    expect(normalizePersian("خسته‌ام")).toBe("خسته ام");
  });

  it("returns an empty cue for a plain neutral request and a warm one for sadness", () => {
    expect(companionPromptNote(detectEmotion("لطفاً وای‌فای را روشن کن و بعدش بگو"))).toBe("");
    const note = companionPromptNote(detectEmotion("دلم خیلی گرفته و ناراحتم"));
    expect(note).toContain("CONVERSATIONAL CUE");
    expect(note).toContain("غمگین");
    expect(note.toLowerCase()).toContain("warmth");
  });

  it("has a Persian label for every emotion", () => {
    for (const e of ["neutral", "sad", "happy", "angry", "anxious", "focused"] as const) {
      expect(emotionLabel(e).length).toBeGreaterThan(0);
    }
  });
});

describe("emotional prosody (Dilara only)", () => {
  it("modulates rate and pitch per emotion", () => {
    expect(prosodyFor(detectEmotion("دلم گرفته و ناراحتم"))).toEqual(PROSODY.sad);
    expect(prosodyFor(detectEmotion("خیلی خوشحالم"))).toEqual(PROSODY.happy);
    expect(prosodyFor(detectEmotion("این کار فوریه"))).toEqual(PROSODY.focused);
  });

  it("keeps the historical baseline for a neutral request", () => {
    const reading = detectEmotion("لطفاً وای‌فای را روشن کن و بعدش بگو");
    expect(reading.emotion).toBe("neutral");
    expect(prosodyFor(reading)).toEqual({ rate: "+6%", pitch: "+0Hz", volume: "+0%" });
  });

  it("gives a brief neutral greeting the slightly brisker baseline", () => {
    expect(prosodyFor(detectEmotion("سلام"))).toEqual({ rate: "+8%", pitch: "+2Hz", volume: "+0%" });
  });
});

function kv(): MemoryKV {
  const map = new Map<string, string>();
  return {
    get: (k) => map.get(k) ?? null,
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

describe("local long-term companion memory", () => {
  it("remembers durable facts in place and skips normalized duplicates", () => {
    const at = 1_000;
    let items = rememberMemory([], "اسم کاربر: علی", "name", at);
    items = rememberMemory(items, "اسم کاربر: علی", "name", at + 5);
    expect(items).toHaveLength(1);
    expect(items[0].updatedAtMs).toBe(at + 5);
  });

  it("extracts name and preference facts from Persian and English", () => {
    expect(extractDurableFacts("اسم من رضا است", 10).some((f) => f.kind === "name")).toBe(true);
    expect(extractDurableFacts("چای دوست دارم", 10).some((f) => f.kind === "preference")).toBe(true);
    expect(extractDurableFacts("My name is Sara", 10).some((f) => f.kind === "name")).toBe(true);
    expect(extractDurableFacts("I like jazz music", 10).some((f) => f.kind === "preference")).toBe(true);
    expect(extractDurableFacts("وای‌فای را روشن کن", 10)).toEqual([]);
  });

  it("round-trips through storage and survives corrupt JSON", () => {
    const store = new CompanionMemoryStore(kv());
    store.remember("اسم کاربر: علی", "name", 100);
    expect(store.all()).toHaveLength(1);
    expect(store.context("سلام علی", 100, 8)).toContain("اسم کاربر: علی");

    const broken = kv();
    broken.set("nex.companion.memory.v1", "{not json");
    expect(new CompanionMemoryStore(broken).all()).toEqual([]);
  });

  it("ranks by relevance and fits the item and character budget", () => {
    const now = 1_000_000;
    const items: MemoryItem[] = Array.from({ length: 20 }, (_, i) => ({
      text: `یادداشت شماره ${i} درباره موضوع کاری`,
      kind: "fact",
      updatedAtMs: now - i * 1000,
    }));
    const selected = selectMemories(items, "موضوع کاری", now);
    expect(selected.length).toBeLessThanOrEqual(MAX_MEMORY_ITEMS);
    const total = selected.reduce((sum, item) => sum + item.text.length + 3, 0);
    expect(total).toBeLessThanOrEqual(MAX_MEMORY_CHARS);
  });

  it("returns an empty block when nothing is remembered", () => {
    expect(memoryContextBlock(selectMemories([], "سلام", 0))).toBe("");
    expect(new CompanionMemoryStore(kv()).context("سلام")).toBe("");
  });
});

describe("thermal-aware wake-word polling", () => {
  it("stretches the poll interval as the device heats up", () => {
    expect(pollDelayMsFor(undefined)).toBe(350);
    expect(pollDelayMsFor("normal")).toBe(350);
    expect(pollDelayMsFor("moderate")).toBeGreaterThanOrEqual(350);
    expect(pollDelayMsFor("severe")).toBeGreaterThan(pollDelayMsFor("moderate"));
    expect(pollDelayMsFor("emergency")).toBeGreaterThan(pollDelayMsFor("severe"));
  });
});
