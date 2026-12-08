import { useEffect, useRef, useState } from "react";
import { numberFormat } from "../../shared/format.js";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel } from "../../shared/ui/Content.jsx";
import { Field } from "../../shared/ui/Form.jsx";
import {
  buildConversationPayload,
  examples,
  extractAssistantReply,
  isConversationalApi,
  readPayload,
  readStream,
} from "./playgroundRequest.js";

function UsagePills({ meta }) {
  if (!meta) return null;
  const { duration, ttft, usage, fallback } = meta;
  return (
    <div className="playground-pills">
      {duration !== null && duration !== undefined && <Badge tone="mono">{numberFormat.format(duration)} ms</Badge>}
      {ttft !== null && ttft !== undefined && <Badge tone="mono">首字 {numberFormat.format(ttft)} ms</Badge>}
      {usage?.total !== null && usage?.total !== undefined && (
        <Badge tone="mono">
          {numberFormat.format(usage.total)} tok
          {usage.input !== null && usage.output !== null ? ` (${usage.input}/${usage.output})` : ""}
        </Badge>
      )}
      {fallback && <Badge tone="amber">备选切换</Badge>}
    </div>
  );
}

async function runModelCall({ request, route, projectId, payload, signal, onChunk }) {
  const startedAt = performance.now();
  const isStream = payload.stream === true;
  const result = await request("/playground", {
    method: "POST",
    data: { model: route.alias, api: route.api, payload, projectId },
    signal,
    stream: isStream,
  });

  if (isStream) {
    const fallback = result.headers.get("X-Gateway-Fallback") === "1";
    const final = await readStream(result, (progress) => {
      onChunk?.({
        text: progress.text || progress.raw,
        raw: progress.raw,
        meta: {
          duration: Math.round(performance.now() - startedAt),
          ttft: progress.ttft,
          usage: progress.usage,
          fallback,
        },
      });
    });
    return {
      text: final.text || final.raw,
      raw: final.raw,
      meta: {
        duration: Math.round(performance.now() - startedAt),
        ttft: final.ttft,
        usage: final.usage,
        fallback,
      },
    };
  }

  const parsed = extractAssistantReply(route.api, result);
  return {
    text: parsed.text,
    raw: parsed.raw,
    meta: {
      duration: Math.round(performance.now() - startedAt),
      ttft: null,
      usage: parsed.usage,
      fallback: false,
    },
  };
}

export function PlaygroundPage({ state, request }) {
  const projects = state.projects.filter(({ active }) => active);
  const [projectId, setProjectId] = useState("");
  const project = projects.find(({ id }) => id === projectId);
  const routes = state.routes.filter((route) => !projectId || project?.aliases.includes(route.alias));
  const chatRoutes = routes.filter((route) => isConversationalApi(route.api));
  const [tab, setTab] = useState(() => (chatRoutes.length > 0 ? "chat" : "json"));

  if (!state.routes.length) {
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
          <Button tone={tab === "chat" ? "primary" : "quiet"} disabled={!chatRoutes.length} onClick={() => setTab("chat")}>多轮对话</Button>
          <Button tone={tab === "compare" ? "primary" : "quiet"} disabled={chatRoutes.length < 2} onClick={() => setTab("compare")}>双模型对比</Button>
          <Button tone={tab === "json" ? "primary" : "quiet"} onClick={() => setTab("json")}>高级 JSON</Button>
        </div>
      } />

      <div className="playground-scope panel">
        <Field id="playground-project" label="项目授权范围">
          <select id="playground-project" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">全部路由 · 管理员调试</option>
            {projectId && !project && <option value={projectId} disabled>所选项目已停用或删除</option>}
            {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </Field>
      </div>

      {!routes.length ? (
        <Panel>
          <Empty icon="test" title="此项目暂无可调试路由" description="请切换项目授权范围，或为该项目授权至少一个模型别名。" />
        </Panel>
      ) : tab === "chat" && chatRoutes.length > 0 ? (
        <MultiTurnChat routes={chatRoutes} apis={state.apis} projectId={project?.id} request={request} />
      ) : tab === "compare" && chatRoutes.length >= 2 ? (
        <ComparePlayground routes={chatRoutes} apis={state.apis} projectId={project?.id} request={request} />
      ) : (
        <JsonPlayground routes={routes} apis={state.apis} projectId={project?.id} request={request} />
      )}
    </>
  );
}

