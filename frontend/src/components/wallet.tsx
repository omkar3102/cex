import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, RefreshCw } from "lucide-react";
import { fund, getHistory, plain, WalletError } from "@/services/wallet.api";
import type { Funding, HistoryPage, Wallet } from "@/types/wallet";
import type { WalletState } from "@/hooks/use-wallet";
import { units } from "./trading/demo-data";

export type WalletProps = {
  wallet: WalletState;
  hidden: boolean;
  toggleHidden: () => void;
  open: () => void;
};

export function Balances({ wallet, hidden, toggleHidden, open, embedded }: WalletProps & { embedded?: boolean }) {
  return <section className="panel balances">
    <div className="bar"><h2>Spot balances</h2>
      <button aria-label={hidden ? "Show balances" : "Hide balances"} onClick={toggleHidden}>
        {hidden ? <EyeOff size={16}/> : <Eye size={16}/>}
      </button>
      {embedded ? <button onClick={wallet.refresh} aria-label="Refresh balances"><RefreshCw size={15}/></button>
        : <button onClick={open}>{wallet.user ? "Manage" : "Sign in"}</button>}
    </div>
    {!wallet.user ? <p className="noLevels">Sign in to view your balances.</p>
      : wallet.error ? <button className="noLevels" onClick={wallet.refresh}>Balances unavailable · Retry</button>
      : !wallet.rows?.length ? <p className="noLevels">{wallet.rows ? "No wallets available" : "Loading balances…"}</p>
      : <>
        <div className="row labels"><span>Asset</span><span>Available</span><span>Locked</span></div>
        {wallet.rows.map(({ asset, availableBalance, lockedBalance }) => <div className="row" key={asset.symbol}>
          <strong title={asset.name}><i className={"coin " + asset.symbol}>{asset.symbol === "BTC" ? "₿" : asset.symbol === "ETH" ? "◆" : asset.symbol === "USDT" ? "₮" : asset.symbol[0]}</i>{asset.symbol}</strong>
          <span>{hidden ? "••••" : plain(availableBalance)}</span>
          <span>{hidden ? "••••" : plain(lockedBalance)}</span>
        </div>)}
      </>}
  </section>;
}

function History({ user, hidden }: { user: string; hidden: boolean }) {
  const [page, setPage] = useState<HistoryPage>();
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState<{ cursor?: string }>({});
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    getHistory(user, query.cursor).then(result => {
      if (!active) return;
      setPage(old => query.cursor && old ? {
        ...result, transactions: [...old.transactions, ...result.transactions],
      } : result);
    }).catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user, query]);
  function load(cursor?: string) {
    setLoading(true);
    setFailed(false);
    setQuery({ cursor });
  }
  function delta(value: string) {
    if (hidden) return "••••";
    const amount = plain(value);
    return amount === "0" || amount.startsWith("-") ? amount : "+" + amount;
  }
  return <div className="ledgerList">
    <div className="row labels"><span>Transaction · UTC</span><span>Available Δ</span><span>Locked Δ</span></div>
    {page?.transactions.map(entry => <div key={entry.id} className="row">
      <div><strong>{entry.type.replaceAll("_", " ").toLowerCase()} · {entry.asset}</strong>
        <time>{new Date(entry.createdAt).toISOString().slice(0,19).replace("T", " ")}</time></div>
      <span>{delta(entry.availableDelta)}</span><span>{delta(entry.lockedDelta)}</span>
    </div>)}
    {loading ? <p role="status">Loading transactions…</p>
      : failed ? <button onClick={() => load(query.cursor)}>History unavailable · Retry</button>
      : !page?.transactions.length ? <p>No transactions yet.</p>
      : page.nextCursor && <button className="accent" onClick={() => load(page.nextCursor!)}>Load older transactions</button>}
  </div>;
}

function validate(row: Wallet, amount: string, withdraw: boolean) {
  const places = row.asset.decimals;
  const value = units(amount, places);
  if (!value) return "Enter a positive amount with up to " + places + " decimal places.";
  if (withdraw && value > units(plain(row.availableBalance), places)!) return "Insufficient available balance.";
  return "";
}

