import { useEffect, useMemo, useState } from "react";
import { numberFormat } from "../../shared/format.js";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Empty, Heading, Panel } from "../../shared/ui/Content.jsx";
import { CallTable } from "./CallTable.jsx";

const PAGE_SIZE = 25;

export function ActivityPage({ state, request }) {
  const { summary, calls: initialCalls, apis, projects, routes } = state;
  const [filters, setFilters] = useState({ project: "", alias: "", status: "", fallback: false });
  const [page, setPage] = useState(0);
  const [result, setResult] = useState(() => ({ calls: initialCalls, total: initialCalls.length }));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const hasFilter = Boolean(filters.project || filters.alias || filters.status || filters.fallback);

  const projectOptions = useMemo(() => {
    const names = new Set(projects.map((p) => p.name));
    for (const call of initialCalls) names.add(call.project);
    return Array.from(names).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [projects, initialCalls]);

  const aliasOptions = useMemo(() => {
    const names = new Set(routes.map((r) => r.alias));
    for (const call of initialCalls) names.add(call.alias);
    return Array.from(names).sort();
  }, [routes, initialCalls]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const params = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(page * PAGE_SIZE),
    });
    if (filters.project) params.set("project", filters.project);
    if (filters.alias) params.set("alias", filters.alias);
    if (filters.status) params.set("status", filters.status);
    if (filters.fallback) params.set("fallback", "1");

    setLoading(true);
    setError("");
    request(`/calls?${params.toString()}`, { signal: controller.signal })
      .then((data) => {
        if (!active) return;
        setResult({ calls: data.calls ?? [], total: data.total ?? 0 });
      })
      .catch((failure) => {
        if (!active || failure.name === "AbortError") return;
        setError(failure.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [filters, page, request, initialCalls]);

  function updateFilter(patch) {
    setPage(0);
    setFilters((current) => ({ ...current, ...patch }));
  }

  function resetFilters() {
    setPage(0);
    setFilters({ project: "", alias: "", status: "", fallback: false });
  }

  const totalPages = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const failedCount = Math.max(0, (summary.requests ?? 0) - (summary.succeeded ?? 0));

  return (
    <>
      <Heading view="activity" />
      <div className="summary summary-4 panel">
        <div>
          <span className="muted">近 24 小时调用</span>
          <strong>{numberFormat.format(summary.requests)}</strong>
          {summary.fallbacks > 0 && <small className="muted">含 {numberFormat.format(summary.fallbacks)} 次备选切换</small>}
        </div>
        <div>
          <span className="muted">成功 / 失败</span>
          <strong>{numberFormat.format(summary.succeeded)} / {numberFormat.format(failedCount)}</strong>
        </div>
        <div>
          <span className="muted">平均耗时</span>
          <strong>{summary.avgDuration === null || summary.avgDuration === undefined ? "—" : `${numberFormat.format(summary.avgDuration)} ms`}</strong>
        </div>
        <div>
          <span className="muted">已报告 Token</span>
          <strong>{summary.tokens === null ? "—" : numberFormat.format(summary.tokens)}</strong>
          {(summary.inputTokens !== null && summary.inputTokens !== undefined) || (summary.outputTokens !== null && summary.outputTokens !== undefined) ? (
            <small className="muted">
              入 {numberFormat.format(summary.inputTokens ?? 0)} · 出 {numberFormat.format(summary.outputTokens ?? 0)}
            </small>
          ) : null}
        </div>
      </div>

      <div className="activity-filters panel">
        <select aria-label="按项目筛选" value={filters.project} onChange={(e) => updateFilter({ project: e.target.value })}>
          <option value="">全部项目</option>
          {projectOptions.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select aria-label="按模型别名筛选" value={filters.alias} onChange={(e) => updateFilter({ alias: e.target.value })}>
          <option value="">全部模型别名</option>
          {aliasOptions.map((alias) => <option key={alias} value={alias}>{alias}</option>)}
        </select>
        <select aria-label="按状态筛选" value={filters.status} onChange={(e) => updateFilter({ status: e.target.value })}>
          <option value="">全部状态</option>
          <option value="ok">成功（&lt; 400）</option>
          <option value="error">失败（≥ 400）</option>
          <option value="400">400 参数错误</option>
          <option value="429">429 限流/超额</option>
          <option value="502">502 上游错误</option>
          <option value="504">504 上游超时</option>
        </select>
        <label className="checkbox-line filter-checkbox">
          <input type="checkbox" checked={filters.fallback} onChange={(e) => updateFilter({ fallback: e.target.checked })} />
          仅看备选切换
        </label>
        {hasFilter && <Button tone="quiet" onClick={resetFilters}>重置</Button>}
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}

      <Panel>
        {result.calls.length > 0 ? (
          <>
            <CallTable calls={result.calls} apis={apis} />
            <div className="pagination">
              <span className="muted">
                共 {numberFormat.format(result.total)} 条 · 第 {page + 1} / {totalPages} 页{loading ? "（加载中…）" : ""}
              </span>
              <div className="pagination-actions">
                <Button tone="quiet" disabled={page === 0 || loading} onClick={() => setPage((p) => Math.max(0, p - 1))}>上一页</Button>
                <Button tone="quiet" disabled={page + 1 >= totalPages || loading} onClick={() => setPage((p) => p + 1)}>下一页</Button>
              </div>
            </div>
          </>
        ) : hasFilter ? (
          <Empty icon="log" title="没有符合条件的记录" description="尝试调整筛选条件或重置筛选查看全部调用。"
            action={<Button tone="quiet" onClick={resetFilters}>重置筛选</Button>} />
        ) : (
          <Empty icon="log" title="暂无调用" description="完成一次模型调用后即可查看记录。"
            action={<ViewLink view="playground">打开调试台</ViewLink>} />
        )}
      </Panel>
    </>
  );
}
