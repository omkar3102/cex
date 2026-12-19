type Asset = { symbol: string; name: string; decimals: number };
export type PairInfo = {
  quantityDecimal: number;
  symbol: string; baseAsset: Asset; quoteAsset: Asset; priceDecimals: number;
  slug: string; base: string; quote: string; name: string; mark: string;
};
export type Ticker = {
  symbol: string;
  lastPrice: string | null;
  priceChange: string | null;
  priceChangePercent: string | null;
  highPrice: string | null;
  lowPrice: string | null;
  volume: string;
  quoteVolume: string;
};

export async function read(path: string, signal?: AbortSignal) {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Market data unavailable");
  return response.json();
}

export async function getPairs(signal?: AbortSignal): Promise<PairInfo[]> {
  const rows = await read("/api/markets", signal);
  if (!Array.isArray(rows)) throw new Error("Invalid market list");
  return rows.map(row => {
    const base = row.baseAsset.symbol, quote = row.quoteAsset.symbol;
    if (row.symbol !== base + "/" + quote || !/^[A-Z0-9]+\/[A-Z0-9]+$/.test(row.symbol) ||
        !Number.isInteger(row.quantityDecimal) || row.quantityDecimal < 0 || row.quantityDecimal > 18 ||
        !Number.isInteger(row.priceDecimals) || row.priceDecimals < 0 || row.priceDecimals > 18) {
      throw new Error("Invalid market");
    }
    return { ...row, slug: base + "-" + quote, base, quote, name: row.baseAsset.name,
      mark: base === "BTC" ? "₿" : base === "ETH" ? "◆" : base[0] };
  });
}

export async function getTicker(symbol: string, signal?: AbortSignal): Promise<Ticker> {
  const row = await read("/api/markets?symbol=" + encodeURIComponent(symbol), signal);
  return parseTicker(row, symbol);
}

export function parseTicker(row: Ticker, symbol: string): Ticker {
  const decimal = (value: unknown) => typeof value === "string" && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
  if (row.symbol !== symbol || !decimal(row.volume) || !decimal(row.quoteVolume) ||
      ![row.lastPrice, row.priceChange, row.priceChangePercent, row.highPrice, row.lowPrice]
        .every(value => value === null || decimal(value))) throw new Error("Invalid ticker");
  return row;
}

// Intl accepts decimal strings at runtime, including Prisma's scientific notation.
// Use the string directly so small amounts and large volumes retain their digits.
export function formatAmount(value?: string | null, digits?: number) {
  if (value == null) return "—";
  const format = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 18,
  });
  return (format.format as unknown as (amount: string) => string)(value);
}

export function changeText(ticker?: Ticker, digits?: number) {
  if (ticker?.priceChangePercent == null) return "—";
  const sign = Number(ticker.priceChangePercent) > 0 ? "+" : "";
  const percent = sign + formatAmount(ticker.priceChangePercent, 2) + "%";
  return digits === undefined ? percent : sign + formatAmount(ticker.priceChange, digits) + " (" + percent + ")";
}
