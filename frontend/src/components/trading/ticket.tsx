import { useState, useImperativeHandle, type Ref } from "react";
import { useOrderAction, describe } from "@/hooks/use-order-action";
import type { OrderInput } from "@/types/order";
import { Eye, EyeOff, X } from "lucide-react";
import type { Book } from "@/services/market-stream";
import type { Wallet } from "@/types/wallet";
import { plain } from "@/services/wallet.api";
import { decimal, units, reserve, type Market } from "./demo-data";

export type TicketActions = { chooseSide: (buy: boolean) => void; choosePrice: (price: string) => void };
type Props = {
  wallets?: Wallet[];
  book?: Book; last?: string;
  ref: Ref<TicketActions>; market: Market; hidden: boolean; toggleHidden: () => void;
  user: string | null; refresh: () => void; signIn: () => void;
};

export function Ticket({ wallets, book, last, ref, market: m, hidden, toggleHidden, user, refresh, signIn }: Props) {
  const [buy, setBuy] = useState(true);
  const [limit, setLimit] = useState(true);
  const [draft, setPrice] = useState<string>();
  const best = (buy ? book?.asks : book?.bids)?.[0]?.price;
  const price = draft ?? last ?? best ?? "";
  const [amount, setAmount] = useState("");
  const [allocation, setAllocation] = useState<{ percent: number; balance: string }>();
  const [review, setReview] = useState<{ key: string; input: OrderInput }>();
  const action = useOrderAction(user, m.slug, refresh);
  const signedIn = !!user;
  const [error, setError] = useState("");
  const spend = buy && !limit;
  const asset = buy ? m.quote : m.base;
  const wallet = wallets?.find(row => row.asset.symbol === asset);
  const balance = wallet ? plain(wallet.availableBalance) : "";
  const precision = spend ? m.quoteDecimals : m.quantityDecimals;
  // Discard dust below the order step only for allocation, never for display.
  const placesToSpend = buy ? m.quoteDecimals : m.quantityDecimals;
  const [whole, fraction = ""] = balance.split(".");
  const balanceUnits = units(whole + (fraction ? "." + fraction.slice(0, placesToSpend) : ""), placesToSpend) ?? 0n;
  const priceUnits = units(limit ? price : best ?? "", m.priceDecimals) ?? 0n;
  const amountUnits = units(amount, precision) ?? 0n;
  const total = spend ? amountUnits : reserve(priceUnits, amountUnits, m);
  const scale = 10n ** BigInt(m.priceDecimals + m.quantityDecimals);
  const quoteScale = 10n ** BigInt(m.quoteDecimals);
  const baseQuantity = !spend ? amountUnits : priceUnits ? amountUnits * scale / (priceUnits * quoteScale) : 0n;
  const gross = priceUnits * baseQuantity * quoteScale / scale;
  const places = buy ? (m.base === "ETH" ? 18 : m.quantityDecimals) : m.quoteDecimals;
  const received = buy ? baseQuantity * 10n ** BigInt(places - m.quantityDecimals) : gross;
  const fee = received / 1000n;
  const unit = buy ? m.base : m.quote;
  const minimumError = limit && priceUnits && amountUnits && !gross
    ? "Minimum order value is " + decimal(1n, m.quoteDecimals) + " " + m.quote + "." : "";

  const cost = buy ? total : amountUnits;
  const percent = allocation?.balance === balance ? allocation.percent : (balanceUnits ? Math.min(100, Number(cost * 100n / balanceUnits)) : 0);
  const side = buy ? "Buy" : "Sell";

  function chooseSide(next: boolean) {
    if (next === buy) return;
    if (limit) setPrice(price);
    setBuy(next);
    reset();
  }
  function choosePrice(next: string) {
    if (spend) setAmount("");
    setLimit(true);
    setPrice(next);
    if (buy) setAllocation(undefined);
    action.clear();
    setError("");
  }
  useImperativeHandle(ref, () => ({ chooseSide, choosePrice }));

  function reset() { action.clear(); setAmount(""); setAllocation(undefined); setError(""); }
  function allocate(p: number) {
    if (limit && !priceUnits) return setError("Enter a valid price first.");
    const available = balanceUnits * BigInt(p) / 100n;
    const qty = buy && limit ? available * scale / (priceUnits * quoteScale) : available;
    if (limit) setPrice(price);
    setAmount(p ? decimal(qty, precision) : "");
    action.clear();
    setAllocation({ percent: p, balance });
    setError("");
  }

  function prepare() {
    const symbol = m.base + "/" + m.quote;
    const input: OrderInput = limit
      ? { symbol, type: "LIMIT", side: buy ? "BUY" : "SELL", price, quantity: amount }
      : buy ? { symbol, type: "MARKET", side: "BUY", quoteAmount: amount }
      : { symbol, type: "MARKET", side: "SELL", quantity: amount };
    setReview({ input, key: crypto.randomUUID() });
  }
  async function confirm() {
    const request = action.pending ?? review;
    if (!request) return;
    const success = await action.submit(request);
    setReview(undefined);
    if (success) {
      setAmount("");
      setAllocation(undefined);
      setError("");
    }
  }
  return <section className="panel ticket">
    <div className="bar"><h2>Place order</h2><span className="tag">Spot</span></div>
    <form onChange={() => action.clear()} onSubmit={event => {
      event.preventDefault();
      if (!signedIn) return signIn();
      if (action.pending || action.busy || review) return;
      if (!wallet) return setError("Balance unavailable.");
      if (!limit && !best) return setError("No matching liquidity available.");
      if (!priceUnits) return setError("Enter a positive price with up to " + m.priceDecimals + " decimals.");
      if (!amountUnits) return setError("Enter a positive amount with up to " + precision + " decimals.");
      if (cost > balanceUnits) return setError("Insufficient available balance.");
      if (minimumError) return;
      if (!baseQuantity || !gross) return setError("Amount is too small.");
      prepare();
    }}>
      <div className="sides">{["Buy", "Sell"].map(s => <button type="button" key={s} aria-pressed={side === s} onClick={() => chooseSide(s === "Buy")}>{s}</button>)}</div>
      <div className="kinds">{["Limit", "Market"].map((type,i) => <button type="button" key={type} aria-pressed={limit === !i} onClick={() => { if (limit !== !i) { setLimit(!i); reset(); } }}>{type}</button>)}
      <button type="button" className="best" disabled={!best} onClick={() => best && choosePrice(best)}>Best {buy ? "ask" : "bid"} {best ?? "—"}</button></div>
      <div className="between available"><span><button type="button" onClick={toggleHidden} aria-label={hidden ? "Show balances" : "Hide balances"}>{hidden ? <EyeOff size={15}/> : <Eye size={15}/>}</button> Available</span><strong>{hidden ? "••••" : balance || "—"} {asset}</strong></div>
      {limit ? <label className="field">Price<input inputMode="decimal" value={price} onChange={e => { setPrice(e.target.value); if (buy) setAllocation(undefined); setError(""); }}/><b>{m.quote}</b></label> :
        <div className="field">Price<strong>Market price</strong></div>}
      <label className="field">{spend ? "Spend" : "Amount"}<input inputMode="decimal" placeholder="0.00" value={amount} onChange={e => { if (limit) setPrice(price); setAmount(e.target.value); setAllocation(undefined); setError(""); }}/><b>{spend ? m.quote : m.base}</b></label>
      <input disabled={!wallet || hidden} className="slider" aria-label="Percentage of available balance" type="range" min="0" max="100" value={percent} onChange={e => allocate(Number(e.target.value))}/>
      <div className="allocation">{[25,50,75,100].map(p => <button type="button" key={p} disabled={!wallet || hidden} aria-pressed={percent === p} onClick={() => allocate(p)}>{p}%</button>)}</div>
      <div className="between"><span>{spend ? "Est. quantity" : limit ? "Order total" : "Est. proceeds"}</span><strong>{spend ? decimal(baseQuantity,m.quantityDecimals) + " " + m.base : decimal(buy ? total : gross,m.quoteDecimals) + " " + m.quote}</strong></div>
      <div className="between"><span>Est. fee (0.1%)</span><strong>{decimal(fee, places)} {unit}</strong></div>
      <div className="between"><span>Est. receive</span><strong>{decimal(received - fee, places)} {unit}</strong></div>
      {(minimumError || error) && <small role="alert" className="red">{minimumError || error}</small>}
      {!action.pending && <button className={"submit " + (buy ? "buy" : "sell")} disabled={action.busy || (signedIn && (!!minimumError || !wallet))}>
        {signedIn ? "Review " + side.toLowerCase() + " · " + m.base : "Sign in to trade"}
      </button>}
      {action.pending && <button type="button" className="primary" disabled={action.busy} onClick={confirm}>
        {action.busy ? "Submitting…" : "Retry · " + describe(action.pending)}
      </button>}
      {action.message && <small role="status">{action.message}</small>}
      {!limit && <small>Estimated at the best price. Fills can span several prices. Any unfilled remainder expires.</small>}
    </form>
    {review && <dialog aria-label="Confirm order" ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }}
      onCancel={event => { if (action.busy) event.preventDefault(); else setReview(undefined); }}>
      <div className="bar"><h2>Confirm {review.input.symbol} order</h2><button disabled={action.busy} aria-label="Close" onClick={() => setReview(undefined)}><X/></button></div>
      <p>{describe(review)}</p>
      <small>{review.input.type === "LIMIT" ? "Unfilled funds stay locked until execution or cancellation." :
        "Execution uses available liquidity. The price can change and any remaining funds are released."}</small>
      <p>This places an order on the exchange using simulated funds.</p>
      <button className="primary" disabled={action.busy} onClick={confirm}>{action.busy ? "Submitting…" : "Confirm order"}</button>
    </dialog>}
  </section>;
}
