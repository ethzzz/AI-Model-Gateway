import { HttpError } from "../../core.mjs";

function safeTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function extractUsage(data) {
  const usage = data?.usage ?? data?.response?.usage;
  if (!usage || typeof usage !== "object") {
    return { total: null, input: null, output: null };
  }
  const input = safeTokenCount(usage.prompt_tokens ?? usage.input_tokens);
  const output = safeTokenCount(usage.completion_tokens ?? usage.output_tokens);
  const total = safeTokenCount(usage.total_tokens) ?? (input !== null && output !== null ? input + output : null);
  return { total, input, output };
}

export function totalTokens(data) {
  return extractUsage(data).total;
}

const MAX_ERROR_BODY_BYTES = 2048;

async function readErrorBody(upstream) {
  if (!upstream.body) return "";
  const reader = upstream.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < MAX_ERROR_BODY_BYTES) {
      const { value, done } = await reader.read();
      if (done) break;
      const slice = value.byteLength + total > MAX_ERROR_BODY_BYTES
        ? value.subarray(0, MAX_ERROR_BODY_BYTES - total)
        : value;
      chunks.push(slice);
      total += slice.byteLength;
    }
  } catch {
    return "";
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

export function summarizeUpstreamError(raw) {
  if (!raw) return "";
  let code = "";
  let message = "";
  try {
    const parsed = JSON.parse(raw);
    const err = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
    if (err && typeof err === "object") {
      if (err.code !== undefined && err.code !== null && String(err.code).trim()) {
        code = String(err.code).trim();
      } else if (typeof err.type === "string" && err.type.trim()) {
        code = err.type.trim();
      }
      if (typeof err.message === "string" && err.message.trim()) {
        message = err.message.trim();
      } else if (typeof parsed?.message === "string" && parsed.message.trim()) {
        message = parsed.message.trim();
      }
    }
  } catch {
    if (!raw.startsWith("<")) message = raw;
  }
  const combined = code && message ? `${code}: ${message}` : (message || code);
  const cleaned = combined.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}

function withDetail(base, detail) {
  if (!detail) return base;
  return `${base.replace(/。$/, "")}（${detail}）。`;
}

export async function checkUpstream(upstream) {
  if (upstream.ok) return;
  const status = upstream.status;
  if (status === 401 || status === 403) {
    // 鉴权失败不回显上游响应体：部分上游会在 401 报错里原样回显 API Key
    await upstream.body?.cancel();
    throw new HttpError(502, "上游鉴权失败或无权访问该模型。请检查供应商 API Key 和模型权限。", "upstream_auth_failed");
  }
  const detail = summarizeUpstreamError(await readErrorBody(upstream));
  if (status === 404) {
    throw new HttpError(502, withDetail("上游接口或模型不存在。请检查 Base URL、接口类型和真实模型 ID。", detail), "upstream_not_found");
  }
  if (status === 429) {
    throw new HttpError(429, withDetail("上游限流或额度不足。", detail), "upstream_rate_limit");
  }
  if ([400, 413, 422].includes(status)) {
    throw new HttpError(status, withDetail("上游拒绝了请求。请检查参数和目标模型的能力。", detail), "upstream_invalid_request");
  }
  throw new HttpError(502, withDetail(`上游请求失败（HTTP ${status}）。`, detail), "upstream_error");
}

export async function readUpstreamJson(upstream) {
  const chunks = [];
  let size = 0;
  if (upstream.body) {
    for await (const chunk of upstream.body) {
      size += chunk.byteLength;
      if (size > 32 * 1024 * 1024) throw new HttpError(502, "上游响应过大。", "invalid_upstream_response");
      chunks.push(chunk);
    }
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!data || typeof data !== "object" || data.error) throw new Error();
    return data;
  } catch {
    throw new HttpError(502, "上游返回了无效的 JSON 响应。", "invalid_upstream_response");
  }
}

export function upstreamFailure(error, signal) {
  if (error instanceof HttpError) return error;
  if (signal.reason?.name === "TimeoutError") return new HttpError(504, "上游请求超时。", "upstream_timeout");
  return new HttpError(502, "无法连接上游供应商。请检查 Base URL 和网络。", "upstream_unreachable");
}

export const openaiAdapter = {
  id: "openai-compatible",

  fetch(provider, path, signal, data) {
    const headers = {
      ...(provider.customHeaders ?? {}),
      Accept: data?.stream ? "text/event-stream" : "application/json",
    };
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
    if (data) headers["Content-Type"] = "application/json";
    return fetch(`${provider.baseUrl}/${path}`, {
      method: data ? "POST" : "GET",
      headers,
      body: data && JSON.stringify(data),
      redirect: "error",
      signal,
    });
  },

  buildPayload(input, upstreamModel) {
    return { ...input, model: upstreamModel };
  },

  async listModels(provider, timeout) {
    const signal = AbortSignal.timeout(Math.min(timeout, 15_000));
    try {
      const upstream = await this.fetch(provider, "models", signal);
      await checkUpstream(upstream);
      const result = await readUpstreamJson(upstream);
      if (!Array.isArray(result.data)) {
        throw new HttpError(502, "上游未返回兼容的模型列表。", "invalid_upstream_response");
      }
      const models = result.data.map((model) => model?.id).filter((id) => typeof id === "string");
      return { models: models.slice(0, 100), total: models.length };
    } catch (error) {
      throw upstreamFailure(error, signal);
    }
  },

  extractUsage(data) {
    return extractUsage(data);
  },

  extractTokens(data) {
    return totalTokens(data);
  },

  isResponseFailed(api, data) {
    return api === "responses" && data.status === "failed";
  },

  isStreamError(event) {
    return Boolean(event?.error || ["error", "response.failed"].includes(event?.type));
  },
};
