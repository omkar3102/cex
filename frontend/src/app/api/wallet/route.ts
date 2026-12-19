import type { NextRequest } from "next/server";
import { fail, forwardPrivate } from "../private";

export function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get("view") !== "history") return forwardPrivate(request, "/api/wallets");
  const query = new URLSearchParams({ limit: "10" });
  const cursor = params.get("cursor");
  if (cursor) query.set("cursor", cursor);
  return forwardPrivate(request, "/api/ledger/history?" + query);
}

export function POST(request: NextRequest) {
  const action = request.nextUrl.searchParams.get("action");
  if (action !== "deposit" && action !== "withdraw") return fail("Invalid funding request", 400);
  return forwardPrivate(request, "/api/ledger/" + action);
}
