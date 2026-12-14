import { useCallback, useEffect, useRef, useState } from "react";
import { baseUrl } from "../../shared/gatewayApi.js";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Empty, Heading, Panel } from "../../shared/ui/Content.jsx";
import { Field } from "../../shared/ui/Form.jsx";
import {
  buildConversationPayload,
  buildReplayCurl,
  examples,
  formatTurnText,
  isConversationalApi,
  isNearBottom,
  parsePlaygroundJson,
  runModelCall,
} from "./playgroundRequest.js";
import {
  canReplayPlaygroundRequest, captureChatRequest, capturePlaygroundRequest,
  emptyPlaygroundProject, updateChatReply, updateProjectMode,
} from "./playgroundSession.js";
import { GenerationFields, RequestPreview, ResponseDiagnostics, ToolCallInspector } from "./PlaygroundInspectors.jsx";
import { ComparisonCases } from "./ComparisonCases.jsx";

function ThinkingIndicator({ label = "思考中" }) {
  return (
    <div className="thinking-indicator" role="status" aria-live="polite">
      <span className="thinking-orb" aria-hidden="true" />
      <span className="thinking-shimmer">{label}</span>
      <span className="thinking-dots" aria-hidden="true">
        <span />
        <span />
        <span />
      </span>
    </div>
  );
}

function useAutoScroll(trigger, resetKey = 0) {
  const containerRef = useRef(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    stickToBottom.current = true;
    const el = containerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [resetKey]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !stickToBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [trigger]);

  function onScroll() {
    const el = containerRef.current;
    if (!el) return;
    stickToBottom.current = isNearBottom(el);
  }

  return { containerRef, onScroll };
}

