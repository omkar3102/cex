"use client";

export default function MarketError({ reset }: { reset: () => void }) {
  return <main className="marketError" role="alert">
    <h2>Couldn?t load this market</h2>
    <button className="primary" onClick={reset}>Try again</button>
  </main>;
}
