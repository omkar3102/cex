import { useEffect, useRef, useState } from "react";
import { CandlestickChart, ChartLine, Maximize, Minimize, SlidersHorizontal } from "lucide-react";
import { createChart, CandlestickSeries, LineSeries, HistogramSeries, ColorType, CrosshairMode, type UTCTimestamp } from "lightweight-charts";
import { formatAmount, type PairInfo } from "@/services/markets.api";
import type { MarketState } from "@/services/market-stream";
import { periods, watchCandles, type Candle, type Period } from "@/services/candles";

export function PriceChart({ market, stream }: { market: PairInfo; stream?: MarketState }) {
  const host = useRef<HTMLDivElement>(null);
  const [period, setPeriod] = useState<Period>("1H");
  const [line, setLine] = useState(false);
  const [showVolume, setShowVolume] = useState(true);
  const [averages, setAverages] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [hover, setHover] = useState<UTCTimestamp>();
  const [bars, setBars] = useState<Candle[]>();
  const [failed, setFailed] = useState(false);
  const source = useRef<ReturnType<typeof watchCandles> | null>(null);
  const render = useRef<(rows: Candle[]) => void>(() => {});
  const latest = bars?.find(bar => bar.time === hover) ?? bars?.at(-1);
  const precision = market.priceDecimals;
  const symbol = market.symbol;

  useEffect(() => {
    const watcher = watchCandles(symbol, period, rows => {
      setFailed(!rows);
      if (rows) setBars(rows);
    });
    source.current = watcher;
    return () => watcher.close();
  }, [symbol, period]);

  // Both socket fills and REST recovery replace the trades array.
  useEffect(() => {
    source.current?.refresh();
  }, [symbol, period, stream?.trades, stream?.status]);

  useEffect(() => {
    const chart = createChart(host.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "#11141b" }, textColor: "#929bac", fontSize: 11, fontFamily: "Inter Variable, sans-serif" },
      grid: { horzLines: { color: "#20242e" }, vertLines: { color: "#1c2029" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: showVolume ? 0.24 : 0.07 } },
      timeScale: { borderColor: "#292e39", timeVisible: period !== "1D", secondsVisible: false, rightOffset: 3 },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const priceFormat = { type: "price" as const, precision, minMove: 10 ** -precision };
    const up = "#29d6a1", down = "#ff627c";
    const candles = line ? null : chart.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false, priceFormat,
    });
    const prices = line ? chart.addSeries(LineSeries, { color: "#ac98ff", lineWidth: 2, priceFormat }) : null;
    const volume = chart.addSeries(HistogramSeries, {
      visible: showVolume, priceScaleId: "volume", priceFormat: { type: "volume" },
      lastValueVisible: false, priceLineVisible: false,
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const overlays = (averages ? [7, 25] : []).map(length => ({
      length, series: chart.addSeries(LineSeries, {
        color: length === 7 ? "#f5b95d" : "#a68afa", lineWidth: 1, priceFormat,
        lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      }),
    }));
    let initial = true;
    render.current = rows => {
      const data = rows.map(bar => ({
        time: bar.time, open: Number(bar.open), high: Number(bar.high),
        low: Number(bar.low), close: Number(bar.close), volume: Number(bar.volume),
      }));
      candles?.setData(data);
      prices?.setData(data.map(d => ({ time: d.time, value: d.close })));
      volume.setData(data.map(d => ({ time: d.time, value: d.volume, color: d.close >= d.open ? "#1c705f" : "#89394e" })));
      for (const { length, series } of overlays) {
        series.setData(data.slice(length - 1).map((d, i) => ({
          time: d.time, value: data.slice(i, i + length).reduce((sum, p) => sum + p.close, 0) / length,
        })));
      }
      if (initial && data.length) {
        const count = Math.min(data.length, (host.current?.clientWidth ?? 0) < 500 ? 55 : 110);
        chart.timeScale().setVisibleLogicalRange({ from: data.length - Math.max(12, count), to: data.length + 2 });
        initial = false;
      }
    };
    chart.subscribeCrosshairMove(({ time }) => setHover(typeof time === "number" ? time : undefined));
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", escape);
    return () => { chart.remove(); window.removeEventListener("keydown", escape); };
  }, [period, precision, line, averages, showVolume]);

  useEffect(() => {
    render.current(bars ?? []);
  }, [bars, period, precision, line, averages, showVolume]);

  return <section className={"panel chart " + (expanded ? "expanded" : "")} aria-label={symbol + " price chart"}>
    <div className="bar chartbar">
      <div className="periods">{periods.map(p =>
        <button key={p} aria-pressed={period === p} onClick={() => { if (period !== p) { setBars(undefined); setFailed(false); setPeriod(p); setHover(undefined); } }}>{p}</button>)}</div>
      <div className="tools">
        <button title={line ? "Show candles" : "Show line chart"} onClick={() => setLine(!line)}>{line ? <ChartLine/> : <CandlestickChart/>}</button>
        <button aria-pressed={averages} title="Toggle moving averages" onClick={() => setAverages(!averages)}><SlidersHorizontal/></button>
        <button title={expanded ? "Exit expanded chart" : "Expand chart"} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize/> : <Maximize/>}</button>
      </div>
    </div>
    <div className="legend">
      {latest && (["open","high","low","close"] as const).map(key =>
        <span key={key}>{key[0].toUpperCase()} <b className={Number(latest.close) >= Number(latest.open) ? "green" : "red"}>{formatAmount(latest[key], precision)}</b></span>)}
      {latest && <time>{new Date(latest.time * 1000).toISOString().slice(0,16).replace("T"," ")} UTC</time>}
      {failed && <button onClick={() => source.current?.refresh()}>Chart {latest ? "delayed" : "unavailable"} · Retry</button>}
    </div>
    <div className="chartPlot">
      <div className="chartbody" ref={host} aria-label="Chart canvas"/>
      {!latest && !failed && <span role="status">{bars ? "No executions for " + symbol : "Loading candles…"}</span>}
    </div>
    <div className="indicators"><button aria-pressed={showVolume} title="Toggle volume" onClick={() => setShowVolume(!showVolume)}>Vol {showVolume ? formatAmount(latest?.volume) : "off"}</button>{averages && <><span>{bars && bars.length >= 7 && "MA 7"}</span><span>{bars && bars.length >= 25 && "MA 25"}</span></>}<a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a></div>
  </section>;
}
