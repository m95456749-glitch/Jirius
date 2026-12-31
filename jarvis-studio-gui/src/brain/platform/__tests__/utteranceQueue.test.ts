import { describe, expect, it } from "vitest";
import { createUtteranceQueue, drainUtteranceQueue, QUEUE_LIMIT } from "../utteranceQueue";

const item = (text: string, heardAt = 1) => ({ text, heard: { heardAt }, companionNote: null });

describe("Track W: utterance queue (no silent drop while busy)", () => {
  it("keeps a refused utterance and sends it once after the busy turn ends", async () => {
    const q = createUtteranceQueue();
    expect(q.enqueue(item("سلام، امروز هوا چطوره؟"))).toBe("queued");
    const sent: string[] = [];
    const status = await drainUtteranceQueue(q, async (u) => { sent.push(u.text); return true; });
    expect(status).toBe("drained");
    expect(sent).toEqual(["سلام، امروز هوا چطوره؟"]);
    expect(q.size()).toBe(0);
    await drainUtteranceQueue(q, async (u) => { sent.push(u.text); return true; });
    expect(sent).toHaveLength(1); // exactly once
  });

  it("still busy: the item stays queued and nothing is dropped", async () => {
    const q = createUtteranceQueue();
    q.enqueue(item("یک"));
    const status = await drainUtteranceQueue(q, async () => false);
    expect(status).toBe("busy");
    expect(q.size()).toBe(1);
  });

  it("send error keeps the item (no silent drop) and reports the error, without an automatic retry", async () => {
    const q = createUtteranceQueue();
    q.enqueue(item("open یوتیوب"));
    let calls = 0;
    const status = await drainUtteranceQueue(q, async () => { calls++; throw new Error("server 500"); });
    expect(status).toBe("error");
    expect(calls).toBe(1);
    expect(q.size()).toBe(1);
    expect(q.peek()?.text).toBe("open یوتیوب");
  });

  it("duplicate enqueue of the same utterance (click/re-render) is not stored twice", () => {
    const q = createUtteranceQueue();
    expect(q.enqueue(item("volume up", 5))).toBe("queued");
    expect(q.enqueue(item("volume up", 5))).toBe("duplicate");
    expect(q.size()).toBe(1);
  });

  it("overflow is reported explicitly, never silently dropped", () => {
    const q = createUtteranceQueue();
    for (let i = 0; i < QUEUE_LIMIT; i++) expect(q.enqueue(item(`m${i}`, i))).toBe("queued");
    expect(q.enqueue(item("extra", 99))).toBe("overflow");
    expect(q.overflowCount()).toBe(1);
    expect(q.size()).toBe(QUEUE_LIMIT);
  });

  it("preserves mixed Persian/English text byte-for-byte (no normalization in the queue)", async () => {
    const mixed = "می‌خواهم yt را باز کنی؟ volume 40 ك ي";
    const q = createUtteranceQueue();
    q.enqueue(item(mixed));
    const got: string[] = [];
    await drainUtteranceQueue(q, async (u) => { got.push(u.text); return true; });
    expect(got[0]).toBe(mixed);
  });

  it("order is FIFO across several queued utterances", async () => {
    const q = createUtteranceQueue();
    q.enqueue(item("اول", 1)); q.enqueue(item("دوم", 2)); q.enqueue(item("سوم", 3));
    const got: string[] = [];
    await drainUtteranceQueue(q, async (u) => { got.push(u.text); return true; });
    expect(got).toEqual(["اول", "دوم", "سوم"]);
  });
});
