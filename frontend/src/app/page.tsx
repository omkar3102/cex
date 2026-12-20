import { Bell, Bot, ChartCandlestick, Layers, Wallet, Zap } from "lucide-react";
import Link from "next/link";
import { HomeActions } from "@/components/navigation";
import { MarketOverview } from "./markets/market-overview";
import styles from "./home.module.css";

export const metadata = {
  title: "VelocityX | Crypto paper trading",
  description: "Practice spot trading with virtual funds, simulated markets and a real-time order book.",
};


const features = [
  [ChartCandlestick, "Candlestick charts", "Follow price and volume across timeframes using trades executed on VelocityX."],
  [Zap, "Real-time matching", "Place market and limit orders. The best price wins, then the earliest order at that price."],
  [Layers, "Order book", "Compare bids and asks and see how much liquidity is available at each price."],
  [Wallet, "Virtual wallet", "Deposit simulated assets and track your available funds, locked balances and history."],
  [Bot, "Simulated markets", "Practice against automated traders even when you’re the only person online."],
  [Bell, "Account updates", "Get notified when orders fill and see your balances change as trades settle."],
] as const;

export default function Home() {
  return <div id="home" className={styles.home}>
    <main className="page-container">
      <MarketOverview>
        <div>
          <p className={styles.label}>Crypto paper trading</p>
          <h1>Master the markets.<br/><em>Risk nothing.</em></h1>
          <p>Practice trading crypto with virtual funds, a real-time order book and simulated markets.</p>
          <HomeActions/>
          <small>No real money required. Explore without an account.</small>
        </div>
      </MarketOverview>
      <section id="features" className={styles.section}>
        <p className={styles.label}>Platform features</p>
        <h2>Inside the trading terminal</h2>
        <div className={styles.grid}>
          {features.map(([Icon,title,detail]) => <article key={title}>
            <Icon size={26} strokeWidth={1.7}/><h3>{title}</h3><p>{detail}</p>
          </article>)}
        </div>
      </section>
      <section id="steps" className={styles.section}>
        <p className={styles.label}>How it works</p>
        <h2>Your first trade in three steps</h2>
        <ol className={styles.grid}>
          <li><h3>Create an account</h3>Sign up with your email to access your practice wallet.</li>
          <li><h3>Add virtual funds</h3>Make a simulated deposit in BTC, ETH or USDT.</li>
          <li><h3>Place an order</h3>Choose a pair and submit a market or limit order.</li>
        </ol>
        <HomeActions footer/>
      </section>
    </main>
    <footer className={`page-container ${styles.footer}`}>© VelocityX <span>Paper trading only. All prices and funds are simulated.</span><Link href="/markets">Markets →</Link></footer>
  </div>;
}
