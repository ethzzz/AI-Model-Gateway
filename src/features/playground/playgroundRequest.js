import { createToolStream, extractToolCalls } from "./playgroundTools.js";

export function isConversationalApi(api) {
  return api === "chat/completions" || api === "messages" || api === "responses";
}

export function formatTurnText(turn, showRaw = false) {
  if (!turn) return "";
  if (turn.role === "user") {
    return turn.content ?? turn.text ?? "";
  }
  if (showRaw) {
    return turn.raw || turn.text || "";
  }
  return turn.text || (turn.pending ? "思考中…" : "");
}

export function isNearBottom({ scrollHeight = 0, scrollTop = 0, clientHeight = 0 } = {}, threshold = 40) {
  return scrollHeight - scrollTop - clientHeight <= threshold;
}

export function examples(api, withTool = false) {
  const prompt = withTool ? "请调用 lookup_city 查询上海的城市信息。" : "请只回复 OK。";
  const messages = [{ role: "user", content: prompt }];
  if (api === "embeddings") {
    return JSON.stringify({ input: "模型网关连通性测试" }, null, 2);
  }
  const payload = api === "messages" ? { max_tokens: 256, messages }
    : api === "responses" ? { input: prompt } : { messages };

  if (withTool) {
    const description = { name: "lookup_city", description: "按名称查询城市信息" };
    const parameters = { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false };
    if (api === "messages") payload.tools = [{ ...description, input_schema: parameters }];
    else if (api === "responses") payload.tools = [{ type: "function", ...description, parameters }];
    else payload.tools = [{ type: "function", function: { ...description, parameters } }];
    payload.stream = true;
  }
  return JSON.stringify(payload, null, 2);
}

export function generationParameterFields(apis) {
  return [
    { key: "temperature", label: "Temperature", min: 0, max: apis.includes("messages") ? 1 : 2, step: "any" },
    { key: "top_p", label: "Top P", min: 0, max: 1, step: "any" },
    { key: "maxTokens", label: "最大输出 Token", min: 1, step: 1 },
  ];
}

function readGenerationParameters(api, values) {
  const result = {};
  const maxField = api === "messages" ? "max_tokens" : api === "responses" ? "max_output_tokens" : "max_completion_tokens";
  for (const { key, label, min, max, step } of generationParameterFields([api])) {
    const value = String(values[key] ?? "").trim();
    if (!value) continue;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > (max ?? Infinity) || (step === 1 && !Number.isSafeInteger(number))) {
      throw new Error(max === undefined ? `${label}必须是正整数。` : `${label}必须在 ${min}–${max} 之间。`);
    }
    result[key === "maxTokens" ? maxField : key] = number;
  }
  return result;
}

export function buildConversationPayload(api, history, { system = "", stream = true, generation = {} } = {}) {
  const trimmedSystem = system.trim();
  const parameters = readGenerationParameters(api, generation);
  if (api === "messages") {
    const payload = { max_tokens: 1024, messages: history, stream, ...parameters };
    if (trimmedSystem) payload.system = trimmedSystem;
    return payload;
  }
  if (api === "responses") {
    const payload = { input: history, stream, ...parameters };
    if (trimmedSystem) payload.instructions = trimmedSystem;
    return payload;
  }
  const messages = trimmedSystem
    ? [{ role: "system", content: trimmedSystem }, ...history]
    : history;
  return { messages, stream, ...parameters };
}

export function parsePlaygroundJson(source) {
  let payload;
  try {
    payload = JSON.parse(source);
  } catch {
    throw new Error("请求 JSON 的格式有误。");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("请求 JSON 必须是一个对象。");
  }
  return payload;
}

