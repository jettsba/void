process.env.ADMIN_STATS_PASSWORD = "correct-horse-battery-staple-2026";
import "./_env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const { mountAdminStats } = await import("../../lib/admin-stats.js");

const PW = "correct-horse-battery-staple-2026";
let handler;
mountAdminStats({ use: (fn) => { handler = fn; } }, (req, res, next) => next());

function call(route, { ip = "192.0.2.1", host = "admin.void-room.space", cookie, body, query = {} } = {}) {
    const [method, path] = route.split(" ");
    const headers = { host };
    if (cookie) headers.cookie = cookie;
    const res = {
        code: 200, headers: {}, location: null, passed: false,
        set(k, v) { this.headers[k] = v; return this; },
        status(c) { this.code = c; return this; },
        type() { return this; },
        send() { return this; },
        redirect(c, loc) { this.code = c; this.location = loc; return this; },
    };
    handler({ method, path, headers, query, body, socket: { remoteAddress: ip } }, res, () => { res.passed = true; });
    return res;
}

function login(ip = "192.0.2.50") {
    const r = call("POST /login", { ip, body: { p: PW } });
    assert.equal(r.code, 303);
    return r.headers["Set-Cookie"].split(";")[0];
}

test("admin routes exist only on the admin host", () => {
    assert.ok(call("GET /", { host: "app.void-room.space" }).passed);
    assert.ok(call("GET /adminstats", { host: "app.void-room.space" }).passed, "old path is gone on app");
    assert.equal(call("GET /adminstats").code, 404, "admin host serves nothing else");
});

test("no session → login page; wrong cookie doesn't pass", () => {
    const r = call("GET /");
    assert.equal(r.code, 200);
    assert.equal(call("GET /fails.json").code, 303);
    assert.equal(call("POST /fails/clear").code, 401);
    const forged = `void_admin=${Date.now() + 1e6}.${"0".repeat(64)}`;
    assert.equal(call("GET /fails.json", { cookie: forged }).code, 303);
});

test("password login issues a working session", () => {
    const cookie = login();
    assert.equal(call("GET /fails.json", { cookie }).code, 200);
});

test("a brute-forcing IP locks only itself; the owner from another IP gets in", () => {
    for (let i = 0; i < 5; i++) assert.equal(call("POST /login", { ip: "203.0.113.66", body: { p: "wrong" } }).code, 401);
    assert.equal(call("POST /login", { ip: "203.0.113.66", body: { p: PW } }).code, 429,
        "locked IP doesn't even reach the password check");
    assert.equal(call("POST /login", { ip: "198.51.100.7", body: { p: PW } }).code, 303);
});

test("clear-log token rotates daily and is required", () => {
    const cookie = login("192.0.2.10");
    const day = new Date().toISOString().slice(0, 10);
    const today = crypto.createHmac("sha256", PW).update(`fails-clear|${day}`).digest("hex").slice(0, 32);
    const legacy = crypto.createHmac("sha256", PW).update("fails-clear").digest("hex").slice(0, 32);
    assert.equal(call("POST /fails/clear", { cookie, query: { t: legacy } }).code, 403, "the old eternal token is dead");
    assert.equal(call("POST /fails/clear", { cookie, query: { t: today } }).code, 303);
});
