// Run from backend after building frontend. Set PLAYWRIGHT_PATH to an existing Playwright install.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { startExchange } from "./exchange.mjs";

test("shared navigation, account onboarding, wallet and cross-tab sign-out", async t => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || "playwright");
  const { base, backend } = await startExchange(t);
  process.env.FRONTEND_URL = base;
  const { initializeSocket } = await import("../../backend/src/socket/socket.ts");
  const io = initializeSocket(backend);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  context.on("weberror", e => errors.push(e.error().message));
  context.setDefaultTimeout(15000);
  const button = (target, name) => target.getByRole("button", { name, exact:true });
  const nav = name => page.getByRole("navigation", { name:"Main navigation" }).getByText(name, { exact:true });
  const credentials = { email:"navigation@example.invalid", password:randomUUID() };
  async function submit(name) {
    const dialog = page.getByRole("dialog");
    if (name === "Create account") await dialog.getByLabel("Full name").fill("Alex Morgan");
    await dialog.locator('[name="email"]').fill(credentials.email);
    await dialog.locator('[name="password"]').fill(credentials.password);
    await button(dialog,name).click();
  }
  async function checkWidth() {
    for (const width of [2560,1920,1280,1131,1130,961,901,820,761,760,390,320]) {
      await page.setViewportSize({width,height:820});
      const terminal = new URL(page.url()).pathname.startsWith("/trade/");
      const inset = terminal ? (width <= 760 ? 8 : width <= 1130 ? 16 : 24)
        : (width - Math.min(width * 0.9, 1180)) / 2;
      const edges = await page.evaluate(trading => {
        const selectors = ["header > div", trading ? "main > .stats" : "main"];
        if (trading) selectors.push(".terminal");
        if (document.querySelector("footer")) selectors.push("footer");
        return selectors.map(selector => {
          const element = document.querySelector(selector);
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const padded = selector === "header > div";
          return {
            selector,
            left: rect.left + (padded ? parseFloat(style.paddingLeft) : 0),
            right: innerWidth - rect.right + (padded ? parseFloat(style.paddingRight) : 0),
            overflow: element.scrollWidth - element.clientWidth,
          };
        });
      }, terminal);
      for (const edge of edges) {
        const label = edge.selector+" at "+width+" on "+page.url();
        assert(Math.abs(edge.left-inset) < 1 && Math.abs(edge.right-inset) < 1,
          label+" expected "+inset+"px, got "+edge.left+" and "+edge.right);
        if (edge.selector === "header > div") assert(edge.overflow <= 1, label+" overflow");
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "horizontal page overflow at "+width+" on "+page.url());
    }
  }

  try {
    await page.goto(base);
    await button(page,"Sign in").waitFor();
    await checkWidth();
    await button(page,"Start trading").click();
    await submit("Create account");
    const welcome = page.getByRole("dialog",{name:"First deposit"});
    await welcome.waitFor();
    assert.equal(page.url(),base+"/");
    assert.equal(io.sockets.sockets.size,0);
    await button(welcome,"Close").click();
    await button(page,"Profile").waitFor();
    assert.equal(await button(page,"Profile").innerText(), "Alex Morgan");
    await checkWidth();
    // Hold the pair listing so loading feedback is deterministic even on fast machines.
    async function holdPairs() {
      let resume;
      const gate = new Promise(resolve => { resume = resolve; });
      await page.route("**/api/markets", async route => {
        await gate;
        await route.continue();
      }, { times:1 });
      return resume;
    }
    const releaseFirst = await holdPairs();
    await nav("Markets").click();
    const loading = page.getByText("Loading markets", {exact:true});
    try {
      await loading.locator("svg").waitFor();
      assert.equal(await page.locator("table").count(), 0);
    } finally { releaseFirst(); }
    await page.getByText(/Live$/).waitFor();
    await loading.waitFor({state:"detached"});
    const releaseRefresh = await holdPairs();
    const refresh = page.getByRole("button",{name:"Refresh",exact:true});
    try {
      await refresh.click();
      await page.locator('button[aria-busy="true"] svg').waitFor();
      assert(await page.getByRole("table").isVisible());
      assert(await refresh.isDisabled());
    } finally { releaseRefresh(); }
    await page.locator('button[aria-busy="false"]').waitFor();
    await checkWidth();
    await button(page,"Wallet").click();
    const wallet = page.getByRole("dialog",{name:"Wallet"});
    await wallet.waitFor();
    await button(wallet,"Close").click();
    await button(page,"Notifications").click();
    await button(page,"Close notifications").click();
    assert.equal(io.sockets.sockets.size,0);
    await nav("Trade").click();
    await page.locator("#activity").waitFor({state:"attached"});
    await checkWidth();
    await nav("Orders").click();
    await page.locator("#activity").waitFor();
    await nav("Trade").click();
    await page.getByRole("button",{name:/BTC\/USDT/}).first().click();
    await page.getByRole("dialog",{name:"Markets"}).getByText("ETH/USDT").first().click();
    await page.waitForURL("**/trade/ETH-USDT");
    await button(page,"Profile").waitFor();
    await nav("Home").click();
    await page.getByText("View wallet").first().waitFor();
    const other = await context.newPage();
    await other.goto(base+"/markets");
    await button(other,"Profile").waitFor();
    await button(page,"Profile").click();
    await button(page,"Edit name").click();
    await page.getByLabel("Full name").fill("Alexandra   Morgan Silva");
    await button(page,"Save name").click();
    await button(other,"Profile").getByText("Alexandra Morgan Silva").waitFor();
    await checkWidth();
    await button(other,"Wallet").click();
    await other.getByRole("dialog",{name:"Wallet"}).waitFor();
    await button(page,"Profile").click();
    await button(page,"Sign out").click();
    await button(page.getByRole("dialog"),"Sign out").click();
    await button(page,"Sign in").waitFor();
    await button(other,"Sign in").waitFor();
    assert.equal(await other.getByRole("dialog").count(),0);
    await nav("Markets").click();
    await button(page,"Sign in").click();
    await submit("Sign in");
    await button(page,"Profile").waitFor();
    assert.equal(page.url(),base+"/markets");
    await button(other,"Profile").waitFor();
    await page.reload();
    await button(page,"Profile").waitFor();
    assert.equal(await button(page,"Profile").innerText(), "Alexandra Morgan Silva");
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    await io.close();
  }
});
