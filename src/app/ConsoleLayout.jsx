import { views } from "../shared/navigation.js";
import { Button, Icon } from "../shared/ui/Buttons.jsx";

function NavItem({ page, view }) {
  const [label, , icon] = views[page];
  return <a href={`#${page}`} aria-current={page === view ? "page" : undefined}><Icon name={icon} />{label}</a>;
}

export function ConsoleLayout({ view, onRefresh, onLogout, children, overlay }) {
  return (
    <div id="console" className="shell">
      <aside className="sidebar">
        <a className="brand" href="#overview">
          <span className="brand-icon"><Icon name="logo" /></span>
          <span>模型网关<small>管理控制台</small></span>
        </a>
        <nav aria-label="主导航">
          <div className="nav-caption">工作区</div>
          {["overview", "providers", "routes", "projects"].map((page) => <NavItem key={page} page={page} view={view} />)}
          <div className="nav-caption">运行</div>
          {["playground", "activity"].map((page) => <NavItem key={page} page={page} view={view} />)}
        </nav>
        <div className="sidebar-footer"><span className="connection-dot" /><span>网关在线</span></div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span id="breadcrumb">{views[view][0]}</span>
          <div className="top-actions">
            <Button tone="quiet" icon="refresh" onClick={onRefresh}>刷新</Button>
            <Button tone="quiet" icon="exit" onClick={onLogout}>退出</Button>
          </div>
        </header>
        <main id="page" className="page">
          {children}
        </main>
      </div>
      {overlay}
    </div>
  );
}
