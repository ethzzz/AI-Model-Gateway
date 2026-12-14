import { useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Dialog } from "../../shared/ui/Dialog.jsx";
import { Field } from "../../shared/ui/Form.jsx";

export function ImportTopologyDialog({ request, refresh, copy, notify, ...surface }) {
  const [source, setSource] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  function loadFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    file.text().then((text) => {
      setSource(text);
      setError("");
    }).catch(() => {
      setError("无法读取所选文件。");
    });
  }

  async function onSubmit(event) {
    event.preventDefault();
    setError("");
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      setError("配置内容不是合法的 JSON。");
      return;
    }

    setPending(true);
    try {
      const summary = await request("/import", { method: "POST", data: parsed });
      setResult(summary);
      await refresh();
      notify("拓扑配置已导入");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog {...surface} title={result ? "导入结果" : "导入拓扑配置"} locked={pending}>
      {result ? (
        <div className="dialog-body">
          <p className="notice">
            供应商：新增 {result.providers.created} / 更新 {result.providers.updated}；
            模型路由：新增 {result.routes.created} / 更新 {result.routes.updated}；
            项目：新增 {result.projects.created} / 更新 {result.projects.updated}。
          </p>
          {result.providers.missingKeys.length > 0 && (
            <p className="form-error">
              以下供应商尚未配置 API Key，请前往「供应商」页面补充：{result.providers.missingKeys.join("、")}。
            </p>
          )}
          {result.createdKeys.length > 0 && (
            <div className="fallback-list">
              <p className="muted">为新建项目签发的密钥仅显示一次，请妥善保存：</p>
              {result.createdKeys.map((item) => (
                <div key={item.id} className="inline-field">
                  <input value={`${item.name}: ${item.apiKey}`} readOnly aria-label={`${item.name} 密钥`} />
                  <Button tone="primary" icon="copy" onClick={() => copy(item.apiKey)}>复制</Button>
                </div>
              ))}
            </div>
          )}
          <div className="dialog-actions">
            <Button tone="primary" onClick={surface.close}>完成</Button>
          </div>
        </div>
      ) : (
        <form className="dialog-form" onSubmit={onSubmit}>
          <p className="muted">导入会按 ID 和别名合并供应商、模型路由和项目配置。新版导出文件省略密钥和自定义请求头，迁移后请在「供应商」补填所需配置。</p>
          <Field id="topology-file" label="选择导出的 JSON 文件">
            <input id="topology-file" type="file" accept="application/json,.json" onChange={loadFile} disabled={pending} />
          </Field>
          <Field id="topology-json" label="或直接粘贴配置 JSON">
            <textarea id="topology-json" className="playground-json" rows={9} value={source}
              onChange={(e) => setSource(e.target.value)} placeholder='{"version": 1, "providers": [], "routes": [], "projects": []}'
              required spellCheck={false} disabled={pending} />
          </Field>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <Button onClick={surface.close} disabled={pending}>取消</Button>
            <Button type="submit" tone="primary" disabled={pending || !source.trim()}>导入并合并</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
