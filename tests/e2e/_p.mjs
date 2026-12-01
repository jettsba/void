import { spawn } from "node:child_process";
import { chromium } from "playwright";
const PORT = 3992, BASE = `http://localhost:${PORT}`;
const server = spawn(process.execPath, ["server.js"], { cwd: new URL("../../", import.meta.url).pathname, env: { ...process.env, PORT: String(PORT), GEO_DISABLED: "1", LOG_LEVEL: "warn", STATS_FILE: "/tmp/void-p.json" }, stdio: "ignore" });
for (let i = 0; i < 100; i++) { try { if ((await fetch(BASE + "/api/version")).ok) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const ctx = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1280, height: 740 } });
const p = await ctx.newPage(); await p.goto(BASE);
const m = (tag) => p.evaluate((tag) => { const r = document.querySelector(".users-area").getBoundingClientRect(); const i = document.querySelector(".panel-input").getBoundingClientRect(); return `${tag} rippleC=${Math.round(r.top + r.height/2)} inputTop=${Math.round(i.top)} diff=${Math.round(i.top-(r.top+r.height/2))} sq=${document.querySelector(".panel-area").style.getPropertyValue("--panel-squeeze")}`; }, tag);
for (const t of [100, 400, 1500]) { await p.waitForTimeout(t); console.log(await m("start+" + t)); }
await p.click(".panel-tail .btn.ghost"); await p.waitForTimeout(1500); await p.click(".leave-btn"); await p.waitForTimeout(1500);
console.log(await m("afterLeave"));
await browser.close(); server.kill();
