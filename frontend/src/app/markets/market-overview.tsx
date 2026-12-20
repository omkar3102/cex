"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Spinner } from "@/components/spinner";
import { ArrowRight, ArrowUpRight, RefreshCw, Search, Star } from "lucide-react";
import type { Candle } from "@/services/candles";
import { watchOverview, type Row, type Snapshot } from "@/services/overview-stream";
import { changeText, formatAmount } from "@/services/markets.api";
import home from "../home.module.css";
import s from "./markets.module.css";

const storageKey = "velocityx:favorite-pairs";

function useSnapshot(live: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>({});
  const watcher = useRef<ReturnType<typeof watchOverview> | null>(null);
  useEffect(() => {
    const active = watchOverview(live, setSnapshot);
    watcher.current = active;
    return () => active.close();
  }, [live]);
  return { ...snapshot, refresh: () => watcher.current?.refresh() };
}

function Move({ ticker }: Row) {
  const change = ticker?.priceChangePercent;
  return <span className={change == null || /^-?0(\.0+)?$/.test(change) ? s.muted :
    change.startsWith("-") ? "red" : "green"}>{changeText(ticker)}</span>;
}

function price(row: Row) {
  if (!row.ticker) return "Unavailable";
  return row.ticker.lastPrice == null ? "No trades" : formatAmount(row.ticker.lastPrice, row.priceDecimals);
}

function Coin({ base, mark }: Row) {
  return <span aria-hidden="true" className={home.coin} style={base === "ETH" ? {background:"#627be7"} : undefined}>{mark}</span>;
}

// Project prices to SVG pixels only. Text and sorting retain the original decimal strings.
function Trend({ trend }: Row) {
  if (!trend || trend.length < 2) return <span className={s.muted}>{!trend ? "Chart unavailable" : !trend.length ? "No trades yet" : "One candle"}</span>;
  const closes = trend.map(p => Number(p.close));
  const high = Math.max(...closes), low = Math.min(...closes);
  const color = closes[closes.length-1] >= closes[0] ? "var(--green)" : "var(--red)";
  return <svg className={s.spark} viewBox="0 0 430 210" aria-label="Recent five-minute closes" role="img">
    <polyline points={closes.map((v,i) => `${i*430/(closes.length-1)},${high === low ? 105 : 195-180*(v-low)/(high-low)}`).join(" ")}
      stroke={color} strokeWidth="8" fill="none" strokeLinejoin="round"/>
  </svg>;
}

function History({ bars }: { bars?: Candle[] }) {
  if (!bars?.length) return <span className={s.placeholder}>{!bars ? "Chart unavailable" : "No trades yet"}</span>;
  const high = Math.max(...bars.map(b => Number(b.high)));
  const low = Math.min(...bars.map(b => Number(b.low)));
  const y = (v: string) => high === low ? 105 : 195 - 180 * ((Number(v)-low)/(high-low));
  const volume = Math.max(...bars.map(b => Number(b.volume)));
  return <svg viewBox="0 0 430 260" role="img" aria-label="5 min candles and trading volume">
    {[15,75,135,195].map(v => <path key={v} d={`M0 ${v}H430`} stroke="#292d40"/>)}
    {bars.map((b,i) => {
      const top = y(b.open), bottom = y(b.close);
      const ink = bottom <= top ? "var(--green)" : "var(--red)";
      const height = Number(b.volume)/volume*44;
      return <g key={b.time} fill={ink} transform={`translate(${(i+.5)*430/bars.length} 0)`}>
        <path d={`M0 ${y(b.high)}V${y(b.low)}`} stroke={ink} strokeWidth="1.5"/>
        <rect x="-3" y={Math.min(top,bottom)} width="6" height={Math.max(2,Math.abs(top-bottom))}/>
        <rect x="-3" y={256-height} width="6" height={height} opacity=".45"/>
      </g>;
    })}
  </svg>;
}

