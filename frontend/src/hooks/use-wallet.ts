import { useCallback, useEffect, useState } from "react";
import { getWallets } from "@/services/wallet.api";
import type { Wallet } from "@/types/wallet";

export function useWallet(user: string | null) {
  const [snapshot, setSnapshot] = useState<{ user: string; rows?: Wallet[]; error: boolean }>();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load(id: string) {
      try {
        const rows = await getWallets(id);
        if (active) setSnapshot({ user: id, rows, error: false });
      } catch {
        if (active) setSnapshot({ user: id, error: true });
      } finally {
        if (active) timer = setTimeout(() => load(id), 15000);
      }
    }
    void load(user);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    const channel = "BroadcastChannel" in window ? new BroadcastChannel("velocityx-wallet") : null;
    if (channel) channel.onmessage = refresh;
    return () => {
      active = false;
      clearTimeout(timer);
      channel?.close();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [user, version, refresh]);

  const current = snapshot?.user === user ? snapshot : undefined;
  return { rows: current?.rows, error: current?.error, refresh, user };
}

export type WalletState = ReturnType<typeof useWallet>;
