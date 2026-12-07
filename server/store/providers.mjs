import { randomUUID } from "node:crypto";
import { HttpError, PROVIDERS, providerUrl, requiredText } from "../core.mjs";
import { decryptSecret, encryptSecret } from "../crypto.mjs";

const MAX_CUSTOM_HEADERS = 16;
const FORBIDDEN_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "cookie",
  "host",
  "content-type",
  "content-length",
  "connection",
  "transfer-encoding",
  "accept-encoding",
]);

function parseStoredHeaders(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function validateCustomHeaders(raw) {
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "自定义请求头必须为键值对对象。");
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CUSTOM_HEADERS) {
    throw new HttpError(400, `最多配置 ${MAX_CUSTOM_HEADERS} 个自定义请求头。`);
  }
  const normalized = {};
  const seenLower = new Set();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(name)) {
      throw new HttpError(400, `自定义请求头名称「${rawName}」无效，仅允许字母、数字和短横线。`);
    }
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) {
      throw new HttpError(400, `请求头「${name}」由网关自动管理，不能在自定义请求头中配置。`);
    }
    if (seenLower.has(lower)) {
      throw new HttpError(400, `自定义请求头「${name}」重复。`);
    }
    seenLower.add(lower);
    if (typeof rawValue !== "string") {
      throw new HttpError(400, `自定义请求头「${name}」的值必须为字符串。`);
    }
    const value = rawValue.trim();
    if (!value || value.length > 512 || /[\r\n\0]/.test(value)) {
      throw new HttpError(400, `自定义请求头「${name}」的值无效（不能为空、不能换行，最多 512 字符）。`);
    }
    normalized[name] = value;
  }
  return Object.keys(normalized).length ? JSON.stringify(normalized) : null;
}

export class ProviderRepository {
  constructor(db) {
    this.db = db;
  }

  list() {
    return this.db.all(`
      SELECT id, name, preset, baseUrl, encryptedKey IS NOT NULL AS hasKey, customHeaders
      FROM providers
      ORDER BY name
    `).map((row) => ({
      id: row.id,
      name: row.name,
      preset: row.preset,
      protocol: PROVIDERS[row.preset]?.protocol ?? "openai-compatible",
      baseUrl: row.baseUrl,
      hasKey: row.hasKey,
      customHeaders: parseStoredHeaders(row.customHeaders),
    }));
  }

  get(id) {
    const provider = this.db.get("SELECT * FROM providers WHERE id = ?", id);
    if (!provider) throw new HttpError(404, "供应商不存在。");
    return {
      id: provider.id,
      name: provider.name,
      preset: provider.preset,
      protocol: PROVIDERS[provider.preset]?.protocol ?? "openai-compatible",
      baseUrl: provider.baseUrl,
      apiKey: provider.encryptedKey ? decryptSecret(this.db.key, provider.encryptedKey, provider.id) : null,
      customHeaders: parseStoredHeaders(provider.customHeaders),
    };
  }

  save(input, id = randomUUID(), editing = false) {
    const current = editing ? this.db.get("SELECT * FROM providers WHERE id = ?", id) : null;
    if (editing && !current) throw new HttpError(404, "供应商不存在。");
    const name = requiredText(input.name, "供应商名称", 80);
    const preset = input.preset;
    if (typeof preset !== "string" || !Object.hasOwn(PROVIDERS, preset)) {
      throw new HttpError(400, "请选择供应商类型。");
    }
    const presetInfo = PROVIDERS[preset];
    const isCustom = !presetInfo.baseUrl;
    const baseUrl = presetInfo.baseUrl ?? providerUrl(input.baseUrl);
    let encryptedKey = current?.encryptedKey ?? null;
    if (input.apiKey === null && isCustom) {
      encryptedKey = null;
    } else if (input.apiKey !== undefined) {
      if (typeof input.apiKey !== "string" || !/^[!-~]{1,4096}$/.test(input.apiKey)) {
        throw new HttpError(400, "API Key 格式无效。");
      }
      encryptedKey = encryptSecret(this.db.key, input.apiKey, id);
    } else if (encryptedKey && new URL(current.baseUrl).origin !== new URL(baseUrl).origin) {
      throw new HttpError(400, "供应商域名已变化，请填写该地址对应的 API Key。");
    }
    if (!isCustom && !encryptedKey) {
      throw new HttpError(400, "请填写供应商 API Key。");
    }
    const customHeaders = input.customHeaders !== undefined
      ? validateCustomHeaders(input.customHeaders)
      : (current?.customHeaders ?? null);

    this.db.run(`
      INSERT INTO providers (id, name, preset, baseUrl, encryptedKey, customHeaders)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, preset = excluded.preset,
        baseUrl = excluded.baseUrl, encryptedKey = excluded.encryptedKey,
        customHeaders = excluded.customHeaders
    `, id, name, preset, baseUrl, encryptedKey, customHeaders);
    return { id };
  }

  delete(id) {
    if (
      this.db.get("SELECT 1 FROM routes WHERE providerId = ?", id)
      || this.db.get("SELECT 1 FROM route_fallbacks WHERE providerId = ?", id)
    ) {
      throw new HttpError(409, "仍有模型别名使用此供应商，请先修改对应路由。");
    }
    if (!this.db.run("DELETE FROM providers WHERE id = ?", id).changes) {
      throw new HttpError(404, "供应商不存在。");
    }
  }
}
