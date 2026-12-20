import { io, type Socket } from "socket.io-client";
import { getCandles, type Candle } from "./candles";
import { formatAmount, getPairs, getTicker, parseTicker, read, type PairInfo, type Ticker } from "./markets.api";

type Point = { time: number; close: string };
export type Row = PairInfo & {
  ticker?: Ticker; bars?: Candle[]; trend?: Point[];
  flash?: { direction: "up" | "down"; id: number };
};
export type Snapshot = {
  rows?: Row[]; time?: Date; failed?: boolean; refreshing?: boolean;
  status?: "Connecting" | "Live" | "Reconnecting" | "Delayed";
};
type Update = { ticker: Ticker; point?: Point };

function parseUpdate(value: Ticker & { lastTradeAt: string | null }): Update {
  const ticker = parseTicker(value, value.symbol);
  if (ticker.lastPrice === null) return { ticker };
  const stamp = Date.parse(value.lastTradeAt ?? "");
  if (!Number.isFinite(stamp)) throw new Error("Missing trade time");
  return { ticker, point: { time: Math.floor(stamp / 300000) * 300, close: ticker.lastPrice } };
}

function updateRow(row: Row, {ticker, point}: Update): Row {
  const old = row.ticker?.lastPrice;
  let flash = row.flash;
  if (old && point && old !== point.close) {
    // Intl formats the original decimal strings, including scientific notation.
    const decimal = (v: string) => BigInt(formatAmount(v,18).replace(/[.,]/g,""));
    flash = { direction: decimal(point.close) > decimal(old) ? "up" : "down", id: (flash?.id ?? 0)+1 };
  }
  let trend = row.trend;
  if (point && trend) {
    trend = [...trend.filter(p => p.time < point.time), point, ...trend.filter(p => p.time > point.time)].slice(-48);
  }
  return { ...row, ticker, trend, flash };
}

export function watchOverview(live: boolean, receive: (state: Snapshot) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let socket: Socket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let state: Snapshot = live ? {status:"Connecting"} : {};
  let pending: Update[] = [];
  let request: AbortController | undefined;
  let fallbackStarted = false;

  function publish(part: Snapshot) {
    if (signal.aborted) return;
    state = { ...state, ...part };
    receive(state);
  }

  async function refresh() {
    request?.abort();
    request = new AbortController();
    const current = request.signal;
    pending = [];
    publish({ refreshing:true });
    try {
      const pairs = await getPairs(current);
      const rows: Row[] = await Promise.all(pairs.map(async pair => {
        const [ticker, bars] = await Promise.all([
          getTicker(pair.symbol, current).catch(() => undefined),
          getCandles(pair.symbol, "5m", current, 48).catch(() => undefined),
        ]);
        return { ...pair, ticker, bars, trend: bars?.map(({time,close}) => ({time,close})) };
      }));
      if (current.aborted) return;
      // A fill can arrive while REST snapshots are in flight, including on reconnect.
      for (const update of pending) {
        const index = rows.findIndex(r => r.symbol === update.ticker.symbol);
        if (index >= 0) rows[index] = updateRow(rows[index], update);
      }
      publish({ rows, refreshing:false, failed:false, time:new Date(),
        status: live ? socket?.connected ? "Live" : "Reconnecting" : undefined });
    } catch {
      if (!current.aborted) publish({ refreshing:false, failed:true, status: live ? "Delayed" : undefined });
    } finally {
      if (!current.aborted) { pending = []; request = undefined; }
    }
  }

  function disconnected() {
    publish({status:"Reconnecting"});
    if (!fallbackStarted && !state.rows && !request) {
      fallbackStarted = true;
      void refresh();
    }
    // Socket.IO retries transport failures itself, but not server disconnects.
    if (!socket?.active && !signal.aborted) {
      clearTimeout(retry);
      retry = setTimeout(connect, 3000);
    }
  }

  async function connect() {
    try {
      const origin = await read("/api/markets?view=socket", signal);
      if (signal.aborted) return;
      socket?.removeAllListeners();
      socket?.disconnect();
      socket = io(new URL("/overview", origin).href, {
        transports:["websocket"], forceNew:true, autoConnect:false, timeout:5000,
      });
      socket.on("connect", () => {
        clearTimeout(retry);
        publish({status:"Connecting"});
        void refresh();
      });
      socket.on("overview:ticker", value => {
        try {
          const update = parseUpdate(value);
          if (request) pending.push(update);
          const rows = state.rows?.map(row => row.symbol === value.symbol ? updateRow(row,update) : row);
          if (rows) publish({ rows, time:new Date() });
        } catch { publish({status:"Delayed"}); }
      });
      socket.on("overview:stale", () => publish({status:"Delayed"}));
      socket.on("connect_error", disconnected);
      socket.on("disconnect", disconnected);
      socket.connect();
    } catch { if (!signal.aborted) disconnected(); }
  }

  if (live) void connect();
  else void refresh();
  return { refresh, close() {
    controller.abort();
    request?.abort();
    clearTimeout(retry);
    socket?.removeAllListeners();
    socket?.disconnect();
  }};
}
