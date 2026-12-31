/**
 * Track W: a bounded, in-memory queue for spoken utterances that the chat refused because a turn is busy.
 * Event-driven only: the caller drains when the busy turn ends. No timer, no polling, no automatic retry.
 * Text is stored exactly as heard (no normalization, no trimming beyond what the caller already did).
 */
export const QUEUE_LIMIT = 3;

export interface QueuedUtterance {
  text: string;
  heard: unknown;
  companionNote: string | null;
}

export type EnqueueResult = "queued" | "duplicate" | "overflow";
export type DrainStatus = "drained" | "busy" | "error" | "empty";

export interface UtteranceQueue {
  enqueue(item: QueuedUtterance): EnqueueResult;
  peek(): QueuedUtterance | undefined;
  shift(): QueuedUtterance | undefined;
  size(): number;
  overflowCount(): number;
  clear(): void;
}

function keyOf(item: QueuedUtterance): string {
  const heardAt = (item.heard as { heardAt?: unknown } | null)?.heardAt;
  return `${item.text}\u0000${String(heardAt ?? "")}`;
}

export function createUtteranceQueue(limit = QUEUE_LIMIT): UtteranceQueue {
  let items: QueuedUtterance[] = [];
  let overflow = 0;
  return {
    enqueue(item) {
      const key = keyOf(item);
      if (items.some((queued) => keyOf(queued) === key)) return "duplicate";
      if (items.length >= limit) { overflow++; return "overflow"; }
      items.push(item);
      return "queued";
    },
    peek: () => items[0],
    shift() {
      const next = items[0];
      items = items.slice(1);
      return next;
    },
    size: () => items.length,
    overflowCount: () => overflow,
    clear() { items = []; },
  };
}

/**
 * Sends the head of the queue once. `send` resolves true when accepted, false when still busy,
 * and throws on a send failure. The item leaves the queue only after it was accepted.
 */
export async function drainUtteranceQueue(
  queue: UtteranceQueue,
  send: (item: QueuedUtterance) => Promise<boolean | void>,
): Promise<DrainStatus> {
  let status: DrainStatus = "empty";
  while (queue.size() > 0) {
    const head = queue.peek() as QueuedUtterance;
    let accepted: boolean | void;
    try {
      accepted = await send(head);
    } catch {
      return "error"; // keep the item; the next idle event decides, no automatic retry here
    }
    if (accepted === false) return "busy";
    queue.shift();
    status = "drained";
  }
  return status;
}
