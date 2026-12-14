import { APIS, HttpError, optionalNonNegativeNumber, ROUTE_STRATEGIES, requiredText } from "../core.mjs";

const MAX_FALLBACKS = 5;

function parseStrategy(raw) {
  if (raw === undefined || raw === null || raw === "") return "priority";
  if (typeof raw !== "string" || !Object.hasOwn(ROUTE_STRATEGIES, raw)) {
    throw new HttpError(400, "不支持的路由调度策略。");
  }
  return raw;
}

function parseFallbacks(rawFallbacks, primaryKey) {
  if (rawFallbacks === undefined || rawFallbacks === null) return [];
  if (!Array.isArray(rawFallbacks)) {
    throw new HttpError(400, "备用上游列表格式无效。");
  }
  if (rawFallbacks.length > MAX_FALLBACKS) {
    throw new HttpError(400, `最多配置 ${MAX_FALLBACKS} 个备用上游。`);
  }
  const seen = new Set([primaryKey]);
  return rawFallbacks.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new HttpError(400, `第 ${index + 1} 个备用上游格式无效。`);
    }
    const providerId = requiredText(item.providerId, `备用上游 #${index + 1} 供应商`, 80);
    const upstreamModel = requiredText(item.upstreamModel, `备用上游 #${index + 1} 模型 ID`, 200);
    const inputPrice = optionalNonNegativeNumber(item.inputPrice, `备用上游 #${index + 1} 输入单价`);
    const outputPrice = optionalNonNegativeNumber(item.outputPrice, `备用上游 #${index + 1} 输出单价`);
    const key = `${providerId}::${upstreamModel}`;
    if (seen.has(key)) {
      throw new HttpError(400, "主上游与备用上游不能重复配置相同的供应商和模型 ID。");
    }
    seen.add(key);
    return { priority: index + 1, providerId, upstreamModel, inputPrice, outputPrice };
  });
}

export class RouteRepository {
  constructor(db, providers) {
    this.db = db;
    this.providers = providers;
  }

  list() {
    const routes = this.db.all("SELECT * FROM routes ORDER BY alias");
    const fallbackRows = this.db.all(`
      SELECT alias, providerId, upstreamModel, inputPrice, outputPrice
      FROM route_fallbacks
      ORDER BY alias, priority ASC
    `);
    const fallbackMap = new Map();
    for (const { alias, providerId, upstreamModel, inputPrice, outputPrice } of fallbackRows) {
      let list = fallbackMap.get(alias);
      if (!list) {
        list = [];
        fallbackMap.set(alias, list);
      }
      list.push({ providerId, upstreamModel, inputPrice: inputPrice ?? null, outputPrice: outputPrice ?? null });
    }
    return routes.map((route) => ({
      ...route,
      strategy: route.strategy || "priority",
      inputPrice: route.inputPrice ?? null,
      outputPrice: route.outputPrice ?? null,
      fallbacks: fallbackMap.get(route.alias) ?? [],
    }));
  }

  save(input, alias = null) {
    const model = requiredText(input.upstreamModel, "上游模型 ID", 200);
    const providerId = requiredText(input.providerId, "供应商", 80);
    const strategy = parseStrategy(input.strategy);
    const inputPrice = optionalNonNegativeNumber(input.inputPrice, "主上游输入单价");
    const outputPrice = optionalNonNegativeNumber(input.outputPrice, "主上游输出单价");
    const fallbacks = parseFallbacks(input.fallbacks, `${providerId}::${model}`);
    this.db.transaction(() => {
      if (!this.db.get("SELECT 1 FROM providers WHERE id = ?", providerId)) {
        throw new HttpError(400, "供应商不存在。");
      }
      for (const fallback of fallbacks) {
        if (!this.db.get("SELECT 1 FROM providers WHERE id = ?", fallback.providerId)) {
          throw new HttpError(400, "备用上游指定的供应商不存在。");
        }
      }
      if (alias !== null) {
        const result = this.db.run(
          "UPDATE routes SET providerId = ?, upstreamModel = ?, strategy = ?, inputPrice = ?, outputPrice = ? WHERE alias = ?",
          providerId, model, strategy, inputPrice, outputPrice, alias,
        );
        if (!result.changes) throw new HttpError(404, "模型别名不存在。");
        this.db.run("DELETE FROM route_fallbacks WHERE alias = ?", alias);
      } else {
        alias = requiredText(input.alias, "模型别名", 64);
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) {
          throw new HttpError(400, "别名以小写字母或数字开头，可包含小写字母、数字、点、下划线和短横线。");
        }
        if (typeof input.api !== "string" || !Object.hasOwn(APIS, input.api)) {
          throw new HttpError(400, "请选择接口类型。");
        }
        if (this.db.get("SELECT 1 FROM routes WHERE alias = ?", alias)) {
          throw new HttpError(409, "此模型别名已存在。");
        }
        this.db.run(
          "INSERT INTO routes (alias, api, createdAt, providerId, upstreamModel, strategy, inputPrice, outputPrice) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          alias, input.api, Math.floor(Date.now() / 1000), providerId, model, strategy, inputPrice, outputPrice,
        );
      }
      for (const fallback of fallbacks) {
        this.db.run(
          "INSERT INTO route_fallbacks (alias, priority, providerId, upstreamModel, inputPrice, outputPrice) VALUES (?, ?, ?, ?, ?, ?)",
          alias, fallback.priority, fallback.providerId, fallback.upstreamModel, fallback.inputPrice, fallback.outputPrice,
        );
      }
    });
    return { alias };
  }

  delete(alias) {
    if (this.db.get("SELECT 1 FROM project_routes WHERE alias = ?", alias)) {
      throw new HttpError(409, "仍有项目获准使用此别名，请先在项目中移除授权。");
    }
    if (!this.db.run("DELETE FROM routes WHERE alias = ?", alias).changes) {
      throw new HttpError(404, "模型别名不存在。");
    }
  }

  resolve(alias, project) {
    const route = project
      ? this.db.get(
        "SELECT routes.* FROM routes JOIN project_routes USING (alias) WHERE projectId = ? AND alias = ?",
        project.id, alias,
      )
      : this.db.get("SELECT * FROM routes WHERE alias = ?", alias);
    if (!route) throw new HttpError(404, "当前项目无法访问该模型别名。", "model_not_found");

    const providerCache = new Map();
    const loadProvider = (id) => {
      if (!providerCache.has(id)) providerCache.set(id, this.providers.get(id));
      return providerCache.get(id);
    };

    const primaryProvider = loadProvider(route.providerId);
    const fallbackRows = this.db.all(
      "SELECT providerId, upstreamModel, inputPrice, outputPrice FROM route_fallbacks WHERE alias = ? ORDER BY priority ASC",
      alias,
    );
    const targets = [
      {
        provider: primaryProvider,
        upstreamModel: route.upstreamModel,
        isFallback: false,
        inputPrice: route.inputPrice ?? null,
        outputPrice: route.outputPrice ?? null,
      },
      ...fallbackRows.map((row) => ({
        provider: loadProvider(row.providerId),
        upstreamModel: row.upstreamModel,
        isFallback: true,
        inputPrice: row.inputPrice ?? null,
        outputPrice: row.outputPrice ?? null,
      })),
    ];

    return {
      ...route,
      strategy: route.strategy || "priority",
      inputPrice: route.inputPrice ?? null,
      outputPrice: route.outputPrice ?? null,
      provider: primaryProvider,
      targets,
    };
  }
}
