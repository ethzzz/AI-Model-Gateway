import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LATEST_SCHEMA_VERSION, runMigrations } from "../server/db/migrations.mjs";
import { Store } from "../server/store/index.mjs";

test("migrations initialize fresh database and are idempotent", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-mig-fresh-"));
  const db = new DatabaseSync(join(dir, "gateway.sqlite"));
  context.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(runMigrations(db), LATEST_SCHEMA_VERSION);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, LATEST_SCHEMA_VERSION);
  assert.equal(runMigrations(db), LATEST_SCHEMA_VERSION);

  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'calls'").all();
  const names = indexes.map((row) => row.name);
  assert.ok(names.includes("idx_calls_time"));
  assert.ok(names.includes("idx_calls_project"));
  assert.ok(names.includes("idx_calls_alias"));
});

test("migrations upgrade legacy v0 database without losing existing data", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-mig-legacy-"));
  const masterKey = "ab".repeat(32);
  const dbPath = join(dir, "gateway.sqlite");
  context.after(() => rmSync(dir, { recursive: true, force: true }));

  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, preset TEXT NOT NULL, baseUrl TEXT NOT NULL, encryptedKey TEXT);
    CREATE TABLE routes (alias TEXT PRIMARY KEY, api TEXT NOT NULL, createdAt INTEGER NOT NULL, providerId TEXT NOT NULL, upstreamModel TEXT NOT NULL);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, keyHash TEXT NOT NULL UNIQUE, keyPreview TEXT NOT NULL);
    CREATE TABLE project_routes (projectId TEXT NOT NULL, alias TEXT NOT NULL, PRIMARY KEY (projectId, alias));
    CREATE TABLE calls (id INTEGER PRIMARY KEY, time INTEGER NOT NULL, project TEXT NOT NULL, alias TEXT NOT NULL, provider TEXT NOT NULL, api TEXT NOT NULL, status INTEGER NOT NULL, duration INTEGER NOT NULL, tokens INTEGER);
    CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO providers VALUES ('p1', 'Legacy', 'custom', 'http://127.0.0.1:9999/v1', NULL);
    INSERT INTO calls (time, project, alias, provider, api, status, duration, tokens) VALUES (1000, 'App', 'chat', 'Legacy', 'chat/completions', 200, 12, 42);
  `);
  assert.equal(legacy.prepare("PRAGMA user_version").get().user_version, 0);
  legacy.close();

  const store = new Store(dir, masterKey);
  try {
    assert.equal(store.schemaVersion, LATEST_SCHEMA_VERSION);
    assert.equal(store.state().providers.length, 1);
    assert.equal(store.state().providers[0].name, "Legacy");
    assert.equal(store.listCalls().length, 1);
    assert.equal(store.listCalls()[0].tokens, 42);
  } finally {
    store.close();
  }
});

test("migrations reject databases from a newer schema version", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-mig-future-"));
  const db = new DatabaseSync(join(dir, "gateway.sqlite"));
  context.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
  assert.throws(() => runMigrations(db), /高于当前程序支持的版本/);
});

test("reapplying the additive v7 migration after service rollback preserves saved runs", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-mig-v7-"));
  const dbPath = join(dir, "gateway.sqlite");
  const masterKey = "bc".repeat(32);
  context.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir, masterKey);
  let projectId;
  let caseId;
  try {
    const provider = store.saveProvider({ name: "Mock", preset: "custom", baseUrl: "http://127.0.0.1:9090/v1" });
    store.saveRoute({ alias: "alpha", api: "chat/completions", providerId: provider.id, upstreamModel: "mock" });
    projectId = store.saveProject({ name: "Project", aliases: ["alpha"] }).id;
    const side = { model: "alpha", api: "chat/completions", payload: { messages: [] } };
    caseId = store.playgroundCases.create(projectId, { name: "Rollback case", sides: { a: side, b: side } }, 100).id;
    const result = { text: "preserved", meta: { outcome: "success" } };
    store.playgroundCases.recordRun(projectId, caseId, "a".repeat(32), { a: result, b: result }, 200);
    store.playgroundCases.reviewRun(projectId, caseId, "a".repeat(32), { baseline: true, verdict: "passed" });
  } finally {
    store.close();
  }
  const downgraded = new DatabaseSync(dbPath);
  downgraded.exec("PRAGMA user_version = 6");
  downgraded.close();

  const migrated = new Store(dir, masterKey);
  try {
    assert.equal(migrated.schemaVersion, LATEST_SCHEMA_VERSION);
    const detail = migrated.playgroundCases.detail(projectId, caseId);
    assert.equal(detail.baseline.verdict, "passed");
    assert.equal(detail.latest.results.a.text, "preserved");
  } finally {
    migrated.close();
  }
});
