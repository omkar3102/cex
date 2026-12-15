export const markets = [
  { slug: "BTC-USDT", base: "BTC", quote: "USDT", name: "Bitcoin", mark: "₿", price: 67432.80, change: 2.84, high: 68215.40, low: 65208.10, volume: "1,284.52", turnover: "86.64M", priceDecimals: 2, quoteDecimals: 6, quantityDecimals: 8 },
  { slug: "ETH-USDT", base: "ETH", quote: "USDT", name: "Ethereum", mark: "◆", price: 3512.46, change: 1.36, high: 3582.14, low: 3439.12, volume: "8,106.43", turnover: "28.47M", priceDecimals: 2, quoteDecimals: 6, quantityDecimals: 8 },
  { slug: "BTC-ETH", base: "BTC", quote: "ETH", name: "Bitcoin", mark: "₿", price: 19.198320, change: -0.82, high: 19.524420, low: 18.900584, volume: "225.04", turnover: "4,320.39", priceDecimals: 6, quoteDecimals: 18, quantityDecimals: 8 },
];

export type Market = (typeof markets)[number];

export const demoBalances = { BTC: { available: "0.42", locked: "0.025" }, ETH: { available: "4.2", locked: "0" }, USDT: { available: "12450", locked: "3250" } };

export function number(value: number, digits = 2) {
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function book(market: Market, side: "ask" | "bid") {
  const tick = market.quote === "ETH" ? 0.0012 : market.base === "BTC" ? 4.8 : 0.24;
  return [0.208, 0.094, 0.376, 0.163, 0.534, 0.268, 0.41, 0.724].map((quantity, i) => ({
    price: market.price + (side === "ask" ? 1 : -1) * tick * (i + 1),
    quantity: quantity * (side === "bid" ? 1.25 : 1),
  }));
}

export function recentTrades(market: Market) {
  return [0.0284, 0.122, 0.0048, 0.072, 0.0146, 0.0962, 0.0314].map((quantity, i) => ({
    price: market.price * (1 + [0,-2,1,-3,-1,-5,-4][i] * 0.000037),
    quantity,
    time: i < 5 ? "14:32:" + (57 - i * 11) : "14:31:" + (59 - (i - 5) * 8),
  }));
}

export function units(text: string, places: number): bigint | null {
  if (!/^\d{1,18}(\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > places) return null;
  return BigInt(whole + fraction.padEnd(places, "0"));
}

export function decimal(value: bigint, places: number) {
  if (places === 0) return value.toString();
  const digits = value.toString().padStart(places + 1, "0");
  const remainder = digits.slice(-places).replace(/0+$/, "");
  return digits.slice(0, -places) + (remainder ? "." + remainder : "");
}

export function reserve(price: bigint, quantity: bigint, market: Market) {
  const shift = market.priceDecimals + market.quantityDecimals - market.quoteDecimals;
  const product = price * quantity;
  if (shift <= 0) return product * 10n ** BigInt(-shift);
  const scale = 10n ** BigInt(shift);
  return (product + scale - 1n) / scale;
}
