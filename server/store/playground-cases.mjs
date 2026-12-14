import { randomUUID } from "node:crypto";
import { batchQuality } from "../playground-quality.ts";
import { HttpError, requiredText } from "../core.mjs";

const SLOTS = ["a", "b"];
const OUTCOMES = new Set(["success", "failed", "incomplete", "stopped", "pending"]);
const VERDICTS = new Set(["passed", "failed", null]);
const MAX_ANSWER_LENGTH = 16_000;
const REQUEST_LIMIT = 32 * 1024;

function boundedText(value, length) {
  return typeof value === "string" ? value.slice(0, length) : "";
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cleanResult(result) {
  if (!OUTCOMES.has(result?.meta?.outcome)) {
    throw new HttpError(400, "两侧都需要提供已结束的运行结果。", "invalid_case_result");
  }
  const { meta } = result;
  const checks = Array.isArray(meta.checks) ? meta.checks.slice(0, 6).map((check) => {
    if (!["pass", "fail", "skip"].includes(check?.status)) {
      throw new HttpError(400, "规则检查结果无效。", "invalid_check");
    }
    const kind = ["assertion", "performance"].includes(check.kind) ? check.kind : undefined;
    return { status: check.status, label: boundedText(check.label, 600), kind };
  }) : [];
  return {
    text: boundedText(result.text, MAX_ANSWER_LENGTH),
    truncated: result.truncated === true || (typeof result.text === "string" && result.text.length > MAX_ANSWER_LENGTH),
    error: boundedText(result.error, 500),
    meta: {
      ...(checks.length && { checks }),
      status: count(meta.status), outcome: meta.outcome, provider: boundedText(meta.provider, 80),
      model: boundedText(meta.model, 200), requestId: boundedText(meta.requestId, 64),
      fallback: meta.fallback === true, duration: count(meta.duration), ttft: count(meta.ttft),
      usage: { input: count(meta.usage?.input), output: count(meta.usage?.output), total: count(meta.usage?.total) },
    },
  };
}

function parseRun(row) {
  return row ? { ...row, baseline: Boolean(row.baseline), results: JSON.parse(row.results) } : null;
}

export class PlaygroundCaseRepository {
  constructor(db) {
    this.db = db;
  }

  list(projectId) {
    return this.db.all("SELECT id, name, createdAt FROM playground_cases WHERE projectId = ? ORDER BY createdAt DESC, rowid DESC", projectId);
  }

  get(projectId, id) {
    const row = this.db.get("SELECT id, name, sides, createdAt FROM playground_cases WHERE projectId = ? AND id = ?", projectId, id);
    if (!row) throw new HttpError(404, "当前项目没有此对比用例。", "case_not_found");
    return { ...row, sides: JSON.parse(row.sides) };
  }

  detail(projectId, id) {
    const entry = this.get(projectId, id);
    const latest = parseRun(this.db.get("SELECT * FROM playground_case_runs WHERE caseId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1", id));
    const baseline = parseRun(this.db.get("SELECT * FROM playground_case_runs WHERE caseId = ? AND baseline = 1", id));
    const saved = this.db.get("SELECT rules FROM playground_case_rules WHERE caseId = ? AND batchId = ''", id);
    return { ...entry, latest, baseline, rules: saved ? JSON.parse(saved.rules) : {} };
  }

  saveRules(projectId, caseId, input) {
    this.get(projectId, caseId);
    const rules = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new HttpError(400, "请提供用例规则。", "invalid_rules");
    }
    for (const [key, value] of Object.entries(input)) {
      if (["duration", "ttft", "tokens"].includes(key)) {
        if (!Number.isSafeInteger(value) || value < 0 || value > 100000) {
          throw new HttpError(400, "增幅上限须为 0 至 100000 的整数。", "invalid_threshold");
        }
        rules[key] = value;
      } else if (["keyword", "jsonPath", "expected", "tool"].includes(key)) {
        rules[key] = requiredText(value, "断言内容", 200);
      } else {
        throw new HttpError(400, "未知的用例规则。", "invalid_rules");
      }
    }
    if (rules.jsonPath?.split(".").some((part) => !part.trim()) || (rules.expected && !rules.jsonPath)) {
      throw new HttpError(400, "请填写有效的 JSON 字段路径。", "invalid_path");
    }
    if (rules.expected) {
      try {
        if (typeof JSON.parse(rules.expected) === "object" && rules.expected !== "null") throw new Error();
      } catch {
        throw new HttpError(400, "期望值须为 JSON 字符串、数字、布尔值或 null。", "invalid_expected");
      }
    }
    this.db.run(`INSERT INTO playground_case_rules (caseId, rules) VALUES (?, ?)
      ON CONFLICT(caseId, batchId) DO UPDATE SET rules = excluded.rules`, caseId, JSON.stringify(rules));
    return this.detail(projectId, caseId);
  }

  create(projectId, input, now) {
    const name = requiredText(input.name, "用例名称", 80);
    const sides = Object.fromEntries(SLOTS.map((slot) => {
      const side = input.sides?.[slot];
      const model = requiredText(side?.model, "模型别名", 64);
      const { api, payload } = side;
      if (!["chat/completions", "responses", "messages"].includes(api) || !payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new HttpError(400, "两侧都需提供有效的对话请求。", "invalid_case_request");
      }
      if (payload.stream !== undefined && typeof payload.stream !== "boolean") {
        throw new HttpError(400, "stream 必须为布尔值。", "invalid_case_request");
      }
      const route = this.db.get(`
        SELECT routes.api FROM routes JOIN project_routes USING (alias) WHERE projectId = ? AND alias = ?
      `, projectId, model);
      if (route?.api !== api) throw new HttpError(400, `项目无法使用模型别名「${model}」和所选接口。`, "invalid_case_route");
      const request = { model, api, payload };
      if (Buffer.byteLength(JSON.stringify({ ...request, projectId })) > REQUEST_LIMIT) {
        throw new HttpError(413, "用例请求超过调试台可发送的大小。", "case_request_too_large");
      }
      return [slot, request];
    }));
    const id = randomUUID();
    this.db.run("INSERT INTO playground_cases (id, projectId, name, sides, createdAt) VALUES (?, ?, ?, ?, ?)",
      id, projectId, name, JSON.stringify(sides), now);
    return this.detail(projectId, id);
  }

  startBatch(projectId, ids, now) {
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) {
      throw new HttpError(400, "请选择不同的项目用例。", "invalid_batch");
    }
    const batchId = randomUUID();
    return this.db.transaction(() => {
      for (const id of ids) {
        const inserted = this.db.run(`
          INSERT INTO playground_batch_items (batchId, projectId, caseId, createdAt, baselineId)
          SELECT ?, c.projectId, c.id, ?, r.id FROM playground_cases c
          LEFT JOIN playground_case_runs r ON r.caseId = c.id AND r.baseline = 1
          WHERE c.projectId = ? AND c.id = ?`, batchId, now, projectId, id);
        if (!inserted.changes) throw new HttpError(404, "当前项目没有此用例。", "case_not_found");
        this.db.run(`INSERT INTO playground_case_rules (caseId, batchId, rules)
          SELECT caseId, ?, rules FROM playground_case_rules WHERE caseId = ? AND batchId = ''`, batchId, id);
      }
      return this.batch(projectId, batchId);
    });
  }

  batches(projectId) {
    const history = this.db.all(`
      SELECT batchId, createdAt, count(*) AS total, sum(status = 'done') AS completed
      FROM playground_batch_items WHERE projectId = ?
      GROUP BY batchId, createdAt ORDER BY createdAt DESC, min(rowid) DESC`, projectId);
    for (const entry of history.slice(0, 10)) {
      entry.quality = batchQuality(this.batch(projectId, entry.batchId).rows);
    }
    return history;
  }

  batch(projectId, batchId) {
    const rows = this.db.all(`
      SELECT i.caseId AS id, c.name, i.status, i.error, i.createdAt, s.rules,
        json_extract(b.results, '$.a.meta', '$.b.meta') AS reference,
        json_extract(r.results, '$.a.meta', '$.b.meta') AS actual
      FROM playground_batch_items i JOIN playground_cases c ON c.id = i.caseId
      LEFT JOIN playground_case_rules s ON s.caseId = i.caseId AND s.batchId = i.batchId
      LEFT JOIN playground_case_runs b ON b.id = i.baselineId
      LEFT JOIN playground_case_runs r ON r.id = i.runId
      WHERE i.projectId = ? AND i.batchId = ? ORDER BY i.rowid`, projectId, batchId);
    if (!rows.length) throw new HttpError(404, "当前项目没有此批次。", "batch_not_found");
    function metrics(raw) {
      if (!raw) return null;
      const [a, b] = JSON.parse(raw);
      return { results: { a: { meta: a }, b: { meta: b } } };
    }
    return { batchId, createdAt: rows[0].createdAt, rows: rows.map(({ reference, actual, ...item }) => ({
      ...item, rules: JSON.parse(item.rules ?? "{}"), baseline: metrics(reference), current: metrics(actual),
    })) };
  }

  batchReview(projectId, batchId, caseId) {
    const item = this.db.get("SELECT baselineId, runId FROM playground_batch_items WHERE projectId = ? AND batchId = ? AND caseId = ?",
      projectId, batchId, caseId);
    if (!item) throw new HttpError(404, "找不到批次用例。", "batch_item_not_found");
    const run = (id) => parseRun(this.db.get("SELECT * FROM playground_case_runs WHERE id = ? AND caseId = ?", id, caseId));
    return { ...this.get(projectId, caseId), baseline: run(item.baselineId), current: run(item.runId) };
  }

  finishBatch(projectId, batchId, items) {
    if (!Array.isArray(items)) throw new HttpError(400, "批次结果无效。", "invalid_batch");
    return this.db.transaction(() => {
      for (const item of items) {
        if (!["stopped", "error"].includes(item?.status) || typeof item.id !== "string") {
          throw new HttpError(400, "批次状态无效。", "invalid_batch_status");
        }
        this.db.run(`UPDATE playground_batch_items SET status = ?, error = ?
          WHERE projectId = ? AND batchId = ? AND caseId = ? AND status = 'queued'`,
        item.status, boundedText(item.error, 500), projectId, batchId, item.id);
      }
      return this.batch(projectId, batchId);
    });
  }

  recordRun(projectId, caseId, id, results, now, batchId) {
    if (batchId === undefined) return this.insertRun(projectId, caseId, id, results, now);
    if (typeof batchId !== "string") throw new HttpError(400, "批次 ID 无效。", "invalid_batch");
    return this.db.transaction(() => {
      const item = this.db.get("SELECT runId FROM playground_batch_items WHERE projectId = ? AND batchId = ? AND caseId = ?",
        projectId, batchId, caseId);
      if (!item) throw new HttpError(404, "找不到批次用例。", "batch_item_not_found");
      if (item.runId && item.runId !== id) throw new HttpError(409, "该批次用例已有结果。", "batch_run_conflict");
      if (!item.runId && typeof id === "string" && this.db.get("SELECT 1 FROM playground_case_runs WHERE id = ?", id)) {
        throw new HttpError(409, "运行 ID 已被使用。", "case_run_conflict");
      }
      const detail = this.insertRun(projectId, caseId, id, results, now);
      this.db.run("UPDATE playground_batch_items SET runId = ?, status = 'done', error = NULL WHERE batchId = ? AND caseId = ?",
        id, batchId, caseId);
      return detail;
    });
  }

  insertRun(projectId, caseId, id, results, now) {
    this.get(projectId, caseId);
    if (typeof id !== "string" || !/^[0-9a-f]{32}$/i.test(id)) {
      throw new HttpError(400, "运行 ID 无效。", "invalid_case_run_id");
    }
    const clean = JSON.stringify(Object.fromEntries(SLOTS.map((slot) => [slot, cleanResult(results?.[slot])])));
    const result = this.db.run("INSERT INTO playground_case_runs (id, caseId, results, createdAt) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
      id, caseId, clean, now);
    if (!result.changes) {
      const existing = this.db.get("SELECT caseId, results FROM playground_case_runs WHERE id = ?", id);
      if (existing.caseId !== caseId || existing.results !== clean) throw new HttpError(409, "运行 ID 已被使用。", "case_run_conflict");
    }
    const detail = this.detail(projectId, caseId);
    const recorded = detail.latest?.id === id ? detail.latest
      : parseRun(this.db.get("SELECT * FROM playground_case_runs WHERE caseId = ? AND id = ?", caseId, id));
    return { ...detail, recorded };
  }

  reviewRun(projectId, caseId, runId, input) {
    this.get(projectId, caseId);
    if ((input.verdict !== undefined && !VERDICTS.has(input.verdict)) || (input.baseline !== undefined && input.baseline !== true)) {
      throw new HttpError(400, "评审结果无效。", "invalid_case_review");
    }
    this.db.transaction(() => {
      if (!this.db.get("SELECT 1 FROM playground_case_runs WHERE caseId = ? AND id = ?", caseId, runId)) {
        throw new HttpError(404, "用例没有此运行记录。", "case_run_not_found");
      }
      if (input.verdict !== undefined) {
        this.db.run("UPDATE playground_case_runs SET verdict = ? WHERE caseId = ? AND id = ?", input.verdict, caseId, runId);
      }
      if (input.baseline === true) {
        this.db.run("UPDATE playground_case_runs SET baseline = 0 WHERE caseId = ? AND baseline = 1", caseId);
        this.db.run("UPDATE playground_case_runs SET baseline = 1 WHERE caseId = ? AND id = ?", caseId, runId);
      }
    });
    return this.detail(projectId, caseId);
  }
}