function readUsageSummary(data, { inferTotal = true } = {}) {
  const usage = data?.usage ?? data?.response?.usage ?? data?.message?.usage;
  if (!usage || typeof usage !== "object") return null;
  const input = usage.prompt_tokens ?? usage.input_tokens ?? null;
  const output = usage.completion_tokens ?? usage.output_tokens ?? null;
  const total = usage.total_tokens ?? (inferTotal && Number.isInteger(input) && Number.isInteger(output) ? input + output : null);
  if (input === null && output === null && total === null) return null;
  return { input, output, total };
}

export function extractAssistantReply(api, data) {
  const usage = readUsageSummary(data);
  const raw = JSON.stringify(data, null, 2);
  const toolCalls = extractToolCalls(api, data);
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

  return { text: text || (toolCalls.length ? "" : raw), usage, raw, toolCalls, isFallbackRaw: !text && !toolCalls.length };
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
  const usage = readUsageSummary(event, { inferTotal: false });
  return { delta, usage };
}

function responseIssue(type, response) {
  if (type === "error" || type === "response.failed" || response?.error || response?.status === "failed") {
    return { outcome: "failed", error: "上游返回失败，可查看原始响应。" };
  }
  if (type === "response.incomplete" || response?.status === "incomplete") {
    return { outcome: "incomplete", error: "上游响应未完成，可查看原始响应。" };
  }
  if (type === "response.cancelled" || response?.status === "cancelled") {
    return { outcome: "failed", error: "上游取消了响应。" };
  }
  return null;
}

export async function readStream(response, onUpdate, { api, now = () => performance.now(), startedAt = now() } = {}) {
  const limit = 128 * 1024;
  let raw = "";
  let text = "";
  let truncated = false;
  let ttft = null;
  let pending = "";
  let eventName = "";
  let dataLines = [];
  let complete = false;
  let issue = null;
  const usage = { input: null, output: null, total: null };
  const tools = createToolStream(api);

  function consumeEvent() {
    const name = eventName;
    const payload = dataLines.join("\n");
    eventName = "";
    dataLines = [];
    if (payload.trim() === "[DONE]") {
      if (api === "chat/completions") complete = true;
      return;
    }
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      // A named SSE error can carry plain text instead of JSON.
    }
    const type = event?.type ?? name;
    issue ??= responseIssue(name, event?.response ?? event) ?? responseIssue(type, event?.response ?? event);
    if (
      (api === "responses" && type === "response.completed") ||
      (api === "messages" && type === "message_stop") ||
      (api === "chat/completions" && Array.isArray(event?.choices) && event.choices.some((choice) => typeof choice?.finish_reason === "string"))
    ) complete = true;
    if (!event) return;
    tools.observe(event, type);
    const parsed = parseSseEvent(event);
    if (parsed.delta) {
      if (ttft === null && parsed.delta.trim()) ttft = Math.max(0, Math.round(now() - startedAt));
      text += parsed.delta;
    }
    if (parsed.usage) {
      usage.input = parsed.usage.input ?? usage.input;
      usage.output = parsed.usage.output ?? usage.output;
      usage.total = parsed.usage.total ?? usage.total;
    }
  }

  function consumeLine(line) {
    const value = line.replace(/\r$/, "");
    if (!value) consumeEvent();
    else if (value.startsWith("event:")) eventName = value.slice(6).trim();
    else if (value.startsWith("data:")) dataLines.push(value.slice(5).replace(/^ /, ""));
  }

  function snapshot() {
    return {
      raw: truncated ? "【仅显示最近的流式内容】\n" + raw : raw,
      text,
      toolCalls: tools.snapshot(),
      ttft,
      usage: (usage.input !== null || usage.output !== null || usage.total !== null)
        ? { ...usage, total: usage.total ?? ((usage.input ?? 0) + (usage.output ?? 0)) }
        : null,
      issue,
    };
  }

  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    raw += chunk;
    if (raw.length > limit) {
      raw = raw.slice(-limit);
      truncated = true;
    }
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) consumeLine(line);
    onUpdate?.(snapshot());
  }
  if (pending) consumeLine(pending);
  consumeEvent();
  if (api && !complete && !issue) {
    issue = { outcome: "incomplete", error: "流在收到完成信号前结束。" };
  }
  return snapshot();
}

