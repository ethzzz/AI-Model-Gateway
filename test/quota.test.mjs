import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createQuotaGuard } from "../server/proxy/quota.mjs";
import { Store } from "../server/store/index.mjs";

function makeHeadersSink() {
  const headers = new Map();
  return {
    headers,
    setHeader(name, value) { headers.set(name, value); },
  };
}

test("project quota validation rejects invalid values and daily > monthly", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-quota-val-"));
  const store = new Store(dir, "22".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const provider = store.saveProvider({ name: "Local", preset: "custom", baseUrl: "http://127.0.0.1:8080/v1" });
  store.saveRoute({ alias: "chat", api: "chat/completions", providerId: provider.id, upstreamModel: "m" });

  assert.throws(
    () => store.saveProject({ name: "BadRPM", aliases: ["chat"], rpmLimit: 0 }),
    /每分钟请求上限/,
  );
  assert.throws(
    () => store.saveProject({ name: "BadOrder", aliases: ["chat"], dailyTokenLimit: 500, monthlyTokenLimit: 100 }),
    /每日 Token 上限不能高于每月/,
  );

  const created = store.saveProject({
    name: "Valid",
    aliases: ["chat"],
    rpmLimit: 20,
    dailyTokenLimit: 1000,
    monthlyTokenLimit: 5000,
  });
  const saved = store.state().projects.find((p) => p.id === created.id);
  assert.equal(saved.rpmLimit, 20);
  assert.equal(saved.dailyTokenLimit, 1000);
  assert.equal(saved.monthlyTokenLimit, 5000);
});

test("quota guard enforces sliding 60s RPM window and resets after window passes", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-quota-rpm-"));
  const store = new Store(dir, "33".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let current = Date.UTC(2026, 11, 7, 12, 0, 0);
  const guard = createQuotaGuard({ store, now: () => current });
  const project = { id: "p1", name: "App", rpmLimit: 2, dailyTokenLimit: null, monthlyTokenLimit: null };

  const sink1 = makeHeadersSink();
  guard({ project, debug: false, response: sink1 });
  assert.equal(sink1.headers.get("X-RateLimit-Limit-Requests"), "2");
  assert.equal(sink1.headers.get("X-RateLimit-Remaining-Requests"), "1");

  current += 10_000;
  const sink2 = makeHeadersSink();
  guard({ project, debug: false, response: sink2 });
  assert.equal(sink2.headers.get("X-RateLimit-Remaining-Requests"), "0");

  current += 5_000;
  assert.throws(
    () => guard({ project, debug: false, response: makeHeadersSink() }),
    (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.code, "project_rpm_limit_exceeded");
      assert.equal(error.headers["Retry-After"], "45");
      assert.equal(error.headers["X-RateLimit-Remaining-Requests"], "0");
      return true;
    },
  );

  // Debug requests bypass project RPM limit.
  guard({ project, debug: true, response: makeHeadersSink() });

  // After first timestamp ages past 60s, a new slot opens up.
  current += 45_001;
  const sink3 = makeHeadersSink();
  guard({ project, debug: false, response: sink3 });
  assert.equal(sink3.headers.get("X-RateLimit-Remaining-Requests"), "0");
});

test("quota guard enforces daily and monthly token budgets and rolls over on new UTC day/month", (context) => {
  const dir = mkdtempSync(join(tmpdir(), "mgw-quota-tokens-"));
  const store = new Store(dir, "44".repeat(32));
  context.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const provider = store.saveProvider({ name: "Local", preset: "custom", baseUrl: "http://127.0.0.1:8080/v1" });
  store.saveRoute({ alias: "chat", api: "chat/completions", providerId: provider.id, upstreamModel: "m" });
  const { id } = store.saveProject({
    name: "Budgeted",
    aliases: ["chat"],
    dailyTokenLimit: 100,
    monthlyTokenLimit: 150,
  });
  const project = store.getActiveProject(id);

  let current = Date.UTC(2026, 11, 7, 23, 50, 0);
  const guard = createQuotaGuard({ store, now: () => current });

  store.recordProjectUsage(id, { requests: 1, tokens: 100 }, current);
  assert.throws(
    () => guard({ project, debug: false, response: makeHeadersSink() }),
    (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.code, "project_daily_token_limit_exceeded");
      assert.equal(error.headers["X-Quota-Remaining-Tokens-Day"], "0");
      assert.equal(error.headers["X-Quota-Remaining-Tokens-Month"], "50");
      return true;
    },
  );

  // Next UTC day: daily budget resets, monthly usage (100) persists.
  current = Date.UTC(2026, 11, 8, 0, 1, 0);
  const sinkNextDay = makeHeadersSink();
  guard({ project, debug: false, response: sinkNextDay });
  assert.equal(sinkNextDay.headers.get("X-Quota-Remaining-Tokens-Day"), "100");
  assert.equal(sinkNextDay.headers.get("X-Quota-Remaining-Tokens-Month"), "50");

  // Spend 50 more tokens -> hits monthly limit (150) even though daily is only 50/100.
  store.recordProjectUsage(id, { requests: 1, tokens: 50 }, current);
  assert.throws(
    () => guard({ project, debug: false, response: makeHeadersSink() }),
    (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.code, "project_monthly_token_limit_exceeded");
      assert.equal(error.headers["X-Quota-Remaining-Tokens-Month"], "0");
      return true;
    },
  );

  // Next UTC month: both daily and monthly budgets reset.
  current = Date.UTC(2027, 0, 1, 0, 0, 0);
  const sinkNextMonth = makeHeadersSink();
  guard({ project, debug: false, response: sinkNextMonth });
  assert.equal(sinkNextMonth.headers.get("X-Quota-Remaining-Tokens-Day"), "100");
  assert.equal(sinkNextMonth.headers.get("X-Quota-Remaining-Tokens-Month"), "150");
});
