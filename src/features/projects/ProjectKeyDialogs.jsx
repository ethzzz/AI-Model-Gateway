import { useState } from "react";
import { baseUrl } from "../../shared/gatewayApi.js";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Dialog } from "../../shared/ui/Dialog.jsx";
import { Field, FormDialog } from "../../shared/ui/Form.jsx";

function exampleCode(route) {
  if (route.api === "messages") {
    const body = { model: route.alias, max_tokens: 1024, messages: [{ role: "user", content: "你好" }] };
    return `const response = await fetch(${JSON.stringify(`${baseUrl}/${route.api}`)}, {
  method: "POST",
  headers: {
    "x-api-key": process.env.GATEWAY_PROJECT_KEY,
    "anthropic-version": "2023-06-01",
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${JSON.stringify(body)}),
});
console.log(await response.json());`;
  }
  const body = route.api === "chat/completions"
    ? { model: route.alias, messages: [{ role: "user", content: "你好" }] }
    : { model: route.alias, input: "你好" };
  return `const response = await fetch(${JSON.stringify(`${baseUrl}/${route.api}`)}, {
  method: "POST",
  headers: {
    Authorization: "Bearer " + process.env.GATEWAY_PROJECT_KEY,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${JSON.stringify(body)}),
});
console.log(await response.json());`;
}

export function ProjectAccessDialog({ project, apiKey, state, copy, ...surface }) {
  const [alias, setAlias] = useState(project.aliases[0]);
  const routes = state.routes.filter((route) => project.aliases.includes(route.alias));
  const route = routes.find((item) => item.alias === alias) ?? routes[0];
  const example = route && exampleCode(route);
  return (
    <Dialog {...surface} title={apiKey ? "项目密钥已生成" : `${project.name} · 接入示例`}>
      <div className="dialog-body">
        {apiKey && (
          <>
            <p className="notice">完整密钥只在此处显示，请复制到项目的环境变量。</p>
            <div className="inline-field">
              <input id="project-secret" value={apiKey} readOnly aria-label="项目密钥" />
              <Button tone="primary" icon="copy" onClick={() => copy(apiKey)}>复制密钥</Button>
            </div>
          </>
        )}
        {example && (
          <>
            <p className="muted">在服务端设置环境变量 GATEWAY_PROJECT_KEY，选择模型别名后复制示例。</p>
            <Field id="sample-alias" label="示例模型别名">
              <select id="sample-alias" value={route.alias} onChange={(event) => setAlias(event.target.value)}>
                {routes.map(({ alias: option }) => <option key={option} value={option}>{option}</option>)}
              </select>
            </Field>
            <pre className="example">{example}</pre>
          </>
        )}
        <div className="dialog-actions">
          {example && <Button icon="copy" onClick={() => copy(example)}>复制示例</Button>}
          <Button tone="primary" onClick={surface.close}>完成</Button>
        </div>
      </div>
    </Dialog>
  );
}

export function RotateKeyDialog({ project, request, showKey, ...surface }) {
  return (
    <FormDialog {...surface} title="轮换项目密钥" label="轮换并生成密钥" tone="destructive" submit={async () => {
      const { apiKey } = await request(`/projects/${project.id}/rotate`, { method: "POST" });
      await showKey(project, apiKey);
    }}>
      <p>确认轮换「{project.name}」的密钥？旧密钥会立即失效。</p>
    </FormDialog>
  );
}
