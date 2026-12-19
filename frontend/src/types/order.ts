export type OrderInput = { symbol: string } & (
  | { type: "LIMIT"; side: "BUY" | "SELL"; price: string; quantity: string }
  | { type: "MARKET"; side: "BUY"; quoteAmount: string }
  | { type: "MARKET"; side: "SELL"; quantity: string }
);

export type Order = {
  id: string; type: "LIMIT" | "MARKET"; side: "BUY" | "SELL";
  status: "OPEN" | "PARTIALLY_FILLED" | "CANCELLED" | "FILLED" | "EXPIRED";
  price: string | null; quantity: string; filledQuantity: string;
  createdAt: string; quoteAmount: string | null; tradingPair: { symbol: string };
};

export type Fill = {
  id: string; symbol: string; createdAt: string; side: string; price: string;
  quantity: string; quoteQuantity: string; role: string | null;
  fee: { amount: string | null; asset: string };
};

export type OrderPage = { orders: Order[]; pagination: { nextCursor: string | null } };
