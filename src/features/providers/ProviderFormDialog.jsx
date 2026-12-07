import { useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Field, FormDialog } from "../../shared/ui/Form.jsx";

const MAX_HEADERS = 16;

export function ProviderFormDialog({ provider, presets, request, saved, ...surface }) {
  const initialPreset = provider?.preset ?? Object.keys(presets)[0];
  const [preset, setPreset] = useState(initialPreset);
  const [name, setName] = useState(provider?.name ?? presets[initialPreset].name);
  const [customUrl, setCustomUrl] = useState(!presets[initialPreset].baseUrl ? (provider?.baseUrl ?? "") : "");
  const [clearKey, setClearKey] = useState(false);
  const [headers, setHeaders] = useState(() => Object.entries(provider?.customHeaders ?? {}).map(([k, v], i) => ({
    key: `${i}-${k}`,
    name: k,
    value: v,
  })));
  const custom = !presets[preset].baseUrl;
  const url = presets[preset].baseUrl ?? customUrl;
  const keyHint = provider?.hasKey
    ? "留空则保留现有密钥。更换域名时请填写对应的新密钥。"
    : custom ? "供应商无需鉴权时可留空。" : "密钥加密保存，只在网关请求上游时使用。";

  function choosePreset(event) {
    const selected = event.target.value;
    setPreset(selected);
    setClearKey(false);
    if (!provider) setName(presets[selected].baseUrl ? presets[selected].name : "");
  }

  function addHeader() {
    if (headers.length >= MAX_HEADERS) return;
    setHeaders((list) => [...list, { key: `${Date.now()}-${Math.random()}`, name: "", value: "" }]);
  }

  function updateHeader(index, patch) {
    setHeaders((list) => list.map((item, idx) => (idx === index ? { ...item, ...patch } : item)));
  }

  function removeHeader(index) {
    setHeaders((list) => list.filter((_, idx) => idx !== index));
  }

  async function submit(form) {
    const customHeaders = {};
    for (const row of headers) {
      const k = row.name.trim();
      const v = row.value.trim();
      if (!k && !v) continue;
      if (!k || !v) throw new Error("请完整填写自定义请求头的名称和值，或移除空行。");
      customHeaders[k] = v;
    }

    const data = { preset, name, baseUrl: url, customHeaders };
    const key = form.get("apiKey")?.trim();
    if (clearKey) data.apiKey = null;
    else if (key) data.apiKey = key;
    await request(provider ? `/providers/${provider.id}` : "/providers", { method: provider ? "PATCH" : "POST", data });
    await saved("供应商已保存");
  }

  return (
    <FormDialog {...surface} title={provider ? "编辑供应商" : "添加供应商"} submit={submit}>
      <Field id="preset" label="供应商类型">
        <select id="preset" value={preset} onChange={choosePreset}>
          {Object.entries(presets).map(([key, item]) => <option key={key} value={key}>{item.name}</option>)}
        </select>
      </Field>
      <Field id="provider-name" label="显示名称">
        <input id="provider-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} autoComplete="off" required />
      </Field>
      <Field id="upstream-url" label="Base URL">
        <input id="upstream-url" type="url" value={url} onChange={(event) => setCustomUrl(event.target.value)}
          readOnly={!custom} required={custom} autoComplete="off"
          placeholder={presets[preset].protocol === "anthropic" ? "https://your-anthropic-proxy.example/v1" : "https://your-provider.example/v1"} />
      </Field>
      <Field id="supplier-key" label="供应商 API Key" hint={keyHint}>
        <input id="supplier-key" name="apiKey" type="password" autoComplete="new-password"
          maxLength={4096} required={!custom && !provider?.hasKey} disabled={clearKey} />
      </Field>
      {custom && Boolean(provider?.hasKey) && (
        <label className="checkbox-line"><input type="checkbox" checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />移除已保存的 API Key</label>
      )}
      <fieldset className="fallback-fields">
        <legend>自定义上游请求头（可选，如 HTTP-Referer / anthropic-beta）</legend>
        {headers.length > 0 && (
          <div className="fallback-list">
            {headers.map((row, index) => (
              <div key={row.key} className="header-row">
                <input aria-label={`请求头名称 ${index + 1}`} value={row.name} maxLength={64}
                  placeholder="Header 名称" autoComplete="off"
                  onChange={(event) => updateHeader(index, { name: event.target.value })} />
                <input aria-label={`请求头值 ${index + 1}`} value={row.value} maxLength={512}
                  placeholder="Header 值" autoComplete="off"
                  onChange={(event) => updateHeader(index, { value: event.target.value })} />
                <Button tone="quiet danger" onClick={() => removeHeader(index)} title="移除">×</Button>
              </div>
            ))}
          </div>
        )}
        {headers.length < MAX_HEADERS && (
          <div>
            <Button tone="quiet" icon="plus" onClick={addHeader}>添加请求头</Button>
          </div>
        )}
      </fieldset>
    </FormDialog>
  );
}
