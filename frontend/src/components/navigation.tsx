"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowRight, ArrowUpRight, Wallet, X } from "lucide-react";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import { useWallet, type WalletState } from "@/hooks/use-wallet";
import { usePreference } from "@/hooks/use-preference";
import { Account } from "./account";
import { AccountUpdates } from "./account-updates";
import { WalletPanel } from "./wallet";
import styles from "./navigation.module.css";
import home from "@/app/home.module.css";

const tradeUrl = "/trade/BTC-USDT";
type TerminalActions = { chart: () => void; orders: () => void };
type Session = {
  user: string | null;
  checking: boolean;
  signIn: () => void;
  signUp: () => void;
  balances: { wallet: WalletState; open: () => void; hidden: boolean; toggleHidden: () => void };
  terminal: RefObject<TerminalActions | null>;
};
const SessionContext = createContext<Session | null>(null);

export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Missing navigation provider");
  return session;
}

export function HomeActions({ footer = false }: { footer?: boolean }) {
  const { user, checking, signUp, balances } = useSession();
  return <div className={home.actions}>
    {user ? <>
      <Link prefetch={false} className={home.primary} href={tradeUrl}>Open terminal <ArrowRight size={18}/></Link>
      <button className={home.secondary} onClick={balances.open}>View wallet</button>
    </> : <>
      <button className={home.primary} disabled={checking} onClick={signUp}>
        {checking ? "Checking account…" : footer ? "Create free account" : "Start trading"} <ArrowRight size={18}/>
      </button>
      <Link prefetch={false} className={footer ? undefined : home.secondary} href={tradeUrl}>
        {footer ? <>Open terminal <ArrowUpRight size={16}/></> : "Explore terminal"}
      </Link>
    </>}
  </div>;
}

export function Navigation({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const trading = path.startsWith("/trade/");
  const terminal = useRef<TerminalActions>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [signup, setSignup] = useState(false);
  const [identity, setIdentity] = useState<string | null>();
  const user = identity ?? null;
  const [panel, setPanel] = useState<{owner: string; guided: boolean}>();
  const setUser = useCallback((id: string | null) => {
    setIdentity(id);
    setPanel(current => current?.owner === id ? current : undefined);
  }, []);
  const visible = !!user && panel?.owner === user;
  const [hidden, toggleHidden] = usePreference("vx.hideBalances");
  const wallet = useWallet(trading || visible ? user : null);

  function showAccount(create: boolean) {
    setSignup(create);
    dialog.current?.showModal();
  }

  function openWallet() {
    if (!user) return showAccount(false);
    if (trading) wallet.refresh();
    setPanel({ owner:user, guided:false });
  }

  function closeWallet() { setPanel(undefined); }
  function finish() {
    closeWallet();
    if (!trading) router.push(tradeUrl);
  }
  const balances = { wallet, open:openWallet, hidden, toggleHidden };
  return <SessionContext.Provider value={{ user, checking:identity === undefined,
    signIn:() => showAccount(false), signUp:() => showAccount(true), terminal, balances }}>
    <header className={trading ? styles.terminal : styles.header}>
      <div className={`${styles.inner} ${trading ? "trade-container" : "page-container"}`}>
        <Link className="brand" href="/" aria-label="VelocityX"><span>Velocity<b>X</b></span></Link>
        <nav aria-label="Main navigation">
          <Link href="/" aria-current={path === "/" ? "page" : undefined}>Home</Link>
          <Link href="/markets" aria-current={path === "/markets" ? "page" : undefined}>Markets</Link>
          {trading ? <button aria-current="page" onClick={() => terminal.current?.chart()}>Trade</button>
            : <Link prefetch={false} href={tradeUrl}>Trade</Link>}
          {trading && user && <button onClick={() => terminal.current?.orders()}>Orders</button>}
          {path === "/" && <><a href="#features">Features</a><a href="#steps">How it works</a></>}
        </nav>
        <div className="account">
          {trading && <span className="demo">Paper trading</span>}
          {user && <button className="wallet" aria-label="Wallet" onClick={openWallet}><Wallet size={16}/><span>Wallet</span></button>}
          {user && <AccountUpdates key={user} user={user} refresh={wallet.refresh} hidden={hidden}/>}
          <Account dialog={dialog} user={user} setUser={setUser} signup={signup} setSignup={setSignup}
            onRegistered={id => setPanel({owner:id,guided:true})}/>
        </div>
      </div>
    </header>
    {children}
    {visible && panel && <dialog className="walletDialog" aria-label={panel.guided ? "First deposit" : "Wallet"}
      ref={node => { if (node && !node.open) node.showModal(); }} onCancel={closeWallet}
      onClick={event => { if (event.target === event.currentTarget) closeWallet(); }}>
      <div className="bar"><h2>{panel.guided ? "Welcome to VelocityX" : "Wallet"}</h2>
        <button aria-label="Close" onClick={closeWallet}><X/></button>
      </div>
      <WalletPanel key={user} {...balances} user={user} finish={panel.guided ? finish : undefined}/>
    </dialog>}
  </SessionContext.Provider>;
}
