"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Search, Star, X, Wallet, Radio } from "lucide-react";
import { Account } from "../account";
import { PriceChart } from "./chart";
import { Ticket } from "./ticket";
import { Activity, Balances } from "./activity";
import { markets, book, recentTrades, type Market, number } from "./demo-data";

function Pair({ market }: { market: Market }) {
  return <span className="pair"><i className={"coin " + market.base}>{market.mark}</i>{market.base}/{market.quote}</span>;
}

function Depth({ market: m, select }: { market: Market; select: (p: string) => void }) {
  const [view, setView] = useState("Both");
  const [group, setGroup] = useState(0);
  const asks = book(m, "ask"), bids = book(m, "bid");
  const digits = m.priceDecimals;
  const steps = m.quote === "ETH" ? [0.000001,0.001,0.01] : [0.01,1,10];
  function rows(side: "ask" | "bid") {
    const levels = new Map<string, number>();
    for (const { price, quantity } of side === "ask" ? asks : bids) {
      const step = steps[group];
      const p = group === 0 ? price : (side === "ask" ? Math.ceil(price / step) : Math.floor(price / step)) * step;
      const key = p.toFixed(digits);
      levels.set(key, (levels.get(key) ?? 0) + quantity);
    }
    let depth = 0;
    const lines = [...levels].map(([price, quantity]) => {
      depth += quantity;
      return <button key={price} className={"row level " + side} onClick={() => select(price)} title={"Use " + price + " as limit price"}>
        <i style={{ width: Math.min(100, depth * 29) + "%" }}/>
        <span>{number(Number(price),digits)}</span><span>{quantity.toFixed(5)}</span><span>{depth.toFixed(5)}</span>
      </button>;
    });
    return side === "ask" ? lines.reverse() : lines;
  }
  return <section className="panel book">
    <div className="bar"><h2>Order book</h2><div className="views">{["Both","Bids","Asks"].map((name,i) => <button key={name} className={"depth" + i} aria-pressed={view === name} title={name} onClick={() => setView(name)}><i/><i/><i/></button>)}</div></div>
    <div className="between grouping"><select aria-label="Price grouping" value={group} onChange={event => setGroup(Number(event.target.value))}>{steps.map((step,i) => <option value={i} key={step}>{step}</option>)}</select><span>Spread <strong>{number(asks[0].price - bids[0].price,digits)}</strong></span></div>
    <div className="row labels"><span>Price ({m.quote})</span><span>Size ({m.base})</span><span>Total ({m.base})</span></div>
    <div className="depthRows">{view !== "Bids" && rows("ask")}
      <div className="mid"><strong className={m.change > 0 ? "green" : "red"}>{number(m.price,digits)} {m.change > 0 ? <ArrowUp/> : <ArrowDown/>}</strong><span>Last price</span></div>
      {view !== "Asks" && rows("bid")}</div>
    <div className="ratio"><div className="between"><span className="green">Bids 55.6%</span><span className="red">44.4% Asks</span></div><div/></div>
  </section>;
}

function Recent({ market }: { market: Market }) {
  const trades = recentTrades(market);
  return <section className="panel recent">
    <div className="bar"><h2>Recent trades</h2><span>UTC</span></div>
    <div className="row labels"><span>Price ({market.quote})</span><span>Size ({market.base})</span><span>Time</span></div>
    {trades.map((trade,i) => <div className="row" key={trade.time}>
      <span className={i === trades.length - 1 ? "" : trade.price >= trades[i+1].price ? "green" : "red"}>{number(trade.price,market.priceDecimals)}</span>
      <span>{trade.quantity.toFixed(5)}</span><span>{trade.time}</span>
    </div>)}
  </section>;
}

