import { useState } from "react";
import { CircleHelp, Wallet, X } from "lucide-react";
import { decimal, units, reserve, type Market, demoBalances } from "./demo-data";

export function Ticket({ market: m, selected }: { market: Market; selected: string }) {
  const [buy, setBuy] = useState(true);
  const [limit, setLimit] = useState(true);
  const [price, setPrice] = useState(selected);
  const [amount, setAmount] = useState("");
  const [percent, setPercent] = useState(0);
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const spend = buy && !limit;
  const asset = buy ? m.quote : m.base;
  const balance = demoBalances[asset as keyof typeof demoBalances].available;
  const precision = spend ? m.quoteDecimals : m.quantityDecimals;
  const balanceUnits = units(balance, buy ? m.quoteDecimals : m.quantityDecimals)!;
  const priceUnits = units(limit ? price : m.price.toFixed(m.priceDecimals), m.priceDecimals) ?? 0n;
  const amountUnits = units(amount, precision) ?? 0n;
  const total = spend ? amountUnits : reserve(priceUnits, amountUnits, m);
  const scale = 10n ** BigInt(m.priceDecimals + m.quantityDecimals);
  const quoteScale = 10n ** BigInt(m.quoteDecimals);
  const baseQuantity = spend ? amountUnits * scale / (priceUnits * quoteScale) : amountUnits;
  const fee = buy ? decimal(baseQuantity / 1000n, m.quantityDecimals) : decimal(total / 1000n, m.quoteDecimals);
  const cost = buy ? total : amountUnits;
  const side = buy ? "Buy" : "Sell";

  function reset() { setAmount(""); setPercent(0); setError(""); }
  function allocate(p: number) {
    if (limit && !priceUnits) return setError("Enter a valid price first.");
    const available = balanceUnits * BigInt(p) / 100n;
    const qty = buy && limit ? available * scale / (priceUnits * quoteScale) : available;
    setAmount(decimal(qty, precision));
    setPercent(p);
    setError("");
  }

  return <section className="panel ticket">
    <div className="bar"><h2>Place order</h2><span className="tag">Spot</span></div>
    <form onSubmit={event => {
      event.preventDefault();
      if (!priceUnits) return setError("Enter a positive price with up to " + m.priceDecimals + " decimals.");
      if (!amountUnits) return setError("Enter a positive amount with up to " + precision + " decimals.");
      if (cost > balanceUnits) return setError("Insufficient demo balance.");
      if (!baseQuantity || !total) return setError("Amount is too small.");
      setReview(true);
    }}>
      <div className="sides">{["Buy", "Sell"].map(s => <button type="button" key={s} aria-pressed={side === s} onClick={() => { setBuy(s === "Buy"); reset(); }}>{s}</button>)}</div>
      <div className="kinds">{["Limit", "Market"].map((type,i) => <button type="button" key={type} aria-pressed={limit === !i} onClick={() => { setLimit(!i); reset(); }}>{type}</button>)}
      <span title={limit ? "Trade at your limit price or better." : "Trade at available prices. Any unused funds are returned."}><CircleHelp size={16}/></span></div>
      <div className="between available"><span><Wallet size={14}/> Available</span><strong>{balance} {asset}</strong></div>
      {limit ? <label className="field">Price<input inputMode="decimal" value={price} onChange={e => { setPrice(e.target.value); setPercent(0); setError(""); }}/><b>{m.quote}</b></label> :
        <div className="field">Price<strong>Market price</strong></div>}
      <label className="field">{spend ? "Spend" : "Amount"}<input inputMode="decimal" placeholder="0.00" value={amount} onChange={e => { setAmount(e.target.value); setPercent(0); setError(""); }}/><b>{spend ? m.quote : m.base}</b></label>
      <div className="allocation">{[25,50,75,100].map(p => <button type="button" key={p} aria-pressed={percent === p} onClick={() => allocate(p)}>{p}%</button>)}</div>
      <div className="between"><span>{spend ? "Est. quantity" : limit ? "Order total" : "Est. proceeds"}</span><strong>{spend ? decimal(baseQuantity,m.quantityDecimals) + " " + m.base : decimal(total,m.quoteDecimals) + " " + m.quote}</strong></div>
      <div className="between"><span>Est. fee (0.1%)</span><strong>{fee} {buy ? m.base : m.quote}</strong></div>
      {error && <p role="alert" className="red">{error}</p>}
      <button className={"submit " + (buy ? "buy" : "sell")}>{side} {m.base}</button>
      {!limit && <small>Estimates use the sample last price. Actual fills depend on available liquidity.</small>}
    </form>
    {review && <dialog ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }} onCancel={() => setReview(false)}>
      <div className="bar"><h2>Order preview</h2><button aria-label="Close preview" onClick={() => setReview(false)}><X/></button></div>
      <p>{limit ? "Limit" : "Market"} · {side} {spend ? "with " : ""}{amount} {spend ? m.quote : m.base} {limit && "at " + price + " " + m.quote}</p>
      <p>Demo mode uses sample balances. This preview stays in your browser.</p>
      <button className="primary" onClick={() => setReview(false)}>Back to ticket</button>
    </dialog>}
  </section>;
}
