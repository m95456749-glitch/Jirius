/** Read server-sent events across arbitrary UTF-8 / network chunk boundaries. */
export async function* readSseData(
  response: Response,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The model provider did not return a readable response stream.");
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const dispatch = (): string | undefined => {
    if (!data.length) return undefined;
    const record = data.join("\n");
    data = [];
    return record;
  };
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line) {
          const record = dispatch();
          if (record !== undefined) yield record;
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        newline = buffer.indexOf("\n");
      }
      if (done) break;
    }
    if (buffer) {
      const line = buffer.replace(/\r$/, "");
      if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    const last = dispatch();
    if (last !== undefined) yield last;
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* The provider closed or aborted the stream. */
    }
    reader.releaseLock();
  }
}
