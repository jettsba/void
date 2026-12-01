/* Замер входа/выхода (не тест, руками): node tests/e2e/bench-entry.mjs [rttMs]
 * Сеть эмулируется на клиенте: каждый WS-фрейм туда и обратно задерживается
 * на rtt/2 — видно, сколько round-trip'ов стоит вход. Печатает таймлайн
 * от нажатия до комнаты и от «выйти» до лобби. */
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const RTT = Number(process.argv[2] || 300);
const PORT = 3950 + Math.floor(Math.random() * 40);
const BASE = `http://localhost:${PORT}`;
const root = new URL("../../", import.meta.url).pathname;
const dataDir = mkdtempSync(join(tmpdir(), "void-bench-"));

const server = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), STATS_FILE: join(dataDir, "stats.json"), GEO_DISABLED: "1", LOG_LEVEL: "warn" },
    stdio: ["ignore", "inherit", "inherit"]
});
for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + "/api/version")).ok) break; } catch {}
    await new Promise(r => setTimeout(r, 100));
}

const browser = await chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
        "--disable-features=WebRtcHideLocalIpsWithMdns", "--autoplay-policy=no-user-gesture-required"]
});

async function client() {
    const ctx = await browser.newContext({ permissions: ["microphone"], viewport: { width: 1280, height: 800 } });
    await ctx.addInitScript((rtt) => {
        const half = rtt / 2;
        window.__marks = [];
        window.__mark = (m) => window.__marks.push([m, Math.round(performance.now())]);
        const Real = window.WebSocket;
        window.WebSocket = class extends Real {
            constructor(...a) {
                super(...a);
                const realAdd = this.addEventListener.bind(this);
                this.addEventListener = (type, fn, o) => {
                    if (type !== "message") return realAdd(type, fn, o);
                    realAdd(type, (e) => {
                        let t = ""; try { const j = JSON.parse(e.data); t = j.type + (j.reason ? ":" + j.reason : ""); } catch {}
                        setTimeout(() => { window.__mark("recv " + t); fn(e); }, half);
                    }, o);
                };
            }
            send(d) {
                let t = ""; try { t = JSON.parse(d).type; } catch {}
                window.__mark("send " + t);
                setTimeout(() => { if (this.readyState === 1) super.send(d); }, half);
            }
            /* закрытие едет следом за уже отправленным, как в настоящем TCP */
            close(...a) { setTimeout(() => super.close(...a), half + 1); }
        };
        const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (c) => {
            window.__mark("gum start"); const s = await gum(c); window.__mark("gum done"); return s;
        };
        const mo = new MutationObserver(() => {
            const m = document.getElementById("app")?.dataset.mode || document.querySelector(".app")?.dataset.mode;
            if (m && m !== window.__lastMode) { window.__lastMode = m; window.__mark("mode " + m); }
        });
        document.addEventListener("DOMContentLoaded", () =>
            mo.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["data-mode"] }));
        try {
            new PerformanceObserver((l) => l.getEntries().forEach(e =>
                window.__mark(`longtask ${Math.round(e.duration)}ms`))).observe({ type: "longtask", buffered: false });
        } catch {}
    }, RTT);
    const page = await ctx.newPage();
    page.on("pageerror", e => console.error("pageerror", e.message));
    await page.goto(BASE + "/");
    await page.waitForFunction(() => typeof tryJoin === "function" && document.body.style.opacity === "1");
    await page.waitForTimeout(800); // лобби-сокет и прогрев
    return page;
}

async function timeline(page, label, action, done) {
    await page.evaluate(() => { window.__marks = []; window.__t0 = performance.now(); window.__mark("click"); });
    await action();
    try { await page.waitForFunction(done, null, { timeout: 8_000 }); } catch { console.log("!! TIMEOUT"); }
    await page.waitForTimeout(300);
    const marks = await page.evaluate(() => window.__marks.map(([m, t]) => [m, Math.round(t - window.__t0)]));
    console.log(`\n== ${label} (rtt ${RTT}ms)`);
    for (const [m, t] of marks) console.log(String(t).padStart(6), "ms ", m);
}

console.log("server up"); const a = await client(); console.log("a ready");
const b = await client();

await timeline(a, "create", () => a.click("#createBtn"), () => typeof isJoined !== "undefined" && isJoined);
const code = await a.evaluate(() => currentRoomCode);
await b.fill("#codeInput", code);
await timeline(b, "join", () => b.click("#joinBtn"), () => isJoined);
await b.waitForTimeout(1500);
await timeline(b, "leave", () => b.evaluate(() => document.getElementById("leaveBtn").click()), () => !isJoined);
await b.fill("#codeInput", code);
await timeline(b, "rejoin right after leave", () => b.click("#joinBtn"), () => isJoined);

await timeline(a, "leave (creator)", () => a.evaluate(() => document.getElementById("leaveBtn").click()), () => !isJoined);
await timeline(a, "create again (mic granted before)", () => a.click("#createBtn"), () => isJoined);

await browser.close();
server.kill();
