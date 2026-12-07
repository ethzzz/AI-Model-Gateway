import { useCallback, useEffect, useState } from "react";
import { LoginPage } from "../features/auth/LoginPage.jsx";
import { adminRequest } from "../shared/gatewayApi.js";
import { Console } from "./Console.jsx";

export function App() {
  const [session, setSession] = useState(null);
  const [useCookie, setUseCookie] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    adminRequest(null, "/session", { signal: controller.signal }).then(({ enabled, data }) => {
      setUseCookie(enabled);
      if (data) setSession({ token: null, data });
    }).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, []);

  async function signIn(token) {
    const data = await adminRequest(token, useCookie ? "/session" : "/state",
      useCookie ? { method: "POST" } : undefined);
    setSession({ token: useCookie ? null : token, data });
  }

  const expire = useCallback(() => setSession(null), []);

  async function logout() {
    if (useCookie) await adminRequest(null, "/session", { method: "DELETE" });
    expire();
  }

  return session
    ? <Console session={session} logout={logout} expire={expire} />
    : <LoginPage signIn={signIn} checking={checking} />;
}
