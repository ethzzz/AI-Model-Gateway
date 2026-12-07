export function periodKeys(nowMs = Date.now()) {
  const iso = new Date(nowMs).toISOString();
  return {
    day: iso.slice(0, 10),
    month: iso.slice(0, 7),
  };
}

export class UsageRepository {
  constructor(db) {
    this.db = db;
  }

  getProjectUsage(projectId, nowMs = Date.now()) {
    const { day, month } = periodKeys(nowMs);
    const rows = this.db.all(`
      SELECT periodType, requests, tokens
      FROM project_usage
      WHERE projectId = ? AND ((periodType = 'day' AND periodKey = ?) OR (periodType = 'month' AND periodKey = ?))
    `, projectId, day, month);
    const result = { dayRequests: 0, dayTokens: 0, monthRequests: 0, monthTokens: 0 };
    for (const row of rows) {
      if (row.periodType === "day") {
        result.dayRequests = row.requests;
        result.dayTokens = row.tokens;
      } else if (row.periodType === "month") {
        result.monthRequests = row.requests;
        result.monthTokens = row.tokens;
      }
    }
    return result;
  }

  listCurrentUsage(nowMs = Date.now()) {
    const { day, month } = periodKeys(nowMs);
    const rows = this.db.all(`
      SELECT projectId, periodType, requests, tokens
      FROM project_usage
      WHERE (periodType = 'day' AND periodKey = ?) OR (periodType = 'month' AND periodKey = ?)
    `, day, month);
    const map = new Map();
    for (const row of rows) {
      let entry = map.get(row.projectId);
      if (!entry) {
        entry = { dayRequests: 0, dayTokens: 0, monthRequests: 0, monthTokens: 0 };
        map.set(row.projectId, entry);
      }
      if (row.periodType === "day") {
        entry.dayRequests = row.requests;
        entry.dayTokens = row.tokens;
      } else if (row.periodType === "month") {
        entry.monthRequests = row.requests;
        entry.monthTokens = row.tokens;
      }
    }
    return map;
  }

  addUsage(projectId, { requests = 1, tokens = 0 }, nowMs = Date.now()) {
    const safeRequests = Number.isSafeInteger(requests) && requests > 0 ? requests : 0;
    const safeTokens = Number.isSafeInteger(tokens) && tokens > 0 ? tokens : 0;
    if (!safeRequests && !safeTokens) return;
    const { day, month } = periodKeys(nowMs);
    const sql = `
      INSERT INTO project_usage (projectId, periodType, periodKey, requests, tokens)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(projectId, periodType, periodKey) DO UPDATE SET
        requests = requests + excluded.requests,
        tokens = tokens + excluded.tokens
    `;
    this.db.transaction(() => {
      this.db.run(sql, projectId, "day", day, safeRequests, safeTokens);
      this.db.run(sql, projectId, "month", month, safeRequests, safeTokens);
    });
  }
}
