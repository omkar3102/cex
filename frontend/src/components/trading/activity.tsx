import { useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { demoBalances, type Market, number } from "./demo-data";

const tabs = ["Open orders", "Order history", "Trade history", "Balances"];

export function Balances({ onView }: { onView?: () => void }) {
  return <section className="panel balances">
    <div className="bar"><h2>Spot balances</h2>{onView && <button onClick={onView}>View all <ArrowUpRight size={14}/></button>}</div>
    <div className="row labels"><span>Asset</span><span>Available</span><span>Locked</span></div>
    {Object.entries(demoBalances).map(([asset, item]) => <div className="row" key={asset}>
      <strong><i className={"coin " + asset}>{asset === "BTC" ? "₿" : asset === "ETH" ? "◆" : "₮"}</i>{asset}</strong>
      <span>{item.available}</span><span>{item.locked}</span></div>)}
  </section>;
}

export function Activity({ market, active, setActive }: { market: Market; active: number; setActive: (n: number) => void }) {
  const [cancelled, setCancelled] = useState<number[]>([]);
  const pair = market.base + "/" + market.quote;
  const orders = [
    ["14:28:05", "Buy", 0.982, "0.0500", "0", "Open"],
    ["13:54:20", "Sell", 1.024, "0.0250", "0", "Open"],
    ["12:36:17", "Buy", 0.991, "0.0120", "0.0120", "Filled"],
    ["11:05:32", "Sell", 1.012, "0.0800", "0.0300", "Expired"],
  ] as const;
  return <section className="panel activity" id="activity">
    <div className="bar tabs">{tabs.map((tab, i) => <button key={tab} aria-pressed={active === i} onClick={() => setActive(i)}>{tab}{i === 0 && <em>{2 - cancelled.length}</em>}</button>)}</div>
    {active === 3 ? <Balances/> : <div className="tablewrap"><table>
      <thead><tr>{["Time", "Market", "Side", "Price", "Amount", active === 2 ? "Fee" : "Filled", active === 2 ? "Role" : "Status", active === 0 ? "Action" : "Type"].map(title => <th key={title}>{title}</th>)}</tr></thead>
      <tbody>{orders.map(([time, side, factor, qty, filled, status],i) => {
        const open = status === "Open" && !cancelled.includes(i);
        if ((active === 0 && !open) || (active === 2 && i < 2)) return null;
        return <tr key={time}>
          <td>{time}</td><td>{pair}</td><td className={side === "Buy" ? "green" : "red"}>{side}</td>
          <td>{number(market.price * factor, market.priceDecimals)}</td><td>{active === 2 ? filled : qty}</td>
          <td>{active === 2 ? (side === "Buy" ? "0.000012 " + market.base : number(market.price * factor * 0.00003, mDecimals(market)) + " " + market.quote) : filled}</td>
          <td>{active === 2 ? "Taker" : cancelled.includes(i) ? "Cancelled" : status}</td>
          <td>{active === 0 ? <button aria-label={"Cancel demo order " + time} onClick={() => setCancelled([...cancelled,i])}><X size={13}/>Cancel</button> : i === 3 ? "Market" : "Limit"}</td>
        </tr>;
      })}</tbody></table>{active === 0 && cancelled.length === 2 && <p>No open demo orders</p>}</div>}
  </section>;
}

function mDecimals(market: Market) { return market.quote === "ETH" ? 8 : 6; }
