const DAY_MS = 86_400_000;
const HISTORY_DAYS = 30;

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
      SELECT periodType, requests, tokens, cost
      FROM project_usage
      WHERE projectId = ? AND ((periodType = 'day' AND periodKey = ?) OR (periodType = 'month' AND periodKey = ?))
    `, projectId, day, month);
    const result = { dayRequests: 0, dayTokens: 0, dayCost: 0, monthRequests: 0, monthTokens: 0, monthCost: 0 };
    for (const row of rows) {
      if (row.periodType === "day") {
        result.dayRequests = row.requests;
        result.dayTokens = row.tokens;
        result.dayCost = row.cost ?? 0;
      } else if (row.periodType === "month") {
        result.monthRequests = row.requests;
        result.monthTokens = row.tokens;
        result.monthCost = row.cost ?? 0;
      }
    }
    return result;
  }

  listDailyUsage(projectId, nowMs = Date.now()) {
    const dates = Array.from({ length: HISTORY_DAYS }, (_, index) =>
      periodKeys(nowMs - (HISTORY_DAYS - 1 - index) * DAY_MS).day,
    );
    const rows = this.db.all(`
      SELECT periodKey AS date, requests, tokens, cost
      FROM project_usage
      WHERE projectId = ? AND periodType = 'day' AND periodKey BETWEEN ? AND ?
    `, projectId, dates[0], dates.at(-1));
    const usageByDate = new Map(rows.map((row) => [row.date, { ...row, cost: row.cost ?? 0 }]));
    return dates.map((date) => usageByDate.get(date) ?? { date, requests: 0, tokens: 0, cost: 0 });
  }

  listCurrentUsage(nowMs = Date.now()) {
    const { day, month } = periodKeys(nowMs);
    const rows = this.db.all(`
      SELECT projectId, periodType, requests, tokens, cost
      FROM project_usage
      WHERE (periodType = 'day' AND periodKey = ?) OR (periodType = 'month' AND periodKey = ?)
    `, day, month);
    const map = new Map();
    for (const row of rows) {
      let entry = map.get(row.projectId);
      if (!entry) {
        entry = { dayRequests: 0, dayTokens: 0, dayCost: 0, monthRequests: 0, monthTokens: 0, monthCost: 0 };
        map.set(row.projectId, entry);
      }
      if (row.periodType === "day") {
        entry.dayRequests = row.requests;
        entry.dayTokens = row.tokens;
        entry.dayCost = row.cost ?? 0;
      } else if (row.periodType === "month") {
        entry.monthRequests = row.requests;
        entry.monthTokens = row.tokens;
        entry.monthCost = row.cost ?? 0;
      }
    }
    return map;
  }

  addUsage(projectId, { requests = 1, tokens = 0, cost = 0 }, nowMs = Date.now()) {
    const safeRequests = Number.isSafeInteger(requests) && requests > 0 ? requests : 0;
    const safeTokens = Number.isSafeInteger(tokens) && tokens > 0 ? tokens : 0;
    const safeCost = typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? cost : 0;
    if (!safeRequests && !safeTokens && !safeCost) return;
    const { day, month } = periodKeys(nowMs);
    const sql = `
      INSERT INTO project_usage (projectId, periodType, periodKey, requests, tokens, cost)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(projectId, periodType, periodKey) DO UPDATE SET
        requests = requests + excluded.requests,
        tokens = tokens + excluded.tokens,
        cost = round(cost + excluded.cost, 8)
    `;
    this.db.transaction(() => {
      this.db.run(sql, projectId, "day", day, safeRequests, safeTokens, safeCost);
      this.db.run(sql, projectId, "month", month, safeRequests, safeTokens, safeCost);
    });
  }
}
