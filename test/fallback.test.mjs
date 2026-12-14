import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createUpstreamHealth } from "../server/proxy/health.mjs";
import { Store } from "../server/store/index.mjs";

test("routes persist ordered fallbacks, reject duplicates, and protect referenced fallback providers", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-fb-store-"));
  const store = new Store(dir, "66".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const p1 = store.saveProvider({ name: "Primary", preset: "custom", baseUrl: "http://127.0.0.1:8001/v1" });
  const p2 = store.saveProvider({ name: "BackupA", preset: "custom", baseUrl: "http://127.0.0.1:8002/v1" });
  const p3 = store.saveProvider({ name: "BackupB", preset: "custom", baseUrl: "http://127.0.0.1:8003/v1" });

  // Reject duplicate primary + fallback pair.
  assert.throws(
    () => store.saveRoute({
      alias: "chat",
      api: "chat/completions",
      providerId: p1.id,
      upstreamModel: "m1",
      fallbacks: [{ providerId: p1.id, upstreamModel: "m1" }],
    }),
    /不能重复配置/,
  );

  // Reject unknown fallback provider.
  assert.throws(
    () => store.saveRoute({
      alias: "chat",
      api: "chat/completions",
      providerId: p1.id,
      upstreamModel: "m1",
      fallbacks: [{ providerId: "missing", upstreamModel: "m2" }],
    }),
    /备用上游指定的供应商不存在/,
  );

  store.saveRoute({
    alias: "chat",
    api: "chat/completions",
    providerId: p1.id,
    upstreamModel: "m1",
    fallbacks: [
      { providerId: p2.id, upstreamModel: "m2" },
      { providerId: p3.id, upstreamModel: "m3" },
    ],
  });

  const listed = store.state().routes.find((r) => r.alias === "chat");
  assert.deepEqual(listed.fallbacks, [
    { providerId: p2.id, upstreamModel: "m2", inputPrice: null, outputPrice: null },
    { providerId: p3.id, upstreamModel: "m3", inputPrice: null, outputPrice: null },
  ]);

  const resolved = store.resolveRoute("chat", null);
  assert.deepEqual(
    resolved.targets.map((t) => ({ name: t.provider.name, model: t.upstreamModel, isFallback: t.isFallback })),
    [
      { name: "Primary", model: "m1", isFallback: false },
      { name: "BackupA", model: "m2", isFallback: true },
      { name: "BackupB", model: "m3", isFallback: true },
    ],
  );

  // Cannot delete a provider used only as a fallback.
  assert.throws(() => store.deleteProvider(p2.id), /仍有模型别名使用此供应商/);

  // Updating route to remove p2 unblocks deletion.
  store.saveRoute({
    providerId: p1.id,
    upstreamModel: "m1",
    fallbacks: [{ providerId: p3.id, upstreamModel: "m3" }],
  }, "chat");
  store.deleteProvider(p2.id);
});

test("upstream health tracker cools down failing targets and recovers after cooldown or success", () => {
  let time = 1_000_000;
  const health = createUpstreamHealth({ now: () => time, failureThreshold: 2, cooldownMs: 30_000 });
  const t1 = { provider: { id: "p1", name: "Primary" }, upstreamModel: "m1", isFallback: false };
  const t2 = { provider: { id: "p2", name: "Backup" }, upstreamModel: "m2", isFallback: true };

  // 1st failure does not cool down yet.
  health.markFailure(t1);
  assert.equal(health.isCooling(t1), false);
  assert.deepEqual(health.orderTargets([t1, t2]), [t1, t2]);

  // 2nd failure triggers cooldown: healthy backup moves ahead of cooling primary.
  health.markFailure(t1);
  assert.equal(health.isCooling(t1), true);
  assert.deepEqual(health.orderTargets([t1, t2]), [t2, t1]);

  // If backup also cools down later, primary (which expires earlier) is still tried first among cooling targets.
  time += 5_000;
  health.markFailure(t2);
  health.markFailure(t2);
  assert.deepEqual(health.orderTargets([t1, t2]), [t1, t2]);

  // After t1 cooldown expires, t1 becomes healthy again while t2 is still cooling.
  time += 26_000;
  assert.equal(health.isCooling(t1), false);
  assert.equal(health.isCooling(t2), true);
  assert.deepEqual(health.orderTargets([t1, t2]), [t1, t2]);

  // Success immediately clears t2 cooldown.
  health.markSuccess(t2);
  assert.equal(health.isCooling(t2), false);
});

test("round_robin strategy rotates healthy pool targets and immediate cooldown skips rate-limited targets", () => {
  let time = 2_000_000;
  const health = createUpstreamHealth({ now: () => time, failureThreshold: 2, cooldownMs: 30_000 });
  const t1 = { provider: { id: "p1", name: "GLM" }, upstreamModel: "glm-4.5-flash", isFallback: false };
  const t2 = { provider: { id: "p2", name: "SiliconFlow" }, upstreamModel: "Qwen2.5-7B", isFallback: true };
  const t3 = { provider: { id: "p3", name: "OpenRouter" }, upstreamModel: "llama:free", isFallback: true };

  // Rotates through all 3 healthy targets in order.
  assert.deepEqual(
    health.orderTargets([t1, t2, t3], { strategy: "round_robin", key: "free-pool" }).map((t) => t.provider.name),
    ["GLM", "SiliconFlow", "OpenRouter"],
  );
  assert.deepEqual(
    health.orderTargets([t1, t2, t3], { strategy: "round_robin", key: "free-pool" }).map((t) => t.provider.name),
    ["SiliconFlow", "OpenRouter", "GLM"],
  );
  assert.deepEqual(
    health.orderTargets([t1, t2, t3], { strategy: "round_robin", key: "free-pool" }).map((t) => t.provider.name),
    ["OpenRouter", "GLM", "SiliconFlow"],
  );

  // Immediate cooldown (e.g. 429) cools t1 after a single failure and keeps it at the tail.
  health.markFailure(t1, { immediate: true });
  assert.equal(health.isCooling(t1), true);
  const nextOrder = health.orderTargets([t1, t2, t3], { strategy: "round_robin", key: "free-pool" });
  assert.equal(nextOrder.at(-1).provider.name, "GLM");
  assert.deepEqual(nextOrder.slice(0, 2).map((t) => t.provider.name), ["SiliconFlow", "OpenRouter"]);
});
