import { useState } from "react";
import { Button, Icon } from "../../shared/ui/Buttons.jsx";

export function LoginPage({ signIn, checking }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function onSubmit(event) {
    event.preventDefault();
    const token = new FormData(event.currentTarget).get("token").trim();
    setError("");
    setPending(true);
    try {
      await signIn(token);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <main id="login" className="login">
      <aside className="login-cover">
        <div className="brand"><span className="brand-icon"><Icon name="logo" /></span><span>模型网关</span></div>
        <div className="login-pitch">
          <span className="label">MODEL GATEWAY</span>
          <h1>统一管理<br />每一次模型调用</h1>
          <p>集中配置供应商，为每个项目分配密钥，随时切换模型路由。</p>
        </div>
        <div className="login-diagram" aria-hidden="true"><span /><span /><span /></div>
      </aside>
      <div className="login-panel">
        <form id="login-form" className="login-form" onSubmit={onSubmit}>
          <h2>登录管理台</h2>
          <p className="muted">输入首次启动时生成的管理员令牌。</p>
          <label htmlFor="admin-token">管理员令牌</label>
          <input id="admin-token" name="token" type="password" autoComplete="current-password" spellCheck={false} required disabled={checking} />
          <p className="muted hint">默认位置 <code>data/admin.token</code></p>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button tone="primary" type="submit" disabled={pending || checking}>{checking ? "正在检查登录状态…" : pending ? "正在登录…" : "登录"}</Button>
        </form>
      </div>
    </main>
  );
}
