import { useSyncExternalStore } from "react";

export function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  return () => window.removeEventListener("storage", refresh);
}

export function usePreference(key: string) {
  const value = useSyncExternalStore(subscribe, () => { try { return localStorage.getItem(key) === "1"; } catch { return false; } }, () => false);
  function toggle() {
    try { localStorage.setItem(key, value ? "0" : "1"); } catch { return; }
    window.dispatchEvent(new Event("storage"));
  }
  return [value, toggle] as const;
}
