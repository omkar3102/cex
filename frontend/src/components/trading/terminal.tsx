"use client";

import { useMarkets } from "@/hooks/use-markets";
import { changeText, formatAmount, type Ticker } from "@/services/markets.api";
import Link from "next/link";
import { AccountUpdates } from "../account-updates";
import { useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, Search, Star, X, Wallet, Radio } from "lucide-react";
import { Account } from "../account";
import { PriceChart } from "./chart";
import { Ticket, type TicketActions } from "./ticket";
import { useWallet } from "@/hooks/use-wallet";
import { Balances, WalletPanel } from "../wallet";
import { Activity } from "./activity";
import type { MarketState } from "@/services/market-stream";
import type { PairInfo } from "@/services/markets.api";
import { markets, decimal, units, type Market } from "./demo-data";

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

function usePreference(key: string) {
  const value = useSyncExternalStore(subscribe, () => localStorage.getItem(key) === "1", () => false);
  function toggle() {
    localStorage.setItem(key, value ? "0" : "1");
    window.dispatchEvent(new Event("storage"));
  }
  return [value, toggle] as const;
}

function subscribeNetwork(update: () => void) {
  window.addEventListener("online", update);
  window.addEventListener("offline", update);
  return () => {
    window.removeEventListener("online", update);
    window.removeEventListener("offline", update);
  };
}

function Pair({ market }: { market: Pick<Market, "base" | "quote" | "mark"> }) {
  return <span className="pair"><i className={"coin " + market.base}>{market.mark}</i>{market.base}/{market.quote}</span>;
}

type PanelProps = { market: PairInfo; stream?: MarketState };

function Depth({ market: m, stream, select }: PanelProps & { select?: (price: string) => void }) {
  const [view, setView] = useState("Both");
  const [group, setGroup] = useState(0);
  const digits = m.priceDecimals;
  const steps = digits === 2 ? [1n, 100n, 1000n] : [1n, 10n ** BigInt(Math.max(1, digits - 3)), 10n ** BigInt(Math.max(2, digits - 2))];
  const step = steps[group];
  const book = stream?.book;
  function levels(side: "asks" | "bids") {
    const grouped = new Map<bigint, bigint>();
    for (const row of book?.[side] ?? []) {
      const price = units(row.price, digits);
      const quantity = units(row.quantity, m.quantityDecimal);
      if (!price || !quantity) continue;
      const key = (side === "asks" ? price + step - 1n : price) / step * step;
      grouped.set(key, (grouped.get(key) ?? 0n) + quantity);
    }
    let depth = 0n;
    return Array.from(grouped).slice(0, view === "Both" ? 8 : 16).map(([price, quantity]) => {
      depth += quantity;
      return { price: decimal(price, digits), quantity, depth };
    });
  }
  const asks = levels("asks"), bids = levels("bids");
  const buy = bids.at(-1)?.depth ?? 0n, sell = asks.at(-1)?.depth ?? 0n;
  const share = Number(buy * 1000n / (buy + sell || 1n)) / 10;
  const maximum = view === "Bids" ? buy : view === "Asks" ? sell : buy > sell ? buy : sell;
  const ask = units(book?.asks[0]?.price ?? "", digits);
  const bid = units(book?.bids[0]?.price ?? "", digits);
  const difference = ask && bid ? ask - bid : null;
  const spread = difference === null ? "—" : difference < 0n ? "Crossed" : formatAmount(decimal(difference, digits), digits);
  function rows(side: "ask" | "bid") {
    const list = side === "ask" ? asks : bids;
    if (!list.length) return <p className="noLevels">{!book ? stream?.stale ? "Book unavailable" : "Loading…" : "No " + side + "s"}</p>;
    const lines = list.map(({price, quantity, depth}) =>
      <button key={price} className={"row level " + side} disabled={!select || price === "0"}
        onClick={() => select?.(price)} title={select ? "Use " + price + " as limit price" : undefined}>
        <i style={{width: Number(depth * 10000n / maximum) / 100 + "%"}}/>
        <span>{formatAmount(price,digits)}</span>
        <span>{formatAmount(decimal(quantity,m.quantityDecimal),m.quantityDecimal)}</span>
        <span>{formatAmount(decimal(depth,m.quantityDecimal),m.quantityDecimal)}</span>
      </button>);
    return side === "ask" ? lines.reverse() : lines;
  }
  return <section className="panel book">
    <div className="bar"><h2>Order book</h2><div className="views">{["Both","Bids","Asks"].map((name,i) => <button key={name} className={"depth" + i} aria-pressed={view === name} title={name} onClick={() => setView(name)}><i/><i/><i/></button>)}</div></div>
    <div className="between grouping"><select aria-label="Price grouping" value={group} onChange={event => setGroup(Number(event.target.value))}>{steps.map((step,i) => <option value={i} key={i}>{decimal(step,digits)}</option>)}</select><span>Spread <strong>{spread}</strong></span></div>
    <div className="row labels"><span>Price ({m.quote})</span><span>Size ({m.base})</span><span>Total ({m.base})</span></div>
    <div className="depthRows">{view !== "Bids" && rows("ask")}
      <div className="mid"><strong className={tone(stream?.ticker)}>{formatAmount(stream?.ticker?.lastPrice,digits)}</strong><span>Last price</span></div>
      {view !== "Asks" && rows("bid")}</div>
    {view === "Both" && buy + sell > 0n && <div className="ratio"><div className="between"><span className="green">Bids {share.toFixed(1)}%</span><span className="red">{(100-share).toFixed(1)}% Asks</span></div><div><i style={{width: share + "%"}}/></div></div>}
  </section>;
}

