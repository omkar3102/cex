import { randomBytes } from "node:crypto";
import type { Server, Namespace } from "socket.io";

// A ticket can only open the private namespace once. Browser code never reads JWTs.
type Grant = { userId: string; familyId: string; deadline: number; expires: number };
const tickets = new Map<string, Grant>();
let accounts: Namespace | undefined;

export function issueTicket(userId: string, familyId: string, expires: number) {
    const ticket = randomBytes(32).toString("base64url");
    tickets.set(ticket, { userId, familyId, expires, deadline: Date.now() + 15000 });
    setTimeout(() => tickets.delete(ticket), 15000).unref();
    return ticket;
}

export function revokeStream(familyId: string) {
    for (const [ticket, grant] of tickets) {
        if (grant.familyId === familyId) tickets.delete(ticket);
    }
    accounts?.in("session:" + familyId).disconnectSockets(false);
}

export function attachAccounts(io: Server) {
    accounts = io.of("/account");
    accounts.use((socket, next) => {
        const ticket = socket.handshake.auth?.ticket;
        const grant = tickets.get(ticket);
        tickets.delete(ticket);
        if (!grant || Math.min(grant.deadline, grant.expires) <= Date.now()) {
            return next(new Error("Sign in required"));
        }
        socket.data.grant = grant;
        next();
    });
    accounts.on("connection", socket => {
        const grant: Grant = socket.data.grant;
        void socket.join(["user:" + grant.userId, "session:" + grant.familyId]);
        const timer = setTimeout(() => socket.disconnect(), grant.expires - Date.now());
        socket.once("disconnect", () => clearTimeout(timer));
    });
}

type Update =
    | { kind: "deposit" | "withdrawal"; asset: string }
    | { kind: "order"; symbol: string; status: string; side: string }
    | { kind: "fill"; symbol: string; side: "BUY" | "SELL"; quantity: string; price: string };

// Notifications are hints to refresh. Never fail a committed transaction over delivery.
export function notifyAccount(userId: string, event: Update) {
    try {
        accounts?.to("user:" + userId).emit("account:update", event);
    } catch {
        console.error("Private account update unavailable");
    }
}
