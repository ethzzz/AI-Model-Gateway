import { randomBytes, randomUUID } from "node:crypto";
import { HttpError, optionalPositiveInt, requiredText } from "../core.mjs";
import { digest } from "../crypto.mjs";

const MAX_RPM = 1_000_000;
const MAX_TOKENS = 1_000_000_000_000;

export class ProjectRepository {
  constructor(db) {
    this.db = db;
  }

  list(usageMap = new Map()) {
    const projects = this.db.all(`
      SELECT id, name, active, keyPreview, rpmLimit, dailyTokenLimit, monthlyTokenLimit
      FROM projects
      ORDER BY name
    `);
    const links = this.db.all("SELECT projectId, alias FROM project_routes ORDER BY alias");
    const aliasMap = new Map();
    for (const { projectId, alias } of links) {
      let list = aliasMap.get(projectId);
      if (!list) {
        list = [];
        aliasMap.set(projectId, list);
      }
      list.push(alias);
    }
    return projects.map((project) => ({
      ...project,
      aliases: aliasMap.get(project.id) ?? [],
      usage: usageMap.get(project.id) ?? { dayRequests: 0, dayTokens: 0, monthRequests: 0, monthTokens: 0 },
    }));
  }

  newKey() {
    const secret = `mgw_${randomBytes(32).toString("base64url")}`;
    return { secret, hash: digest(secret).toString("hex"), preview: `mgw_…${secret.slice(-6)}` };
  }

  save(input, id = randomUUID(), editing = false) {
    const name = requiredText(input.name, "项目名称", 80);
    if (!Array.isArray(input.aliases) || !input.aliases.length || input.aliases.some((alias) => typeof alias !== "string")) {
      throw new HttpError(400, "至少选择一个允许调用的模型别名。");
    }
    if (input.active !== undefined && typeof input.active !== "boolean") {
      throw new HttpError(400, "项目状态无效。");
    }
    const rpmLimit = optionalPositiveInt(input.rpmLimit, "每分钟请求上限", MAX_RPM);
    const dailyTokenLimit = optionalPositiveInt(input.dailyTokenLimit, "每日 Token 上限", MAX_TOKENS);
    const monthlyTokenLimit = optionalPositiveInt(input.monthlyTokenLimit, "每月 Token 上限", MAX_TOKENS);
    if (dailyTokenLimit !== null && monthlyTokenLimit !== null && dailyTokenLimit > monthlyTokenLimit) {
      throw new HttpError(400, "每日 Token 上限不能高于每月 Token 上限。");
    }

    const aliases = new Set(input.aliases);
    const active = input.active === false ? 0 : 1;
    const key = editing ? null : this.newKey();
    return this.db.transaction(() => {
      for (const alias of aliases) {
        if (!this.db.get("SELECT 1 FROM routes WHERE alias = ?", alias)) {
          throw new HttpError(400, "所选模型别名不存在。");
        }
      }
      if (editing) {
        const result = this.db.run(`
          UPDATE projects
          SET name = ?, active = ?, rpmLimit = ?, dailyTokenLimit = ?, monthlyTokenLimit = ?
          WHERE id = ?
        `, name, active, rpmLimit, dailyTokenLimit, monthlyTokenLimit, id);
        if (!result.changes) {
          throw new HttpError(404, "项目不存在。");
        }
        this.db.run("DELETE FROM project_routes WHERE projectId = ?", id);
      } else {
        this.db.run(`
          INSERT INTO projects (id, name, active, keyHash, keyPreview, rpmLimit, dailyTokenLimit, monthlyTokenLimit)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, id, name, active, key.hash, key.preview, rpmLimit, dailyTokenLimit, monthlyTokenLimit);
      }
      for (const alias of aliases) this.db.run("INSERT INTO project_routes VALUES (?, ?)", id, alias);
      return key ? { id, apiKey: key.secret } : { id };
    });
  }

  rotateKey(id) {
    const key = this.newKey();
    if (!this.db.run("UPDATE projects SET keyHash = ?, keyPreview = ? WHERE id = ?", key.hash, key.preview, id).changes) {
      throw new HttpError(404, "项目不存在。");
    }
    return { id, apiKey: key.secret };
  }

  delete(id) {
    if (!this.db.run("DELETE FROM projects WHERE id = ?", id).changes) {
      throw new HttpError(404, "项目不存在。");
    }
  }

  authenticate(key) {
    if (!/^mgw_[\w-]{43}$/.test(key)) return null;
    return this.db.get(`
      SELECT id, name, rpmLimit, dailyTokenLimit, monthlyTokenLimit
      FROM projects
      WHERE keyHash = ? AND active = 1
    `, digest(key).toString("hex"));
  }

  getActive(id) {
    return this.db.get(`
      SELECT id, name, rpmLimit, dailyTokenLimit, monthlyTokenLimit
      FROM projects
      WHERE id = ? AND active = 1
    `, id);
  }

  exists(id) {
    return Boolean(this.db.get("SELECT 1 FROM projects WHERE id = ?", id));
  }

  models(id) {
    return this.db.all(`
      SELECT alias AS id, 'model' AS object, createdAt AS created, 'model-gateway' AS owned_by
      FROM routes JOIN project_routes USING (alias) WHERE projectId = ? ORDER BY alias
    `, id);
  }
}