export function PlaygroundPage({ state, request, copy, playgroundWorkspace, setPlaygroundWorkspace }) {
  const { projectId, tab, projects: workspaces } = playgroundWorkspace;
  const projects = state.projects.filter(({ active }) => active);
  const project = projects.find(({ id }) => id === projectId);
  const routes = state.routes.filter((route) => !projectId || project?.aliases.includes(route.alias));
  const chatRoutes = routes.filter((route) => isConversationalApi(route.api));
  const availableTabs = { chat: chatRoutes.length > 0, compare: chatRoutes.length >= 2 || Boolean(project), json: true };
  const preferredTab = tab ?? "chat";
  const activeTab = availableTabs[preferredTab] ? preferredTab : "json";
  const workspace = workspaces.get(projectId) ?? emptyPlaygroundProject;
  const updateChat = useCallback((update) => {
    setPlaygroundWorkspace((current) => updateProjectMode(current, projectId, "chat", update));
  }, [projectId, setPlaygroundWorkspace]);
  const updateJson = useCallback((update) => {
    setPlaygroundWorkspace((current) => updateProjectMode(current, projectId, "json", update));
  }, [projectId, setPlaygroundWorkspace]);

  function setTab(value) {
    setPlaygroundWorkspace((current) => ({ ...current, tab: value }));
  }

  if (!state.routes.length && !projects.length) {
    return (
      <>
        <Heading view="playground" />
        <Panel>
          <Empty icon="test" title="暂无可调试的模型" description="创建模型别名后即可发送请求。"
            action={<ViewLink view="routes">前往模型路由</ViewLink>} />
        </Panel>
      </>
    );
  }

  return (
    <>
      <Heading view="playground" action={
        <div className="playground-tabs" role="tablist" aria-label="调试模式">
          <Button tone={activeTab === "chat" ? "primary" : "quiet"} disabled={!availableTabs.chat} onClick={() => setTab("chat")}>多轮对话</Button>
          <Button tone={activeTab === "compare" ? "primary" : "quiet"} disabled={!availableTabs.compare} onClick={() => setTab("compare")}>双模型对比</Button>
          <Button tone={activeTab === "json" ? "primary" : "quiet"} onClick={() => setTab("json")}>高级 JSON</Button>
        </div>
      } />

      <div className="playground-scope panel">
        <Field id="playground-project" label="项目授权范围">
          <select id="playground-project" value={projectId} onChange={(event) => {
            const value = event.target.value;
            setPlaygroundWorkspace((current) => ({ ...current, projectId: value }));
          }}>
            <option value="">全部路由 · 管理员调试</option>
            {projectId && !project && <option value={projectId} disabled>所选项目已停用或删除</option>}
            {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </Field>
      </div>

      {activeTab === "compare" ? (
        <ComparePlayground key={projectId} routes={chatRoutes} apis={state.apis} projectId={project?.id} request={request} copy={copy} />
      ) : !routes.length ? (
        <Panel>
          <Empty icon="test" title="此项目暂无可调试路由" description="请切换项目授权范围，或为该项目授权至少一个模型别名。" />
        </Panel>
      ) : activeTab === "chat" ? (
        <MultiTurnChat key={projectId} routes={chatRoutes} apis={state.apis} projectId={project?.id} request={request}
          chat={workspace.chat} updateChat={updateChat} />
      ) : (
        <JsonPlayground key={projectId} routes={routes} apis={state.apis} projectId={project?.id} request={request}
          draft={workspace.json} updateDraft={updateJson} />
      )}
    </>
  );
}

function MultiTurnChat({ routes, apis, projectId, request, chat, updateChat }) {
  const { alias, system, stream, generation, prompt, turns } = chat;
  const route = routes.find((item) => item.alias === alias) ?? routes[0];
  const pending = turns.some((turn) => turn.pending);
  const [showRawIds, setShowRawIds] = useState(() => new Set());
  const [scrollReset, setScrollReset] = useState(0);
  const [formError, setFormError] = useState("");
  const activeRun = useRef(null);
  const lastTurn = turns[turns.length - 1];
  const threadScroll = useAutoScroll(
    `${turns.length}:${lastTurn?.text ?? ""}:${lastTurn?.raw ?? ""}:${lastTurn?.error ?? ""}:${lastTurn?.pending ?? ""}`,
    scrollReset,
  );

  useEffect(() => () => {
    const run = activeRun.current;
    if (!run) return;
    activeRun.current = null;
    run.controller.abort();
    updateChat((current) => updateChatReply(current, run.id, (turn) => ({
      ...turn, pending: false, error: "已停止生成。", meta: { ...turn.meta, outcome: "stopped" },
    })));
  }, [updateChat]);

  function changeChat(fields) {
    setFormError("");
    updateChat((current) => ({ ...current, ...fields }));
  }

  function toggleRaw(id) {
    setShowRawIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function buildRequest() {
    const content = prompt.trim();
    if (!content) throw new Error("输入消息后即可预览请求。");
    return captureChatRequest(route, projectId, turns, content, { system, stream, generation });
  }

  function sendTurn(event) {
    event?.preventDefault();
    const content = prompt.trim();
    if (!content || pending || activeRun.current || !route) return;
    let snapshot;
    try {
      snapshot = buildRequest();
    } catch (failure) {
      setFormError(failure.message);
      return;
    }
    setFormError("");
    const id = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join("-");
    setScrollReset((n) => n + 1);
    void runTurn(`a-${id}`, snapshot, { id: `u-${id}`, role: "user", content });
  }

  async function runTurn(id, snapshot, userMessage) {
    if (activeRun.current) return;
    if (!userMessage && showRawIds.has(id)) toggleRaw(id);
    const controller = new AbortController();
    const run = { id, controller };
    activeRun.current = run;
    const reply = {
      id, role: "assistant", alias: snapshot.route.alias, snapshot,
      text: "", raw: "", toolCalls: [], meta: null, error: "", pending: true,
    };
    updateChat((current) => userMessage
      ? { ...current, alias: snapshot.route.alias, prompt: "", turns: [...current.turns, userMessage, reply] }
      : updateChatReply(current, id, () => reply));

    try {
      const final = await runModelCall({
        request,
        route: snapshot.route,
        projectId: snapshot.projectId,
        payload: snapshot.payload,
        expectedTargets: snapshot.expectedTargets,
        signal: controller.signal,
        onChunk: (chunk) => {
          if (activeRun.current === run && !controller.signal.aborted) {
            updateChat((current) => updateChatReply(current, id, (turn) => ({ ...turn, ...chunk })));
          }
        },
      });
      if (activeRun.current === run) {
        updateChat((current) => updateChatReply(current, id, (turn) => ({ ...turn, ...final, pending: false })));
      }
    } finally {
      if (activeRun.current === run) activeRun.current = null;
    }
  }

  return (
    <div className="playground-chat-layout">
      <Panel className="chat-config-panel" title="对话配置" action={turns.length > 0 && <Button tone="quiet" disabled={pending} onClick={() => changeChat({ turns: [] })}>清空对话</Button>}>
        <div className="playground-form">
          <Field id="chat-route" label="模型别名">
            <select id="chat-route" value={route?.alias ?? ""} onChange={(e) => changeChat({ alias: e.target.value })} disabled={pending}>
              {routes.map((item) => (
                <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>
              ))}
            </select>
          </Field>
          <Field id="chat-system" label="System Prompt（可选）">
            <textarea id="chat-system" rows={3} value={system} onChange={(e) => changeChat({ system: e.target.value })}
              placeholder="例如：你是一个严谨的技术架构师，请用中文简洁回答。" disabled={pending} />
          </Field>
          <label className="checkbox-line">
            <input type="checkbox" checked={stream} onChange={(e) => changeChat({ stream: e.target.checked })} disabled={pending} />
            流式输出（SSE）
          </label>
          <GenerationFields prefix="chat-generation" apis={[route.api]} values={generation} disabled={pending}
            change={(key, value) => changeChat({ generation: { ...generation, [key]: value } })} />
          <RequestPreview getRequests={() => !prompt.trim() && lastTurn?.snapshot
            ? [{ label: "最近发送的请求", snapshot: lastTurn.snapshot }]
            : [{ snapshot: buildRequest() }]} />
        </div>
      </Panel>

      <Panel className="chat-panel" title="多轮对话">
        <div className="chat-thread" ref={threadScroll.containerRef} onScroll={threadScroll.onScroll}>
          {turns.length === 0 ? (
            <p className="muted chat-empty">输入消息开始多轮对话，支持中途切换模型别名继续上下文。</p>
          ) : (
            turns.map((turn) => {
              const retryable = turn.role === "assistant" && Boolean(turn.error);
              const canRetry = retryable && canReplayPlaygroundRequest(turn.snapshot, projectId, routes);
              const showRaw = showRawIds.has(turn.id);
              const isThinking = turn.role === "assistant" && turn.pending && !turn.text && !turn.error && !showRaw;
              const isStreamingText = turn.role === "assistant" && turn.pending && Boolean(turn.text) && !turn.error && !showRaw;
              return (
                <div key={turn.id} className={`chat-bubble ${turn.role}${turn.pending ? " pending" : ""}`}>
                  <div className="chat-bubble-head">
                    <strong>{turn.role === "user" ? "用户" : turn.alias}</strong>
                    {turn.role === "assistant" && <ResponseDiagnostics meta={turn.meta} />}
                  </div>
                  {turn.error && <p className="form-error" role="alert">{turn.error}</p>}
                  {isThinking ? (
                    <ThinkingIndicator label="思考中" />
                  ) : (turn.text || turn.role === "user" || showRaw || (!turn.error && !turn.toolCalls?.length)) && (
                    <pre className="chat-bubble-body">
                      {formatTurnText(turn, showRaw)}
                      {isStreamingText && <span className="stream-cursor" aria-hidden="true" />}
                    </pre>
                  )}
                  <ToolCallInspector calls={turn.toolCalls} />
                  {turn.role === "assistant" && (turn.raw || retryable) && !turn.pending && (
                    <div className="chat-bubble-foot">
                      {retryable && (canRetry ? (
                        <button type="button" className="link-btn" disabled={pending} onClick={() => void runTurn(turn.id, turn.snapshot)}>
                          重试此轮
                        </button>
                      ) : <small className="muted">原路由已变更或不可用</small>)}
                      {turn.raw && <button type="button" className="link-btn" onClick={() => toggleRaw(turn.id)}>
                        {showRawIds.has(turn.id) ? "查看文本" : "查看原始响应"}
                      </button>}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        <form className="chat-composer" onSubmit={sendTurn}>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => changeChat({ prompt: e.target.value })}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void sendTurn(e);
            }}
            placeholder="输入对话消息（Ctrl + Enter 发送）"
            maxLength={6000}
            disabled={pending}
          />
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={pending || !prompt.trim()}>发送</Button>
            {pending && <Button onClick={() => activeRun.current?.controller.abort()}>停止生成</Button>}
          </div>
        </form>
      </Panel>
    </div>
  );
}

function ReplayCurl({ snapshot, copy }) {
  const command = buildReplayCurl(baseUrl, snapshot);
  return (
    <details className="compare-replay">
      <summary>复现请求</summary>
      <p className="muted">Bash 命令。将 <code>&lt;PROJECT_API_KEY&gt;</code> 替换为有权调用此别名的项目密钥。</p>
      <pre><code>{command}</code></pre>
      <Button tone="quiet" onClick={() => copy(command)}>复制 cURL</Button>
    </details>
  );
}

function ComparePlayground({ routes, apis, projectId, request, copy }) {
  const canCompare = routes.length >= 2;
  const [aliasA, setAliasA] = useState(routes[0]?.alias ?? "");
  const [aliasB, setAliasB] = useState(routes[1]?.alias ?? routes[0]?.alias ?? "");
  const routeA = routes.find((r) => r.alias === aliasA) ?? routes[0];
  const routeB = routes.find((r) => r.alias === aliasB) ?? routes[1] ?? routes[0];
  const [system, setSystem] = useState("");
  const [prompt, setPrompt] = useState("");
  const [stream, setStream] = useState(true);
  const [generation, setGeneration] = useState({});
  const [formError, setFormError] = useState("");
  const [results, setResults] = useState({ a: null, b: null });
  const pending = Boolean(results.a?.pending || results.b?.pending);
  const [batchRunning, setBatchRunning] = useState(false);
  const batchLock = useRef(false);
  const locked = pending || batchRunning;
  const controllers = useRef(new Map());
  const scrollA = useAutoScroll(results.a?.text || results.a?.raw, results.a?.attempt);
  const scrollB = useAutoScroll(results.b?.text || results.b?.raw, results.b?.attempt);

  useEffect(() => {
    const active = controllers.current;
    return () => {
      active.forEach((controller) => controller.abort());
      active.clear();
    };
  }, []);

  function changeBatchRunning(value) {
    batchLock.current = value;
    setBatchRunning(value);
  }

  async function runSide(slot, snapshot, batchSignal) {
    const active = controllers.current;
    if (active.has(slot)) return;
    const controller = new AbortController();
    const signal = batchSignal ? AbortSignal.any([controller.signal, batchSignal]) : controller.signal;
    active.set(slot, controller);
    setResults((prev) => ({
      ...prev,
      [slot]: { snapshot, attempt: (prev[slot]?.attempt ?? 0) + 1, text: "", raw: "", toolCalls: [], meta: null, error: "", pending: true },
    }));
    function updateSide(fields) {
      if (active.get(slot) !== controller) return;
      setResults((prev) => ({ ...prev, [slot]: { ...prev[slot], ...fields } }));
    }

    try {
      const final = await runModelCall({
        request,
        ...snapshot,
        signal,
        onChunk: (chunk) => {
          if (!signal.aborted) updateSide(chunk);
        },
      });
      if (active.get(slot) !== controller) return null;
      updateSide({ ...final, pending: false });
      return final;
    } finally {
      if (active.get(slot) === controller) active.delete(slot);
    }
  }

  function buildRequests() {
    const content = prompt.trim();
    if (!content) throw new Error("输入对比 Prompt 后即可预览请求。");
    const history = [{ role: "user", content }];
    return [["a", routeA], ["b", routeB]].map(([slot, route]) => ({
      slot,
      label: `模型 ${slot.toUpperCase()} · ${route.alias}`,
      snapshot: capturePlaygroundRequest(route, projectId, buildConversationPayload(route.api, history, { system, stream, generation })),
    }));
  }

  function runCompare(event) {
    event.preventDefault();
    if (!prompt.trim() || controllers.current.size || batchLock.current) return;
    setFormError("");
    try {
      for (const { slot, snapshot } of buildRequests()) void runSide(slot, snapshot);
    } catch (failure) {
      setFormError(failure.message);
    }
  }

  async function runSaved(sides, signal) {
    signal?.throwIfAborted();
    if (controllers.current.size) throw new Error("请等当前对比结束后再运行用例。");
    const snapshots = ["a", "b"].map((slot) => {
      const saved = sides[slot];
      const route = routes.find((item) => item.alias === saved.model && item.api === saved.api);
      if (!route) throw new Error(`模型别名「${saved.model}」的接口或项目授权已变化。`);
      return [slot, capturePlaygroundRequest(route, projectId, saved.payload)];
    });
    const results = await Promise.all(snapshots.map(async ([slot, snapshot]) => [slot, await runSide(slot, snapshot, signal)]));
    return Object.fromEntries(results);
  }

  return (
    <div className="compare-layout">
      {canCompare ? <Panel title="双模型并行对比">
        <form className="playground-form" onSubmit={runCompare}>
          <div className="compare-selectors">
            <Field id="compare-a" label="模型 A">
              <select id="compare-a" value={routeA?.alias ?? ""} onChange={(e) => setAliasA(e.target.value)} disabled={locked}>
                {routes.map((item) => <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>)}
              </select>
            </Field>
            <Field id="compare-b" label="模型 B">
              <select id="compare-b" value={routeB?.alias ?? ""} onChange={(e) => setAliasB(e.target.value)} disabled={locked}>
                {routes.map((item) => <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>)}
              </select>
            </Field>
          </div>
          <Field id="compare-system" label="共用 System Prompt（可选）">
            <input id="compare-system" value={system} onChange={(e) => setSystem(e.target.value)} placeholder="留空表示不设置" disabled={locked} />
          </Field>
          <Field id="compare-prompt" label="对比 Prompt">
            <textarea id="compare-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入同一条提示词，同时发送给模型 A 与模型 B 对比效果、首字延迟和耗时…" required maxLength={6000} disabled={locked} />
          </Field>
          <GenerationFields prefix="compare-generation" apis={[routeA.api, routeB.api]} values={generation} disabled={locked}
            change={(key, value) => {
              setFormError("");
              setGeneration((previous) => ({ ...previous, [key]: value }));
            }} />
          <RequestPreview getRequests={buildRequests} />
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={locked || !prompt.trim()}>并行发送对比</Button>
            {pending && !batchRunning && <Button onClick={() => controllers.current.forEach((controller) => controller.abort())}>全部停止</Button>}
            <label className="checkbox-line filter-checkbox">
              <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} disabled={locked} />
              流式输出
            </label>
          </div>
        </form>
      </Panel> : <Panel title="双模型并行对比" action={pending && !batchRunning && <Button onClick={() => controllers.current.forEach((controller) => controller.abort())}>全部停止</Button>}>
        <p className="compare-pad muted">项目有两个可调试的对话模型时，可以新建对比。</p>
      </Panel>}

      {(canCompare || results.a || results.b) && <div className="compare-results">
        {[
          { key: "a", label: `模型 A · ${results.a?.snapshot.route.alias ?? routeA?.alias ?? "—"}`, data: results.a, scroll: scrollA },
          { key: "b", label: `模型 B · ${results.b?.snapshot.route.alias ?? routeB?.alias ?? "—"}`, data: results.b, scroll: scrollB },
        ].map(({ key, label, data, scroll }) => (
          <Panel key={key} title={label} action={<ResponseDiagnostics meta={data?.meta} />}>
            {data?.error && <p className="form-error compare-pad" role="alert">{data.error}</p>}
            {(!data?.toolCalls?.length || data.text) && (!data?.error || data.text || data.raw) && (
              data && data.pending && !data.text && !data.error ? (
                <div className="playground-output" ref={scroll.containerRef} onScroll={scroll.onScroll}>
                  <ThinkingIndicator label="等待首字返回" />
                </div>
              ) : (
                <pre className="playground-output" ref={scroll.containerRef} onScroll={scroll.onScroll}>
                  {data ? (data.text || data.raw) : "发送对比后在此展示结果"}
                  {data?.pending && data?.text && !data?.error && <span className="stream-cursor" aria-hidden="true" />}
                </pre>
              )
            )}
            <ToolCallInspector calls={data?.toolCalls} className="compare-pad" />
            {data && !data.pending && (
              <div className="compare-pad compare-result-actions">
                {data.error && (canReplayPlaygroundRequest(data.snapshot, projectId, routes) ? (
                  <Button disabled={batchRunning} onClick={() => {
                    if (!batchLock.current) void runSide(key, data.snapshot);
                  }}>重试此侧</Button>
                ) : <small className="muted">原路由已变更或不可用</small>)}
                <ReplayCurl snapshot={data.snapshot} copy={copy} />
              </div>
            )}
          </Panel>
        ))}
      </div>}
      {projectId ? <ComparisonCases projectId={projectId} request={request} disabled={pending}
        canSave={canCompare && Boolean(prompt.trim())} buildRequests={buildRequests} runSaved={runSaved}
        batchRunning={batchRunning} setBatchRunning={changeBatchRunning} />
        : <p className="muted">选择项目后即可保存对比用例。</p>}
    </div>
  );
}

function JsonPlayground({ routes, apis, projectId, request, draft, updateDraft }) {
  const route = routes.find((item) => item.alias === draft.alias) ?? routes[0];
  const draftKey = `${route.api}:${route.alias}`;
  const source = draft.drafts.get(draftKey) ?? examples(route.api);
  const [error, setError] = useState("");
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState("");
  const [meta, setMeta] = useState(null);
  const [toolCalls, setToolCalls] = useState([]);
  const [pending, setPending] = useState(false);
  const [scrollReset, setScrollReset] = useState(0);
  const activeRequest = useRef(null);
  const outputScroll = useAutoScroll(output, scrollReset);

  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    setError("");
  }, [draftKey]);

  function setSource(value) {
    updateDraft((current) => {
      const drafts = new Map(current.drafts);
      drafts.set(draftKey, value);
      return { ...current, alias: route.alias, drafts };
    });
  }

  function buildRequest() {
    return { route, projectId, payload: parsePlaygroundJson(source) };
  }

  async function submit(event) {
    event.preventDefault();
    setError("");
    let snapshot;
    try {
      snapshot = buildRequest();
    } catch (failure) {
      setError(failure.message);
      return;
    }

    const controller = new AbortController();
    activeRequest.current = controller;
    setPending(true);
    setScrollReset((n) => n + 1);
    setStatus("等待上游响应…");
    setOutput("");
    setMeta(null);
    setToolCalls([]);
    try {
      const final = await runModelCall({
        request,
        ...snapshot,
        signal: controller.signal,
        onChunk: (chunk) => {
          setStatus(chunk.error || "SSE 接收中…");
          setOutput(chunk.raw);
          setMeta(chunk.meta);
          setToolCalls(chunk.toolCalls);
        },
      });
      setStatus(final.error || (snapshot.payload.stream === true ? "SSE 接收完成" : "JSON 响应"));
      setOutput(final.raw);
      setMeta(final.meta);
      setToolCalls(final.toolCalls);
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  const supportsTools = isConversationalApi(route.api);

  return (
    <div className="playground-grid">
      <Panel title="高级 JSON 请求">
        <form className="playground-form playground-request" onSubmit={submit}>
          <Field id="json-route" label="模型别名">
            <select id="json-route" value={route.alias} onChange={(e) => {
              const alias = e.target.value;
              updateDraft((current) => ({ ...current, alias }));
            }} disabled={pending}>
              {routes.map((model) => (
                <option key={model.alias} value={model.alias}>{model.alias} · {apis[model.api]}</option>
              ))}
            </select>
          </Field>
          <Field id="playground-json" label="请求 JSON" hint="模型由上方别名决定。可在 JSON 中设置 stream、tools 等参数。">
            <textarea id="playground-json" className="playground-json" name="json" rows={12}
              required disabled={pending} spellCheck={false} value={source} onChange={(event) => setSource(event.target.value)} />
          </Field>
          <RequestPreview getRequests={() => [{ snapshot: buildRequest() }]} />
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={pending}>发送请求</Button>
            {supportsTools && <Button disabled={pending} onClick={() => setSource(examples(route.api, true))}>填入工具调用示例</Button>}
            {pending && <Button onClick={() => activeRequest.current?.abort()}>停止接收</Button>}
          </div>
        </form>
      </Panel>
      <Panel title="原始响应" action={<ResponseDiagnostics meta={meta} />}>
        <p className="playground-status" role="status">{status || "等待发送请求"}</p>
        <ToolCallInspector calls={toolCalls} className="compare-pad" />
        <pre className="playground-output" ref={outputScroll.containerRef} onScroll={outputScroll.onScroll}>{output}</pre>
      </Panel>
    </div>
  );
}
