import { watchMarket, type MarketState } from "@/services/market-stream";
import { useEffect, useState } from "react";
import { getPairs, getTicker, type PairInfo, type Ticker } from "@/services/markets.api";

type Snapshot = {
  pairs?: PairInfo[];
  tickers: Record<string, Ticker>;
  failed: string[];
  unavailable?: boolean;
};

export function useMarkets(slug: string, showAll: boolean) {
  const [data, setData] = useState<Snapshot>({ tickers: {}, failed: [] });
  const [stream, setStream] = useState<MarketState>();
  const symbol = data.pairs?.find(pair => pair.slug === slug)?.symbol;
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (symbol) return watchMarket(symbol, setStream);
  }, [symbol, attempt]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const pairs = await getPairs(signal);
        if (signal.aborted) return;
        setData(previous => ({ ...previous, pairs, unavailable: false }));
        const targets = pairs.filter(pair => showAll && pair.slug !== slug);
        await Promise.all(targets.map(async pair => {
          const ticker = await getTicker(pair.symbol, signal).catch(() => undefined);
          if (signal.aborted) return;
          setData(previous => {
            const failed = previous.failed.filter(key => key !== pair.slug);
            if (!ticker) return { ...previous, failed: [...failed, pair.slug] };
            return { ...previous, failed, tickers: { ...previous.tickers, [pair.slug]: ticker } };
          });
        }));
      } catch {
        if (!signal.aborted) setData(previous => ({ ...previous, unavailable: true }));
      } finally {
        if (!signal.aborted) timer = setTimeout(refresh, 15000);
      }
    }
    void refresh();
    const reconnect = () => retry(n => n + 1);
    window.addEventListener("online", reconnect);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("online", reconnect);
    };
  }, [slug, showAll, attempt]);
  const current = stream?.symbol === symbol ? stream : undefined;
  const tickers = current?.ticker ? { ...data.tickers, [slug]: current.ticker } : data.tickers;
  return { ...data, tickers, current, retry: () => retry(n => n + 1) };
}
