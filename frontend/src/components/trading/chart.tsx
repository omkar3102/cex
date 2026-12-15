import { useEffect, useRef, useState } from "react";
import { CandlestickChart, ChartLine, Maximize, Minimize, SlidersHorizontal } from "lucide-react";
import { createChart, CandlestickSeries, LineSeries, HistogramSeries, ColorType, CrosshairMode, type UTCTimestamp } from "lightweight-charts";
import { type Market, number } from "./demo-data";

const periods = { "1m": 60, "5m": 300, "15m": 900, "1H": 3600, "4H": 14400, "1D": 86400 };
type Period = keyof typeof periods;

// Seeded preview candles keep the terminal stable across re-renders.
function sample(m: Market, period: Period) {
  let seed = periods[period] + m.slug.charCodeAt(0);
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  const path = [0, 3, 2, 6, 8, 5, 8, 13, 11, 15, 12, 9, 11, 7, 4, 6, 5, 10, 13, 12, 17, 20, 18, 21, 16, 15, 17, 14, 16, 19];
  const scale = m.price * 0.00155 * (period === "1D" ? 3 : period === "1H" ? 1 : 0.72);
  const step = periods[period];
  const end = Math.floor(Date.UTC(2026, 11, 15, 14) / 1000 / step) * step;
  let previous = m.price - 19 * scale;
  return Array.from({ length: 146 }, (_, i) => {
    const j = Math.floor(i / 5);
    const level = path[j] + ((path[j + 1] ?? path[j]) - path[j]) * (i % 5) / 5;
    const open = previous;
    const close = i === 145 ? m.price : m.price + (level - 19 + (random() - 0.5) * 2.6) * scale;
    previous = close;
    return {
      time: (end - (145 - i) * step) as UTCTimestamp, open, close,
      high: Math.max(open, close) + scale * random() * 1.5,
      low: Math.min(open, close) - scale * random() * 1.5,
      volume: 6 + 20 * random() + Math.abs(close - open) / scale * 10,
    };
  });
}

export function PriceChart({ market }: { market: Market }) {
  const host = useRef<HTMLDivElement>(null);
  const [period, setPeriod] = useState<Period>("1H");
  const [line, setLine] = useState(false);
  const [averages, setAverages] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [hover, setHover] = useState<ReturnType<typeof sample>[number]>();
  const latest = hover ?? sample(market, period).at(-1)!;

  useEffect(() => {
    const chart = createChart(host.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#11141b" }, textColor: "#929bac", fontSize: 11, fontFamily: "Inter Variable, sans-serif" },
      grid: { horzLines: { color: "#20242e" }, vertLines: { color: "#1c2029" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: "#292e39", timeVisible: period !== "1D", secondsVisible: false, rightOffset: 3 },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const data = sample(market, period);
    const precision = market.priceDecimals;
    const priceFormat = { type: "price" as const, precision, minMove: 10 ** -precision };
    const up = "#29d6a1", down = "#ff627c";
    if (line) {
      chart.addSeries(LineSeries, { color: "#ac98ff", lineWidth: 2, priceFormat }).setData(data.map(d => ({ time: d.time, value: d.close })));
    } else {
      chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false, priceFormat }).setData(data);
    }
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "volume", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volume.setData(data.map(d => ({ time: d.time, value: d.volume, color: d.close >= d.open ? "#1c705f" : "#89394e" })));
    if (averages) {
      for (const length of [7, 25]) {
        const ma = chart.addSeries(LineSeries, { color: length === 7 ? "#f5b95d" : "#a68afa", lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
        ma.setData(data.slice(length - 1).map((d, i) => ({ time: d.time, value: data.slice(i, i + length).reduce((sum, p) => sum + p.close, 0) / length })));
      }
    }
    chart.timeScale().setVisibleLogicalRange({ from: host.current!.clientWidth < 500 ? 87 : 33, to: 149 });
    chart.subscribeCrosshairMove(({ time }) => setHover(data.find(d => d.time === time)));
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", escape);
    return () => { chart.remove(); window.removeEventListener("keydown", escape); };
  }, [period, market, line, averages]);

  return <section className={"panel chart " + (expanded ? "expanded" : "")} aria-label="Sample price chart">
    <div className="bar chartbar">
      <div className="periods">{(Object.keys(periods) as Period[]).map(p =>
        <button key={p} aria-pressed={period === p} onClick={() => { setPeriod(p); setHover(undefined); }}>{p}</button>)}</div>
      <div className="tools">
        <button title={line ? "Show candles" : "Show line chart"} onClick={() => setLine(!line)}>{line ? <ChartLine/> : <CandlestickChart/>}</button>
        <button aria-pressed={averages} title="Toggle moving averages" onClick={() => setAverages(!averages)}><SlidersHorizontal/></button>
        <button title={expanded ? "Exit expanded chart" : "Expand chart"} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize/> : <Maximize/>}</button>
      </div>
    </div>
    <div className="legend">{(["open","high","low","close"] as const).map(key =>
      <span key={key}>{key[0].toUpperCase()} <b className={latest.close >= latest.open ? "green" : "red"}>{number(latest[key], market.priceDecimals)}</b></span>)}</div>
    <div className="chartbody" ref={host}/>
    <div className="indicators"><span>Vol {number(latest.volume)}</span>{averages && <><span>MA 7</span><span>MA 25</span></>}<a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a></div>
  </section>;
}
