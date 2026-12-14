import { useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Badge, Panel } from "../../shared/ui/Content.jsx";
import { Field } from "../../shared/ui/Form.jsx";
import { ResponseDiagnostics } from "./PlaygroundInspectors.jsx";
import { ComparisonBatch } from "./ComparisonBatch.jsx";
import { checkResponse, compareCaseRuns, thresholds } from "./playgroundBatch.ts";

const SLOTS = ["a", "b"];
const MAX_ANSWER_LENGTH = 16_000;
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });

function RuleForm({ rules, disabled, save }) {
  const [saved, setSaved] = useState(false);
  const fields = [
    ["keyword", "回答包含关键词", "例如 上海"],
    ["jsonPath", "JSON 字段路径", "例如 items.0.name"],
    ["expected", "期望值（可选）", '例如 "上海"、42、true'],
    ["tool", "工具函数名", "例如 lookup_city"],
  ];
  function submit(event) {
    event.preventDefault();
    const values = {};
    for (const [key, value] of new FormData(event.currentTarget)) {
      if (value.trim()) values[key] = Object.hasOwn(thresholds, key) ? Number(value) : value.trim();
    }
    save(values, () => setSaved(true));
  }
  return (
    <details className="compare-replay">
      <summary>断言与性能阈值 · 已启用 {Object.keys(rules).filter((key) => key !== "expected").length} 项</summary>
      <form onSubmit={submit} onChange={() => setSaved(false)}>
        <p className="muted">两侧分别检查，留空即关闭。JSON 期望值留空时仅检查字段是否存在。</p>
        <div className="case-save">
          {fields.map(([key, label, placeholder]) => (
            <Field key={key} id={"rule-" + key} label={label}>
              <input id={"rule-" + key} name={key} defaultValue={rules[key]} disabled={disabled} maxLength={200} placeholder={placeholder} />
            </Field>
          ))}
        </div>
        <p className="muted">相对成功基线的增幅上限。缺失数据或基线值为零时跳过。</p>
        <div className="case-save">
          {Object.entries(thresholds).map(([key, title]) => (
            <Field key={key} id={"rule-" + key} label={title + "（%）"}>
              <input id={"rule-" + key} name={key} defaultValue={rules[key]} disabled={disabled} type="number" min="0" max="100000" step="1" />
            </Field>
          ))}
          <Button type="submit" disabled={disabled}>保存规则</Button>
          {saved && <span role="status">规则已保存</span>}
        </div>
      </form>
    </details>
  );
}