export function TradingTerminal({ market: m }: { market: Market }) {
  const [menu, setMenu] = useState("");
  const [search, setSearch] = useState("");
  const [starred, setStarred] = useState(false);
  const [active, setActive] = useState(0);
  const [quote, setQuote] = useState({ price: m.price.toFixed(m.priceDecimals), id: 0 });
  const [mobile, setMobile] = useState("Chart");
  const positive = m.change > 0;
  const diff = m.price - m.price / (1 + m.change / 100);
  const stats = [
    ["24h change", (positive ? "+" : "") + number(diff,m.priceDecimals) + "  (" + (positive ? "+" : "") + m.change + "%)"],
    ["24h high", number(m.high,m.priceDecimals)], ["24h low", number(m.low,m.priceDecimals)],
    ["24h volume (" + m.base + ")", m.volume], ["24h volume (" + m.quote + ")", m.turnover]
  ];
  function showActivity(index: number) {
    setActive(index);
    setMobile("Activity");
    requestAnimationFrame(() => document.getElementById("activity")?.scrollIntoView({ block: "nearest" }));
  }
  return <>
    <header className="top">
      <Link className="brand" href="/" aria-label="VelocityX"><span>Velocity<b>X</b></span></Link>
      <nav>
        <button onClick={() => setMenu("Markets")}>Markets</button>
        <button className="current" onClick={() => { setMobile("Chart"); window.scrollTo({top:0}); }}>Trade <ChevronDown size={14}/></button>
        <button onClick={() => showActivity(0)}>Orders</button>
        <button onClick={() => setMenu("Assets")}>Assets</button>
      </nav>
      <div className="account">
        <span className="demo"><Radio size={15}/>Demo data</span>
        <button className="wallet" onClick={() => setMenu("Assets")}><Wallet size={16}/> Wallet</button>
        <Account/>
      </div>
    </header>
    <main>
      <section className="panel stats">
        <div className="picker"><button aria-label="Favorite pair" aria-pressed={starred} onClick={() => setStarred(!starred)}><Star size={17} fill={starred ? "currentColor" : "none"}/></button>
        <button onClick={() => setMenu("Markets")}><Pair market={m}/><ChevronDown size={17}/></button></div>
        <strong className={positive ? "green" : "red"}>{number(m.price,m.priceDecimals)}</strong>
        {stats.map(([label,value],i) => <div className="metric" key={label}><span>{label}</span><b className={i === 0 ? positive ? "green" : "red" : ""}>{value}</b></div>)}
      </section>
      <div className="mobilebar">{["Chart","Book","Trade","Activity"].map(name => <button key={name} aria-pressed={mobile === name} onClick={() => setMobile(name)}>{name}</button>)}</div>
      <div className={"terminal mobile-" + mobile}>
        <Depth market={m} select={price => { setQuote({price,id:quote.id+1}); setMobile("Trade"); }}/>
        <PriceChart market={m}/>
        <Ticket key={quote.id} market={m} selected={quote.price}/>
        <Recent market={m}/>
        <Activity market={m} active={active} setActive={setActive}/>
        <Balances onView={() => showActivity(3)}/>
      </div>
    </main>
    {menu && <dialog ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }} onCancel={() => setMenu("")} onClick={event => { if (event.target === event.currentTarget) setMenu(""); }}>
      <div className="bar"><h2>{menu}</h2><button aria-label="Close" onClick={() => setMenu("")}><X/></button></div>
      {menu === "Markets" ? <>
        <label className="field"><Search size={16}/><input aria-label="Search markets" placeholder="Search markets" value={search} onChange={e => setSearch(e.target.value)}/></label>
        {markets.filter(pair => pair.slug.includes(search.toUpperCase().replace("/","-"))).map(pair =>
          <Link className="marketlink" href={"/trade/" + pair.slug} key={pair.slug} onClick={() => setMenu("")}><Pair market={pair}/><span>{number(pair.price,pair.priceDecimals)}</span></Link>)}
        <small>Three spot markets · Sample prices</small>
      </> : <Balances/>}
    </dialog>}
  </>;
}
