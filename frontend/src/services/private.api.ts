import { restoreSession } from "./auth.api";

export class RequestError extends Error {}

export async function privateRequest<T>(user: string, path: string, write?: {
  method: "POST" | "DELETE"; key: string; body?: object;
}): Promise<T> {
  const send = () => fetch(path, {
    credentials: "include", cache: "no-store", method: write?.method ?? "GET",
    headers: {
      "Content-Type": "application/json", "X-VelocityX": "1", "X-Account": user,
      ...(write ? { "Idempotency-Key": write.key } : {}),
    },
    body: JSON.stringify(write?.body),
    signal: AbortSignal.timeout(20000),
  });
  let response = await send();
  if (response.status === 401) {
    const current = await restoreSession();
    if (current === user) response = await send();
    if (response.status === 401) {
      if (typeof window !== "undefined") window.dispatchEvent(new Event("velocityx-session"));
      throw new Error("Session changed. Sign in again.");
    }
  }
  if (response.status >= 500) throw new Error("Exchange service unavailable");
  const result = await response.json();
  if (!response.ok || !result.success) throw new RequestError(result.message || "Request rejected");
  return result.data;
}
