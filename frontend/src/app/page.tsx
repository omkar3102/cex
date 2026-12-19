import { ArrowRight, ArrowUpRight, Bell, Bot, ChartCandlestick, Layers, Wallet, Zap } from "lucide-react";
import { markets } from "@/components/trading/demo-data";
import styles from "./home.module.css";

export const metadata = {
  title: "VelocityX | Crypto paper trading",
  description: "Practice spot trading with virtual funds, simulated markets and a real-time order book.",
};

const terminal = "/trade/BTC-USDT";
const signup = terminal + "?auth=signup";

const features = [
  [ChartCandlestick, "Candlestick charts", "Follow price and volume across timeframes using trades executed on VelocityX."],
  [Zap, "Real-time matching", "Place market and limit orders. The best price wins, then the earliest order at that price."],
  [Layers, "Order book", "Compare bids and asks and see how much liquidity is available at each price."],
  [Wallet, "Virtual wallet", "Deposit simulated assets and track your available funds, locked balances and history."],
  [Bot, "Simulated markets", "Practice against automated traders even when you’re the only person online."],
  [Bell, "Account updates", "Get notified when orders fill and see your balances change as trades settle."],
] as const;

// Fixed illustration in chart coordinates. No market subscription or ticker requests on the homepage.
const heights = [42,48,39,55,63,59,73,89,83,72,79,62,61,52,68,76,94,90,105,128,116,122,115,99,104,86,94,85,96,111,106,124,141,133,150,173,165,154,162,143,137,151,166,155,171,188,181,196];

function Preview() {
  return <figure className={styles.preview} aria-label="Illustrative BTC/USDT chart and order book">
    <figcaption><span className={styles.coin}>₿</span> BTC/USDT <small>Terminal preview</small></figcaption>
    <div className={styles.screen}>
      <div className={styles.chart}>
        <strong>50,024.00</strong> <span>+0.82%</span>
        <svg viewBox="0 0 430 275" aria-hidden="true">
          {[24,74,124,174,224].map(y => <path key={y} d={`M0 ${y}H430`} stroke="#262a39"/>)}
          {heights.map((h,i) => {
            const prev = heights[i-1] ?? 34;
            const color = h > prev ? "var(--green)" : "var(--red)";
            const y = 224 - Math.max(prev,h);
            const size = Math.abs(h-prev);
            return <g key={i} fill={color} transform={`translate(${i*9+3} 0)`}>
              <path d={`M0 ${y-4-i%9}v${size+10+i%9+i%6}`} stroke={color} strokeWidth="1.4"/>
              <rect x="-2.8" y={y} width="5.6" height={size}/>
              <rect x="-3" y={258-size*1.5} width="6" height={size*1.5} opacity=".42"/>
            </g>;
          })}
          <path d="M0 28H430" stroke="var(--green)" strokeDasharray="4 4" opacity=".6"/>
          <text y="274" fill="#939bb1" fontSize="12">09:00</text>
          <text x="192" y="274" fill="#939bb1" fontSize="12">12:00</text>
          <text x="385" y="274" fill="#939bb1" fontSize="12">15:00</text>
        </svg>
      </div>
      <div className={styles.book}>
        <b>Order book</b><div>Price <span>BTC</span></div>
        {[".032",".014",".023",".009",".041",".018",".012",".028"].map((size,i) =>
          <div key={size} style={{color:i<4?"var(--red)":"var(--green)"}}>
            <i style={{width:[90,50,71,27,34,48,68,84][i]+"%"}}/>
            {["50,056","50,048","50,040","50,032","50,016","50,008","50,000","49,992"][i]}
            <span>0{size}</span>
          </div>)}
      </div>
    </div>
  </figure>;
}

export default function Home() {
  return <div id="home" className={styles.home}>
    <header className={styles.header}>
      <div className={styles.wrap}>
        <a href="#home" className="brand"><span>Velocity<b>X</b></span></a>
        <nav aria-label="Sections">
          <a href="#markets">Markets</a><a href="#features">Features</a><a href="#steps">How it works</a>
        </nav>
        <div className={styles.actions}>
          <a href={terminal+"?auth=signin"}>Sign in</a><a className={styles.primary} href={signup}>Sign up</a>
        </div>
      </div>
    </header>
    <main className={styles.wrap}>
      <section className={styles.hero}>
        <div>
          <p className={styles.label}>Crypto paper trading</p>
          <h1>Master the markets.<br/><em>Risk nothing.</em></h1>
          <p>Practice trading crypto with virtual funds, a real-time order book and simulated markets.</p>
          <div className={styles.actions}>
            <a className={styles.primary} href={signup}>Start trading <ArrowRight size={18}/></a>
            <a className={styles.secondary} href={terminal}>Explore terminal</a>
          </div>
          <small>No real money required. Explore without an account.</small>
        </div>
        <Preview/>
      </section>
      <section id="markets" className={styles.markets} aria-label="Simulated markets">
        {markets.map(m => <a key={m.slug} href={"/trade/"+m.slug}>
          <span className={styles.coin}>{m.base==="BTC"?"₿":"◆"}</span>
          <span>{m.base}/{m.quote}<small>{m.name} spot market</small></span><ArrowUpRight size={18}/>
        </a>)}
      </section>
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
        <div className={styles.actions}>
          <a className={styles.primary} href={signup}>Create free account <ArrowRight size={18}/></a>
          <a href={terminal}>Open terminal <ArrowUpRight size={16}/></a>
        </div>
      </section>
    </main>
    <footer className={styles.wrap}>© VelocityX <span>Paper trading only. All prices and funds are simulated.</span><a href="#markets">Markets ↑</a></footer>
  </div>;
}
