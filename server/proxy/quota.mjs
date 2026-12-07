import { HttpError } from "../core.mjs";

const WINDOW_MS = 60_000;

export function createQuotaGuard({ store, now = Date.now }) {
  const rpmBuckets = new Map();

  function pruneWindow(projectId, current) {
    const timestamps = rpmBuckets.get(projectId);
    if (!timestamps) return [];
    const cutoff = current - WINDOW_MS;
    let firstValid = 0;
    while (firstValid < timestamps.length && timestamps[firstValid] <= cutoff) {
      firstValid += 1;
    }
    if (firstValid === timestamps.length) {
      rpmBuckets.delete(projectId);
      return [];
    }
    if (firstValid > 0) {
      timestamps.splice(0, firstValid);
    }
    return timestamps;
  }

  return function enforceQuota(context) {
    const { project, debug, response } = context;
    if (!project || debug) return;

    const { rpmLimit = null, dailyTokenLimit = null, monthlyTokenLimit = null } = project;
    if (rpmLimit === null && dailyTokenLimit === null && monthlyTokenLimit === null) return;

    const current = now();
    const headers = {};
    const needUsage = dailyTokenLimit !== null || monthlyTokenLimit !== null;
    const usage = needUsage && typeof store.getProjectUsage === "function"
      ? store.getProjectUsage(project.id, current)
      : { dayTokens: 0, monthTokens: 0 };

    if (dailyTokenLimit !== null) {
      const remaining = Math.max(0, dailyTokenLimit - usage.dayTokens);
      headers["X-Quota-Limit-Tokens-Day"] = String(dailyTokenLimit);
      headers["X-Quota-Remaining-Tokens-Day"] = String(remaining);
    }
    if (monthlyTokenLimit !== null) {
      const remaining = Math.max(0, monthlyTokenLimit - usage.monthTokens);
      headers["X-Quota-Limit-Tokens-Month"] = String(monthlyTokenLimit);
      headers["X-Quota-Remaining-Tokens-Month"] = String(remaining);
    }

    if (dailyTokenLimit !== null && usage.dayTokens >= dailyTokenLimit) {
      throw new HttpError(429, "项目已达到今日 Token 预算上限。", "project_daily_token_limit_exceeded", headers);
    }
    if (monthlyTokenLimit !== null && usage.monthTokens >= monthlyTokenLimit) {
      throw new HttpError(429, "项目已达到本月 Token 预算上限。", "project_monthly_token_limit_exceeded", headers);
    }

    if (rpmLimit !== null) {
      const timestamps = pruneWindow(project.id, current);
      headers["X-RateLimit-Limit-Requests"] = String(rpmLimit);
      if (timestamps.length >= rpmLimit) {
        const retryAfter = Math.max(1, Math.ceil((timestamps[0] + WINDOW_MS - current) / 1000));
        headers["X-RateLimit-Remaining-Requests"] = "0";
        headers["Retry-After"] = String(retryAfter);
        throw new HttpError(429, "项目请求频率超限（RPM），请稍后重试。", "project_rpm_limit_exceeded", headers);
      }
      timestamps.push(current);
      rpmBuckets.set(project.id, timestamps);
      headers["X-RateLimit-Remaining-Requests"] = String(Math.max(0, rpmLimit - timestamps.length));
    }

    if (response) {
      for (const [name, value] of Object.entries(headers)) {
        response.setHeader(name, value);
      }
    }
  };
}
