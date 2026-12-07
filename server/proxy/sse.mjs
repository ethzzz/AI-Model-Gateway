import { once } from "node:events";
import { HttpError } from "../core.mjs";

export async function streamUpstream(upstream, response, signal, call, adapter, { startTime, now = Date.now } = {}) {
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
    if (call.ttft === null && chunk.byteLength > 0 && typeof startTime === "number") {
      call.ttft = Math.max(0, now() - startTime);
    }
    // Forward the original SSE bytes. Inspect only small events for usage and error status.
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop();
    if (pending.length > 256 * 1024) pending = "";
    for (const line of lines) {
      if (!line.startsWith("data:") || line.length > 256 * 1024) continue;
      try {
        const event = JSON.parse(line.slice(5));
        const usage = typeof adapter.extractUsage === "function"
          ? adapter.extractUsage(event)
          : { total: adapter.extractTokens(event), input: null, output: null };
        call.inputTokens = usage.input ?? call.inputTokens;
        call.outputTokens = usage.output ?? call.outputTokens;
        if (usage.total !== null) {
          call.tokens = usage.total;
        } else if (call.inputTokens !== null || call.outputTokens !== null) {
          call.tokens = (call.inputTokens ?? 0) + (call.outputTokens ?? 0);
        }
        if (adapter.isStreamError(event)) {
          call.status = 502;
          call.errorCode = "upstream_stream_error";
          call.errorMessage = "上游在流式响应中途返回错误事件。";
        }
      } catch {
        // SSE terminators and non-JSON events contain no usage.
      }
    }
    if (!response.write(chunk)) await once(response, "drain", { signal });
  }
  response.end();
}
