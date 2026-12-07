import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { APIS, HttpError, PROVIDERS, providerUrl, requiredText } from "./core.mjs";

export function digest(value) {
  return createHash("sha256").update(value).digest();
}

export function localSecret(path, generate) {
  try {
    writeFileSync(path, generate() + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  return readFileSync(path, "utf8").trim();
}

function encrypt(key, plaintext, providerId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(providerId));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

function decrypt(key, value, providerId) {
  const data = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(providerId));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
}

const schema = `
  CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, preset TEXT NOT NULL,
    baseUrl TEXT NOT NULL, encryptedKey TEXT
  );
  CREATE TABLE IF NOT EXISTS routes (
    alias TEXT PRIMARY KEY, api TEXT NOT NULL, createdAt INTEGER NOT NULL,
    providerId TEXT NOT NULL REFERENCES providers(id), upstreamModel TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL,
    keyHash TEXT NOT NULL UNIQUE, keyPreview TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_routes (
    projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    alias TEXT NOT NULL REFERENCES routes(alias),
    PRIMARY KEY (projectId, alias)
  );
  CREATE TABLE IF NOT EXISTS calls (
    id INTEGER PRIMARY KEY, time INTEGER NOT NULL, project TEXT NOT NULL,
    alias TEXT NOT NULL, provider TEXT NOT NULL, api TEXT NOT NULL,
    status INTEGER NOT NULL, duration INTEGER NOT NULL, tokens INTEGER
  );
  CREATE TABLE IF NOT EXISTS settings (
    name TEXT PRIMARY KEY, value TEXT NOT NULL
  );
`;

export class Store {
  constructor(directory, masterKey) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const hexKey = masterKey ?? localSecret(join(directory, "master.key"), () => randomBytes(32).toString("hex"));
    if (!/^[0-9a-f]{64}$/i.test(hexKey)) throw new Error("GATEWAY_MASTER_KEY 必须为 64 位十六进制字符串。");
    this.key = Buffer.from(hexKey, "hex");
    this.db = new DatabaseSync(join(directory, "gateway.sqlite"), { timeout: 3000 });
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.db.exec(schema);
    const fingerprint = digest(this.key).toString("hex");
    this.run("INSERT OR IGNORE INTO settings (name, value) VALUES ('keyFingerprint', ?)", fingerprint);
    if (this.get("SELECT value FROM settings WHERE name = 'keyFingerprint'").value !== fingerprint) {
      this.close();
      throw new Error("加密密钥与数据库不匹配。请恢复初始化时使用的 master.key 或 GATEWAY_MASTER_KEY。");
    }
  }

  get(sql, ...parameters) { return this.db.prepare(sql).get(...parameters); }
  all(sql, ...parameters) { return this.db.prepare(sql).all(...parameters); }
  run(sql, ...parameters) { return this.db.prepare(sql).run(...parameters); }
  close() { this.db.close(); }

  transaction(operation) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  state() {
    const summary = this.get(`
      SELECT count(*) AS requests, count(CASE WHEN status < 400 THEN 1 END) AS succeeded,
        sum(tokens) AS tokens FROM calls WHERE time >= ?
    `, Date.now() - 86_400_000);
    return {
      presets: PROVIDERS,
      apis: APIS,
      providers: this.all(`
        SELECT id, name, preset, baseUrl, encryptedKey IS NOT NULL AS hasKey FROM providers ORDER BY name
      `),
      routes: this.all("SELECT * FROM routes ORDER BY alias"),
      projects: this.all("SELECT id, name, active, keyPreview FROM projects ORDER BY name").map((project) => ({
        ...project,
        aliases: this.all("SELECT alias FROM project_routes WHERE projectId = ? ORDER BY alias", project.id)
          .map(({ alias }) => alias),
      })),
      calls: this.all("SELECT * FROM calls ORDER BY id DESC LIMIT 100"),
      summary,
    };
  }

  saveProvider(input, id = randomUUID(), editing = false) {
    const current = editing ? this.get("SELECT * FROM providers WHERE id = ?", id) : null;
    if (editing && !current) throw new HttpError(404, "供应商不存在。");
    const name = requiredText(input.name, "供应商名称", 80);
    const preset = input.preset;
    if (typeof preset !== "string" || !Object.hasOwn(PROVIDERS, preset)) throw new HttpError(400, "请选择供应商类型。");
    const baseUrl = PROVIDERS[preset].baseUrl ?? providerUrl(input.baseUrl);
    let encryptedKey = current?.encryptedKey ?? null;
    if (input.apiKey === null && preset === "custom") {
      encryptedKey = null;
    } else if (input.apiKey !== undefined) {
      if (typeof input.apiKey !== "string" || !/^[!-~]{1,4096}$/.test(input.apiKey)) {
        throw new HttpError(400, "API Key 格式无效。");
      }
      encryptedKey = encrypt(this.key, input.apiKey, id);
    } else if (encryptedKey && new URL(current.baseUrl).origin !== new URL(baseUrl).origin) {
      throw new HttpError(400, "供应商域名已变化，请填写该地址对应的 API Key。");
    }
    if (preset !== "custom" && !encryptedKey) throw new HttpError(400, "请填写供应商 API Key。");
    this.run(`
      INSERT INTO providers (id, name, preset, baseUrl, encryptedKey) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, preset = excluded.preset,
        baseUrl = excluded.baseUrl, encryptedKey = excluded.encryptedKey
    `, id, name, preset, baseUrl, encryptedKey);
    return { id };
  }

  deleteProvider(id) {
    if (this.get("SELECT 1 FROM routes WHERE providerId = ?", id)) {
      throw new HttpError(409, "仍有模型别名使用此供应商，请先修改对应路由。");
    }
    if (!this.run("DELETE FROM providers WHERE id = ?", id).changes) {
      throw new HttpError(404, "供应商不存在。");
    }
  }

  getProvider(id) {
    const provider = this.get("SELECT * FROM providers WHERE id = ?", id);
    if (!provider) throw new HttpError(404, "供应商不存在。");
    return {
      name: provider.name,
      baseUrl: provider.baseUrl,
      apiKey: provider.encryptedKey ? decrypt(this.key, provider.encryptedKey, provider.id) : null,
    };
  }

  saveRoute(input, alias = null) {
    const model = requiredText(input.upstreamModel, "上游模型 ID", 200);
    const providerId = requiredText(input.providerId, "供应商", 80);
    this.transaction(() => {
      if (!this.get("SELECT 1 FROM providers WHERE id = ?", providerId)) {
        throw new HttpError(400, "供应商不存在。");
      }
      if (alias !== null) {
        const result = this.run("UPDATE routes SET providerId = ?, upstreamModel = ? WHERE alias = ?", providerId, model, alias);
        if (!result.changes) throw new HttpError(404, "模型别名不存在。");
        return;
      }
      alias = requiredText(input.alias, "模型别名", 64);
      if (!/^[a-z0-9][a-z0-9._-]*$/.test(alias)) {
        throw new HttpError(400, "别名以小写字母或数字开头，可包含小写字母、数字、点、下划线和短横线。");
      }
      if (typeof input.api !== "string" || !Object.hasOwn(APIS, input.api)) throw new HttpError(400, "请选择接口类型。");
      if (this.get("SELECT 1 FROM routes WHERE alias = ?", alias)) throw new HttpError(409, "此模型别名已存在。");
      this.run("INSERT INTO routes VALUES (?, ?, ?, ?, ?)", alias, input.api, Math.floor(Date.now() / 1000), providerId, model);
    });
    return { alias };
  }

  deleteRoute(alias) {
    if (this.get("SELECT 1 FROM project_routes WHERE alias = ?", alias)) {
      throw new HttpError(409, "仍有项目获准使用此别名，请先在项目中移除授权。");
    }
    if (!this.run("DELETE FROM routes WHERE alias = ?", alias).changes) throw new HttpError(404, "模型别名不存在。");
  }

  saveProject(input, id = randomUUID(), editing = false) {
    const name = requiredText(input.name, "项目名称", 80);
    if (!Array.isArray(input.aliases) || !input.aliases.length || input.aliases.some((alias) => typeof alias !== "string")) {
      throw new HttpError(400, "至少选择一个允许调用的模型别名。");
    }
    if (input.active !== undefined && typeof input.active !== "boolean") throw new HttpError(400, "项目状态无效。");
    const aliases = new Set(input.aliases);
    const active = input.active === false ? 0 : 1;
    const key = editing ? null : this.newProjectKey();
    return this.transaction(() => {
      for (const alias of aliases) {
        if (!this.get("SELECT 1 FROM routes WHERE alias = ?", alias)) throw new HttpError(400, "所选模型别名不存在。");
      }
      if (editing) {
        if (!this.run("UPDATE projects SET name = ?, active = ? WHERE id = ?", name, active, id).changes) {
          throw new HttpError(404, "项目不存在。");
        }
        this.run("DELETE FROM project_routes WHERE projectId = ?", id);
      } else {
        this.run("INSERT INTO projects VALUES (?, ?, ?, ?, ?)", id, name, active, key.hash, key.preview);
      }
      for (const alias of aliases) this.run("INSERT INTO project_routes VALUES (?, ?)", id, alias);
      return key ? { id, apiKey: key.secret } : { id };
    });
  }

  newProjectKey() {
    const secret = `mgw_${randomBytes(32).toString("base64url")}`;
    return { secret, hash: digest(secret).toString("hex"), preview: `mgw_…${secret.slice(-6)}` };
  }

  rotateProjectKey(id) {
    const key = this.newProjectKey();
    if (!this.run("UPDATE projects SET keyHash = ?, keyPreview = ? WHERE id = ?", key.hash, key.preview, id).changes) {
      throw new HttpError(404, "项目不存在。");
    }
    return { id, apiKey: key.secret };
  }

  deleteProject(id) {
    if (!this.run("DELETE FROM projects WHERE id = ?", id).changes) throw new HttpError(404, "项目不存在。");
  }

  authenticateProject(key) {
    if (!/^mgw_[\w-]{43}$/.test(key)) return null;
    return this.get("SELECT id, name FROM projects WHERE keyHash = ? AND active = 1", digest(key).toString("hex"));
  }

  getActiveProject(id) {
    return this.get("SELECT id, name FROM projects WHERE id = ? AND active = 1", id);
  }

  projectModels(id) {
    return this.all(`
      SELECT alias AS id, 'model' AS object, createdAt AS created, 'model-gateway' AS owned_by
      FROM routes JOIN project_routes USING (alias) WHERE projectId = ? ORDER BY alias
    `, id);
  }

  resolveRoute(alias, project) {
    const route = project
      ? this.get("SELECT routes.* FROM routes JOIN project_routes USING (alias) WHERE projectId = ? AND alias = ?", project.id, alias)
      : this.get("SELECT * FROM routes WHERE alias = ?", alias);
    if (!route) throw new HttpError(404, "当前项目无法访问该模型别名。", "model_not_found");
    return { ...route, provider: this.getProvider(route.providerId) };
  }

  recordCall({ time, project, alias, provider, api, status, duration, tokens }) {
    this.transaction(() => {
      this.run("INSERT INTO calls (time, project, alias, provider, api, status, duration, tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        time, project, alias, provider, api, status, duration, tokens);
      this.run("DELETE FROM calls WHERE id <= (SELECT id FROM calls ORDER BY id DESC LIMIT 1 OFFSET 2000)");
    });
  }
}
