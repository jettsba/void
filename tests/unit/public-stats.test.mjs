import "./_env.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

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

/* Без express: в CI unit-тесты идут без npm ci, доступны только модули Node. */
test("GET /api/public-stats: readable from any origin, cached", () => {
    let handler;
    mountPublicStats({ get: (path, fn) => { if (path === "/api/public-stats") handler = fn; } });

    const headers = {};
    let body;
    handler({}, { set: (k, v) => { headers[k] = v; }, json: (v) => { body = v; } });

    assert.equal(headers["Access-Control-Allow-Origin"], "*");
    assert.match(headers["Cache-Control"], /max-age=\d+/);
    assert.deepEqual(Object.keys(body), ["people", "rooms", "talkHours", "direct", "relay", "failed"]);
});
