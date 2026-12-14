import { useState } from "react";
import { numberFormat } from "../../shared/format.js";
import { Badge } from "../../shared/ui/Content.jsx";
import { Field } from "../../shared/ui/Form.jsx";
import { generationParameterFields, playgroundRequestBody, responseLabels } from "./playgroundRequest.js";
import { formatToolArguments } from "./playgroundTools.js";

export function ResponseDiagnostics({ meta }) {
  if (!meta) return null;
  const { duration, ttft, usage, fallback, status, requestId, provider, model, outcome } = meta;
  return (
    <div className="playground-pills">
      {outcome && <Badge tone={outcome === "failed" || outcome === "incomplete" ? "red" : ""}>{responseLabels[outcome]}</Badge>}
      {status && <Badge tone="mono">HTTP {status}</Badge>}
      {(provider || model) && <Badge>{[provider, model].filter(Boolean).join(" · ")}</Badge>}
      {requestId && <Badge tone="mono">请求 ID {requestId}</Badge>}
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

export function GenerationFields({ prefix, apis, values, change, disabled }) {
  return (
    <fieldset className="playground-generation" disabled={disabled}>
      <legend>生成参数</legend>
      <div className="playground-generation-fields">
        {generationParameterFields(apis).map(({ key, label, min, max, step }) => {
          const id = `${prefix}-${key}`;
          return (
            <Field key={key} id={id} label={label}>
              <input id={id} type="number" min={min} max={max} step={step}
                placeholder="默认" value={values[key] ?? ""} onChange={(event) => change(key, event.target.value)} />
            </Field>
          );
        })}
      </div>
      <small className="muted">留空使用默认值。采样参数的支持情况取决于模型和接口版本。</small>
    </fieldset>
  );
}

export function RequestPreview({ getRequests }) {
  const [open, setOpen] = useState(false);
  let previews = [];
  let error = "";
  if (open) {
    try {
      previews = getRequests().map(({ label, snapshot }) => ({ label, json: JSON.stringify(playgroundRequestBody(snapshot), null, 2) }));
    } catch (failure) {
      error = failure.message;
    }
  }

  return (
    <details className="compare-replay request-preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>预览发送到网关的 JSON</summary>
      {error && <p className="muted">{error}</p>}
      {previews.map(({ label, json }) => (
        <div key={label ?? "request"}>
          {label && <strong>{label}</strong>}
          <pre><code>{json}</code></pre>
        </div>
      ))}
    </details>
  );
}

export function ToolCallInspector({ calls, className = "" }) {
  if (!calls?.length) return null;
  return (
    <section className={`playground-tools ${className}`} aria-label="工具调用">
      <strong>工具调用</strong>
      {calls.map((call) => (
        <div className="playground-tool" key={call.key}>
          <div className="playground-tool-name"><code>{call.name || "等待函数名"}</code>{call.id && <small className="muted">{call.id}</small>}</div>
          <pre aria-label="函数参数"><code>{formatToolArguments(call.arguments) || "暂无参数"}</code></pre>
          {call.events.length > 0 && (
            <details>
              <summary>流式事件（{call.events.length + call.droppedEvents}）</summary>
              {call.droppedEvents > 0 && <small className="muted">已省略较早的 {call.droppedEvents} 条事件。</small>}
              <ol start={call.droppedEvents + 1}>
                {call.events.map(({ type, detail }, index) => (
                  <li key={call.droppedEvents + index}>
                    <code>{type}</code>
                    {detail && <pre><code>{detail}</code></pre>}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      ))}
    </section>
  );
}
