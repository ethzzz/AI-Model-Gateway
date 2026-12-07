import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { digest, localSecret } from "../crypto.mjs";
import { runMigrations } from "./migrations.mjs";

export class GatewayDatabase {
  constructor(directory, masterKey) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const hexKey = masterKey ?? localSecret(join(directory, "master.key"), () => randomBytes(32).toString("hex"));
    if (!/^[0-9a-f]{64}$/i.test(hexKey)) {
      throw new Error("GATEWAY_MASTER_KEY 必须为 64 位十六进制字符串。");
    }
    this.key = Buffer.from(hexKey, "hex");
    this.db = new DatabaseSync(join(directory, "gateway.sqlite"), { timeout: 3000 });
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.schemaVersion = runMigrations(this.db);

    const fingerprint = digest(this.key).toString("hex");
    this.run("INSERT OR IGNORE INTO settings (name, value) VALUES ('keyFingerprint', ?)", fingerprint);
    if (this.get("SELECT value FROM settings WHERE name = 'keyFingerprint'").value !== fingerprint) {
      this.close();
      throw new Error("加密密钥与数据库不匹配。请恢复初始化时使用的 master.key 或 GATEWAY_MASTER_KEY。");
    }
  }

  get(sql, ...parameters) {
    return this.db.prepare(sql).get(...parameters);
  }

  all(sql, ...parameters) {
    return this.db.prepare(sql).all(...parameters);
  }

  run(sql, ...parameters) {
    return this.db.prepare(sql).run(...parameters);
  }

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

  close() {
    this.db.close();
  }
}
