type Credentials = { email: string; password: string };

export class AccountError extends Error {}

async function request(path: string, body?: Credentials | object) {
  const response = await fetch("/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", "X-VelocityX": "1" },
    credentials: "include",
    cache: "no-store",
    body: JSON.stringify(body),
  });
  if (response.status >= 500) throw new Error("Account service unavailable");
  return response;
}

async function submit(path: string, body: Credentials | object) {
  const response = await request("auth/" + path, body);
  const result = await response.json();
  if (!response.ok || !result.success) {
    throw new AccountError(result.message || "Account request failed.");
  }
}

// Serialize cookie changes across tabs. Check /me inside the lock so a
// waiting tab can use the new access cookie without rotating again.
let queue = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const task = queue.then(async (): Promise<T> => navigator.locks
    ? await navigator.locks.request("velocityx-session", work)
    : work());
  queue = task.then(() => undefined, () => undefined);
  return task;
}

async function readUser(): Promise<string | null> {
  const response = await request("users/me");
  if (response.status === 401) return null;
  const result = await response.json();
  if (!response.ok || !result.userId) throw new Error("Invalid session response");
  return result.userId;
}

let checking: Promise<string | null> | undefined;
export function restoreSession() {
  return checking ??= exclusive(async () => {
    const user = await readUser();
    if (user) return user;
    const refresh = await request("auth/refresh", {});
    if (refresh.status === 401) return null;
    if (!refresh.ok) throw new Error("Refresh failed");
    return readUser();
  }).finally(() => { checking = undefined; });
}

export function register(credentials: Credentials) {
  return submit("register", credentials);
}

export function login(credentials: Credentials) {
  return exclusive(async () => {
    await submit("login", credentials);
    const id = await readUser();
    if (!id) throw new AccountError("Sign-in cookies unavailable. Check your browser settings.");
    return id;
  });
}

export function logout() {
  return exclusive(() => submit("logout", {}));
}

export class SignInAfterRegistrationError extends AccountError {}

export async function registerAndLogin(credentials: Credentials) {
  await register(credentials);
  try {
    return await login(credentials);
  } catch {
    // Registration already committed. A retry must only sign in.
    throw new SignInAfterRegistrationError("Account created. Automatic sign-in failed. Please sign in to continue.");
  }
}
