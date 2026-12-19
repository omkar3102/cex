import { io, type Socket } from "socket.io-client";
import { getTicker, parseTicker, read, type Ticker } from "./markets.api";

export type Level = { price: string; quantity: string };
export type Book = { symbol: string; bids: Level[]; asks: Level[] };
export type Trade = Level & { id: string; createdAt: string };
export type MarketState = {
  symbol: string;
  book?: Book;
  trades?: Trade[];
  ticker?: Ticker;
  status: "Connecting" | "Live" | "Reconnecting";
  stale: boolean;
  simulated?: boolean;
};

function validLevel(level: Level) {
  return [level?.price, level?.quantity].every(n => typeof n === "string" &&
    /^\d+(\.\d+)?(e[+-]?\d+)?$/i.test(n) && Number(n) > 0 && Number.isFinite(Number(n)));
}

function validTrade(trade: Trade) {
  return validLevel(trade) && typeof trade.id === "string" && Number.isFinite(Date.parse(trade.createdAt));
}

function validBook(book: Book, symbol: string) {
  return book?.symbol === symbol && [book.bids, book.asks].every(side =>
    Array.isArray(side) && side.every(level => validLevel(level) && !/[eE]/.test(level.price + level.quantity)));
}

export function watchMarket(symbol: string, update: (state: MarketState) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let socket: Socket | undefined;
  let state: MarketState = { symbol, status: "Connecting", stale: false };
  let timer: ReturnType<typeof setTimeout>;
  let retry: ReturnType<typeof setTimeout>;
  let request = 0;
  const query = "&symbol=" + encodeURIComponent(symbol);

  function publish(data: Partial<MarketState>) {
    if (signal.aborted) return;
    state = { ...state, ...data };
    update(state);
  }

  // A newer push takes precedence over an in-flight snapshot for that panel.
  async function refresh() {
    clearTimeout(timer);
    const id = ++request;
    const before = state;
    const results = await Promise.allSettled([
      read("/api/markets?view=book" + query, signal),
      read("/api/markets?view=trades" + query, signal),
      getTicker(symbol, signal),
    ]);
    if (signal.aborted || id !== request) return;
    const [book, history, ticker] = results.map(r => r.status === "fulfilled" ? r.value : undefined);
    const goodBook = validBook(book, symbol);
    const goodHistory = history?.symbol === symbol && Array.isArray(history.trades) && history.trades.every(validTrade);
    const next: Partial<MarketState> = { stale: !goodBook || !goodHistory || !ticker };
    if (goodBook && state.book === before.book) next.book = book;
    if (goodHistory) {
      const arrivals = state.trades === before.trades ? [] :
        state.trades?.filter(t => !before.trades?.some(old => old.id === t.id)) ?? [];
      next.trades = [...arrivals, ...history.trades.filter((t: Trade) => !arrivals.some(a => a.id === t.id))].slice(0, 20);
    }
    if (ticker && state.ticker === before.ticker) next.ticker = ticker;
    publish(next);
    timer = setTimeout(refresh, state.status === "Live" && !state.stale ? 30000 : 5000);
  }

  async function connect() {
    try {
      const origin = await read("/api/markets?view=socket", signal);
      if (signal.aborted) return;
      const client = io(origin, { transports: ["websocket"], forceNew: true, autoConnect: false });
      socket = client;
      client.on("connect", () => {
        const session = client.id;
        client.timeout(8000).emit("market:subscribe", symbol, (error: Error | null, reply: { success: boolean; data?: { symbol: string } }) => {
          if (signal.aborted || !client.connected || session !== client.id) return;
          if (error || !reply?.success || reply.data?.symbol !== symbol) {
            client.disconnect();
            return;
          }
          publish({ status: "Live" });
          void refresh();
        });
      });
      client.on("market:simulation", active => publish({ simulated: active === true }));
      client.on("market:orderbook", (book: Book) => {
        if (validBook(book, symbol)) publish({ book });
      });
      client.on("market:ticker", event => {
        if (event?.symbol !== symbol) return;
        try { publish({ ticker: parseTicker(event.ticker, symbol) }); }
        catch { void refresh(); }
      });
      client.on("market:trade", event => {
        if (event?.symbol !== symbol || !event.trade) return;
        const { id, price, quantity, executedAt: createdAt } = event.trade;
        const trade = { id, price, quantity, createdAt };
        if (!validTrade(trade) || state.trades?.some(old => old.id === id)) return;
        publish({ trades: [trade, ...state.trades ?? []].slice(0, 20) });
      });
      client.on("connect_error", () => {
        if (state.status !== "Reconnecting") void refresh();
        publish({ status: "Reconnecting" });
      });
      client.on("disconnect", () => {
        publish({ status: "Reconnecting", simulated: false });
        void refresh();
        if (!client.active) retry = setTimeout(() => client.connect(), 3000);
      });
      client.connect();
    } catch {
      if (signal.aborted) return;
      publish({ status: "Reconnecting" });
      retry = setTimeout(connect, 5000);
    }
  }

  void refresh();
  void connect();
  return () => {
    controller.abort();
    clearTimeout(timer);
    clearTimeout(retry);
    socket?.removeAllListeners();
    if (socket?.connected) socket.emit("market:unsubscribe", symbol);
    socket?.disconnect();
  };
}
