import { useEffect, useState } from "react";
import { Button } from "../../shared/ui/Buttons.jsx";
import { Dialog } from "../../shared/ui/Dialog.jsx";

export function ProviderModelsDialog({ provider, request, copy, ...surface }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request(`/providers/${provider.id}/models`, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) setResult(data); },
      (failure) => { if (!controller.signal.aborted) setError(failure.message); },
    );
    return () => controller.abort();
  }, [provider.id, request]);

  return (
    <Dialog {...surface} title={`${provider.name} · 模型列表`}>
      <div className="dialog-body" aria-live="polite">
        {error ? (
          <>
            <p className="form-error">{error}</p>
            <p className="muted">你也可以从供应商文档获取模型 ID，手动创建路由。</p>
          </>
        ) : result ? (
          <>
            <p className="muted">{result.total ? `显示 ${result.models.length} / ${result.total} 个模型。点击可复制 ID。` : "上游返回了空模型列表。"}</p>
            {Array.from(new Set(result.models), (model) => <Button key={model} tone="model-result" icon="copy" onClick={() => copy(model)}>{model}</Button>)}
          </>
        ) : "正在读取上游模型列表…"}
      </div>
    </Dialog>
  );
}
