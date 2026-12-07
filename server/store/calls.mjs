export class CallRepository {
  constructor(db, { maxCalls = 2000, pruneInterval = 50 } = {}) {
    this.db = db;
    this.maxCalls = maxCalls;
    this.pruneInterval = pruneInterval;
    this.writesSincePrune = 0;
  }

  record({ time, project, alias, provider, api, status, duration, tokens, fallback = 0 }) {
    const fb = fallback ? 1 : 0;
    this.writesSincePrune += 1;
    const shouldPrune = this.writesSincePrune >= this.pruneInterval;
    if (!shouldPrune) {
      this.db.run(
        "INSERT INTO calls (time, project, alias, provider, api, status, duration, tokens, fallback) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        time, project, alias, provider, api, status, duration, tokens, fb,
      );
      return;
    }
    this.writesSincePrune = 0;
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO calls (time, project, alias, provider, api, status, duration, tokens, fallback) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        time, project, alias, provider, api, status, duration, tokens, fb,
      );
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
        sum(tokens) AS tokens
      FROM calls
      WHERE time >= ?
    `, sinceMs);
  }

  list({ project, alias, status, limit = 100, offset = 0 } = {}) {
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
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 200);
    const safeOffset = Math.max(0, Number(offset) || 0);
    return this.db.all(
      `SELECT * FROM calls ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      ...params, safeLimit, safeOffset,
    );
  }
}
