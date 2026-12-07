import { useEffect, useRef, useState } from "react";
import { Button, ViewLink } from "../../shared/ui/Buttons.jsx";
import { Empty, Heading, Panel } from "../../shared/ui/Content.jsx";
import { Field } from "../../shared/ui/Form.jsx";
import { examples, readPayload, readStream } from "./playgroundRequest.js";

export function PlaygroundPage({ state, request }) {
  const projects = state.projects.filter(({ active }) => active);
  const [projectId, setProjectId] = useState("");
  const [alias, setAlias] = useState("");
  const project = projects.find(({ id }) => id === projectId);
  const routes = state.routes.filter((route) => !projectId || project?.aliases.includes(route.alias));
  const route = routes.find((item) => item.alias === alias) ?? routes[0];
  const activeRequest = useRef(null);
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function send(payload) {
    const controller = new AbortController();
    activeRequest.current = controller;
    setPending(true);
    setStatus("等待上游响应…");
    setOutput("");
    try {
      const result = await request("/playground", {
        method: "POST",
        data: { model: route.alias, api: route.api, payload, projectId: project?.id },
        signal: controller.signal,
        stream: payload.stream === true,
      });
      if (payload.stream === true) {
        setStatus(`HTTP ${result.status} · SSE 接收中`);
        await readStream(result, setOutput);
        setStatus(`HTTP ${result.status} · SSE 已结束`);
      } else {
        setStatus("JSON 响应");
        setOutput(JSON.stringify(result, null, 2));
      }
    } catch (error) {
      setStatus(controller.signal.aborted ? "已停止接收" : error.message);
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setPending(false);
      }
    }
  }

  return (
    <>
      <Heading view="playground" />
      {state.routes.length ? (
        <div className="playground-grid">
          <Panel title="发送请求">
            <div className="playground-form">
              <Field id="playground-project" label="项目授权范围">
                <select id="playground-project" value={projectId} onChange={(event) => setProjectId(event.target.value)} disabled={pending}>
                  <option value="">全部路由 · 管理员调试</option>
                  {projectId && !project && <option value={projectId} disabled>所选项目已停用或删除</option>}
                  {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </Field>
              <Field id="playground-route" label="模型别名">
                <select id="playground-route" value={route?.alias ?? ""} onChange={(event) => setAlias(event.target.value)} disabled={pending || !route}>
                  {!route && <option value="">此项目暂无可调试路由</option>}
                  {routes.map((model) => <option key={model.alias} value={model.alias}>
                    {model.alias} · {state.apis[model.api]}
                  </option>)}
                </select>
              </Field>
              {route && <PlaygroundForm key={route.alias} route={route} pending={pending} send={send}
                stop={() => activeRequest.current?.abort()} />}
            </div>
          </Panel>
          <Panel title="模型响应">
            <p className="playground-status" role="status">{status || "等待发送请求"}</p>
            <pre className="playground-output">{output}</pre>
          </Panel>
        </div>
      ) : (
        <Panel><Empty icon="test" title="暂无可调试的模型" description="创建模型别名后即可发送请求。"
          action={<ViewLink view="routes">前往模型路由</ViewLink>} /></Panel>
      )}
    </>
  );
}

function PlaygroundForm({ route, pending, send, stop }) {
  const chat = route.api === "chat/completions" || route.api === "messages";
  const [mode, setMode] = useState(chat ? "text" : "json");
  const [source, setSource] = useState(() => examples(route.api));
  const [error, setError] = useState("");

  function submit(event) {
    event.preventDefault();
    setError("");
    try {
      const payload = readPayload(mode, new FormData(event.currentTarget), route.api);
      void send(payload);
    } catch (error) {
      setError(error.message);
    }
  }

  return (
    <form className="playground-request" onSubmit={submit}>
      {chat && <Field id="playground-mode" label="请求格式">
        <select id="playground-mode" value={mode} onChange={(event) => { setMode(event.target.value); setError(""); }} disabled={pending}>
          <option value="text">对话消息</option>
          <option value="json">高级 JSON</option>
        </select>
      </Field>}
      {mode === "text" ? (
        <>
          <Field id="prompt" label="消息">
            <textarea id="prompt" name="prompt" rows={5} required maxLength={6000} disabled={pending} />
          </Field>
          <label className="checkbox-line"><input type="checkbox" name="stream" disabled={pending} /> 流式输出</label>
        </>
      ) : (
        <Field id="playground-json" label="请求 JSON" hint="模型由上方别名决定。可在 JSON 中设置 stream、tools 等参数。">
          <textarea id="playground-json" className="playground-json" name="json" rows={12}
            required disabled={pending} spellCheck={false} value={source} onChange={(event) => setSource(event.target.value)} />
        </Field>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="playground-actions">
        <Button tone="primary" type="submit" disabled={pending}>发送请求</Button>
        {chat && mode === "json" && <Button disabled={pending} onClick={() => setSource(examples(route.api, true))}>填入工具调用示例</Button>}
        {pending && <Button onClick={stop}>停止接收</Button>}
      </div>
    </form>
  );
}
