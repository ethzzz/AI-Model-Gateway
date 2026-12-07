import { useState } from "react";
import { Button } from "./Buttons.jsx";
import { Dialog } from "./Dialog.jsx";

export function Field({ id, label, hint, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </div>
  );
}

export function FormDialog({ title, feedback, close, submit, label = "保存", tone = "primary", children }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      await submit(form);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog title={title} feedback={feedback} close={close} locked={pending}>
      <form className="dialog-form" onSubmit={onSubmit}>
        {children}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <Button onClick={close} disabled={pending}>取消</Button>
          <Button type="submit" tone={tone} disabled={pending}>{label}</Button>
        </div>
      </form>
    </Dialog>
  );
}
