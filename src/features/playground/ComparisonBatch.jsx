import { Fragment, useEffect, useRef, useState } from "react";
import { numberFormat } from "../../shared/format.js";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Badge, Table } from "../../shared/ui/Content.jsx";
import { responseLabels } from "./playgroundRequest.js";
import { compareCaseRuns, executeCaseBatch } from "./playgroundBatch.ts";
import { QualityBoard } from "./QualityBoard.tsx";
import { batchQuality } from "../../../server/playground-quality.ts";

const progressLabels = { queued: "待运行", running: "运行中", error: "无法运行", stopped: "已停止" };

function signed(value) {
  return value === null ? "—" : (value > 0 ? "+" : "") + numberFormat.format(value);
}

function isRegression(row) {
  return row.comparison?.some(({ before, after }) => before === "success" && after !== "success");
}

function BatchReport({ rows, locked, review, rerun, running }) {
  const [filter, setFilter] = useState("all");
  const finished = rows.filter(({ status }) => status === "done");
  const notSuccessful = finished.filter(({ comparison }) => comparison.some(({ after }) => after !== "success")).length;
  const regressions = finished.filter(isRegression);
  const violations = finished.filter(({ comparison }) => comparison.some(({ checks }) => checks?.some((check) => check.status === "fail")));
  const visible = { all: rows, failures: regressions, rules: violations }[filter];
  const unrun = rows.filter(({ status }) => status === "error" || status === "stopped").length;
  return (
    <div className="case-batch-report">
      <p role="status">已完成 {finished.length}/{rows.length} 个用例 · {notSuccessful} 个有未成功的模型侧 · {regressions.length} 个新增失败{unrun > 0 && ` · ${unrun} 个未完成`}</p>
      <div className="playground-actions">
        <label className="checkbox-line"><input type="checkbox" checked={filter === "failures"} disabled={!regressions.length}
          onChange={(event) => setFilter(event.target.checked ? "failures" : "all")} />只看新增失败</label>
        <label className="checkbox-line"><input type="checkbox" checked={filter === "rules"} disabled={!violations.length}
          onChange={(event) => setFilter(event.target.checked ? "rules" : "all")} />只看规则未通过（{violations.length}）</label>
        <Button disabled={locked || !regressions.length} onClick={() => rerun(regressions)}>重跑新增失败（{regressions.length}）</Button>
        <Button disabled={locked || !violations.length} onClick={() => rerun(violations)}>重跑规则未通过（{violations.length}）</Button>
      </div>
      <p className="muted">变化量为本次减去基线。「—」表示缺少可比数据。</p>
      <Table columns={["用例", "模型侧", "基线 → 本次", "总耗时变化 (ms)", "首字变化 (ms)", "Token 变化", "自动检查"]}>
        {visible.map((row) => row.status === "done" ? (
          <Fragment key={row.id}>
            {row.comparison.map(({ slot, before, after, duration, ttft, tokens, checks }, index) => (
              <tr key={slot}>
                {index === 0 && <th className="case-batch-name" rowSpan={2}>
                  <button type="button" className="link-btn" disabled={locked} onClick={() => review(row)}>{row.name} · 复查</button>
                  {row.saveError && <small className="case-batch-save-error">{row.saveError}</small>}
                </th>}
                <td>{slot.toUpperCase()}</td>
                <td>{responseLabels[before] ?? "无基线"} → <Badge tone={after === "success" ? "green" : "red"}>{responseLabels[after] ?? "未知"}</Badge></td>
                <td className="case-batch-metric">{signed(duration)}</td>
                <td className="case-batch-metric">{signed(ttft)}</td>
                <td className="case-batch-metric">{signed(tokens)}</td>
                <td className="case-checks">
                  {!checks?.length ? "—" : checks.every((check) => check.status === "pass") ? <Badge tone="green">全部通过</Badge>
                    : checks.filter((check) => check.status !== "pass").map(({ status, label }) => (
                      <div key={label} className={status === "fail" ? "form-error" : "muted"}>{status === "fail" ? "未通过" : "跳过"} · {label}</div>
                    ))}
                </td>
              </tr>
            ))}
          </Fragment>
        ) : (
          <tr key={row.id}>
            <th scope="row">{row.name}</th>
            <td colSpan={6}>{!running && row.status === "queued" ? "暂无结果" : progressLabels[row.status]}{row.error && `。${row.error}`}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

export function ComparisonBatch({ cases, disabled, running, setRunning, runCase, selectCase, request, path, RunDetails }) {
  const [selected, setSelected] = useState(() => new Set());
  const [rows, setRows] = useState([]);
  const [history, setHistory] = useState([]);
  const [batchId, setBatchId] = useState("");
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(null);
  const chosen = cases.filter(({ id }) => selected.has(id));
  const locked = disabled || running || loading;
  const allSelected = chosen.length === cases.length;

  function showBatch(batch) {
    setBatchId(batch.batchId);
    setDetail(null);
    setRows(batch.rows.map((row) => ({
      ...row, comparison: row.current && compareCaseRuns(row.baseline, row.current),
    })));
  }

  async function loadHistory(id, caseId) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setError("");
    try {
      const options = { signal: controller.signal };
      if (caseId) {
        setDetail(null);
        setDetail(await request(`${path}/${id}/${caseId}`, options));
        return;
      }
      const { batches } = await request(path, options);
      const target = id || batches[0]?.batchId;
      if (target) showBatch(await request(`${path}/${target}`, options));
      setHistory(batches);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    void loadHistory();
  }, [path, request]);

  useEffect(() => () => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);

  function toggle(id, checked) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function start(items) {
    if (locked || active.current || !items.length) return;
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setError("");
    setDetail(null);
    try {
      const batch = await request(path, { method: "POST", data: { ids: items.map(({ id }) => id) }, signal: AbortSignal.timeout(10000) });
      showBatch(batch);
      const summary = { batchId: batch.batchId, createdAt: batch.createdAt, total: items.length, completed: 0 };
      setHistory((previous) => [summary, ...previous]);
      const unfinished = [];
      let completed = 0;
      const queue = batch.rows.map((row) => ({ ...row, batchId: batch.batchId }));
      const results = new Map(queue.map((row) => [row.id, row]));
      await executeCaseBatch(queue, controller.signal, runCase, (id, patch) => {
        results.set(id, { ...results.get(id), ...patch });
        if (patch.status === "done" && !patch.saveError) completed++;
        else if (patch.status !== "running") unfinished.push({
          id, status: patch.status === "stopped" ? "stopped" : "error", error: patch.saveError || patch.error,
        });
        if (active.current === controller) {
          setRows((previous) => previous.map((row) => row.id === id ? { ...row, ...patch } : row));
        }
      });
      const quality = batchQuality(results.values());
      setHistory((previous) => previous.map((entry) => entry.batchId === batch.batchId ? { ...entry, completed, quality } : entry));
      if (unfinished.length) {
        await request(path + "/" + batch.batchId, {
          method: "PATCH", data: { items: unfinished }, signal: AbortSignal.timeout(10000),
        });
      }
    } catch (failure) {
      if (failure.name !== "AbortError") setError(failure.message);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <details className="case-batch compare-replay">
      <summary>批量回归</summary>
      <fieldset className="case-batch-selection" disabled={locked}>
        <legend>选择本项目用例</legend>
        {cases.map(({ id, name }) => (
          <label className="checkbox-line" key={id}>
            <input type="checkbox" checked={selected.has(id)} onChange={(event) => toggle(id, event.target.checked)} />
            {name}
          </label>
        ))}
      </fieldset>
      <div className="playground-actions">
        <Button tone="quiet" disabled={locked} onClick={() => setSelected(new Set(allSelected ? [] : cases.map(({ id }) => id)))}>{allSelected ? "取消全选" : "全选"}</Button>
        <Button tone="primary" disabled={locked || !chosen.length} onClick={() => void start(chosen)}>运行所选用例{chosen.length ? `（${chosen.length}）` : ""}</Button>
        {running && <Button onClick={() => active.current?.abort()}>停止批量运行</Button>}
      </div>
      <div className="case-picker">
        <label>批次历史
          <select id="batch-history" disabled={locked || !history.length} value={batchId} onChange={(event) => void loadHistory(event.target.value)}>
            {!history.length && <option value="">暂无批次</option>}
            {history.map((entry) => <option key={entry.batchId} value={entry.batchId}>
              {new Date(entry.createdAt).toLocaleString("zh-CN")} · 完成 {entry.completed}/{entry.total} · {entry.batchId.slice(0, 6)}
            </option>)}
          </select>
        </label>
        <Button disabled={locked} onClick={() => void loadHistory()}>刷新历史</Button>
      </div>
      {error && <p role="alert" className="form-error">{error}</p>}
      {rows.length > 0 && <QualityBoard rows={rows} history={history} batchId={batchId} running={running}
        disabled={locked} selectBatch={(id) => void loadHistory(id)} />}
      {rows.length > 0 && <BatchReport key={batchId} rows={rows} locked={locked} running={running}
        review={(row) => row.saveError ? selectCase(row.id) : void loadHistory(batchId, row.id)} rerun={start} />}
      {detail && <>
        <h3>复查 · {detail.name}</h3>
        <div className="compare-results">
          {detail.baseline ? <RunDetails title="批次基线" run={detail.baseline} sides={detail.sides} /> : <p>运行时无基线</p>}
          <RunDetails title="批次结果" run={detail.current} sides={detail.sides} />
        </div>
      </>}
    </details>
  );
}
