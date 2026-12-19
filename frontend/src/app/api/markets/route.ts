import type { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  const origin = process.env.BACKEND_ORIGIN;
  if (!origin) return new Response(null, { status: 503 });
  const symbol = request.nextUrl.searchParams.get("symbol");
  if (symbol !== null && !/^[A-Z0-9]+\/[A-Z0-9]+$/.test(symbol)) {
    return new Response(null, { status: 400 });
  }
  const view = request.nextUrl.searchParams.get("view");
  if (view === "socket") {
    const endpoint = new URL(process.env.PUBLIC_SOCKET_ORIGIN || origin);
    return Response.json(endpoint.origin, { headers: { "Cache-Control": "no-store" } });
  }
  if (view && (!symbol || !["book", "trades", "ohlcv"].includes(view))) return new Response(null, { status: 400 });
  const encoded = encodeURIComponent(symbol ?? "");
  const candleParams = new URLSearchParams({
    interval: request.nextUrl.searchParams.get("interval") ?? "1H",
    limit: request.nextUrl.searchParams.get("limit") ?? "200",
  });
  const path = !symbol ? "/api/trading-pairs"
    : view === "ohlcv" ? "/api/trades/ohlcv/" + encoded + "?" + candleParams
    : view === "book" ? "/api/orders/book/" + encoded
    : view === "trades" ? "/api/trades/" + encoded + "?limit=20"
    : "/api/trades/ticker/" + encoded;
  try {
    const response = await fetch(new URL(path, origin), {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return new Response(null, { status: response.status });
    const result = await response.json();
    if (!result.success) return new Response(null, { status: 502 });
    return Response.json(result.data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return new Response(null, { status: 502 });
  }
}
