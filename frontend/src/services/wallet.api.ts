import { privateRequest } from "./private.api";
import type { Funding, HistoryPage, Wallet } from "../types/wallet";

export { RequestError as WalletError } from "./private.api";

// The server sends decimal strings, including scientific notation for small balances.
export function plain(value: string) {
  return (new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 18 })
    .format as unknown as (amount: string) => string)(value);
}

export function getWallets(user: string) {
  return privateRequest<Wallet[]>(user, "/api/wallet");
}

export function getHistory(user: string, cursor?: string) {
  const query = new URLSearchParams({ view: "history", limit: "10" });
  if (cursor) query.set("cursor", cursor);
  return privateRequest<HistoryPage>(user, "/api/wallet?" + query);
}

export function fund(user: string, input: Funding) {
  return privateRequest<{ alreadyProcessed: boolean; ledgerEntry: { id: string } }>(user, "/api/wallet?action=" + input.action, {
    method: "POST", key: input.key, body: { assetSymbol: input.assetSymbol, amount: input.amount },
  });
}
