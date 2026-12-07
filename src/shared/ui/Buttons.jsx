export function Icon({ name }) {
  return <svg className="icon" aria-hidden="true"><use href={`#i-${name}`} /></svg>;
}

export function Button({ children, tone = "secondary", icon, type = "button", ...props }) {
  return (
    <button className={`button ${tone}`} type={type} {...props}>
      {icon && <Icon name={icon} />}{children}
    </button>
  );
}

export function ViewLink({ view, children, tone = "secondary" }) {
  return <a className={`button ${tone}`} href={`#${view}`}>{children}</a>;
}
