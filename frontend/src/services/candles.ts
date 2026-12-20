import { read } from "./markets.api";
import type { UTCTimestamp } from "lightweight-charts";

export const periods = ["1m", "5m", "15m", "1H", "4H", "1D"] as const;
export type Period = typeof periods[number];
export type Candle = {
  time: UTCTimestamp;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
};

export async function getCandles(symbol: string, interval: Period, signal: AbortSignal, limit?: number): Promise<Candle[]> {
  const query = new URLSearchParams({ view: "ohlcv", symbol, interval });
  if (limit !== undefined) query.set("limit", String(limit));
  const result = await read("/api/markets?" + query, signal);
  if (result?.symbol !== symbol || result.interval !== interval || !Array.isArray(result.candles)) {
    throw new Error("Unexpected chart response");
  }
  let previous = -Infinity;
  for (const bar of result.candles) {
    if (!Number.isSafeInteger(bar?.time) || bar.time <= previous ||
        ![bar.open, bar.high, bar.low, bar.close, bar.volume].every(value =>
          typeof value === "string" && Number.isFinite(Number(value)) && Number(value) > 0)) {
      throw new Error("Invalid candle");
    }
    previous = bar.time;
  }
  return result.candles;
}

// Coalesce bursts of fills. A fill during a request schedules one more snapshot.
export function watchCandles(symbol: string, period: Period, publish: (bars?: Candle[]) => void) {
  const controller = new AbortController();
  let busy = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout>;
  function refresh() {
    if (busy) {
      pending = true;
      return;
    }
    busy = true;
    timer = setTimeout(async () => {
      const bars = await getCandles(symbol, period, controller.signal).catch(() => undefined);
      if (controller.signal.aborted) return;
      publish(bars);
      busy = false;
      if (pending) {
        pending = false;
        refresh();
      }
    }, 100);
  }
  return { refresh, close() { clearTimeout(timer); controller.abort(); } };
}
