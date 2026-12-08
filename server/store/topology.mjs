import { randomUUID } from "node:crypto";
import { APIS, HttpError, optionalPositiveInt, PROVIDERS, providerUrl, requiredText } from "../core.mjs";

const MAX_ITEMS = 200;
const MAX_FALLBACKS = 5;
const MAX_CUSTOM_HEADERS = 16;
const MAX_RPM = 1_000_000;
const MAX_TOKENS = 1_000_000_000_000;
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

function normalizeHeaders(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "导入的供应商 customHeaders 必须为对象。");
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_CUSTOM_HEADERS) {
    throw new HttpError(400, `自定义请求头最多 ${MAX_CUSTOM_HEADERS} 个。`);
  }
  const normalized = {};
  const seen = new Set();
  for (const [k, v] of entries) {
    const name = k.trim();
    const lower = name.toLowerCase();
    if (!/^[a-zA-Z0-9-]{1,64}$/.test(name) || FORBIDDEN_HEADERS.has(lower) || seen.has(lower)) {
      throw new HttpError(400, `导入的自定义请求头「${k}」无效或不受支持。`);
    }
    seen.add(lower);
    if (typeof v !== "string" || !v.trim() || v.trim().length > 512 || /[\r\n\0]/.test(v)) {
      throw new HttpError(400, `导入的自定义请求头「${k}」值无效。`);
    }
    normalized[name] = v.trim();
  }
  return Object.keys(normalized).length ? JSON.stringify(normalized) : null;
}

export function exportTopology(store) {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    providers: store.providers.list().map(({ id, name, preset, baseUrl, customHeaders }) => ({
      id,
      name,
      preset,
      baseUrl,
      customHeaders: customHeaders ?? {},
    })),
    routes: store.routes.list().map(({ alias, api, providerId, upstreamModel, fallbacks }) => ({
      alias,
      api,
      providerId,
      upstreamModel,
      fallbacks: fallbacks ?? [],
    })),
    projects: store.projects.list().map(({ id, name, active, aliases, rpmLimit, dailyTokenLimit, monthlyTokenLimit }) => ({
      id,
      name,
      active: Boolean(active),
      aliases,
      rpmLimit,
      dailyTokenLimit,
      monthlyTokenLimit,
    })),
  };
}

