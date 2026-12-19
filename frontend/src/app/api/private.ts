import type { NextRequest } from "next/server";

const headers = { "Cache-Control": "private, no-store" };

export function fail(message: string, status: number) {
  return Response.json({ success: false, message }, { status, headers });
}

export async function forwardPrivate(request: NextRequest, path: string) {
  const origin = process.env.BACKEND_ORIGIN;
  if (!origin) return fail("Service unavailable", 503);
  const write = request.method !== "GET";
  const key = request.headers.get("idempotency-key");
  if (request.headers.get("x-velocityx") !== "1" || request.headers.get("sec-fetch-site") === "cross-site") {
    return fail("Invalid request", 403);
  }
  if (write && (request.headers.get("content-type") !== "application/json" || !key || !/^[!-~]{1,128}$/.test(key))) {
    return fail("Invalid request headers", 400);
  }
  const token = request.cookies.get("accessToken");
  if (!token) return fail("Sign in required", 401);
  const cookie = "accessToken=" + encodeURIComponent(token.value);
  const options = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000) } as const;
  try {
    // Bind reads and writes to the same cookie as the account displayed in the tab.
    const session = await fetch(new URL("/api/users/me", origin), { ...options, headers: { cookie } });
    if (session.status >= 500) return fail("Account unavailable", 503);
    if (!session.ok || (await session.json()).userId !== request.headers.get("x-account")) {
      return fail("Session changed", 401);
    }
    const response = await fetch(new URL(path, origin), {
      ...options, method: request.method,
      headers: { cookie, "Content-Type": "application/json", ...(write && key ? { "Idempotency-Key": key } : {}) },
      body: request.method === "POST" ? await request.text() : undefined,
    });
    if (response.status >= 500) return fail("Exchange service unavailable", 502);
    return Response.json(await response.json(), { status: response.status, headers });
  } catch {
    return fail("Unable to confirm exchange response", 502);
  }
}
