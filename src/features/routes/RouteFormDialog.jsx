import { useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Field, FormDialog } from "../../shared/ui/Form.jsx";

export function RouteFormDialog({ route, state, request, saved, ...surface }) {
  const [providerId, setProviderId] = useState(route?.providerId ?? state.providers[0]?.id ?? "");
  const [lookup, setLookup] = useState(null);
  const provider = state.providers.find(({ id }) => id === providerId);
  const example = state.presets[provider?.preset]?.example ?? "填写供应商提供的模型 ID";
  const affected = route ? state.projects.filter((project) => project.active && project.aliases.includes(route.alias)).length : 0;

  async function loadModels() {
    const pending = { models: [], message: "正在读取模型列表…", pending: true };
    setLookup(pending);
    try {
      const result = await request(`/providers/${providerId}/models`);
      const message = result.models.length ? `已读取 ${result.models.length} 个模型，输入或选择真实模型 ID。` : "上游未返回模型，可手动填写模型 ID。";
      setLookup((current) => current === pending ? { models: result.models, message } : current);
    } catch (error) {
      setLookup((current) => current === pending ? { models: [], message: error.message } : current);
    }
  }

  async function submit(form) {
    const data = {
      alias: form.get("alias"), api: route?.api ?? form.get("api"), providerId, upstreamModel: form.get("upstreamModel"),
    };
    await request(route ? `/routes/${route.alias}` : "/routes", { method: route ? "PATCH" : "POST", data });
    await saved("模型路由已保存");
  }

  return (
    <FormDialog {...surface} title={route ? "切换上游模型" : "创建模型别名"} submit={submit}>
      {route && <p className="notice">此别名授权给 {affected} 个已启用项目，保存后下次请求使用新映射。</p>}
      <Field id="model-alias" label="模型别名">
        <input id="model-alias" name="alias" defaultValue={route?.alias ?? ""} placeholder="chat-default" maxLength={64}
          pattern={"[a-z0-9][a-z0-9._\\-]*"} required readOnly={Boolean(route)} autoComplete="off" />
      </Field>
      <Field id="protocol" label="接口类型" hint="所选供应商和模型需要支持此接口。">
        <select id="protocol" name="api" defaultValue={route?.api ?? Object.keys(state.apis)[0]} disabled={Boolean(route)} required>
          {Object.entries(state.apis).map(([api, label]) => <option key={api} value={api}>{label}</option>)}
        </select>
      </Field>
      <Field id="provider" label="目标供应商">
        <select id="provider" value={providerId} required onChange={(event) => {
          setProviderId(event.target.value);
          setLookup(null);
        }}>
          {state.providers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </Field>
      <Field id="upstream-model" label="真实模型 ID">
        <input id="upstream-model" name="upstreamModel" defaultValue={route?.upstreamModel ?? ""} maxLength={200}
          placeholder={example} list="known-models" required autoComplete="off" />
      </Field>
      <datalist id="known-models">
        {lookup && Array.from(new Set(lookup.models), (model) => <option key={model} value={model} />)}
      </datalist>
      <div className="lookup">
        <Button tone="quiet" onClick={loadModels} disabled={!providerId || lookup?.pending}>读取模型列表</Button>
        <small className="muted" aria-live="polite">{lookup?.message}</small>
      </div>
    </FormDialog>
  );
}
