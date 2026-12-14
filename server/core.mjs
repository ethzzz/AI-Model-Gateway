export const PROVIDERS = {
  deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com", example: "deepseek-flash", protocol: "openai-compatible" },
  zhipu: { name: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", example: "glm-4.5-flash", protocol: "openai-compatible" },
  siliconflow: { name: "硅基流动 SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1", example: "Qwen/Qwen2.5-7B-Instruct", protocol: "openai-compatible" },
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", example: "meta-llama/llama-3.3-70b-instruct:free", protocol: "openai-compatible" },
  dashscope: { name: "阿里云百炼 DashScope", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", example: "qwen-turbo", protocol: "openai-compatible" },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", protocol: "openai-compatible" },
  gemini: { name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", protocol: "openai-compatible" },
  anthropic: { name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", example: "claude-sonnet-4-5", protocol: "anthropic" },
  custom: { name: "自定义 · OpenAI 兼容", protocol: "openai-compatible" },
  custom_anthropic: { name: "自定义 · Anthropic 兼容", protocol: "anthropic" },
};

export const ROUTE_STRATEGIES = {
  priority: "主备优先",
  round_robin: "池内轮询",
};

export const APIS = {
  "chat/completions": "Chat Completions",
  responses: "Responses",
  embeddings: "Embeddings",
  messages: "Anthropic Messages",
};

export class HttpError extends Error {
  constructor(status, message, code = "invalid_request", headers = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export function requiredText(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${label}需要填写，最多 ${maxLength} 个字符。`);
  }
  return value.trim();
}

export function optionalPositiveInt(value, label, max) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new HttpError(400, `${label}必须为 1–${max} 之间的整数，或留空表示不限。`);
  }
  return parsed;
}

export function optionalNonNegativeNumber(value, label, max = 100_000) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof parsed !== "number" || !Number.isFinite(parsed) || parsed < 0 || parsed > max) {
    throw new HttpError(400, `${label}必须为 0–${max} 之间的数字，或留空表示未定价。`);
  }
  return Math.round(parsed * 1_000_000) / 1_000_000;
}

export function calculateCallCost(target, { inputTokens = null, outputTokens = null, tokens = null } = {}) {
  const rawIn = target?.inputPrice;
  const rawOut = target?.outputPrice;
  const hasIn = typeof rawIn === "number" && Number.isFinite(rawIn);
  const hasOut = typeof rawOut === "number" && Number.isFinite(rawOut);
  if (!hasIn && !hasOut) return null;
  const inPrice = hasIn ? rawIn : 0;
  const outPrice = hasOut ? rawOut : 0;
  if (inPrice === 0 && outPrice === 0) return 0;

  let rawCost = null;
  if (inputTokens !== null || outputTokens !== null) {
    rawCost = ((inputTokens ?? 0) * inPrice + (outputTokens ?? 0) * outPrice) / 1_000_000;
  } else if (tokens !== null) {
    if (hasIn && !hasOut) {
      rawCost = (tokens * inPrice) / 1_000_000;
    } else if (inPrice === outPrice) {
      rawCost = (tokens * inPrice) / 1_000_000;
    }
  }
  if (rawCost === null || !Number.isFinite(rawCost)) return null;
  return Math.round(rawCost * 100_000_000) / 100_000_000;
}

export function providerUrl(value) {
  const input = requiredText(value, "Base URL", 500);
  const invalidUrl = "请填写完整的 HTTPS Base URL。本机地址可使用 HTTP。Base URL 无需包含请求路径、参数或凭据。";
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new HttpError(400, invalidUrl);
  }
  const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))
    || url.username || url.password || url.search || url.hash
    || /\/(chat\/completions|embeddings|responses|messages|models)\/?$/.test(url.pathname)
  ) {
    throw new HttpError(400, invalidUrl);
  }
  return url.href.replace(/\/+$/, "");
}
