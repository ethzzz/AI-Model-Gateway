import { randomUUID } from "node:crypto";
import { HttpError, PROVIDERS, providerUrl, requiredText } from "../core.mjs";
import { decryptSecret, encryptSecret } from "../crypto.mjs";

export class ProviderRepository {
  constructor(db) {
    this.db = db;
  }

  list() {
    return this.db.all(`
      SELECT id, name, preset, baseUrl, encryptedKey IS NOT NULL AS hasKey
      FROM providers
      ORDER BY name
    `);
  }

  get(id) {
    const provider = this.db.get("SELECT * FROM providers WHERE id = ?", id);
    if (!provider) throw new HttpError(404, "供应商不存在。");
    return {
      id: provider.id,
      name: provider.name,
      preset: provider.preset,
      baseUrl: provider.baseUrl,
      apiKey: provider.encryptedKey ? decryptSecret(this.db.key, provider.encryptedKey, provider.id) : null,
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
    const baseUrl = PROVIDERS[preset].baseUrl ?? providerUrl(input.baseUrl);
    let encryptedKey = current?.encryptedKey ?? null;
    if (input.apiKey === null && preset === "custom") {
      encryptedKey = null;
    } else if (input.apiKey !== undefined) {
      if (typeof input.apiKey !== "string" || !/^[!-~]{1,4096}$/.test(input.apiKey)) {
        throw new HttpError(400, "API Key 格式无效。");
      }
      encryptedKey = encryptSecret(this.db.key, input.apiKey, id);
    } else if (encryptedKey && new URL(current.baseUrl).origin !== new URL(baseUrl).origin) {
      throw new HttpError(400, "供应商域名已变化，请填写该地址对应的 API Key。");
    }
    if (preset !== "custom" && !encryptedKey) {
      throw new HttpError(400, "请填写供应商 API Key。");
    }
    this.db.run(`
      INSERT INTO providers (id, name, preset, baseUrl, encryptedKey) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, preset = excluded.preset,
        baseUrl = excluded.baseUrl, encryptedKey = excluded.encryptedKey
    `, id, name, preset, baseUrl, encryptedKey);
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
