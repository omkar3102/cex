export type Wallet = {
  id: string;
  asset: { symbol: string; name: string; decimals: number };
  availableBalance: string;
  lockedBalance: string;
};

export type Movement = {
  id: string;
  asset: string;
  type: string;
  availableDelta: string;
  lockedDelta: string;
  createdAt: string;
  referenceId: string | null;
};

export type HistoryPage = { transactions: Movement[]; nextCursor: string | null };
export type Funding = {
  action: "deposit" | "withdraw";
  assetSymbol: string;
  amount: string;
  key: string;
};
