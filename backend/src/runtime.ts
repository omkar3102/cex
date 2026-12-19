import "dotenv/config";
import type { RequestHandler } from "express";
import type { AuthenticatedRequest } from "./middleware/auth.middleware.js";

export function browserOrigin(env: NodeJS.ProcessEnv) {
    const origin = env.FRONTEND_URL || env.CLIENT_URL;
    if (env.NODE_ENV === "production") {
        if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin ||
            !origin.startsWith("https://") || (env.CLIENT_URL && env.CLIENT_URL !== origin)) {
            throw new Error("Configure a single HTTPS FRONTEND_URL without a trailing slash");
        }
        if (!env.DATABASE_URL || !URL.canParse(env.DATABASE_URL) ||
            !/^postgres(ql)?:$/.test(new URL(env.DATABASE_URL).protocol)) {
            throw new Error("Configure a PostgreSQL DATABASE_URL");
        }
        if ((env.JWT_SECRET?.trim().length ?? 0) < 32) throw new Error("Configure a strong JWT_SECRET (32+ characters)");
    }
    return origin;
}

// Single-instance fixed windows with bounded storage.
export function budget(limit: number, windowMs = 60000) {
    const counts = new Map<string, number>();
    let reset = Date.now() + windowMs;
    return (key: string, now = Date.now()) => {
        if (now >= reset) {
            counts.clear();
            reset = now + windowMs;
        }
        const count = counts.get(key) ?? 0;
        if (count >= limit || (!count && counts.size >= 10000)) return Math.ceil((reset - now) / 1000);
        counts.set(key, count + 1);
        return 0;
    };
}

export function rateLimit(limit: number, scope: "address" | "account" | "email"): RequestHandler {
    const take = budget(limit);
    return (req: AuthenticatedRequest, res, next) => {
        const email = req.body?.email;
        const key = scope === "account" ? req.userId : scope === "address" ? req.ip :
            typeof email === "string" ? email.trim().toLowerCase().slice(0, 320) : undefined;
        const retry = take(key || "unknown");
        if (!retry) return next();
        res.set("Retry-After", String(retry)).status(429).json({ success: false, message: "Too many requests. Try again shortly." });
    };
}