function MultiTurnChat({ routes, apis, projectId, request }) {
  const [alias, setAlias] = useState(routes[0]?.alias ?? "");
  const route = routes.find((item) => item.alias === alias) ?? routes[0];
  const [system, setSystem] = useState("");
  const [stream, setStream] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [turns, setTurns] = useState([]);
  const [pending, setPending] = useState(false);
  const [showRawIds, setShowRawIds] = useState(() => new Set());
  const activeController = useRef(null);

  useEffect(() => () => activeController.current?.abort(), []);

  function toggleRaw(id) {
    setShowRawIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function sendTurn(event) {
    event?.preventDefault();
    const content = prompt.trim();
    if (!content || pending || !route) return;

    const userMsg = { id: `u-${Date.now()}`, role: "user", content };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantPlaceholder = { id: assistantId, role: "assistant", alias: route.alias, text: "", raw: "", meta: null, error: "", pending: true };
    const history = [...turns.filter((t) => !t.error && (t.role === "user" || t.text)).map((t) => ({ role: t.role, content: t.role === "user" ? t.content : t.text })), { role: "user", content }];

    setTurns((prev) => [...prev, userMsg, assistantPlaceholder]);
    setPrompt("");
    setPending(true);

    const controller = new AbortController();
    activeController.current = controller;

    try {
      const payload = buildConversationPayload(route.api, history, { system, stream });
      const final = await runModelCall({
        request,
        route,
        projectId,
        payload,
        signal: controller.signal,
        onChunk: (chunk) => {
          setTurns((prev) => prev.map((item) => (item.id === assistantId ? { ...item, ...chunk } : item)));
        },
      });
      setTurns((prev) => prev.map((item) => (item.id === assistantId ? { ...item, ...final, pending: false } : item)));
    } catch (error) {
      const message = controller.signal.aborted ? "已停止生成" : error.message;
      setTurns((prev) => prev.map((item) => (item.id === assistantId ? { ...item, error: message, pending: false } : item)));
    } finally {
      if (activeController.current === controller) {
        activeController.current = null;
        setPending(false);
      }
    }
  }

  return (
    <div className="playground-chat-layout">
      <Panel title="对话配置" action={turns.length > 0 && <Button tone="quiet" disabled={pending} onClick={() => setTurns([])}>清空对话</Button>}>
        <div className="playground-form">
          <Field id="chat-route" label="模型别名">
            <select id="chat-route" value={route?.alias ?? ""} onChange={(e) => setAlias(e.target.value)} disabled={pending}>
              {routes.map((item) => (
                <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>
              ))}
            </select>
          </Field>
          <Field id="chat-system" label="System Prompt（可选）">
            <textarea id="chat-system" rows={3} value={system} onChange={(e) => setSystem(e.target.value)}
              placeholder="例如：你是一个严谨的技术架构师，请用中文简洁回答。" disabled={pending} />
          </Field>
          <label className="checkbox-line">
            <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} disabled={pending} />
            流式输出（SSE）
          </label>
        </div>
      </Panel>

      <Panel title="多轮对话">
        <div className="chat-thread">
          {turns.length === 0 ? (
            <p className="muted chat-empty">输入消息开始多轮对话，支持中途切换模型别名继续上下文。</p>
          ) : (
            turns.map((turn) => (
              <div key={turn.id} className={`chat-bubble ${turn.role}`}>
                <div className="chat-bubble-head">
                  <strong>{turn.role === "user" ? "用户" : turn.alias}</strong>
                  {turn.role === "assistant" && <UsagePills meta={turn.meta} />}
                </div>
                {turn.error ? (
                  <p className="form-error">{turn.error}</p>
                ) : (
                  <pre className="chat-bubble-body">
                    {showRawIds.has(turn.id) ? (turn.raw || turn.text) : (turn.text || (turn.pending ? "思考中…" : ""))}
                  </pre>
                )}
                {turn.role === "assistant" && turn.raw && !turn.pending && (
                  <div className="chat-bubble-foot">
                    <button type="button" className="link-btn" onClick={() => toggleRaw(turn.id)}>
                      {showRawIds.has(turn.id) ? "查看文本" : "查看原始响应"}
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
        <form className="chat-composer" onSubmit={sendTurn}>
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void sendTurn(e);
            }}
            placeholder="输入对话消息（Ctrl + Enter 发送）"
            maxLength={6000}
            disabled={pending}
          />
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={pending || !prompt.trim()}>发送</Button>
            {pending && <Button onClick={() => activeController.current?.abort()}>停止生成</Button>}
          </div>
        </form>
      </Panel>
    </div>
  );
}

function ComparePlayground({ routes, apis, projectId, request }) {
  const [aliasA, setAliasA] = useState(routes[0]?.alias ?? "");
  const [aliasB, setAliasB] = useState(routes[1]?.alias ?? routes[0]?.alias ?? "");
  const routeA = routes.find((r) => r.alias === aliasA) ?? routes[0];
  const routeB = routes.find((r) => r.alias === aliasB) ?? routes[1] ?? routes[0];
  const [system, setSystem] = useState("");
  const [prompt, setPrompt] = useState("");
  const [stream, setStream] = useState(true);
  const [pending, setPending] = useState(false);
  const [results, setResults] = useState({ a: null, b: null });
  const controllers = useRef([]);

  useEffect(() => () => controllers.current.forEach((c) => c.abort()), []);

  async function runCompare(event) {
    event.preventDefault();
    const content = prompt.trim();
    if (!content || pending) return;

    const cA = new AbortController();
    const cB = new AbortController();
    controllers.current = [cA, cB];
    setPending(true);
    setResults({
      a: { alias: routeA.alias, text: "", meta: null, error: "", pending: true },
      b: { alias: routeB.alias, text: "", meta: null, error: "", pending: true },
    });

    const runSide = async (slot, route, controller) => {
      try {
        const payload = buildConversationPayload(route.api, [{ role: "user", content }], { system, stream });
        const final = await runModelCall({
          request,
          route,
          projectId,
          payload,
          signal: controller.signal,
          onChunk: (chunk) => {
            setResults((prev) => ({ ...prev, [slot]: { ...prev[slot], ...chunk } }));
          },
        });
        setResults((prev) => ({ ...prev, [slot]: { ...prev[slot], ...final, pending: false } }));
      } catch (error) {
        const msg = controller.signal.aborted ? "已停止生成" : error.message;
        setResults((prev) => ({ ...prev, [slot]: { ...prev[slot], error: msg, pending: false } }));
      }
    };

    await Promise.allSettled([runSide("a", routeA, cA), runSide("b", routeB, cB)]);
    controllers.current = [];
    setPending(false);
  }

  return (
    <div className="compare-layout">
      <Panel title="双模型并行对比">
        <form className="playground-form" onSubmit={runCompare}>
          <div className="compare-selectors">
            <Field id="compare-a" label="模型 A">
              <select id="compare-a" value={routeA?.alias ?? ""} onChange={(e) => setAliasA(e.target.value)} disabled={pending}>
                {routes.map((item) => <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>)}
              </select>
            </Field>
            <Field id="compare-b" label="模型 B">
              <select id="compare-b" value={routeB?.alias ?? ""} onChange={(e) => setAliasB(e.target.value)} disabled={pending}>
                {routes.map((item) => <option key={item.alias} value={item.alias}>{item.alias} · {apis[item.api]}</option>)}
              </select>
            </Field>
          </div>
          <Field id="compare-system" label="共用 System Prompt（可选）">
            <input id="compare-system" value={system} onChange={(e) => setSystem(e.target.value)} placeholder="留空表示不设置" disabled={pending} />
          </Field>
          <Field id="compare-prompt" label="对比 Prompt">
            <textarea id="compare-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入同一条提示词，同时发送给模型 A 与模型 B 对比效果、首字延迟和耗时…" required maxLength={6000} disabled={pending} />
          </Field>
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={pending || !prompt.trim()}>并行发送对比</Button>
            {pending && <Button onClick={() => controllers.current.forEach((c) => c.abort())}>全部停止</Button>}
            <label className="checkbox-line filter-checkbox">
              <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} disabled={pending} />
              流式输出
            </label>
          </div>
        </form>
      </Panel>

      <div className="compare-results">
        {[
          { label: `模型 A · ${results.a?.alias ?? routeA?.alias}`, data: results.a },
          { label: `模型 B · ${results.b?.alias ?? routeB?.alias}`, data: results.b },
        ].map(({ label, data }) => (
          <Panel key={label} title={label} action={<UsagePills meta={data?.meta} />}>
            {data?.error ? (
              <p className="form-error compare-pad">{data.error}</p>
            ) : (
              <pre className="playground-output">{data ? (data.text || (data.pending ? "等待首字返回…" : "")) : "发送对比后在此展示结果"}</pre>
            )}
          </Panel>
        ))}
      </div>
    </div>
  );
}

function JsonPlayground({ routes, apis, projectId, request }) {
  const [alias, setAlias] = useState(routes[0]?.alias ?? "");
  const route = routes.find((item) => item.alias === alias) ?? routes[0];
  const [source, setSource] = useState(() => examples(route.api));
  const [error, setError] = useState("");
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState("");
  const [meta, setMeta] = useState(null);
  const [pending, setPending] = useState(false);
  const activeRequest = useRef(null);

  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => {
    setSource(examples(route.api));
    setError("");
  }, [route.alias, route.api]);

  async function submit(event) {
    event.preventDefault();
    setError("");
    let payload;
    try {
      payload = readPayload("json", new FormData(event.currentTarget), route.api);
    } catch (failure) {
      setError(failure.message);
      return;
    }

    const controller = new AbortController();
    activeRequest.current = controller;
    setPending(true);
    setStatus("等待上游响应…");
    setOutput("");
    setMeta(null);
    try {
      const final = await runModelCall({
        request,
        route,
        projectId,
        payload,
        signal: controller.signal,
        onChunk: (chunk) => {
          setStatus("SSE 接收中…");
          setOutput(chunk.raw);
          setMeta(chunk.meta);
        },
      });
      setStatus(payload.stream === true ? "SSE 已结束" : "JSON 响应");
      setOutput(final.raw);
      setMeta(final.meta);
    } catch (failure) {
      setStatus(controller.signal.aborted ? "已停止接收" : failure.message);
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  const supportsTools = route.api === "chat/completions" || route.api === "messages";

  return (
    <div className="playground-grid">
      <Panel title="高级 JSON 请求">
        <form className="playground-form playground-request" onSubmit={submit}>
          <Field id="json-route" label="模型别名">
            <select id="json-route" value={route.alias} onChange={(e) => setAlias(e.target.value)} disabled={pending}>
              {routes.map((model) => (
                <option key={model.alias} value={model.alias}>{model.alias} · {apis[model.api]}</option>
              ))}
            </select>
          </Field>
          <Field id="playground-json" label="请求 JSON" hint="模型由上方别名决定。可在 JSON 中设置 stream、tools 等参数。">
            <textarea id="playground-json" className="playground-json" name="json" rows={12}
              required disabled={pending} spellCheck={false} value={source} onChange={(event) => setSource(event.target.value)} />
          </Field>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="playground-actions">
            <Button tone="primary" type="submit" disabled={pending}>发送请求</Button>
            {supportsTools && <Button disabled={pending} onClick={() => setSource(examples(route.api, true))}>填入工具调用示例</Button>}
            {pending && <Button onClick={() => activeRequest.current?.abort()}>停止接收</Button>}
          </div>
        </form>
      </Panel>
      <Panel title="原始响应" action={<UsagePills meta={meta} />}>
        <p className="playground-status" role="status">{status || "等待发送请求"}</p>
        <pre className="playground-output">{output}</pre>
      </Panel>
    </div>
  );
}
