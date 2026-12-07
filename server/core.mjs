export const PROVIDERS = {
  deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com", example: "deepseek-flash" },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  gemini: { name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  custom: { name: "自定义 · OpenAI 兼容" },
};

export const APIS = {
  "chat/completions": "Chat Completions",
  responses: "Responses",
  embeddings: "Embeddings",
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
    || /\/(chat\/completions|embeddings|responses|models)\/?$/.test(url.pathname)
  ) {
    throw new HttpError(400, invalidUrl);
  }
  return url.href.replace(/\/+$/, "");
}
