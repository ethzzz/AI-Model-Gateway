export function isConversationalApi(api) {
  return api === "chat/completions" || api === "messages" || api === "responses";
}

export function examples(api, withTool = false) {
  const messages = [{ role: "user", content: "请只回复 OK。" }];
  let payload;
  if (api === "embeddings") {
    payload = { input: "模型网关连通性测试" };
  } else if (api === "responses") {
    payload = { input: messages[0].content };
  } else if (api === "messages") {
    payload = { max_tokens: 256, messages };
    if (withTool) {
      payload.messages = [{ role: "user", content: "请调用 lookup_city 查询上海的城市信息。" }];
      payload.tools = [{
        name: "lookup_city",
        description: "按名称查询城市信息",
        input_schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      }];
    }
    return JSON.stringify(payload, null, 2);
  } else {
    payload = { messages };
  }

  if (withTool) {
    payload.messages = [{ role: "user", content: "请调用 lookup_city 查询上海的城市信息。" }];
    payload.tools = [{
      type: "function",
      function: {
        name: "lookup_city",
        description: "按名称查询城市信息",
        parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
      },
    }];
    payload.tool_choice = "auto";
  }
  return JSON.stringify(payload, null, 2);
}

export function buildConversationPayload(api, history, { system = "", stream = true } = {}) {
  const trimmedSystem = system.trim();
  if (api === "messages") {
    const payload = { max_tokens: 1024, messages: history, stream };
    if (trimmedSystem) payload.system = trimmedSystem;
    return payload;
  }
  if (api === "responses") {
    const payload = { input: history, stream };
    if (trimmedSystem) payload.instructions = trimmedSystem;
    return payload;
  }
  const messages = trimmedSystem
    ? [{ role: "system", content: trimmedSystem }, ...history]
    : history;
  return { messages, stream };
}

export function readPayload(mode, fields, api = "chat/completions") {
  if (mode === "text") {
    const content = fields.get("prompt").trim();
    if (!content) throw new Error("请输入消息。");
    return buildConversationPayload(api, [{ role: "user", content }], {
      system: fields.get("system") ?? "",
      stream: fields.has("stream"),
    });
  }

  let payload;
  try {
    payload = JSON.parse(fields.get("json"));
  } catch {
    throw new Error("请求 JSON 的格式有误。");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("请求 JSON 必须是一个对象。");
  }
  return payload;
}

function readUsageSummary(data) {
  const usage = data?.usage ?? data?.response?.usage ?? data?.message?.usage;
  if (!usage || typeof usage !== "object") return null;
  const input = usage.prompt_tokens ?? usage.input_tokens ?? null;
  const output = usage.completion_tokens ?? usage.output_tokens ?? null;
  const total = usage.total_tokens ?? (Number.isInteger(input) && Number.isInteger(output) ? input + output : null);
  if (input === null && output === null && total === null) return null;
  return { input, output, total };
}

export function extractAssistantReply(api, data) {
  const usage = readUsageSummary(data);
  const raw = JSON.stringify(data, null, 2);
  let text = "";

  if (api === "messages" && Array.isArray(data?.content)) {
    text = data.content
      .filter((block) => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("");
  } else if (api === "responses") {
    if (typeof data?.output_text === "string") {
      text = data.output_text;
    } else if (Array.isArray(data?.output)) {
      text = data.output
        .flatMap((item) => Array.isArray(item?.content) ? item.content : [])
        .filter((part) => typeof part?.text === "string")
        .map((part) => part.text)
        .join("");
    }
  } else {
    const message = data?.choices?.[0]?.message;
    if (typeof message?.content === "string") {
      text = message.content;
    } else if (Array.isArray(message?.content)) {
      text = message.content
        .filter((part) => typeof part?.text === "string")
        .map((part) => part.text)
        .join("");
    }
  }

  return { text: text || raw, usage, raw, isFallbackRaw: !text };
}

export function parseSseEvent(event) {
  let delta = "";
  if (typeof event?.choices?.[0]?.delta?.content === "string") {
    delta = event.choices[0].delta.content;
  } else if (event?.type === "content_block_delta" && typeof event?.delta?.text === "string") {
    delta = event.delta.text;
  } else if (event?.type === "response.output_text.delta" && typeof event?.delta === "string") {
    delta = event.delta;
  }
  const usage = readUsageSummary(event);
  return { delta, usage };
}

export async function readStream(response, onUpdate) {
  const limit = 128 * 1024;
  const startedAt = performance.now();
  let raw = "";
  let text = "";
  let truncated = false;
  let ttft = null;
  let pending = "";
  const usage = { input: null, output: null, total: null };

  const emit = () => {
    const hasUsage = usage.input !== null || usage.output !== null || usage.total !== null;
    const summary = hasUsage
      ? {
          input: usage.input,
          output: usage.output,
          total: usage.total ?? ((usage.input ?? 0) + (usage.output ?? 0)),
        }
      : null;
    if (typeof onUpdate === "function") {
      onUpdate({
        raw: truncated ? "【仅显示最近的流式内容】\n" + raw : raw,
        text,
        ttft,
        usage: summary,
      });
    }
  };

  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    if (ttft === null && chunk.length > 0) {
      ttft = Math.round(performance.now() - startedAt);
    }
    raw += chunk;
    if (raw.length > limit) {
      raw = raw.slice(-limit);
      truncated = true;
    }
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = parseSseEvent(JSON.parse(payload));
        if (parsed.delta) text += parsed.delta;
        if (parsed.usage) {
          usage.input = parsed.usage.input ?? usage.input;
          usage.output = parsed.usage.output ?? usage.output;
          usage.total = parsed.usage.total ?? usage.total;
        }
      } catch {
        // Ignore non-JSON SSE lines.
      }
    }
    emit();
  }

  return {
    raw: truncated ? "【仅显示最近的流式内容】\n" + raw : raw,
    text,
    ttft,
    usage: (usage.input !== null || usage.output !== null || usage.total !== null)
      ? {
          input: usage.input,
          output: usage.output,
          total: usage.total ?? ((usage.input ?? 0) + (usage.output ?? 0)),
        }
      : null,
  };
}
