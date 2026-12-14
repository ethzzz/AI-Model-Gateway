export class CallRepository {
  constructor(db, { maxCalls = 2000, pruneInterval = 50 } = {}) {
    this.db = db;
    this.maxCalls = maxCalls;
    this.pruneInterval = pruneInterval;
    this.writesSincePrune = 0;
  }

  record({
    time,
    project,
    alias,
    provider,
    upstreamModel = null,
    api,
    status,
    duration,
    ttft = null,
    tokens = null,
    inputTokens = null,
    outputTokens = null,
    cost = null,
    fallback = 0,
    errorCode = null,
    errorMessage = null,
  }) {
    const fb = fallback ? 1 : 0;
    const insertSql = `
      INSERT INTO calls (
        time, project, alias, provider, upstreamModel, api, status, duration, ttft,
        tokens, inputTokens, outputTokens, cost, fallback, errorCode, errorMessage
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const params = [
      time, project, alias, provider, upstreamModel, api, status, duration, ttft,
      tokens, inputTokens, outputTokens, cost, fb, errorCode, errorMessage,
    ];

    this.writesSincePrune += 1;
    const shouldPrune = this.writesSincePrune >= this.pruneInterval;
    if (!shouldPrune) {
      this.db.run(insertSql, ...params);
      return;
    }
    this.writesSincePrune = 0;
    this.db.transaction(() => {
      this.db.run(insertSql, ...params);
      this.db.run(
        "DELETE FROM calls WHERE id <= (SELECT id FROM calls ORDER BY id DESC LIMIT 1 OFFSET ?)",
        this.maxCalls,
      );
    });
  }

  summary(sinceMs = Date.now() - 86_400_000) {
    return this.db.get(`
      SELECT count(*) AS requests,
        count(CASE WHEN status < 400 THEN 1 END) AS succeeded,
        count(CASE WHEN fallback = 1 THEN 1 END) AS fallbacks,
        CAST(round(avg(duration)) AS INTEGER) AS avgDuration,
        sum(tokens) AS tokens,
        sum(inputTokens) AS inputTokens,
        sum(outputTokens) AS outputTokens,
        COALESCE(sum(cost), 0) AS cost,
        count(CASE WHEN cost IS NOT NULL THEN 1 END) AS pricedCalls,
        count(CASE WHEN cost = 0 THEN 1 END) AS freeCalls
      FROM calls
      WHERE time >= ?
    `, sinceMs);
  }

  buildFilter({ project, alias, status, fallback } = {}) {
    const clauses = [];
    const params = [];
    if (project) {
      clauses.push("project = ?");
      params.push(project);
    }
    if (alias) {
      clauses.push("alias = ?");
      params.push(alias);
    }
    if (status === "ok") {
      clauses.push("status < 400");
    } else if (status === "error") {
      clauses.push("status >= 400");
    } else if (Number.isInteger(status)) {
      clauses.push("status = ?");
      params.push(status);
    }
    if (fallback === true || fallback === 1) {
      clauses.push("fallback = 1");
    }
    return {
      where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
      params,
    };
  }

  query({ project, alias, status, fallback, limit = 50, offset = 0 } = {}) {
    const { where, params } = this.buildFilter({ project, alias, status, fallback });
    const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
    const safeOffset = Math.max(0, Number(offset) || 0);
    const { total } = this.db.get(`SELECT count(*) AS total FROM calls ${where}`, ...params);
    const calls = this.db.all(
      `SELECT * FROM calls ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...params, safeLimit, safeOffset,
    );
    return { calls, total, limit: safeLimit, offset: safeOffset };
  }

  list(options = {}) {
    return this.query({ limit: 100, ...options }).calls;
  }
}
