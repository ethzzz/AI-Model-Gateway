import { views } from "../navigation.js";
import { Icon } from "./Buttons.jsx";

export function Heading({ view, action }) {
  const [title, description] = views[view];
  return (
    <div className="page-heading">
      <div>
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function Panel({ title, action, className = "", children }) {
  return (
    <section className={className ? `panel ${className}` : "panel"}>
      {title && <header className="panel-heading"><h2>{title}</h2>{action}</header>}
      {children}
    </section>
  );
}

export function Empty({ icon, title, description, action }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} /></span>
      <strong>{title}</strong>
      <p className="muted">{description}</p>
      {action}
    </div>
  );
}

export function Table({ columns, children }) {
  return (
    <div className="table-scroll">
      <table>
        <thead><tr>{columns.map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Badge({ children, tone = "" }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
