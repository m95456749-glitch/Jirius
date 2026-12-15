import { expect, it } from "vitest";
import { readSseData } from "./streaming";
it("decodes split UTF-8, CRLF and multiline SSE records", async () => {
  const bytes = new TextEncoder().encode(': ping\r\ndata: سلام\r\ndata: next\r\n\r\ndata: [DONE]\n\n');
  const response = new Response(new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  }}));
  const records = [];
  for await (const record of readSseData(response)) records.push(record);
  expect(records).toEqual(["سلام\nnext", "[DONE]"]);
});
