import type { NextRequest } from "next/server";
import { fail, forwardPrivate } from "../private";

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get("view") === "trades") return forwardPrivate(request, "/api/trades/my/history");
  const query = new URLSearchParams({ limit: "50", open: String(params.get("open") === "true") });
  const cursor = params.get("cursor");
  if (cursor) query.set("cursor", cursor);
  return forwardPrivate(request, "/api/orders?" + query);
}

export function POST(request: NextRequest) {
  return forwardPrivate(request, "/api/orders");
}

export function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return fail("Invalid order ID", 400);
  return forwardPrivate(request, "/api/orders/" + id);
}
