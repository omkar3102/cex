"use client";

import { useEffect, useRef, useState, type RefObject, type FormEvent } from "react";
import { CircleUserRound, LogOut, Pencil, X } from "lucide-react";
import { AccountError, login, logout, registerAndLogin, restoreProfile, saveDisplayName, SignInAfterRegistrationError } from "@/services/auth.api";

const unavailable = "Account service unavailable. Check the backend and try again.";

export function Account({ dialog, user, setUser, signup, setSignup, onRegistered }: {
  onRegistered: (id: string) => void;
  dialog: RefObject<HTMLDialogElement | null>;
  user: string | null;
  setUser: (id: string | null) => void;
  signup: boolean;
  setSignup: (create: boolean) => void;
}) {
  const channel = useRef<BroadcastChannel | null>(null);
  const revision = useRef(0);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const createdEmail = useRef("");
  const [profile, setProfile] = useState<{userId: string; displayName: string | null} | null>(null);
  const [editing, setEditing] = useState(false);
  const displayName = user && profile?.userId === user ? profile.displayName : null;
  const label = displayName || "My account";

  useEffect(() => {
    let active = true;
    function sync() {
      if (submitting.current) return;
      const current = ++revision.current;
      restoreProfile().then(currentProfile => {
        if (!active || current !== revision.current) return;
        const id = currentProfile?.userId ?? null;
        if (id !== user) dialog.current?.close();
        setProfile(currentProfile);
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
        if (active && current === revision.current) {
          setOffline(true);
          if (!user) setUser(null);
        }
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
    window.addEventListener("online", sync);
    window.addEventListener("velocityx-session", sync);
    const timer = user ? window.setInterval(sync, 14 * 60 * 1000) : undefined;
    return () => {
      active = false;
      window.removeEventListener("focus", sync);
      window.removeEventListener("online", sync);
      window.removeEventListener("velocityx-session", sync);
      window.clearInterval(timer);
      channel.current?.close();
    };
  }, [user, dialog, setSignup, setUser]);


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
      const name = String(data.get("displayName") ?? "").trim();
      if (user && editing) {
        const saved = await saveDisplayName(user, name);
        setProfile({ userId:user, displayName:saved });
      } else if (user) {
        await logout();
        setProfile(null);
        setUser(null);
      } else {
        const credentials = { email: String(data.get("email")), password: String(data.get("password")) };
        const id = await (signup ? registerAndLogin({ ...credentials, displayName:name }) : login(credentials));
        if (signup) setProfile({ userId:id, displayName:name });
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

  const title = user ? editing ? "Account name" : "Account" : signup ? "Create account" : "Sign in";
  return <>
    {user ? <>
      <button className="accountButton" aria-label="Profile" popoverTarget="profile" title={label}>
        <CircleUserRound size={21}/><span className="profileName">{label}</span>
      </button>
      <div popover="auto" id="profile">
        <strong>{label}</strong>
        <button onClick={event => {
          event.currentTarget.parentElement?.hidePopover();
          setEditing(true);
          dialog.current?.showModal();
        }}><Pencil size={15}/>{displayName ? "Edit name" : "Set name"}</button>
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
      setEditing(false);
      changeMode(false);
    }}>
      <div className="bar">
        <h2 id="accountTitle">{title}</h2>
        <button disabled={busy} aria-label="Close" onClick={() => dialog.current?.close()}><X size={20}/></button>
      </div>
      <form className="authForm" onSubmit={handleSubmit}>
        <span>Orders and balances use simulated exchange funds.</span>
        {(user ? editing : signup) && <label>Full name
          <span className="field"><input required name="displayName" autoComplete="name" maxLength={60}
            defaultValue={displayName ?? ""} placeholder="Your name"/></span>
        </label>}
        {user ? !editing && <div className="accountId"><strong>{label}</strong></div> : <>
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
          {busy ? "Please wait…" : user ? editing ? "Save name" : <><LogOut size={16}/>Sign out</> : title}
        </button>
        {!user && <button type="button" disabled={busy} onClick={() => changeMode(!signup)}>
          {signup ? "Already registered? Sign in" : "Create account"}
        </button>}
      </form>
    </dialog>
  </>;
}