function RunDetails({ title, run, sides }) {
  return (
    <section className="case-run">
      <div className="case-run-heading">
        <strong>{title}</strong>
        {run?.verdict && <Badge tone={run.verdict === "passed" ? "green" : "red"}>{run.verdict === "passed" ? "通过" : "失败"}</Badge>}
      </div>
      {!run ? <p className="muted">{title === "基线" ? "可将最近一次运行设为基线。" : "运行此用例后将在此显示结果。"}</p> : (
        <>
          <small className="muted">{dateFormat.format(run.createdAt)}</small>
          {SLOTS.map((slot) => {
            const result = run.results[slot];
            return (
              <div className="case-run-side" key={slot}>
                <strong>模型 {slot.toUpperCase()} · {sides[slot].model}</strong>
                <ResponseDiagnostics meta={result.meta} />
                {result.meta.checks?.map(({ label, status }) => (
                  <span key={label} className={status === "fail" ? "form-error" : "muted"}>
                    {{ pass: "通过", fail: "未通过", skip: "跳过" }[status]} · {label}
                  </span>
                ))}
                {result.error && <p className="form-error">{result.error}</p>}
                <pre>{result.text || "无文本回答"}</pre>
                {result.truncated && <small className="muted">回答已截断。</small>}
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}

function runRecord(results, { rules = {}, baseline }) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id, results: Object.fromEntries(SLOTS.map((slot) => {
    const { text = "", error, meta } = results[slot];
    const checks = checkResponse(rules, results[slot], baseline?.results[slot].meta);
    return [slot, { text: text.slice(0, MAX_ANSWER_LENGTH), truncated: text.length > MAX_ANSWER_LENGTH, error, meta: { ...meta, checks } }];
  })) };
}

export function ComparisonCases({ projectId, request, disabled, canSave, buildRequests, runSaved, batchRunning, setBatchRunning }) {
  const path = `/projects/${encodeURIComponent(projectId)}/playground-cases`;
  const [cases, setCases] = useState(null);
  const [caseId, setCaseId] = useState("");
  const [detail, setDetail] = useState(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unsaved, setUnsaved] = useState(() => new Map());
  const activeAction = useRef(null);
  const detailId = detail?.id;
  const selected = detailId === caseId ? detail : null;
  const selectedPath = `${path}/${caseId}`;
  const pendingSave = unsaved.get(caseId);
  const locked = disabled || busy || batchRunning;

  useEffect(() => () => activeAction.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    request(path, { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      setCases(data.cases);
      setCaseId((previous) => previous || data.cases[0]?.id || "");
    }, (failure) => {
      if (controller.signal.aborted) return;
      setCases([]);
      setError(failure.message);
    });
    return () => controller.abort();
  }, [path, request]);

  useEffect(() => {
    if (!caseId || detailId === caseId) return;
    const controller = new AbortController();
    request(selectedPath, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setDetail(data);
    }, (failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [caseId, detailId, selectedPath, request]);

  async function action(operation) {
    if (activeAction.current) return;
    const controller = new AbortController();
    activeAction.current = controller;
    setBusy(true);
    setError("");
    try {
      await operation(controller.signal);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      activeAction.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function saveCase(event) {
    event.preventDefault();
    if (!name.trim() || locked || !canSave) return;
    void action(async (signal) => {
      const sides = Object.fromEntries(buildRequests().map(({ slot, snapshot }) => [slot, {
        model: snapshot.route.alias, api: snapshot.route.api, payload: snapshot.payload,
      }]));
      const saved = await request(path, { method: "POST", data: { name, sides }, signal });
      if (signal.aborted) return;
      setCases((previous) => [{ id: saved.id, name: saved.name, createdAt: saved.createdAt }, ...(previous ?? [])]);
      setCaseId(saved.id);
      setDetail(saved);
      setName("");
    });
  }

  function updateUnsaved(record, id = caseId) {
    setUnsaved((previous) => {
      const records = new Map(previous);
      if (record) records.set(id, record);
      else records.delete(id);
      return records;
    });
  }

  async function saveRun(record, signal, id = caseId) {
    const data = await request(`${path}/${id}/runs`, { method: "POST", data: record, signal });
    if (signal.aborted) return data;
    if (caseId === id) setDetail(data);
    updateUnsaved(null, id);
    return data;
  }

  function startRun() {
    void action(async (signal) => {
      const results = await runSaved(selected.sides, signal);
      if (signal.aborted || !results.a || !results.b) return;
      const record = runRecord(results, selected);
      updateUnsaved(record);
      await saveRun(record, signal);
    });
  }

  async function runBatchCase(item, signal) {
    const unsavedRun = unsaved.get(item.id);
    if (unsavedRun) await saveRun(unsavedRun, signal, item.id);
    const entry = await request(`${path}/${item.id}`, { signal });
    if (signal.aborted) return null;
    const results = await runSaved(entry.sides, signal);
    if (signal.aborted || !results.a || !results.b) return null;
    const record = { ...runRecord(results, item), batchId: item.batchId };
    updateUnsaved(record, item.id);
    try {
      // A stop request can cancel model calls. Finish saving runs that already completed.
      const saved = await saveRun(record, AbortSignal.timeout(10_000), item.id);
      return { current: saved.recorded, comparison: compareCaseRuns(item.baseline, saved.recorded) };
    } catch (failure) {
      return { comparison: compareCaseRuns(item.baseline, record), saveError: `未能保存运行结果。${failure.message}` };
    }
  }

  function selectCase(id) {
    setError("");
    if (caseId === id) return;
    setDetail(null);
    setCaseId(id);
  }

  function review(data) {
    void action(async (signal) => {
      const updated = await request(`${selectedPath}/runs/${selected.latest.id}`, { method: "PATCH", data, signal });
      if (!signal.aborted) setDetail(updated);
    });
  }

  return (
    <Panel title="A/B 回归用例">
      <div className="playground-form">
        <details className="compare-replay">
          <summary>保存当前对比为用例</summary>
          <form className="case-save" onSubmit={saveCase}>
            <Field id="compare-case-name" label="用例名称">
              <input id="compare-case-name" value={name} maxLength={80} required disabled={locked} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Button type="submit" disabled={locked || cases === null || !name.trim() || !canSave}>保存用例</Button>
          </form>
        </details>
        {cases?.length > 0 && (
          <div className="case-picker">
            <Field id="compare-case" label="项目用例">
              <select id="compare-case" value={caseId} disabled={locked} onChange={(event) => selectCase(event.target.value)}>
                {cases.map(({ id, name: title }) => <option value={id} key={id}>{title}</option>)}
              </select>
            </Field>
            {pendingSave ? <Button disabled={locked} onClick={() => void action((signal) => saveRun(pendingSave, signal))}>重试保存本次结果</Button>
              : <Button tone="primary" disabled={locked || !selected} onClick={startRun}>{busy && disabled ? "正在运行用例…" : "运行用例"}</Button>}
          </div>
        )}
        {cases === null && <p role="status" className="muted">正在读取项目用例…</p>}
        {cases?.length === 0 && !error && <p className="muted">此项目暂无用例。</p>}
        {error && <p role="alert" className="form-error">{error}</p>}
        {selected && (
          <>
            <RuleForm key={caseId} rules={selected.rules ?? {}} disabled={locked} save={(data, done) => void action(async (signal) => {
              const updated = await request(selectedPath, { method: "PATCH", data, signal });
              if (!signal.aborted) {
                setDetail(updated);
                done();
              }
            })} />
            <div className="compare-results">
              <RunDetails title="基线" run={selected.baseline} sides={selected.sides} />
              <RunDetails title="最近运行" run={selected.latest} sides={selected.sides} />
            </div>
            {selected.latest && <div className="playground-actions">
              <Button disabled={locked || selected.latest.baseline} onClick={() => review({ baseline: true })}>将最近运行设为基线</Button>
              <Button disabled={locked || selected.latest.verdict === "passed"} onClick={() => review({ verdict: "passed" })}>标记通过</Button>
              <Button disabled={locked || selected.latest.verdict === "failed"} onClick={() => review({ verdict: "failed" })}>标记失败</Button>
            </div>}
          </>
        )}
        {cases?.length > 0 && <ComparisonBatch cases={cases} disabled={disabled || busy} running={batchRunning}
          path={path + "/batches"} request={request} RunDetails={RunDetails}
          setRunning={setBatchRunning} runCase={runBatchCase} selectCase={selectCase} />}
      </div>
    </Panel>
  );
}