function Preview({ row, loading }: { row?: Row; loading: boolean }) {
  return <figure className={home.preview}>
    <figcaption>{row && <Coin {...row}/>}{row?.symbol ?? "Market preview"}<small>5 min candles</small></figcaption>
    {!row ? <div className={s.placeholder}>{loading ? <Spinner label="Loading chart" size={24}/> : "No market data available"}</div> :
      <div className={home.screen}>
        <div className={home.chart}>
          <strong>{price(row)}</strong> <Move {...row}/>
          <History bars={row.bars}/>
        </div>
        <div className={s.stats}>
          <b>24h snapshot</b>
          <div>High<strong>{formatAmount(row.ticker?.highPrice,row.priceDecimals)}</strong></div>
          <div>Low<strong>{formatAmount(row.ticker?.lowPrice,row.priceDecimals)}</strong></div>
          <div>Volume ({row.base})<strong>{formatAmount(row.ticker?.volume)}</strong></div>
        </div>
      </div>}
  </figure>;
}

const keys = { symbol:"Pair", lastPrice:"Last price", priceChangePercent:"24h change", volume:"24h volume" };
type SortKey = keyof typeof keys;
function compare(a: string, b: string) {
  // Normalise scientific notation and compare signed fixed-point values without float rounding.
  const fixed = (v: string) => BigInt(formatAmount(v,18).replace(/[.,]/g,""));
  const x = fixed(a), y = fixed(b);
  return x === y ? 0 : x < y ? -1 : 1;
}

function Highlights({ rows }: { rows: Row[] }) {
  const changes = rows.filter(r => r.ticker?.priceChangePercent != null)
    .sort((a,b) => compare(b.ticker!.priceChangePercent!,a.ticker!.priceChangePercent!));
  const leader = changes[0];
  const busiest = rows.filter(r => r.quote === "USDT" && r.ticker && compare(r.ticker.quoteVolume,"0") > 0)
    .sort((a,b) => compare(b.ticker!.quoteVolume,a.ticker!.quoteVolume))[0];
  return <div className={s.highlights}>
    <div>Advancing pairs<strong>{changes.length ? changes.filter(r => compare(r.ticker!.priceChangePercent!,"0") > 0).length+" of "+changes.length : "—"}</strong></div>
    <div>Best 24h change<strong>{leader ? <>{leader.symbol} <Move {...leader}/></> : "—"}</strong></div>
    <div>Highest USDT turnover<strong>{busiest ? <>{busiest.symbol} <span>{formatAmount(busiest.ticker?.quoteVolume,2)} USDT</span></> : "—"}</strong></div>
  </div>;
}

