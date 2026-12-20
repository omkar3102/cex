import styles from "../home.module.css";
import s from "./markets.module.css";
import { MarketOverview } from "./market-overview";

export const metadata = {
  title: "Markets | VelocityX",
  description: "Compare simulated spot markets, 24-hour price changes and trading volume.",
};

export default function MarketsPage() {
  return <div className={styles.home}>
    <main className="page-container">
      <div className={s.page}>
        <p className={styles.label}>Paper trading</p>
        <h1>Spot markets</h1>
        <p>Compare simulated prices and 24-hour activity. Select a pair to open the terminal.</p>
        <MarketOverview/>
      </div>
    </main>
  </div>;
}
