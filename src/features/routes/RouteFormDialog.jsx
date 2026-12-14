import { useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Field, FormDialog } from "../../shared/ui/Form.jsx";

const MAX_FALLBACKS = 5;

function toPriceInput(value) {
  return value === null || value === undefined ? "" : String(value);
}

function parsePriceField(raw, label) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100_000) {
    throw new Error(`${label}必须为 0–100000 之间的数字，或留空表示未定价。`);
  }
  return num;
}

export function RouteFormDialog({ route, state, request, saved, ...surface }) {
  const defaultProviderId = route?.providerId ?? state.providers[0]?.id ?? "";
  const [providerId, setProviderId] = useState(defaultProviderId);
  const [strategy, setStrategy] = useState(route?.strategy ?? "priority");
  const [inputPrice, setInputPrice] = useState(() => toPriceInput(route?.inputPrice));
  const [outputPrice, setOutputPrice] = useState(() => toPriceInput(route?.outputPrice));
  const [lookup, setLookup] = useState(null);
  const [fallbacks, setFallbacks] = useState(() => (route?.fallbacks ?? []).map((item, idx) => ({
    key: `${idx}-${item.providerId}-${item.upstreamModel}`,
    providerId: item.providerId,
    upstreamModel: item.upstreamModel,
    inputPrice: toPriceInput(item.inputPrice),
    outputPrice: toPriceInput(item.outputPrice),
  })));
  const provider = state.providers.find(({ id }) => id === providerId);
  const example = state.presets[provider?.preset]?.example ?? "填写供应商提供的模型 ID";
  const affected = route ? state.projects.filter((project) => project.active && project.aliases.includes(route.alias)).length : 0;
  const strategies = state.strategies ?? { priority: "主备优先", round_robin: "池内轮询" };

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

  function addFallback() {
    if (fallbacks.length >= MAX_FALLBACKS) return;
    const altProvider = state.providers.find(({ id }) => id !== providerId) ?? state.providers[0];
    setFallbacks((list) => [
      ...list,
      { key: `${Date.now()}-${Math.random()}`, providerId: altProvider?.id ?? "", upstreamModel: "", inputPrice: "", outputPrice: "" },
    ]);
  }

  function updateFallback(index, patch) {
    setFallbacks((list) => list.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  }

  function moveFallback(index, delta) {
    setFallbacks((list) => {
      const target = index + delta;
      if (target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function removeFallback(index) {
    setFallbacks((list) => list.filter((_, idx) => idx !== index));
  }

  async function submit(form) {
    const primaryModel = String(form.get("upstreamModel") ?? "").trim();
    const primaryIn = parsePriceField(inputPrice, "主上游输入单价");
    const primaryOut = parsePriceField(outputPrice, "主上游输出单价");
    const cleanedFallbacks = fallbacks.map((item, index) => {
      const model = item.upstreamModel.trim();
      if (!item.providerId || !model) {
        throw new Error(`请完整填写第 ${index + 1} 个备用上游的供应商和模型 ID。`);
      }
      return {
        providerId: item.providerId,
        upstreamModel: model,
        inputPrice: parsePriceField(item.inputPrice, `备用上游 #${index + 1} 输入单价`),
        outputPrice: parsePriceField(item.outputPrice, `备用上游 #${index + 1} 输出单价`),
      };
    });

    const seen = new Set([`${providerId}::${primaryModel}`]);
    for (const item of cleanedFallbacks) {
      const key = `${item.providerId}::${item.upstreamModel}`;
      if (seen.has(key)) {
        throw new Error("主上游与备用上游不能重复配置相同的供应商和模型 ID。");
      }
      seen.add(key);
    }

    const data = {
      alias: form.get("alias"),
      api: route?.api ?? form.get("api"),
      providerId,
      upstreamModel: primaryModel,
      strategy,
      inputPrice: primaryIn,
      outputPrice: primaryOut,
      fallbacks: cleanedFallbacks,
    };
    await request(route ? `/routes/${route.alias}` : "/routes", { method: route ? "PATCH" : "POST", data });
    await saved("模型路由已保存");
  }

  return (
    <FormDialog {...surface} title={route ? "配置模型路由" : "创建模型别名"} submit={submit}>
      {route && <p className="notice">此别名授权给 {affected} 个已启用项目，保存后下次请求立即生效。</p>}
      <Field id="model-alias" label="模型别名">
        <input id="model-alias" name="alias" defaultValue={route?.alias ?? ""} placeholder="chat-default" maxLength={64}
          pattern={"[a-z0-9][a-z0-9._\\-]*"} required readOnly={Boolean(route)} autoComplete="off" />
      </Field>
      <Field id="protocol" label="接口类型" hint="主上游和备用上游都需要支持此接口。">
        <select id="protocol" name="api" defaultValue={route?.api ?? Object.keys(state.apis)[0]} disabled={Boolean(route)} required>
          {Object.entries(state.apis).map(([api, label]) => <option key={api} value={api}>{label}</option>)}
        </select>
      </Field>
      <Field id="route-strategy" label="调度策略"
        hint={strategy === "round_robin"
          ? "跨供应商免费池推荐：在主上游与所有健康备用上游间轮询分摊流量，遇到 429 立即冷却并自动切换。"
          : "默认按主上游 → 备用链顺序调用，主上游 429 / 5xx / 超时时自动切换。"}>
        <select id="route-strategy" value={strategy} onChange={(event) => setStrategy(event.target.value)}>
          {Object.entries(strategies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </Field>
      <Field id="provider" label="主供应商">
        <select id="provider" value={providerId} required onChange={(event) => {
          setProviderId(event.target.value);
          setLookup(null);
        }}>
          {state.providers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </Field>
      <Field id="upstream-model" label="主上游真实模型 ID">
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

      <div className="price-section">
        <div className="price-head">
          <span className="muted">主上游单价（元 / 百万 Token，填 0 表示免费，留空未定价）</span>
          <Button tone="quiet" onClick={() => { setInputPrice("0"); setOutputPrice("0"); }}>设为免费</Button>
        </div>
        <div className="price-pair">
          <input aria-label="主上游输入单价" type="number" min="0" max="100000" step="any"
            placeholder="输入单价，如 1" value={inputPrice} onChange={(event) => setInputPrice(event.target.value)} />
          <input aria-label="主上游输出单价" type="number" min="0" max="100000" step="any"
            placeholder="输出单价，如 2" value={outputPrice} onChange={(event) => setOutputPrice(event.target.value)} />
        </div>
      </div>

      <fieldset className="fallback-fields">
        <legend>{strategy === "round_robin" ? "池内其他上游（与主上游共同轮询，异常时自动切换）" : "备用上游（主上游 429 / 5xx / 超时时按顺序自动切换）"}</legend>
        {fallbacks.length > 0 ? (
          <div className="fallback-list">
            {fallbacks.map((item, index) => (
              <div key={item.key} className="fallback-card">
                <div className="fallback-row">
                  <span className="fallback-order muted">#{index + 1}</span>
                  <select aria-label={`备用上游 ${index + 1} 供应商`} value={item.providerId}
                    onChange={(event) => updateFallback(index, { providerId: event.target.value })}>
                    {state.providers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                  </select>
                  <input aria-label={`备用上游 ${index + 1} 模型 ID`} value={item.upstreamModel} maxLength={200}
                    placeholder="真实模型 ID" autoComplete="off"
                    onChange={(event) => updateFallback(index, { upstreamModel: event.target.value })} />
                  <div className="fallback-actions">
                    <Button tone="quiet" disabled={index === 0} onClick={() => moveFallback(index, -1)} title="上移">↑</Button>
                    <Button tone="quiet" disabled={index === fallbacks.length - 1} onClick={() => moveFallback(index, 1)} title="下移">↓</Button>
                    <Button tone="quiet danger" onClick={() => removeFallback(index)} title="移除">×</Button>
                  </div>
                </div>
                <div className="fallback-price-row">
                  <input aria-label={`备用上游 ${index + 1} 输入单价`} type="number" min="0" max="100000" step="any"
                    placeholder="输入单价（¥/1M）" value={item.inputPrice}
                    onChange={(event) => updateFallback(index, { inputPrice: event.target.value })} />
                  <input aria-label={`备用上游 ${index + 1} 输出单价`} type="number" min="0" max="100000" step="any"
                    placeholder="输出单价（¥/1M）" value={item.outputPrice}
                    onChange={(event) => updateFallback(index, { outputPrice: event.target.value })} />
                  <Button tone="quiet" onClick={() => updateFallback(index, { inputPrice: "0", outputPrice: "0" })}>免费</Button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted fallback-empty">未配置备用上游，主上游异常时将直接返回错误。</p>
        )}
        {fallbacks.length < MAX_FALLBACKS && (
          <div>
            <Button tone="quiet" icon="plus" onClick={addFallback}>添加上游目标</Button>
          </div>
        )}
      </fieldset>
    </FormDialog>
  );
}
