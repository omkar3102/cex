import { NextRequest } from "next/server";

// Keep /api/auth intact so the browser sends the path-scoped refresh cookie.
const routes = new Set([
  "GET /api/users/me",
  "POST /api/users/name",
  "POST /api/auth/register",
  "POST /api/auth/login",
  "POST /api/auth/stream",
  "POST /api/auth/refresh",
  "POST /api/auth/logout",
]);

async function forward(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (!routes.has(request.method + " " + path)) {
    return new Response(null, { status: 404 });
  }
  const post = request.method === "POST";
  if (post && (request.headers.get("content-type") !== "application/json" ||
      request.headers.get("x-velocityx") !== "1" ||
      request.headers.get("sec-fetch-site") === "cross-site")) {
    return new Response(null, { status: 403 });
  }

  const origin = process.env.BACKEND_ORIGIN;
  if (!origin) return new Response(null, { status: 503 });
  const cookie = ["accessToken", "refreshToken"]
    .map(name => request.cookies.get(name))
    .filter(item => item !== undefined)
    .map(item => item.name + "=" + encodeURIComponent(item.value))
    .join("; ");

  try {
    const response = await fetch(new URL(path, origin), {
      method: request.method,
      headers: { cookie, "Content-Type": "application/json" },
      body: post ? await request.text() : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const value of response.headers.getSetCookie()) {
      headers.append("Set-Cookie", value);
    }
    return Response.json(await response.json(), { status: response.status, headers });
  } catch {
    return new Response(null, { status: 502 });
  }
}

export { forward as GET, forward as POST };
