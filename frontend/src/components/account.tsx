"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CircleUserRound, LogOut, X } from "lucide-react";
import { AccountError, login, logout, register, restoreSession } from "@/services/auth.api";

const unavailable = "Account service unavailable. Check the backend and try again.";

export function Account() {
  const dialog = useRef<HTMLDialogElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [user, setUser] = useState<string | null>(null);
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    function sync() {
      if (submitting.current) return;
      const current = ++revision.current;
      restoreSession().then(id => {
        if (!active || current !== revision.current) return;
        setUser(id);
        setOffline(false);
      }).catch(() => {
        if (active && current === revision.current) setOffline(true);
      }).finally(() => {
        if (active && current === revision.current) setChecking(false);
      });
    }
    if ("BroadcastChannel" in window) {
      channel.current = new BroadcastChannel("velocityx-account");
      channel.current.onmessage = sync;
    }
    sync();
    window.addEventListener("focus", sync);
    const timer = user ? window.setInterval(sync, 14 * 60 * 1000) : undefined;
    return () => {
      active = false;
      window.removeEventListener("focus", sync);
      window.clearInterval(timer);
      channel.current?.close();
    };
  }, [user]);

  function changeMode(create: boolean) {
    setSignup(create);
    setError("");
    setNotice("");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    submitting.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (user) {
        await logout();
        setUser(null);
      } else {
        const credentials = { email: String(data.get("email")), password: String(data.get("password")) };
        if (signup) {
          await register(credentials);
          setOffline(false);
          setSignup(false);
          setNotice("Account created. Sign in with your new password.");
          return;
        }
        setUser(await login(credentials));
      }
      setOffline(false);
      channel.current?.postMessage("changed");
      dialog.current?.close();
    } catch (err) {
      setError(err instanceof AccountError ? err.message : unavailable);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const title = user ? "Account" : signup ? "Create account" : "Sign in";
  return <>
    <button className="accountButton" disabled={checking} onClick={() => dialog.current?.showModal()}>
      {user ? <><CircleUserRound size={21}/>Account</> : checking ? "Checking…" : "Sign in"}
    </button>
    <dialog ref={dialog} aria-labelledby="accountTitle" onCancel={event => {
      if (busy) event.preventDefault();
    }} onClose={() => {
      dialog.current?.querySelector("form")?.reset();
      changeMode(false);
    }}>
      <div className="bar">
        <h2 id="accountTitle">{title}</h2>
        <button disabled={busy} aria-label="Close" onClick={() => dialog.current?.close()}><X size={20}/></button>
      </div>
      <form className="authForm" onSubmit={handleSubmit}>
        <span>Accounts use the exchange backend. Balances, prices and orders are still demo data.</span>
        {user ? <div className="accountId">User ID <strong>{user}</strong></div> : <>
          <label>Email
            <span className="field"><input required name="email" type="email" autoComplete="username" placeholder="you@example.com"/></span>
          </label>
          <label>Password
            <span className="field"><input key={String(signup)} required name="password" type="password"
              minLength={signup ? 8 : undefined} placeholder={signup ? "At least 8 characters" : "Enter password"}
              autoComplete={signup ? "new-password" : "current-password"}/></span>
          </label>
        </>}
        {notice && <div role="status" className="green">{notice}</div>}
        {(error || offline) && <div role="alert" className="red">{error || unavailable}</div>}
        <button className="primary" disabled={busy || checking}>
          {busy ? "Please wait…" : user ? <><LogOut size={16}/>Sign out</> : title}
        </button>
        {!user && <button type="button" disabled={busy} onClick={() => changeMode(!signup)}>
          {signup ? "Already registered? Sign in" : "Create account"}
        </button>}
      </form>
    </dialog>
  </>;
}