export function WalletPanel(props: WalletProps & { user: string; finish?: () => void }) {
  const { user, wallet, hidden, finish } = props;
  const storage = "vx.pending." + user;
  const [pending, setPending] = useState<Funding | null>(() => JSON.parse(sessionStorage.getItem(storage) ?? "null"));
  const [tab, setTab] = useState<"deposit" | "withdraw" | "history">(pending?.action ?? "deposit");
  const [symbol, setSymbol] = useState(pending?.assetSymbol ?? (finish ? "USDT" : ""));
  const [amount, setAmount] = useState(pending?.amount ?? (finish ? "1000" : ""));
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const row = symbol ? wallet.rows?.find(item => item.asset.symbol === symbol) : wallet.rows?.[0];
  const invalid = row ? validate(row, amount, tab === "withdraw") : "Select an asset.";

  async function submit() {
    if (lock.current || tab === "history" || !row || (!pending && invalid)) return;
    const operation = pending ?? { action: tab, amount, assetSymbol: row.asset.symbol, key: crypto.randomUUID() };
    lock.current = true;
    setError("");
    setBusy(true);
    try {
      sessionStorage.setItem(storage, JSON.stringify(operation));
      setPending(operation);
      const result = await fund(user, operation);
      sessionStorage.removeItem(storage);
      setPending(null);
      setAmount("");
      setReview(false);
      setNotice((result.alreadyProcessed ? "Already processed" : "Simulated " + (tab === "deposit" ? "deposit" : "withdrawal") + " complete") +
        " · " + operation.amount + " " + operation.assetSymbol);
      wallet.refresh();
      if ("BroadcastChannel" in window) {
        const channel = new BroadcastChannel("velocityx-wallet");
        channel.postMessage("refresh");
        channel.close();
      }
    } catch (err) {
      if (err instanceof WalletError) {
        sessionStorage.removeItem(storage);
        setPending(null);
        setError(err.message);
        setReview(false);
      } else {
        setError("Confirmation unavailable. Retry the same request to check its result.");
      }
      wallet.refresh();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (finish && notice) return <div className="welcomeGuide">
        <h3>Your demo wallet is funded</h3>
        <p role="status">{hidden ? "Transaction confirmed" : notice}</p>
        <p>You can now place a practice order. Open Wallet anytime to add funds or view transactions.</p>
        <button className="primary" onClick={finish}>Go to trading</button>
  </div>;

  return <>
    {finish ? <div className="welcomeGuide">
        <h3>{review ? "Confirm your first deposit" : "Add practice funds"}</h3>
        <p>{review ? "Check the amount and asset below before confirming." :
          "Try 1,000 USDT to buy BTC or ETH, or choose another amount and asset. Review your deposit before confirming."}</p>
        <small>Simulated funds only. No payment or crypto transfer is needed.</small>
    </div> : <>
    <Balances {...props} embedded/>
    <div className="tabs walletTabs">{(["deposit","withdraw","history"] as const).map(name =>
      <button key={name} disabled={busy || (!!pending && name !== "history" && name !== pending.action)}
        aria-pressed={tab === name} onClick={() => {
          setTab(name); setReview(false); setError(""); setNotice("");
          if (!pending) setAmount("");
        }}>{name === "history" ? "Transactions" : name === "deposit" ? "Deposit" : "Withdraw"}</button>)}</div>
    </>}
    {finish && wallet.error && <button onClick={wallet.refresh}>Balances unavailable · Retry</button>}
    {finish && !wallet.rows && !wallet.error && <p role="status">Loading wallet…</p>}
    {tab === "history" ? <History user={user} hidden={hidden}/> : <>
      {!finish && <small>Simulated funds only. This updates your exchange balance without transferring real assets.</small>}
      <form className="fundForm" onSubmit={e => {
        e.preventDefault();
        if (pending || review) void submit();
        else if (invalid) setError(invalid);
        else { setReview(true); setSymbol(row!.asset.symbol); setNotice(""); setError(""); }
      }}>
        <label className="field">Asset<select value={row?.asset.symbol ?? ""} disabled={!!pending || review || busy}
          onChange={e => { setSymbol(e.target.value); setAmount(""); setError(""); setNotice(""); }}>
          {wallet.rows?.map(item => <option key={item.id}>{item.asset.symbol}</option>)}
        </select></label>
        <label className="field">Amount<input inputMode="decimal" placeholder="0.00" value={amount} disabled={!!pending || busy || review}
          onChange={e => { setAmount(e.target.value); setError(""); setNotice(""); }}/>
          {tab === "withdraw" && row && !pending && !review && !hidden && <button type="button" className="accent"
            onClick={() => { setAmount(plain(row.availableBalance)); setError(""); setNotice(""); }}>Max</button>}
        </label>
        {pending && !busy && !error && <span>Previous confirmation pending. Retrying uses the same request ID.</span>}
        {review && invalid && !pending && <span role="alert" className="red">{invalid}</span>}
        {error && <span role="alert" className="red">{error}</span>}
        {notice && <span role="status" className="green">{hidden ? "Transaction confirmed" : notice}</span>}
        {review && !pending && <button type="button" onClick={() => setReview(false)}>Edit amount</button>}
        <button className="primary" disabled={!row || busy || (review && !pending && !!invalid)}>
          {busy ? "Processing…" : pending ? "Retry same request" : (review ? "Confirm simulated " : "Review ") + (tab === "deposit" ? "deposit" : "withdrawal")}
        </button>
      </form>
    </>}
    {finish && !pending && !busy && <button className="skipFunding" onClick={finish}>Skip for now · Deposit later in Wallet</button>}
  </>;
}