function MarketList({ rows }: { rows: Row[] }) {
  const [query,setQuery] = useState("");
  const [onlyStars,setOnlyStars] = useState(false);
  const [stars,setStars] = useState<string[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      return Array.isArray(stored) ? stored.filter(v => typeof v === "string") : [];
    } catch { return []; }
  });
  const [sort,setSort] = useState<{key: SortKey; direction: 1|-1}>({key:"symbol",direction:1});
  function toggle(symbol: string) {
    const next = stars.includes(symbol) ? stars.filter(v => v !== symbol) : [...stars,symbol];
    setStars(next);
    try { localStorage.setItem(storageKey,JSON.stringify(next)); } catch { /* Session-only in restricted browsers. */ }
  }
  const term = query.trim().toUpperCase().replace(/[-/ ]/g,"");
  const visible = rows.filter(r => (!onlyStars || stars.includes(r.symbol)) &&
    ((r.base+r.quote).includes(term) || r.name.toUpperCase().includes(term))).sort((a,b) => {
    if (sort.key === "symbol") return sort.direction*a.symbol.localeCompare(b.symbol);
    const x = a.ticker?.[sort.key], y = b.ticker?.[sort.key];
    if (x == null || y == null) return Number(x == null)-Number(y == null);
    return sort.direction*compare(x,y);
  });
  return <>
    <Highlights rows={rows}/>
    <div className={s.filters}>
      <button aria-pressed={!onlyStars} onClick={() => setOnlyStars(false)}>All markets</button>
      <button aria-pressed={onlyStars} onClick={() => setOnlyStars(true)}><Star size={15}/> Favorites</button>
      <label><Search size={16}/><input type="search" aria-label="Search markets" value={query}
        onChange={e => setQuery(e.target.value)} placeholder="Search markets"/></label>
    </div>
    <div className={s.scroll}>
      <table aria-label="Simulated spot markets">
        <thead><tr>
          {(Object.keys(keys) as SortKey[]).map(key =>
            <th key={key} aria-sort={key !== sort.key ? "none" : sort.direction === 1 ? "ascending" : "descending"}>
              <button onClick={() => setSort({key,direction:sort.key === key ? (sort.direction === 1 ? -1 : 1) : key === "symbol" ? 1 : -1})}>
                {keys[key]} {key !== sort.key ? "↕" : sort.direction === 1 ? "↑" : "↓"}
              </button>
            </th>)}
          <th>5 min trend</th><th>Action</th>
        </tr></thead>
        <tbody>{visible.map(row => {
          const saved = stars.includes(row.symbol);
          const url = "/trade/"+row.slug;
          return <tr key={row.symbol}>
            <td><div className={s.pair}>
              <button aria-label={"Favorite "+row.symbol} aria-pressed={saved} onClick={() => toggle(row.symbol)}>
                <Star size={17} fill={saved ? "currentColor":"none"}/>
              </button>
              <a href={url}><Coin {...row}/>{row.symbol}</a>
            </div></td>
            <td><span key={row.flash?.id} className={row.flash && s[row.flash.direction]}>{price(row)}</span>{row.ticker?.lastPrice && <small>{row.quote}</small>}</td>
            <td><Move {...row}/></td>
            <td>{formatAmount(row.ticker?.volume)} <small>{row.base}</small></td>
            <td><Trend {...row}/></td>
            <td><a className={s.trade} href={url}>Trade <ArrowUpRight size={15}/></a></td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {!visible.length && <p role="status">{onlyStars && !stars.length ? "Star a pair in All markets to save it here." : "No matching pairs."}</p>}
    <p className={s.note}>Prices use each pair’s quote currency. Volume is in base units. Charts show up to 48 five-minute candles with trades. Favorites are saved in this browser.</p>
  </>;
}

export function MarketOverview({ children }: { children?: ReactNode }) {
  const {rows, time, failed, refreshing, refresh, status} = useSnapshot(!children);
  const loading = !rows && (!failed || refreshing === true);
  const partial = rows?.some(r => !r.ticker || !r.bars);
  return <>
    {children && <section className={home.hero}>{children}
      <Preview loading={loading} row={rows?.find(r => r.symbol === "BTC/USDT") ?? rows?.[0]}/>
    </section>}
    <section className={s.overview} id="markets" aria-label="Market snapshots">
      {loading ? (
        !children && <div className={s.loadingPanel}><Spinner label="Loading markets" size={28}/></div>
      ) : <div className={s.bar}>
        {children && <Link href="/markets">View all markets <ArrowRight size={16}/></Link>}
        {status && !failed && <strong role="status" className={status === "Live" && !partial ? "green" : s.muted}>
          {status === "Connecting" || status === "Reconnecting" ? <Spinner size={14}/> : "● "}
          {status === "Live" && partial ? "Partial data" : status}
        </strong>}
        <span>{failed ? "Markets unavailable" : !rows?.length ? "No active pairs" :
          (children && partial ? "Partial data · " : "")+(children ? "Snapshot at " : "Updated ")+time?.toLocaleTimeString()}</span>
        <button onClick={refresh} disabled={refreshing} aria-busy={!!refreshing}>
          {refreshing ? <Spinner size={14}/> : <RefreshCw size={14}/>}{failed ? "Retry" : "Refresh"}
        </button>
      </div>}

      {rows && rows.length > 0 && (children ? <div className={s.strip}>
        {rows.slice(0,3).map(row => <a key={row.slug} href={"/trade/"+row.slug}>
          <Coin {...row}/><div>{row.symbol}<small>{price(row)}</small></div>
          <Move {...row}/><Trend {...row}/>
        </a>)}
      </div> : <MarketList rows={rows}/>)}
    </section>
  </>;
}
