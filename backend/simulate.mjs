// Only an operator with filesystem access to the running backend can change modes.
import { rmSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const command = args[0] ?? "on";
const minutes = /^--duration=(\d+(?:\.\d+)?)$/.exec(command)?.[1];
const mode = minutes ? "on" : command;
if (args.length > 1 || !["auto", "on", "off"].includes(mode) ||
    (minutes && !(Number(minutes) > 0 && Number(minutes) <= 1440))) {
    console.error("Usage: npm run simulate -- [auto|on|off|--duration=30] (minutes, maximum 1440)");
    process.exit(1);
}
const path = ".simulation.json";
const tmp = path + "." + randomUUID();
const foreground = !args.length;
const until = minutes ? Date.now() + Number(minutes) * 60000 : null;
function setMode(value, expiry) {
    writeFileSync(tmp, JSON.stringify({ mode: value, until: expiry, owner: tmp }));
    // Windows may briefly deny replacement while the server reads the previous mode.
    try {
        for (let attempt = 0; ; attempt++) {
            try {
                renameSync(tmp, path);
                return;
            } catch (error) {
                if (attempt >= 20 || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
            }
        }
    } finally {
        rmSync(tmp, { force: true });
    }
}
if (foreground) {
    // Renew a lease so even a killed terminal returns to auto within ten seconds.
    const renew = () => setMode("on", Date.now() + 10000);
    renew();
    const timer = setInterval(() => {
        const state = JSON.parse(readFileSync(path, "utf8"));
        if (state.owner !== tmp) clearInterval(timer);
        else renew();
    }, 3000);
    function release() {
        clearInterval(timer);
        if (JSON.parse(readFileSync(path, "utf8")).owner === tmp) setMode("auto", null);
    }
    process.once("SIGINT", release);
    process.once("SIGTERM", release);
    console.log("Manual simulation requested. Press Ctrl+C to restore auto mode.");
} else {
    setMode(mode, until);
    console.log("Simulation override: " + mode + (until ? " until " + new Date(until).toISOString() + ", then auto" : ""));
}
console.log("Requires SIMULATION_ENABLED=true on the running backend.");
