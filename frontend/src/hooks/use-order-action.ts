import { useRef, useState } from "react";
import { RequestError } from "@/services/private.api";
import { cancelOrder, placeOrder } from "@/services/orders.api";
import { plain } from "@/services/wallet.api";
import type { OrderInput } from "@/types/order";

type Action = { key: string; input: OrderInput } | { key: string; cancelId: string; symbol: string };

export function describe(action: Action) {
  if ("cancelId" in action) return "Cancel " + action.symbol + " order " + action.cancelId.slice(0, 8);
  const order = action.input;
  const [base, quote] = order.symbol.split("/");
  const amount = "quoteAmount" in order ? "spend " + order.quoteAmount + " " + quote : order.quantity + " " + base;
  const price = order.type === "LIMIT" ? " at " + order.price + " " + quote : "";
  return order.type + " " + order.side + " · " + amount + price;
}

// The component is keyed by account and market. Only confirmed requests survive a reload.
export function useOrderAction(user: string | null, scope: string, refresh: () => void) {
  const storage = "vx.order." + user + "." + scope;
  const [pending, setPending] = useState<Action | null>(() =>
    user ? JSON.parse(sessionStorage.getItem(storage) ?? "null") : null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [message, setMessage] = useState("");

  async function submit(action: Action) {
    if (!user || lock.current) return false;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      sessionStorage.setItem(storage, JSON.stringify(action));
      setPending(action);
      const result = "input" in action
        ? await placeOrder(user, action.input, action.key)
        : await cancelOrder(user, action.cancelId, action.key);
      const { order } = result;
      const symbol = "input" in action ? action.input.symbol : action.symbol;
      const filled = plain(order.filledQuantity) + " " + symbol.split("/")[0] + " filled";
      const status = order.status.replaceAll("_", " ").toLowerCase();
      const released = ["EXPIRED", "CANCELLED"].includes(order.status) ? " · Unused funds released" : "";
      setMessage((result.alreadyProcessed ? "Already processed · " : "") + symbol + " " + status + " · " + filled + released);
      sessionStorage.removeItem(storage);
      setPending(null);
      return true;
    } catch (error) {
      if (error instanceof RequestError) {
        sessionStorage.removeItem(storage);
        setPending(null);
        setMessage(error.message);
      } else {
        setMessage("Result unknown. Retry the same request to confirm.");
      }
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
      refresh();
    }
  }
  return { submit, busy, pending, message, clear: () => setMessage("") };
}
