import { APIS, HttpError, requiredText } from "../core.mjs";

export class RouteRepository {
  constructor(db, providers) {
    this.db = db;
    this.providers = providers;
  }

  list() {
    return this.db.all("SELECT * FROM routes ORDER BY alias");
  }

  save(input, alias = null) {
    const model = requiredText(input.upstreamModel, "上游模型 ID", 200);
    const providerId = requiredText(input.providerId, "供应商", 80);
    this.db.transaction(() => {
      if (!this.db.get("SELECT 1 FROM providers WHERE id = ?", providerId)) {
        throw new HttpError(400, "供应商不存在。");
      }
      if (alias !== null) {
        const result = this.db.run(
          "UPDATE routes SET providerId = ?, upstreamModel = ? WHERE alias = ?",
          providerId, model, alias,
        );
        if (!result.changes) throw new HttpError(404, "模型别名不存在。");
        return;
      }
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
        "INSERT INTO routes VALUES (?, ?, ?, ?, ?)",
        alias, input.api, Math.floor(Date.now() / 1000), providerId, model,
      );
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
    return { ...route, provider: this.providers.get(route.providerId) };
  }
}