export function importTopology(store, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new HttpError(400, "导入内容必须为 JSON 对象。");
  }
  if (input.version !== 1) {
    throw new HttpError(400, "不支持的拓扑配置版本，请使用 version = 1 的导出文件。");
  }
  const providersInput = input.providers ?? [];
  const routesInput = input.routes ?? [];
  const projectsInput = input.projects ?? [];
  if (!Array.isArray(providersInput) || !Array.isArray(routesInput) || !Array.isArray(projectsInput)) {
    throw new HttpError(400, "providers、routes、projects 必须为数组。");
  }
  if (providersInput.length > MAX_ITEMS || routesInput.length > MAX_ITEMS || projectsInput.length > MAX_ITEMS) {
    throw new HttpError(400, `单次导入每类资源最多 ${MAX_ITEMS} 条。`);
  }

  const db = store.database;
  const summary = {
    providers: { created: 0, updated: 0, missingKeys: [] },
    routes: { created: 0, updated: 0 },
    projects: { created: 0, updated: 0 },
    createdKeys: [],
  };

  db.transaction(() => {
    for (const item of providersInput) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new HttpError(400, "供应商条目格式无效。");
      }
      const id = item.id !== undefined ? requiredText(item.id, "供应商 ID", 80) : randomUUID();
      const name = requiredText(item.name, "供应商名称", 80);
      const preset = item.preset;
      if (typeof preset !== "string" || !Object.hasOwn(PROVIDERS, preset)) {
        throw new HttpError(400, `未知供应商类型：${String(preset)}`);
      }
      const presetInfo = PROVIDERS[preset];
      const baseUrl = presetInfo.baseUrl ?? providerUrl(item.baseUrl);
      const customHeaders = normalizeHeaders(item.customHeaders);

      const existing = db.get("SELECT * FROM providers WHERE id = ?", id);
      let encryptedKey = existing?.encryptedKey ?? null;
      if (existing && encryptedKey && new URL(existing.baseUrl).origin !== new URL(baseUrl).origin) {
        encryptedKey = null;
      }

      db.run(`
        INSERT INTO providers (id, name, preset, baseUrl, encryptedKey, customHeaders)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, preset = excluded.preset,
          baseUrl = excluded.baseUrl, encryptedKey = excluded.encryptedKey,
          customHeaders = excluded.customHeaders
      `, id, name, preset, baseUrl, encryptedKey, customHeaders);

      if (existing) summary.providers.updated += 1;
      else summary.providers.created += 1;
      if (!encryptedKey && presetInfo.baseUrl) {
        summary.providers.missingKeys.push(name);
      }
    }

    for (const item of routesInput) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new HttpError(400, "模型路由条目格式无效。");
      }
      const alias = requiredText(item.alias, "模型别名", 64);
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) {
        throw new HttpError(400, `模型别名「${alias}」格式无效。`);
      }
      if (typeof item.api !== "string" || !Object.hasOwn(APIS, item.api)) {
        throw new HttpError(400, `路由「${alias}」的接口类型无效。`);
      }
      const providerId = requiredText(item.providerId, "主供应商 ID", 80);
      const upstreamModel = requiredText(item.upstreamModel, "上游模型 ID", 200);
      if (!db.get("SELECT 1 FROM providers WHERE id = ?", providerId)) {
        throw new HttpError(400, `路由「${alias}」引用的主供应商不存在。`);
      }

      const rawFallbacks = item.fallbacks ?? [];
      if (!Array.isArray(rawFallbacks) || rawFallbacks.length > MAX_FALLBACKS) {
        throw new HttpError(400, `路由「${alias}」的备用上游数量无效（最多 ${MAX_FALLBACKS} 个）。`);
      }
      const seenTargets = new Set([`${providerId}::${upstreamModel}`]);
      const fallbacks = rawFallbacks.map((fb, idx) => {
        if (!fb || typeof fb !== "object" || Array.isArray(fb)) {
          throw new HttpError(400, `路由「${alias}」第 ${idx + 1} 个备用上游格式无效。`);
        }
        const fbProviderId = requiredText(fb.providerId, "备用供应商 ID", 80);
        const fbModel = requiredText(fb.upstreamModel, "备用模型 ID", 200);
        if (!db.get("SELECT 1 FROM providers WHERE id = ?", fbProviderId)) {
          throw new HttpError(400, `路由「${alias}」的备用供应商不存在。`);
        }
        const key = `${fbProviderId}::${fbModel}`;
        if (seenTargets.has(key)) {
          throw new HttpError(400, `路由「${alias}」包含重复的上游目标。`);
        }
        seenTargets.add(key);
        return { priority: idx + 1, providerId: fbProviderId, upstreamModel: fbModel };
      });

      const existing = db.get("SELECT 1 FROM routes WHERE alias = ?", alias);
      if (existing) {
        db.run(
          "UPDATE routes SET api = ?, providerId = ?, upstreamModel = ? WHERE alias = ?",
          item.api, providerId, upstreamModel, alias,
        );
        db.run("DELETE FROM route_fallbacks WHERE alias = ?", alias);
        summary.routes.updated += 1;
      } else {
        db.run(
          "INSERT INTO routes VALUES (?, ?, ?, ?, ?)",
          alias, item.api, Math.floor(Date.now() / 1000), providerId, upstreamModel,
        );
        summary.routes.created += 1;
      }
      for (const fb of fallbacks) {
        db.run(
          "INSERT INTO route_fallbacks (alias, priority, providerId, upstreamModel) VALUES (?, ?, ?, ?)",
          alias, fb.priority, fb.providerId, fb.upstreamModel,
        );
      }
    }

    for (const item of projectsInput) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new HttpError(400, "项目条目格式无效。");
      }
      const id = item.id !== undefined ? requiredText(item.id, "项目 ID", 80) : randomUUID();
      const name = requiredText(item.name, "项目名称", 80);
      if (!Array.isArray(item.aliases) || !item.aliases.length || item.aliases.some((a) => typeof a !== "string")) {
        throw new HttpError(400, `项目「${name}」至少需要授权一个模型别名。`);
      }
      const aliases = new Set(item.aliases);
      for (const alias of aliases) {
        if (!db.get("SELECT 1 FROM routes WHERE alias = ?", alias)) {
          throw new HttpError(400, `项目「${name}」引用的模型别名「${alias}」不存在。`);
        }
      }
      const active = item.active === false ? 0 : 1;
      const rpmLimit = optionalPositiveInt(item.rpmLimit, "每分钟请求上限", MAX_RPM);
      const dailyTokenLimit = optionalPositiveInt(item.dailyTokenLimit, "每日 Token 上限", MAX_TOKENS);
      const monthlyTokenLimit = optionalPositiveInt(item.monthlyTokenLimit, "每月 Token 上限", MAX_TOKENS);
      if (dailyTokenLimit !== null && monthlyTokenLimit !== null && dailyTokenLimit > monthlyTokenLimit) {
        throw new HttpError(400, `项目「${name}」的每日 Token 上限不能高于每月上限。`);
      }

      const existing = db.get("SELECT 1 FROM projects WHERE id = ?", id);
      if (existing) {
        db.run(`
          UPDATE projects
          SET name = ?, active = ?, rpmLimit = ?, dailyTokenLimit = ?, monthlyTokenLimit = ?
          WHERE id = ?
        `, name, active, rpmLimit, dailyTokenLimit, monthlyTokenLimit, id);
        db.run("DELETE FROM project_routes WHERE projectId = ?", id);
        summary.projects.updated += 1;
      } else {
        const key = store.projects.newKey();
        db.run(`
          INSERT INTO projects (id, name, active, keyHash, keyPreview, rpmLimit, dailyTokenLimit, monthlyTokenLimit)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, id, name, active, key.hash, key.preview, rpmLimit, dailyTokenLimit, monthlyTokenLimit);
        summary.projects.created += 1;
        summary.createdKeys.push({ id, name, apiKey: key.secret });
      }
      for (const alias of aliases) {
        db.run("INSERT INTO project_routes VALUES (?, ?)", id, alias);
      }
    }
  });

  return summary;
}
