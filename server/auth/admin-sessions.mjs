import { randomBytes } from "node:crypto";
import { HttpError } from "../core.mjs";
import { digest } from "../crypto.mjs";

const COOKIE = "__Host-mgw_console";
const TTL_SECONDS = 8 * 60 * 60;
const MAX_SESSIONS = 32;

export function createAdminSessions(configuredOrigin, now = Date.now) {
  if (!configuredOrigin) return null;
  const origin = new URL(configuredOrigin);
  if (origin.protocol !== "https:" || origin.origin !== configuredOrigin || !origin.hostname.includes(".")) {
    throw new Error("GATEWAY_ADMIN_SESSION_ORIGIN 必须是独立的 HTTPS 管理台源地址，如 https://gateway.example.com。");
  }

  const sessions = new Map();
  const enabledFor = (request) => request.headers.host?.toLowerCase() === origin.host;
  const isConsoleRequest = (request) => enabledFor(request)
    && request.headers["x-model-gateway-console"] === "1"
    && (!request.headers["sec-fetch-site"] || request.headers["sec-fetch-site"] === "same-origin")
    && (request.method === "GET"
      ? !request.headers.origin || request.headers.origin === origin.origin
      : request.headers.origin === origin.origin);

  function sessionKey(request) {
    const value = request.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(COOKIE + "="))?.slice(COOKIE.length + 1);
    return value && /^[\w-]{43}$/.test(value) ? digest(value).toString("hex") : null;
  }

  function cookie(value, seconds) {
    return `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Strict`;
  }

  function authenticated(request) {
    if (!isConsoleRequest(request)) return false;
    const key = sessionKey(request);
    const expires = sessions.get(key);
    if (!expires) return false;
    if (expires > now()) return true;
    sessions.delete(key);
    return false;
  }

  function requireConsole(request) {
    if (!isConsoleRequest(request)) throw new HttpError(403, "管理会话请求来源无效。", "invalid_console_origin");
  }

  function signIn(request, response) {
    requireConsole(request);
    const time = now();
    for (const [key, expires] of sessions) {
      if (expires <= time) sessions.delete(key);
    }
    sessions.delete(sessionKey(request));
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    const raw = randomBytes(32).toString("base64url");
    sessions.set(digest(raw).toString("hex"), time + TTL_SECONDS * 1000);
    response.setHeader("Set-Cookie", cookie(raw, TTL_SECONDS));
  }

  function signOut(request, response) {
    requireConsole(request);
    sessions.delete(sessionKey(request));
    response.setHeader("Set-Cookie", cookie("", 0));
  }

  return { enabledFor, requireConsole, authenticated, signIn, signOut };
}