function Recent({ market, stream }: PanelProps) {
  const trades = stream?.trades;
  return <section className="panel recent">
    <div className="bar"><h2>Recent trades</h2><span>UTC</span></div>
    <div className="row labels"><span>Price ({market.quote})</span><span>Size ({market.base})</span><span>Time</span></div>
    {!trades?.length && <p className="noLevels">{trades ? "No trades yet" : stream?.stale ? "Trades unavailable" : "Loading…"}</p>}
    {trades?.map((trade,i) => {
      const ticks = (price: string) => units(formatAmount(price, market.priceDecimals).replaceAll(",", ""), market.priceDecimals) ?? 0n;
      const direction = ticks(trade.price) - ticks(trades[i+1]?.price ?? trade.price);
      return <div className="row" key={trade.id}>
        <span className={direction > 0 ? "green" : direction < 0 ? "red" : ""}>{formatAmount(trade.price,market.priceDecimals)}</span>
        <span>{formatAmount(trade.quantity,market.quantityDecimal)}</span>
        <span>{new Date(trade.createdAt).toISOString().slice(11,19)}</span>
      </div>;
    })}
  </section>;
}

function tone(ticker?: Ticker) {
  const change = Number(ticker?.priceChangePercent);
  return change > 0 ? "green" : change < 0 ? "red" : "";
}

