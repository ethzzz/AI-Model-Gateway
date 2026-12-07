import { Button, Icon } from "../../shared/ui/Buttons.jsx";
import { Badge, Empty, Heading, Panel } from "../../shared/ui/Content.jsx";

export function ProvidersPage({ state, openDialog }) {
  const add = <Button tone="primary" icon="plus" onClick={() => openDialog({ kind: "provider" })}>添加供应商</Button>;
  return (
    <>
      <Heading view="providers" action={add} />
      {state.providers.length ? (
        <div className="provider-grid">
          {state.providers.map((provider) => {
            const headerCount = Object.keys(provider.customHeaders ?? {}).length;
            return (
              <article key={provider.id} className="panel provider-card">
                <div className="provider-card-header">
                  <span className={`provider-icon ${provider.preset}`}><Icon name="provider" /></span>
                  <div><h2>{provider.name}</h2><span className="muted">{state.presets[provider.preset]?.name ?? provider.preset}</span></div>
                </div>
                <div className="provider-address"><code>{provider.baseUrl}</code></div>
                <div className="provider-footer">
                  <div className="badge-list">
                    <Badge tone={provider.hasKey ? "green" : ""}>{provider.hasKey ? "已配置密钥" : "无密钥"}</Badge>
                    {provider.protocol === "anthropic" && <Badge tone="violet">Anthropic</Badge>}
                    {headerCount > 0 && <Badge>{headerCount} 个自定义头</Badge>}
                  </div>
                  <div className="row-actions">
                    <Button tone="quiet" onClick={() => openDialog({ kind: "models", provider })}>模型列表</Button>
                    <Button tone="quiet" onClick={() => openDialog({ kind: "provider", provider })}>编辑</Button>
                    <Button tone="quiet danger" onClick={() => openDialog({ kind: "delete", resource: "providers", id: provider.id, name: provider.name })}>删除</Button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <Panel><Empty icon="provider" title="还没有供应商" description="选择 DeepSeek、OpenAI、Gemini、Anthropic，或填写兼容接口的自定义地址。" action={add} /></Panel>
      )}
    </>
  );
}