export const responseLabels = {
  streaming: "接收中",
  success: "完成",
  failed: "失败",
  incomplete: "未完成",
  stopped: "已停止",
  pending: "上游处理中",
};

export function buildReplayCurl(baseUrl, { route, payload }) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, "") + "/" + route.api;
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  const quote = (value) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const body = JSON.stringify({ ...payload, model: route.alias });
  return [
    "curl" + (payload.stream === true ? " --no-buffer" : "") + " --request POST " + quote(url.href),
    "--header 'Authorization: Bearer <PROJECT_API_KEY>'",
    "--header 'Content-Type: application/json'",
    "--data-binary " + quote(body),
  ].join(" " + "\\" + "\n  ");
}

function decodedHeader(headers, name) {
  const value = headers?.get(name) ?? "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function playgroundRequestBody({ route, payload, projectId, expectedTargets }) {
  return { model: route.alias, api: route.api, payload, projectId, expectedTargets };
}

export async function runModelCall({ request, route, projectId, payload, expectedTargets, signal, onChunk, now = () => performance.now() }) {
  const startedAt = now();
  let result = { text: "", raw: "", toolCalls: [], error: "", meta: { ttft: null, usage: null } };
  function withHeaders(status, headers) {
    return {
      status,
      requestId: headers?.get("X-Request-Id"),
      fallback: headers?.get("X-Gateway-Fallback") === "1",
      provider: decodedHeader(headers, "X-Gateway-Upstream-Provider"),
      model: decodedHeader(headers, "X-Gateway-Upstream-Model"),
    };
  }
  function update({ text, raw, ttft, usage, issue, toolCalls = [] }, outcome) {
    result = {
      text, raw, toolCalls, error: issue?.error ?? "",
      meta: { ...result.meta, ttft, usage, outcome: issue?.outcome ?? outcome, duration: Math.round(now() - startedAt) },
    };
    return result;
  }

  try {
    const response = await request("/playground", {
      method: "POST",
      data: playgroundRequestBody({ route, payload, projectId, expectedTargets }),
      signal,
      rawResponse: true,
    });
    Object.assign(result.meta, withHeaders(response.status, response.headers));
    const isSse = response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream");
    if (payload.stream === true) {
      if (!response.body || !isSse) {
        await response.body?.cancel();
        throw new Error("网关未返回预期的 SSE 响应。");
      }
      result.meta.outcome = "streaming";
      const final = await readStream(response, (progress) => {
        const updateResult = update(progress, "streaming");
        onChunk?.(updateResult);
      }, { api: route.api, startedAt, now });
      if (!final.issue && !final.text && !final.toolCalls.length) final.text = final.raw;
      return update(final, "success");
    }
    if (isSse) {
      await response.body?.cancel();
      throw new Error("网关返回了 SSE，预期为 JSON 响应。");
    }
    const data = await response.json();
    const parsed = extractAssistantReply(route.api, data);
    const issue = responseIssue("", data);
    const pending = route.api === "responses" && ["queued", "in_progress"].includes(data?.status);
    return update({ ...parsed, text: issue && parsed.isFallbackRaw ? "" : parsed.text, ttft: null, issue }, pending ? "pending" : "success");
  } catch (error) {
    if (error.headers) Object.assign(result.meta, withHeaders(error.status, error.headers));
    const issue = signal?.aborted
      ? { outcome: "stopped", error: "已停止生成。" }
      : {
          outcome: result.error ? result.meta.outcome : result.meta.outcome === "streaming" ? "incomplete" : "failed",
          error: result.error || error.message,
        };
    const raw = error.payload ? JSON.stringify(error.payload, null, 2) : result.raw;
    return update({ text: result.text, raw, toolCalls: result.toolCalls, ttft: result.meta.ttft, usage: result.meta.usage, issue }, issue.outcome);
  }
}
