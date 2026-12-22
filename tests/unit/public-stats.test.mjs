import "./_env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

const { stats } = await import("../../lib/state.js");
const { publicStats, mountPublicStats } = await import("../../lib/public-stats.js");

test("publicStats: only the listed aggregates, shares add up to 100", () => {
    Object.assign(stats, {
        visitorsNew: 1354, roomsCreated: 2839, callSeconds: 11_499_682,
        iceDirect: 9926, iceRelay: 5981, iceFailed: 331
    });
    assert.deepEqual(publicStats(), {
        people: 1354, rooms: 2839, talkHours: 3194, direct: 61, relay: 37, failed: 2
    });
});

test("publicStats: empty server gives zeros, not NaN", () => {
    Object.assign(stats, { iceDirect: 0, iceRelay: 0, iceFailed: 0 });
    const { direct, relay, failed } = publicStats();
    assert.deepEqual([direct, relay, failed], [0, 0, 0]);
});

test("GET /api/public-stats: readable from any origin, cached", async () => {
    const app = express();
    mountPublicStats(app);
    const server = app.listen(0, "127.0.0.1");
    await new Promise(r => server.once("listening", r));
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/public-stats`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("access-control-allow-origin"), "*");
        assert.match(res.headers.get("cache-control"), /max-age=\d+/);
        assert.deepEqual(Object.keys(await res.json()), ["people", "rooms", "talkHours", "direct", "relay", "failed"]);
    } finally {
        server.close();
    }
});
