import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../server/store/index.mjs";

test("topology export excludes all secrets and imports cleanly into a fresh or existing store", (context) => {
  const dirA = mkdtempSync(join(tmpdir(), "mgw-topo-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "mgw-topo-b-"));
  const storeA = new Store(dirA, "aa".repeat(32));
  const storeB = new Store(dirB, "bb".repeat(32));
  context.after(() => {
    storeA.close();
    storeB.close();
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  });

  const deepseek = storeA.saveProvider({
    name: "DeepSeek Prod",
    preset: "deepseek",
    apiKey: "sk-super-secret-deepseek",
    customHeaders: { "X-Env": "prod" },
  });
  const local = storeA.saveProvider({
    name: "Local Backup",
    preset: "custom",
    baseUrl: "http://127.0.0.1:9000/v1",
    apiKey: "sk-local-secret",
  });
  storeA.saveRoute({
    alias: "chat-default",
    api: "chat/completions",
    providerId: deepseek.id,
    upstreamModel: "deepseek-chat",
    fallbacks: [{ providerId: local.id, upstreamModel: "qwen-local" }],
  });
  const proj = storeA.saveProject({
    name: "DocsApp",
    aliases: ["chat-default"],
    rpmLimit: 30,
    dailyTokenLimit: 100_000,
    monthlyTokenLimit: 2_000_000,
  });

  const exported = storeA.exportTopology();
  const serialized = JSON.stringify(exported);
  assert.equal(exported.version, 1);
  assert.doesNotMatch(serialized, /sk-super-secret-deepseek|sk-local-secret|encryptedKey|keyHash/);
  assert.equal(serialized.includes(proj.apiKey), false);

  // Import into fresh storeB.
  const firstImport = storeB.importTopology(exported);
  assert.equal(firstImport.providers.created, 2);
  assert.equal(firstImport.providers.updated, 0);
  assert.deepEqual(firstImport.providers.missingKeys, ["DeepSeek Prod"]);
  assert.equal(firstImport.routes.created, 1);
  assert.equal(firstImport.projects.created, 1);
  assert.equal(firstImport.createdKeys.length, 1);

  const importedKey = firstImport.createdKeys[0].apiKey;
  const authed = storeB.authenticateProject(importedKey);
  assert.equal(authed.name, "DocsApp");
  assert.equal(authed.rpmLimit, 30);
  assert.equal(authed.dailyTokenLimit, 100_000);
  assert.equal(storeB.resolveRoute("chat-default", authed).targets.length, 2);

  // Configure DeepSeek key on storeB, then re-import modified topology -> preserves keys!
  storeB.saveProvider({
    name: "DeepSeek Prod",
    preset: "deepseek",
    apiKey: "sk-storeb-key",
  }, deepseek.id, true);

  exported.projects[0].rpmLimit = 60;
  const secondImport = storeB.importTopology(exported);
  assert.equal(secondImport.providers.updated, 2);
  assert.deepEqual(secondImport.providers.missingKeys, []);
  assert.equal(secondImport.projects.updated, 1);
  assert.equal(secondImport.createdKeys.length, 0);
  assert.equal(storeB.getProvider(deepseek.id).apiKey, "sk-storeb-key");
  assert.equal(storeB.authenticateProject(importedKey).rpmLimit, 60);
});

test("topology import rolls back atomically on invalid references", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-topo-rollback-"));
  const store = new Store(dir, "cc".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  assert.throws(
    () => store.importTopology({
      version: 1,
      providers: [{ id: "p1", name: "Local", preset: "custom", baseUrl: "http://127.0.0.1:8080/v1" }],
      routes: [{ alias: "broken", api: "chat/completions", providerId: "missing-provider", upstreamModel: "m" }],
      projects: [],
    }),
    /引用的主供应商不存在/,
  );

  // Transaction rolled back: p1 was not left behind.
  assert.equal(store.state().providers.length, 0);
  assert.equal(store.state().routes.length, 0);
});
