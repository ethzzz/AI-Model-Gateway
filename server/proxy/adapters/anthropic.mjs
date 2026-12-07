import { HttpError } from "../../core.mjs";
import { checkUpstream, readUpstreamJson, upstreamFailure } from "./openai.mjs";

const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";

function safeTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function extractAnthropicUsage(data) {
  const usage = data?.usage ?? data?.message?.usage;
  if (!usage || typeof usage !== "object") {
    return { total: null, input: null, output: null };
  }
  const input = safeTokenCount(usage.input_tokens);
  const output = safeTokenCount(usage.output_tokens);
  const total = safeTokenCount(usage.total_tokens) ?? (input !== null && output !== null ? input + output : null);
  return { total, input, output };
}

function safeHeaderValue(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) return "";
  return trimmed;
}

export const anthropicAdapter = {
  id: "anthropic",

  fetch(provider, path, signal, data, requestHeaders = {}) {
    const headers = {
      ...(provider.customHeaders ?? {}),
      Accept: data?.stream ? "text/event-stream" : "application/json",
      "anthropic-version": safeHeaderValue(requestHeaders["anthropic-version"])
        || safeHeaderValue(provider.customHeaders?.["anthropic-version"])
        || DEFAULT_ANTHROPIC_VERSION,
    };
    const clientBeta = safeHeaderValue(requestHeaders["anthropic-beta"]);
    if (clientBeta && !Object.keys(headers).some((k) => k.toLowerCase() === "anthropic-beta")) {
      headers["anthropic-beta"] = clientBeta;
    }
    if (provider.apiKey) headers["x-api-key"] = provider.apiKey;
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
    return extractAnthropicUsage(data);
  },

  extractTokens(data) {
    return extractAnthropicUsage(data).total;
  },

  isResponseFailed() {
    return false;
  },

  isStreamError(event) {
    return Boolean(event?.error || event?.type === "error");
  },
};
