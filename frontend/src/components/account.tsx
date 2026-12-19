"use client";

import { useEffect, useRef, useState, type RefObject, type FormEvent } from "react";
import { CircleUserRound, LogOut, X } from "lucide-react";
import { AccountError, login, logout, registerAndLogin, restoreSession, SignInAfterRegistrationError } from "@/services/auth.api";

const unavailable = "Account service unavailable. Check the backend and try again.";

export function Account({ dialog, onSession, onRegistered }: {
  onRegistered: (id: string) => void;
  dialog: RefObject<HTMLDialogElement | null>; onSession: (user: string | null) => void;
}) {
  const channel = useRef<BroadcastChannel | null>(null);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [user, setUser] = useState<string | null>(null);
  const [signup, setSignup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const createdEmail = useRef("");

  useEffect(() => {
    let active = true;
    function sync() {
      if (submitting.current) return;
      const current = ++revision.current;
      restoreSession().then(id => {
        if (!active || current !== revision.current) return;
        setUser(id);
        const url = new URL(window.location.href);
        const mode = url.searchParams.get("auth");
        if (mode === "signup" || mode === "signin") {
          url.searchParams.delete("auth");
          window.history.replaceState(window.history.state, "", url);
          if (!id) {
            setSignup(mode === "signup");
            dialog.current?.showModal();
          }
        }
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
    window.addEventListener("velocityx-session", sync);
    const timer = user ? window.setInterval(sync, 14 * 60 * 1000) : undefined;
    return () => {
      active = false;
      window.removeEventListener("focus", sync);
      window.removeEventListener("velocityx-session", sync);
      window.clearInterval(timer);
      channel.current?.close();
    };
  }, [user, dialog]);

  useEffect(() => { onSession(user); }, [user, onSession]);

  function changeMode(create: boolean) {
    setSignup(create);
    setError("");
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
    try {
      if (user) {
        await logout();
        setUser(null);
      } else {
        const credentials = { email: String(data.get("email")), password: String(data.get("password")) };
        const id = await (signup ? registerAndLogin(credentials) : login(credentials));
        setUser(id);
        if (signup || createdEmail.current === credentials.email) onRegistered(id);
        createdEmail.current = "";
      }
      setOffline(false);
      channel.current?.postMessage("changed");
      dialog.current?.close();
    } catch (err) {
      if (err instanceof SignInAfterRegistrationError) {
        createdEmail.current = String(data.get("email"));
        setSignup(false);
      }
      setError(err instanceof AccountError ? err.message : unavailable);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function open(create: boolean) {
    changeMode(create);
    dialog.current?.showModal();
  }

  const title = user ? "Account" : signup ? "Create account" : "Sign in";
  return <>
    {user ? <>
      <button className="accountButton" aria-label="Profile" popoverTarget="profile"><CircleUserRound size={21}/>{user.slice(0, 4)}…</button>
      <div popover="auto" id="profile">
        <strong>Account</strong><p>{user}</p>
        <button onClick={event => { event.currentTarget.parentElement?.hidePopover(); dialog.current?.showModal(); }}><LogOut size={16}/>Sign out</button>
      </div>
    </> : <>
      <button className="accountButton" disabled={checking} onClick={() => open(false)}>
      {checking ? "Checking…" : "Sign in"}
      </button>
      <button className="primary signupButton" disabled={checking} onClick={() => open(true)}>Sign up</button>
    </>}
    <dialog ref={dialog} aria-labelledby="accountTitle" onCancel={event => {
      if (busy) event.preventDefault();
    }} onClose={() => {
      dialog.current?.querySelector("form")?.reset();
      createdEmail.current = "";
      changeMode(false);
    }}>
      <div className="bar">
        <h2 id="accountTitle">{title}</h2>
        <button disabled={busy} aria-label="Close" onClick={() => dialog.current?.close()}><X size={20}/></button>
      </div>
      <form className="authForm" onSubmit={handleSubmit}>
        <span>Orders and balances use simulated exchange funds.</span>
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
