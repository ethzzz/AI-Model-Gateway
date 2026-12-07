import { useEffect, useRef } from "react";
import { Button } from "./Buttons.jsx";

export function Feedback({ message, className }) {
  if (!message) return null;
  return <p className={`${className}${message.error ? " danger-toast" : ""}`} role="status">{message.text}</p>;
}

export function Dialog({ title, close, feedback, locked = false, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog id="dialog" ref={ref} aria-labelledby="dialog-title" onCancel={(event) => {
      event.preventDefault();
      if (!locked) close();
    }}>
      <div className="dialog-content">
        <header className="dialog-heading">
          <h2 id="dialog-title">{title}</h2>
          <Button onClick={close} tone="quiet" icon="close" disabled={locked}>关闭</Button>
        </header>
        <Feedback message={feedback} className="dialog-feedback" />
        {children}
      </div>
    </dialog>
  );
}