export function TradingTerminal({ slug }: { slug: string }) {
  const offline = useSyncExternalStore(subscribeNetwork, () => !navigator.onLine, () => false);
  const [menu, setMenu] = useState("");
  const feed = useMarkets(slug, menu === "Markets");
  const available = feed.pairs ?? [];
  const selected = available.find(pair => pair.slug === slug);
  const ticker = selected ? feed.tickers[slug] : undefined;
  const m = markets.find(pair => pair.slug === slug);
  const [search, setSearch] = useState("");
  const favorites = useSyncExternalStore(subscribe, () =>
    available.filter(pair => localStorage.getItem("vx.favorite." + pair.slug) === "1").map(pair => pair.slug).join(","), () => "");
  const [starred, toggleStar] = usePreference("vx.favorite." + slug);
  const [hidden, toggleHidden] = usePreference("vx.hideBalances");

  const ticket = useRef<TicketActions>(null);
  const account = useRef<HTMLDialogElement>(null);
  const [user, setUser] = useState<string | null>(null);
  const wallet = useWallet(user);
  const [welcome, setWelcome] = useState<string>();
  const guided = menu === "Wallet" && !!user && welcome === user;
  function closeMenu() {
    setMenu("");
    setWelcome(undefined);
  }
  function openWallet() {
    if (!user) return account.current?.showModal();
    wallet.refresh();
    setMenu("Wallet");
  }
  const balances = { wallet, hidden, toggleHidden, open: openWallet };
  const [compact, setCompact] = useState(false);
  const [active, setActive] = useState(0);
  const [mobile, setMobile] = useState("Chart");
  const matches = available.filter(pair => pair.slug.includes(search.trim().toUpperCase().replace("/","-")) ||
    pair.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => Number(favorites.includes(b.slug)) - Number(favorites.includes(a.slug)));
  function openTicket(side?: boolean) {
    if (side !== undefined) ticket.current?.chooseSide(side);
    setMobile("Trade");
    if (window.matchMedia("(max-width: 760px)").matches) window.scrollTo({top:0});
  }
  const precision = selected?.priceDecimals;
  const stats = [
    ["24h change", changeText(ticker, precision)],
    ["24h high", formatAmount(ticker?.highPrice, precision)],
    ["24h low", formatAmount(ticker?.lowPrice, precision)],
    ["24h volume (" + selected?.base + ")", formatAmount(ticker?.volume)],
    ["24h volume (" + selected?.quote + ")", formatAmount(ticker?.quoteVolume)]
  ];
  const failed = offline || feed.unavailable || feed.current?.stale;
  const state = failed ? (ticker ? "Market data may be stale" : "Market data unavailable")
    : !feed.pairs ? "Loading markets…" : !available.length ? "No active markets"
    : !selected ? "Market inactive or unavailable" : !ticker ? "Loading ticker…"
    : ticker.lastPrice === null ? "No trades yet" : ticker.highPrice === null ? "No trades in 24h" : "";
  function showActivity(index: number) {
    setActive(index);
    setMobile("Activity");
    requestAnimationFrame(() => document.getElementById("activity")?.scrollIntoView({ block: "nearest" }));
  }
  return <>
    <header className="top">
      <Link className="brand" href="/" aria-label="VelocityX"><span>Velocity<b>X</b></span></Link>
      <nav>
        <button onClick={() => { setSearch(""); setMenu("Markets"); }}>Markets</button>
        <button className="current" onClick={() => { setMobile("Chart"); window.scrollTo({top:0}); }}>Trade <ChevronDown size={14}/></button>
        {m && selected && <button onClick={() => showActivity(0)}>Orders</button>}

      </nav>
      <div className="account">
        <span className="demo"><Radio size={15}/>{feed.current?.simulated ? "Demo · Bots on" : "Demo trading"}</span>
        {user && <button className="wallet" aria-label="Wallet" onClick={openWallet}><Wallet size={16}/><span>Wallet</span></button>}
        {user && <AccountUpdates key={user} user={user} refresh={wallet.refresh} hidden={hidden}/>}
        <Account dialog={account} onSession={setUser} onRegistered={id => {
          setWelcome(id);
          setMenu("Wallet");
        }}/>
      </div>
    </header>
    <main>

      <section className="panel stats">
        <div className="picker"><button aria-label="Favorite pair" aria-pressed={starred} onClick={toggleStar}><Star size={17} fill={starred ? "currentColor" : "none"}/></button>
        <button onClick={() => setMenu("Markets")}>{selected ? <Pair market={selected}/> : slug.replace("-", "/")}<ChevronDown size={17}/></button></div>
        <strong className={tone(ticker)}>{formatAmount(ticker?.lastPrice, precision)}</strong>
        {selected && stats.map(([label,value],i) => <div className="metric" key={label}><span>{label}</span><b className={i === 0 ? tone(ticker) : ""}>{value}</b></div>)}
      </section>
      <div className="feedStatus" role="status">
        <span>{selected && <b className={feed.current?.status === "Live" && !failed ? "green" : ""}>{offline ? "Offline" : failed ? "Delayed" : feed.current?.status ?? "Connecting"} · </b>}{state || "Market data"}</span>
        {(failed || (feed.pairs && !selected)) && <button onClick={feed.retry}>Retry</button>}
        {m && selected && <small>{feed.current?.simulated ? "Simulated funds · Trading bots active" : "Orders use simulated funds"}</small>}
      </div>
      {m && selected ? <>
      <div className="mobilebar">{["Chart","Book","Trade","Activity"].map(name => <button key={name} aria-pressed={mobile === name} onClick={() => setMobile(name)}>{name}</button>)}</div>
      {mobile === "Trade" && <button className="compactToggle" aria-pressed={compact} onClick={() => setCompact(!compact)}>{compact ? "Hide" : "Show"} order book</button>}
      <div className={"terminal mobile-" + mobile + (compact ? " compact" : "")}>
        <Depth market={selected} stream={feed.current} select={price => { ticket.current?.choosePrice(price); openTicket(); }}/>
        <PriceChart market={selected} stream={feed.current}/>
        <Ticket key={"ticket-" + user} wallets={wallet.rows} ref={ticket} book={feed.current?.book} last={ticker?.lastPrice ? formatAmount(ticker.lastPrice, selected.priceDecimals).replaceAll(",", "") : undefined} market={m} hidden={hidden} toggleHidden={toggleHidden} refresh={wallet.refresh} user={user} signIn={() => account.current?.showModal()}/>
        <Recent market={selected} stream={feed.current}/>
        <Activity key={"activity-" + user} balances={balances} market={m} active={active} setActive={setActive}/>
        <Balances {...balances}/>
      </div>
      {mobile !== "Trade" && <div className="dock">
        <button className="submit buy" onClick={() => openTicket(true)}>Buy {m.base}</button>
        <button className="submit sell" onClick={() => openTicket(false)}>Sell {m.base}</button>
      </div>}
      </> : selected ? <div className="publicMarket"><PriceChart market={selected} stream={feed.current}/><Depth market={selected} stream={feed.current}/><Recent market={selected} stream={feed.current}/></div> : <button className="primary browseMarkets" onClick={() => setMenu("Markets")}>Browse markets</button>}
    </main>
    {menu && (menu !== "Wallet" || user) && <dialog className={menu === "Wallet" ? "walletDialog" : ""} aria-label={guided ? "First deposit" : menu} ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }} onCancel={closeMenu} onClick={event => { if (event.target === event.currentTarget) closeMenu(); }}>
      <div className="bar"><h2>{guided ? "Welcome to VelocityX" : menu}</h2><button aria-label="Close" onClick={closeMenu}><X/></button></div>
      {menu === "Markets" ? <>
        <label className="field"><Search size={16}/><input aria-label="Search markets" placeholder="Search markets" value={search} onChange={e => setSearch(e.target.value)}/></label>
        {matches.map(pair => {
          const item = feed.tickers[pair.slug];
          const stale = offline || feed.unavailable || feed.failed.includes(pair.slug) || (pair.slug === slug && feed.current?.stale);
          return <Link className="marketlink" href={"/trade/" + pair.slug} key={pair.slug} onClick={() => setMenu("")}>
            <Pair market={pair}/>{favorites.includes(pair.slug) && <Star size={13} fill="currentColor"/>}
            <span>{formatAmount(item?.lastPrice, pair.priceDecimals)}</span>
            <b className={stale ? "" : tone(item)}>{stale ? "Unavailable" : !item ? "…" : item.lastPrice === null ? "No trades" : changeText(item)}</b>
          </Link>;
        })}
        {feed.unavailable ? <button onClick={feed.retry}>Markets unavailable · Retry</button>
          : !feed.pairs ? <p>Loading markets…</p> : !matches.length && <p>{available.length ? "No matching markets" : "No active markets"}</p>}
        <small>Spot markets · Last price and 24h change</small>
      </> : user && <WalletPanel key={user} {...balances} user={user} finish={guided ? closeMenu : undefined}/>}
    </dialog>}
  </>;
}
