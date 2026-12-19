import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { getFills, getOrders } from "@/services/orders.api";
import { plain } from "@/services/wallet.api";
import { describe, useOrderAction } from "@/hooks/use-order-action";
import type { Order, Fill } from "@/types/order";
import { Balances, type WalletProps } from "../wallet";
import type { Market } from "./demo-data";

const tabs = ["Open orders", "Order history", "Trade history", "Balances"];

function timestamp(value: string) {
  return new Date(value).toISOString().slice(0, 19).replace("T", " ");
}

function progress(order: Order) {
  if (order.type === "MARKET" && order.side === "BUY") return plain(order.filledQuantity);
  const percent = Number(order.filledQuantity) / Number(order.quantity) * 100;
  return <>{plain(order.filledQuantity)}<progress value={percent} max={100} aria-label="Filled percentage"/></>;
}

type Props = {
  balances: WalletProps;
  market: Market;
  active: number;
  setActive: (index: number) => void;
};

export function Activity({ market, active, setActive, balances }: Props) {
  const { user, rows, refresh } = balances.wallet;
  const [current, setCurrent] = useState(true);
  const [orders, setOrders] = useState<Order[]>([]);
  const [fills, setFills] = useState<Fill[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState(false);
  const [detail, setDetail] = useState<Order>();
  const action = useOrderAction(user, "cancellation", refresh);
  const pair = market.base + "/" + market.quote;
  const open = active === 0;
  const trades = active === 2;

  useEffect(() => {
    if (!user || active === 3) return;
    let cancelled = false;
    async function load(id: string) {
      try {
        if (trades) {
          const result = await getFills(id);
          if (cancelled) return;
          setFills(result.trades);
          setMore(false);
        } else {
          const list: Order[] = [];
          let cursor: string | undefined;
          for (let i = 0; i < pages; i++) {
            const page = await getOrders(id, open, cursor);
            if (cancelled) return;
            list.push(...page.orders);
            cursor = page.pagination.nextCursor ?? undefined;
            if (!cursor) break;
          }
          setOrders(list);
          setMore(!!cursor);
        }
        setLoaded(true);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void load(user);
    return () => { cancelled = true; };
  }, [user, active, open, trades, rows, pages]);

  const visible = orders.filter(order => (!current || order.tradingPair.symbol === pair) &&
    (!open || order.status === "OPEN" || order.status === "PARTIALLY_FILLED"));
  const executions = fills.filter(fill => !current || fill.symbol === pair);
  const selected = detail && visible.find(order => order.id === detail.id);
  async function cancel() {
    const request = action.pending ?? (selected && {
      cancelId: selected.id, symbol: selected.tradingPair.symbol, key: crypto.randomUUID(),
    });
    if (!request) return;
    await action.submit(request);
    setDetail(undefined);
  }
  function switchTab(index: number) {
    if (active === index) return;
    setLoaded(false);
    setFailed(false);
    setPages(1);
    setMore(false);
    setActive(index);
  }
  return <section className="panel activity" id="activity">
    <div className="bar tabs">{tabs.map((tab, i) => <button key={tab} aria-pressed={active === i}
      onClick={() => switchTab(i)}>{tab}{i === 0 && open && loaded && <em>{visible.length}{more && "+"}</em>}</button>)}</div>
    {active === 3 ? <Balances {...balances}/> : !user ?
      <button className="noLevels" onClick={balances.open}>Sign in to view your orders</button> : <>
      <div className="filter between"><label><input type="checkbox" checked={current} onChange={() => setCurrent(!current)}/> Current market</label>
        <button onClick={refresh}>Refresh</button></div>
      {action.message && <p className="orderNotice" role="status">{action.message}</p>}
      {action.pending && !action.busy && <button className="accent" onClick={cancel}>Retry · {describe(action.pending)}</button>}
      {failed ? <button className="noLevels" onClick={refresh}>Unable to load activity · Retry</button> :
        !loaded ? <p className="noLevels">Loading…</p> :
        <div className="tablewrap"><table>
          <thead><tr>{["Market · UTC", "Side", "Price", "Amount", trades ? "Fee" : "Filled", trades ? "Role" : "Status", open ? "Action" : trades ? "Total" : "Type"].map(title => <th key={title}>{title}</th>)}</tr></thead>
          <tbody>{trades ? executions.map(fill => <tr key={fill.id}>
            <td>{fill.symbol}<small>{timestamp(fill.createdAt)}</small></td>
            <td className={fill.side === "BUY" ? "green" : "red"}>{fill.side}</td>
            <td>{plain(fill.price)}</td><td>{plain(fill.quantity)}</td>
            <td>{fill.fee.amount === null ? "—" : plain(fill.fee.amount) + " " + fill.fee.asset}</td>
            <td>{fill.role ?? "—"}</td><td>{plain(fill.quoteQuantity)}</td>
          </tr>) : visible.map(order => <tr key={order.id}>
            <td><button className="accent" onClick={() => setDetail(order)}>{order.tradingPair.symbol}</button><small>{timestamp(order.createdAt)}</small></td>
            <td className={order.side === "BUY" ? "green" : "red"}>{order.side}</td>
            <td>{order.price ? plain(order.price) : "Market"}</td>
            <td>{order.quoteAmount ? plain(order.quoteAmount) + " " + order.tradingPair.symbol.split("/")[1] : plain(order.quantity)}</td>
            <td>{progress(order)}</td>
            <td><span className="badge">{order.status.toLowerCase().replaceAll("_"," ")}</span></td>
            <td>{open ? <button disabled={!!action.pending || action.busy} onClick={() => setDetail(order)}>Cancel</button> : order.type}</td>
          </tr>)}</tbody>
        </table>
        {!(trades ? executions.length : visible.length) && <p>No matching {tabs[active].toLowerCase()}</p>}
        {more && <button className="noLevels" onClick={() => setPages(pages + 1)}>Load older orders</button>}
        {trades && fills.length === 50 && <small>Latest 50 executions across markets</small>}
      </div>}
    </>}
    {selected && <dialog aria-label="Order details" ref={d => { if (d && !d.open) d.showModal(); }} onCancel={() => setDetail(undefined)}>
      <div className="bar"><h2>{selected.tradingPair.symbol} · {selected.side} {selected.type}</h2><button aria-label="Close" onClick={() => setDetail(undefined)}><X/></button></div>
      <p>{selected.status.toLowerCase().replaceAll("_"," ")} · {timestamp(selected.createdAt)} UTC</p>
      {selected.price && <p>Limit price · {plain(selected.price)}</p>}
      {selected.quoteAmount && <p>Budget · {plain(selected.quoteAmount)} {selected.tradingPair.symbol.split("/")[1]}</p>}
      <p>Filled · {plain(selected.filledQuantity)} {selected.tradingPair.symbol.split("/")[0]}</p>
      <small>Order ID {selected.id}</small>
      {open && !action.pending && <>
        <p>Cancel the unfilled quantity and release its reservation?</p>
        <button className="primary" disabled={action.busy} onClick={cancel}>Confirm cancellation</button>
      </>}
    </dialog>}
  </section>;
}
