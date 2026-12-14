const gatewayRoot = new URL("./", location.href);
export const baseUrl = import.meta.env.VITE_GATEWAY_PROJECT_API_URL || new URL("v1", gatewayRoot).href;

export async function adminRequest(token, path, { method = "GET", data, signal, rawResponse = false } = {}) {
  const headers = { "X-Model-Gateway-Console": "1" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (data !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(new URL(`admin${path}`, gatewayRoot), {
    credentials: "same-origin",
    method,
    headers,
    signal,
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (rawResponse && response.ok) return response;
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const error = new Error(payload?.error?.message ?? `网关请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.headers = response.headers;
    error.payload = payload;
    throw error;
  }
  return payload;
}
