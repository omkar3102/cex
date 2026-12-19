export default function Loading() {
  return <main className="loadingMarket" role="status" aria-label="Loading market">
    <div className="panel stats"/><div className="terminal">
      <div className="panel book"/><div className="panel chart"/><div className="panel ticket"/>
    </div>
  </main>;
}
