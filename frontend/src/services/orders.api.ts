import { privateRequest } from "./private.api";
import type { Order, OrderInput, OrderPage, Fill } from "../types/order";

type Receipt = { order: Pick<Order, "id" | "status" | "filledQuantity" | "quantity">; alreadyProcessed: boolean };

export function placeOrder(user: string, input: OrderInput, key: string) {
  return privateRequest<Receipt>(user, "/api/orders", { method: "POST", key, body: input });
}

export function cancelOrder(user: string, id: string, key: string) {
  return privateRequest<Receipt>(user, "/api/orders?id=" + encodeURIComponent(id), { method: "DELETE", key });
}

export function getOrders(user: string, open: boolean, cursor?: string) {
  const query = new URLSearchParams({ open: String(open) });
  if (cursor) query.set("cursor", cursor);
  return privateRequest<OrderPage>(user, "/api/orders?" + query);
}

export function getFills(user: string) {
  return privateRequest<{ trades: Fill[] }>(user, "/api/orders?view=trades");
}
