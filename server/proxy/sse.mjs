import { once } from "node:events";
import { HttpError } from "../core.mjs";

export async function streamUpstream(upstream, response, signal, call, adapter) {
  if (!upstream.body || !upstream.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
    await upstream.body?.cancel();
    throw new HttpError(502, "上游未返回 SSE，请检查目标接口的流式支持。", "invalid_upstream_response");
  }
  response.writeHead(upstream.status, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of upstream.body) {
    // Forward the original SSE bytes. Inspect only small events for usage and error status.
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop();
    if (pending.length > 256 * 1024) pending = "";
    for (const line of lines) {
      if (!line.startsWith("data:") || line.length > 256 * 1024) continue;
      try {
        const event = JSON.parse(line.slice(5));
        call.tokens = adapter.extractTokens(event) ?? call.tokens;
        if (adapter.isStreamError(event)) call.status = 502;
      } catch {
        // SSE terminators and non-JSON events contain no usage.
      }
    }
    if (!response.write(chunk)) await once(response, "drain", { signal });
  }
  response.end();
}
