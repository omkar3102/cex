import { Bell, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { privateRequest } from "@/services/private.api";
import { read } from "@/services/markets.api";

type Update =
  | { kind: "deposit" | "withdrawal"; asset: string }
  | { kind: "order"; symbol: string; side: string; status: string }
  | { kind: "fill"; symbol: string; side: string; quantity: string; price: string };

function describe(event: Update, hidden: boolean) {
  if (event.kind === "fill") {
    const [base, quote] = event.symbol.split("/");
    return hidden ? event.symbol + " · Trade executed" :
      (event.side === "BUY" ? "Bought " : "Sold ") + event.quantity + " " + base + " at " + event.price + " " + quote;
  }
  if (event.kind === "order") return event.symbol + " · " + event.side + " order " + event.status.toLowerCase().replaceAll("_", " ");
  return event.asset + (event.kind === "deposit" ? " deposit credited" : " withdrawal completed");
}

type Notice = { event: Update; time: Date; id: number };

export function AccountUpdates({ user, refresh, hidden }: { user: string; refresh: () => void; hidden: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [live, setLive] = useState(false);
  const [unread, setUnread] = useState(false);
  const [recent, setRecent] = useState<Notice[]>([]);
  const [toast, setToast] = useState<Notice>();

  useEffect(() => {
    let stopped = false;
    let socket: Socket | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let sync: ReturnType<typeof setTimeout> | undefined;
    let dismiss: ReturnType<typeof setTimeout>;
    let delay = 1000;
    let id = 0;

    function reconnect() {
      if (stopped) return;
      socket?.removeAllListeners().disconnect();
      setLive(false);
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15000);
    }

    async function connect() {
      try {
        const origin = await read("/api/markets?view=socket", AbortSignal.timeout(10000));
        if (stopped) return;
        const { ticket } = await privateRequest<{ ticket: string }>(user, "/api/auth/stream", {
          method: "POST", key: crypto.randomUUID(), body: { user },
        });
        if (stopped) return;
        // Each connection needs a fresh ticket, including after access expiry.
        socket = io(new URL("/account", origin).href, {
          auth: { ticket }, transports: ["websocket"], forceNew: true, reconnection: false, autoConnect: false,
        });
        socket.on("connect_error", reconnect).on("disconnect", reconnect);
        socket.on("connect", () => {
          delay = 1000;
          setLive(true);
          refresh();
        });
        socket.on("account:update", (event: Update) => {
          const notice = { event, time: new Date(), id: ++id };
          setRecent(rows => [notice, ...rows].slice(0, 30));
          if (!dialog.current?.open) {
            setUnread(true);
            setToast(notice);
            clearTimeout(dismiss);
            dismiss = setTimeout(() => setToast(undefined), 5000);
          }
          // Coalesce fills from a single match cycle without delaying the next batch.
          sync ??= setTimeout(() => { sync = undefined; refresh(); }, 150);
        });
        socket.connect();
      } catch { reconnect(); }
    }
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(sync);
      clearTimeout(dismiss);
      socket?.removeAllListeners().disconnect();
    };
  }, [user, refresh]);

  return <>
    <button className="accountAlerts" data-live={live} aria-label={unread ? "Notifications, unread" : "Notifications"}
      onClick={() => { setUnread(false); setToast(undefined); dialog.current?.showModal(); }}>
      <Bell size={17}/>{unread && <i/>}
    </button>
    <aside role="status" className="accountToast">{toast && describe(toast.event, hidden)}</aside>
    <dialog ref={dialog} aria-label="Notifications" className="accountInbox">
      <div className="bar"><h2>Notifications</h2><button aria-label="Close notifications" onClick={() => dialog.current?.close()}><X/></button></div>
      <small>{live ? "Live updates" : "Connecting · Periodic refresh active"} · This page only</small>
      {!recent.length && <p>No new account activity</p>}
      {recent.map(row => <p key={row.id}>{describe(row.event, hidden)} <time>{row.time.toLocaleTimeString()}</time></p>)}
    </dialog>
  </>;
}
