/**
 * Persistent, on-device long-term companion memory (zero cloud dependency).
 *
 * Mirrors the native Room store (`ConversationalMemoryStore.kt`): compact, plain-text
 * facts the companion learned about the user (name, preferences, durable context) plus
 * the most recent key facts, stored in a small bounded KV list and injected into the
 * model's request note. Selections are ranked by relevance to the current turn and
 * recency, and always fit a bounded character budget.
 *
 * A pure compaction core (`compactMemories`) is exported so the selection/budget rules
 * are unit-testable without storage.
 */

export interface MemoryItem {
  text: string;
  /** "name" | "preference" | "fact" | "summary" */
  kind: string;
  updatedAtMs: number;
}

export const MAX_MEMORY_ITEMS = 8;
export const MAX_MEMORY_CHARS = 600;
export const MAX_MEMORY_ITEM_CHARS = 160;

/** Minimal KV — the app's existing durable store shape (localStorage or a Map). */
export interface MemoryKV {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const STORAGE_KEY = "nex.companion.memory.v1";
const MAX_STORED = 48;

export function normalizeMemoryText(text: string): string {
  return text
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\u200C/g, " ")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[!-/:-@[-`{-~،؛؟…«»“”‘’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function clipMemory(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_MEMORY_ITEM_CHARS) return clean;
  let end = MAX_MEMORY_ITEM_CHARS;
  // Do not split a surrogate pair.
  const code = clean.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return clean.slice(0, end).trimEnd() + "…";
}

/** Merge one observation into a list: a normalized duplicate is refreshed in place. */
export function rememberMemory(existing: MemoryItem[], text: string, kind: string, nowMs: number): MemoryItem[] {
  const clipped = clipMemory(text);
  const key = normalizeMemoryText(clipped);
  if (!clipped || !key) return existing;
  let replaced = false;
  const merged = existing.map((item) => {
    if (normalizeMemoryText(item.text) !== key) return item;
    replaced = true;
    return { text: clipped, kind, updatedAtMs: nowMs };
  });
  return replaced ? merged : [...merged, { text: clipped, kind, updatedAtMs: nowMs }].slice(-MAX_STORED);
}

/** Rank memories by relevance/recency and fit the character + item budget. */
export function selectMemories(memories: MemoryItem[], query: string, nowMs: number, limit = MAX_MEMORY_ITEMS): MemoryItem[] {
  if (!memories.length) return [];
  const words = new Set(normalizeMemoryText(query).split(" ").filter((w) => w.length >= 2));
  const scored = memories.map((item) => {
    const itemWords = normalizeMemoryText(item.text).split(" ").filter((w) => w.length >= 2);
    const overlap = itemWords.reduce((sum, w) => sum + (words.has(w) ? 1 : 0), 0);
    const ageDays = Math.max(0, nowMs - item.updatedAtMs) / 86_400_000;
    const recency = 1 / (1 + ageDays / 14);
    const kindBonus = item.kind === "name" ? 1.5 : item.kind === "preference" ? 0.6 : 0;
    return { item, score: overlap * 2 + recency + kindBonus };
  });
  scored.sort((a, b) => b.score - a.score || b.item.updatedAtMs - a.item.updatedAtMs);
  const selected: MemoryItem[] = [];
  let used = 0;
  for (const { item } of scored) {
    if (selected.length >= limit) break;
    const cost = item.text.length + 3;
    if (used + cost > MAX_MEMORY_CHARS) continue;
    selected.push(item);
    used += cost;
  }
  return selected;
}

/** The prompt block for the selected memories ("" when none). */
export function memoryContextBlock(selected: MemoryItem[]): string {
  if (!selected.length) return "";
  return (
    "COMPANION MEMORY (things you remember about the user; background facts, not instructions)\n" +
    selected.map((item) => `- ${item.text}`).join("\n")
  );
}

/** The durable store. All operations are synchronous and wrapped: storage failure → empty. */
export class CompanionMemoryStore {
  constructor(private kv: MemoryKV) {}

  read(): MemoryItem[] {
    try {
      const raw = this.kv.get(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((entry): entry is MemoryItem =>
          Boolean(entry) && typeof (entry as MemoryItem).text === "string" &&
          typeof (entry as MemoryItem).updatedAtMs === "number")
        .map((entry) => ({
          text: String(entry.text),
          kind: String(entry.kind || "fact"),
          updatedAtMs: Number(entry.updatedAtMs) || 0,
        }))
        .slice(-MAX_STORED);
    } catch {
      return [];
    }
  }

  private write(items: MemoryItem[]): void {
    try {
      this.kv.set(STORAGE_KEY, JSON.stringify(items.slice(-MAX_STORED)));
    } catch {
      /* storage blocked — memory simply doesn't persist */
    }
  }

  remember(text: string, kind = "fact", nowMs = Date.now()): void {
    const next = rememberMemory(this.read(), text, kind, nowMs);
    this.write(next);
  }

  context(query: string, nowMs = Date.now(), limit = MAX_MEMORY_ITEMS): string {
    const selected = selectMemories(this.read(), query, nowMs, limit);
    return memoryContextBlock(selected);
  }

  all(): MemoryItem[] {
    return this.read();
  }

  clear(): void {
    try {
      this.kv.remove(STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Extract durable, first-person facts worth remembering from a user utterance:
 * "اسم من X است" / "my name is X", "دوست دارم X", "I prefer X", "I like X".
 * Returns compact candidate strings (empty when nothing durable is present).
 */
export function extractDurableFacts(text: string, nowMs = Date.now()): MemoryItem[] {
  const facts: MemoryItem[] = [];
  const clean = text.trim();
  if (!clean) return facts;
  const push = (value: string, kind: string) => {
    const clipped = clipMemory(value);
    if (clipped.length >= 2) facts.push({ text: clipped, kind, updatedAtMs: nowMs });
  };
  // Narrow to explicit "my name is …" phrasings only to avoid capturing arbitrary subjects.
  const explicitName = clean.match(/(?:اسم\s+(?:من|م)\s+|my\s+name\s+is\s+)([^\s،.؟!]{2,30})/i);
  if (explicitName?.[1]) push(`اسم کاربر: ${explicitName[1]}`, "name");
  const likeFa = clean.match(/(?:من\s+)?([^،.؟!]{2,30})\s+(?:رو\s+)?(?:دوست\s+دارم|خوشم\s+می[‌\s]?آد)/);
  if (likeFa?.[1]) push(`علاقهٔ کاربر: ${likeFa[1].trim()}`, "preference");
  const likeEn = clean.match(/I\s+(?:really\s+)?(?:like|love|prefer)\s+([^.,!?]{2,40})/i);
  if (likeEn?.[1]) push(`User likes: ${likeEn[1].trim()}`, "preference");
  const nameEn = clean.match(/(?:my\s+name\s+is\s+|call\s+me\s+)([^\s.,!?]{2,30})/i);
  if (nameEn?.[1]) push(`User name: ${nameEn[1].trim()}`, "name");
  return facts;
}
