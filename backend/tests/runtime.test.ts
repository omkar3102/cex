import test from "node:test";
import assert from "node:assert/strict";
import { browserOrigin, budget } from "../src/runtime.js";

test("production rejects insecure, ambiguous or missing configuration", () => {
    const env = { NODE_ENV: "production", JWT_SECRET: "x".repeat(32),
        DATABASE_URL: "postgresql://example.invalid/demo", FRONTEND_URL: "https://demo.example.invalid" };
    assert.equal(browserOrigin(env), env.FRONTEND_URL);
    for (const patch of [{ FRONTEND_URL: "http://demo.example.invalid" }, { FRONTEND_URL: "" },
        { CLIENT_URL: "https://different.example.invalid" }, { JWT_SECRET: "short" }, { DATABASE_URL: "" }]) {
        assert.throws(() => browserOrigin({ ...env, ...patch }));
    }
});

test("request windows isolate accounts and expire", () => {
    const take = budget(1);
    assert.equal(take("first"), 0);
    assert.ok(take("first") > 0);
    assert.equal(take("second"), 0);
    assert.equal(take("first", Date.now() + 61000), 0);
});
