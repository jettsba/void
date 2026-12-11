/* ========= FRIENDS: presence rendezvous + blind relay =========
 * The server never sees keys, nicks or who is whose friend. Clients register
 * opaque tokens (HMAC of a per-friendship secret and the UTC day); two sockets
 * that registered the same token are friends who are both online. The server
 * only tells them "match on token X" and then relays encrypted blobs between
 * the matched pair. Everything lives in RAM and dies with the socket.
 *
 * Token roles: a client ANNOUNCES "I am online" tokens and LISTENS for its
 * friends' tokens. A match is announce(X) on one socket + listen(X) on another,
 * and only the listener is told. Invisible mode = announce nothing.
 *
 * Invites (friend link, device transfer): the author registers h = SHA-256(T)
 * and the opener presents h once. T itself never reaches the server.
 * A "multi" invite is the friend-code handle (nick#0198): it is not consumed
 * on use and lives while the socket does. The tag is public and its 4 digits
 * can be mined for any key, so the server remembers which key first claimed
 * each handle (tagOwners: h → hash of the key, ./data, 180 days since last
 * seen) and turns away any other key with fr-invite-taken. Every device of
 * the owner (same key) holds the handle at once; a hit goes to all of them.
 * This map is the only thing friends keep on disk: no nicks, no keys, no
 * graph — just "this anonymous hash belongs to that anonymous hash".
 *
 * Tokens and hashes are never logged.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { log } from "./log.js";

const TOKEN_RX = /^[A-Za-z0-9_-]{22}$/;
const HASH_RX = /^[A-Za-z0-9_-]{43}$/;
const PEER_RX = /^[A-Za-z0-9_-]{16}$/;

export const FR_MAX_TOKENS = 256;              // per list, per socket (100 friends × 2 days)
export const FR_MAX_INVITES = 4;                // open invites per socket
export const FR_MAX_RELAY_BYTES = 56 * 1024;    // transfer = key + 100 friends, fits under WS 64 KB
const FR_TOTAL_TOKENS_CAP = Number(process.env.FR_TOTAL_TOKENS_CAP) || 500_000;
const INVITE_LINK_TTL_MS = 10 * 60 * 1000;      // pair stays linked while the request is answered
const RELAY_BUCKET_CAP = 150;                   // burst: status to ~100 friends on connect
const RELAY_REFILL_PER_SEC = 5;
const INVITE_USE_PER_MIN = 10;

export const TAG_OWNERS_FILE = process.env.TAG_OWNERS_FILE || "./data/tag-owners.json";
const TAG_OWNER_TTL_MS = 180 * 24 * 3600 * 1000;
const TAG_OWNER_TOUCH_MS = 24 * 3600 * 1000;    // refresh `at` at most once a day
const TAG_OWNERS_CAP = Number(process.env.TAG_OWNERS_CAP) || 200_000;
const TAG_CLAIMS_PER_MIN = 3;                   // new bindings per socket
const TAG_CLAIMS_PER_IP_DAY = 30;
const TAG_HOLDERS_MAX = 16;                     // devices of one key on one handle
const TAG_SAVE_DELAY_MS = 30_000;

const announceIndex = new Map();   // token → Set<ws>
const listenIndex = new Map();     // token → Set<ws>
const peers = new Map();           // peerId → ws
const invites = new Map();         // h → {multi, k, holders: Set<ws>}
const tagOwners = loadTagOwners(); // h → {k, at}
const ipClaims = new Map();        // ip → {day, n}
let totalTokens = 0;
let saveTimer = null;

function loadTagOwners() {
    const out = new Map();
    try {
        const raw = JSON.parse(fs.readFileSync(TAG_OWNERS_FILE, "utf8"));
        const min = Date.now() - TAG_OWNER_TTL_MS;
        for (const [h, k, at] of raw) {
            if (HASH_RX.test(h) && HASH_RX.test(k) && at > min) out.set(h, { k, at });
        }
    } catch (err) {
        if (err.code !== "ENOENT") log.warn("friends", "tag owners load failed", { err: err.message });
    }
    return out;
}

function saveTagOwners() {
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
        fs.mkdirSync(path.dirname(TAG_OWNERS_FILE), { recursive: true });
        const tmp = TAG_OWNERS_FILE + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify([...tagOwners].map(([h, o]) => [h, o.k, o.at])));
        fs.renameSync(tmp, TAG_OWNERS_FILE);
    } catch (err) {
        log.warn("friends", "tag owners save failed", { err: err.message });
    }
}

function scheduleSave() {
    if (saveTimer) return;
    saveTimer = setTimeout(saveTagOwners, TAG_SAVE_DELAY_MS);
    saveTimer.unref?.();
}

function pruneTagOwners() {
    const min = Date.now() - TAG_OWNER_TTL_MS;
    let n = 0;
    for (const [h, o] of tagOwners) if (o.at <= min) { tagOwners.delete(h); n++; }
    if (n) scheduleSave();
}
setInterval(pruneTagOwners, 6 * 3600 * 1000).unref?.();

/* New binding allowed? Per socket per minute, per IP per day, global cap. */
function claimAllowed(ws, st) {
    const now = Date.now();
    st.tagClaims = st.tagClaims.filter(at => now - at < 60_000);
    if (st.tagClaims.length >= TAG_CLAIMS_PER_MIN) return false;
    const day = Math.floor(now / 86_400_000);
    const ip = ws._ip || "?";
    let c = ipClaims.get(ip);
    if (!c || c.day !== day) {
        if (ipClaims.size > 50_000) ipClaims.clear();
        ipClaims.set(ip, (c = { day, n: 0 }));
    }
    if (c.n >= TAG_CLAIMS_PER_IP_DAY) return false;
    if (tagOwners.size >= TAG_OWNERS_CAP) {
        pruneTagOwners();
        if (tagOwners.size >= TAG_OWNERS_CAP) {
            log.warn("security", "tag owners cap reached", { ip: ws._ip });
            return false;
        }
    }
    st.tagClaims.push(now);
    c.n++;
    return true;
}

function frState(ws) {
    if (!ws._fr) {
        let id;
        do id = crypto.randomBytes(12).toString("base64url"); while (peers.has(id));
        ws._fr = {
            id,
            announce: new Set(),
            listen: new Set(),
            invites: new Set(),
            links: new Map(),         // peerId → expiresAt (invite pairs)
            bucket: { tokens: RELAY_BUCKET_CAP, at: Date.now() },
            inviteUses: [],
            inviteChecks: [],
            tagClaims: [],
        };
        peers.set(id, ws);
    }
    return ws._fr;
}

function send(ws, msg) {
    if (!ws || ws.readyState !== 1) return;
    try { ws.send(JSON.stringify(msg)); } catch (err) {
        log.warn("ws", "friends send failed", { err: err?.message || String(err) });
    }
}

function indexAdd(index, token, ws) {
    let set = index.get(token);
    if (!set) index.set(token, (set = new Set()));
    set.add(ws);
    totalTokens++;
}

function indexDel(index, token, ws) {
    const set = index.get(token);
    if (!set || !set.delete(ws)) return;
    totalTokens--;
    if (set.size === 0) index.delete(token);
}

function cleanTokenList(list) {
    if (!Array.isArray(list) || list.length > FR_MAX_TOKENS) return null;
    const out = new Set();
    for (const t of list) {
        if (typeof t !== "string" || !TOKEN_RX.test(t)) return null;
        out.add(t);
    }
    return out;
}

/** Full replace of the socket's token sets; notifies only what changed. */
export function handleFriendPresence(ws, data) {
    const announce = cleanTokenList(data?.announce);
    const listen = cleanTokenList(data?.listen);
    if (!announce || !listen) return;
    const st = frState(ws);

    const added = announce.size + listen.size - st.announce.size - st.listen.size;
    if (added > 0 && totalTokens + added > FR_TOTAL_TOKENS_CAP) {
        log.warn("security", "friends token cap reached", { ip: ws._ip });
        return;
    }

    for (const t of st.announce) {
        if (announce.has(t)) continue;
        indexDel(announceIndex, t, ws);
        for (const l of listenIndex.get(t) || []) {
            if (l !== ws) send(l, { type: "fr-offline", t, peer: st.id });
        }
    }
    for (const t of st.listen) {
        if (!listen.has(t)) indexDel(listenIndex, t, ws);
    }
    for (const t of announce) {
        if (st.announce.has(t)) continue;
        indexAdd(announceIndex, t, ws);
        for (const l of listenIndex.get(t) || []) {
            if (l !== ws) send(l, { type: "fr-online", t, peer: st.id });
        }
    }
    for (const t of listen) {
        if (st.listen.has(t)) continue;
        indexAdd(listenIndex, t, ws);
        for (const a of announceIndex.get(t) || []) {
            if (a !== ws) send(ws, { type: "fr-online", t, peer: a._fr.id });
        }
    }
    st.announce = announce;
    st.listen = listen;
}

function tokenLinked(a, b) {
    const sa = a._fr, sb = b._fr;
    if (!sa || !sb) return false;
    for (const t of sa.announce) if (sb.listen.has(t)) return true;
    for (const t of sa.listen) if (sb.announce.has(t)) return true;
    return false;
}

function inviteLinked(a, b) {
    const exp = a._fr?.links.get(b._fr.id);
    if (!exp) return false;
    if (exp < Date.now()) {
        a._fr.links.delete(b._fr.id);
        return false;
    }
    return true;
}

function relayAllowed(st) {
    const now = Date.now();
    const b = st.bucket;
    b.tokens = Math.min(RELAY_BUCKET_CAP, b.tokens + (now - b.at) / 1000 * RELAY_REFILL_PER_SEC);
    b.at = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
}

/** Encrypted blob to a matched peer. Unlinked target = silently dropped. */
export function handleFriendRelay(ws, data) {
    const to = data?.to;
    const d = data?.d;
    if (typeof to !== "string" || !PEER_RX.test(to)) return;
    if (typeof d !== "string" || d.length === 0 || d.length > FR_MAX_RELAY_BYTES) return;
    const st = frState(ws);
    const target = peers.get(to);
    if (!target || target === ws) return;
    if (!tokenLinked(ws, target) && !inviteLinked(ws, target)) return;
    if (!relayAllowed(st)) return;
    send(target, { type: "fr-msg", from: st.id, d });
}

function dropHolder(h, ws) {
    const inv = invites.get(h);
    if (!inv || !inv.holders.delete(ws)) return;
    if (inv.holders.size === 0) invites.delete(h);
}

function liveHolders(inv, except) {
    return inv ? [...inv.holders].filter(o => o !== except && o.readyState === 1) : [];
}

export function handleFriendInviteOpen(ws, data) {
    const h = data?.h;
    if (typeof h !== "string" || !HASH_RX.test(h)) return;
    const st = frState(ws);
    if (st.invites.has(h) || st.invites.size >= FR_MAX_INVITES) return;
    const multi = data.multi === true;
    const inv = invites.get(h);
    if (!multi) {
        if (inv) return;
        invites.set(h, { multi: false, k: null, holders: new Set([ws]) });
        st.invites.add(h);
        return;
    }
    if (inv && !inv.multi) return;

    const k = typeof data.k === "string" && HASH_RX.test(data.k) ? data.k : null;
    const owner = tagOwners.get(h);
    if (owner && owner.k !== k) {
        send(ws, { type: "fr-invite-taken", h });
        return;
    }
    if (!k) {
        /* Old client, unbound handle: the old rule, first holder keeps it. */
        if (inv) return;
        invites.set(h, { multi: true, k: null, holders: new Set([ws]) });
        st.invites.add(h);
        return;
    }
    const now = Date.now();
    if (!owner) {
        if (!claimAllowed(ws, st)) return;
        tagOwners.set(h, { k, at: now });
        scheduleSave();
    } else if (now - owner.at > TAG_OWNER_TOUCH_MS) {
        owner.at = now;
        scheduleSave();
    }
    let cur = invites.get(h);
    if (cur && cur.k !== k) {
        /* An unbound holder (old client) sat here: the key owner wins. */
        for (const o of cur.holders) o._fr?.invites.delete(h);
        invites.delete(h);
        cur = null;
    }
    if (!cur) invites.set(h, (cur = { multi: true, k, holders: new Set() }));
    if (cur.holders.size >= TAG_HOLDERS_MAX) return;
    cur.holders.add(ws);
    st.invites.add(h);
}

export function handleFriendInviteClose(ws, data) {
    const h = data?.h;
    const st = ws._fr;
    if (!st || typeof h !== "string" || !st.invites.has(h)) return;
    st.invites.delete(h);
    dropHolder(h, ws);
}

/** Read-only probe: is h open right now? Nothing is consumed or linked.
    h is the hash of an unguessable secret, so the answer leaks nothing. */
export function handleFriendInviteCheck(ws, data) {
    const h = data?.h;
    if (typeof h !== "string" || !HASH_RX.test(h)) return;
    const st = frState(ws);
    const now = Date.now();
    st.inviteChecks = st.inviteChecks.filter(at => now - at < 60_000);
    if (st.inviteChecks.length >= INVITE_USE_PER_MIN) return;
    st.inviteChecks.push(now);
    send(ws, { type: "fr-invite-alive", h, ok: liveHolders(invites.get(h), ws).length > 0 });
}

/** Opener presents h once: the invite is consumed and the pair gets linked. */
export function handleFriendInviteUse(ws, data) {
    const h = data?.h;
    const d = data?.d;
    if (typeof h !== "string" || !HASH_RX.test(h)) return;
    if (typeof d !== "string" || d.length === 0 || d.length > FR_MAX_RELAY_BYTES) return;
    const st = frState(ws);
    const now = Date.now();
    st.inviteUses = st.inviteUses.filter(at => now - at < 60_000);
    if (st.inviteUses.length >= INVITE_USE_PER_MIN) return;
    st.inviteUses.push(now);

    const inv = invites.get(h);
    const owners = liveHolders(inv, ws);
    if (owners.length === 0 || inv.holders.has(ws)) {
        send(ws, { type: "fr-invite-res", h, ok: false });
        return;
    }
    if (!inv.multi) {
        invites.delete(h);
        for (const o of inv.holders) o._fr?.invites.delete(h);
    }
    const exp = now + INVITE_LINK_TTL_MS;
    for (const owner of owners) {
        owner._fr.links.set(st.id, exp);
        st.links.set(owner._fr.id, exp);
        send(owner, { type: "fr-invite-hit", h, from: st.id, d });
    }
    send(ws, { type: "fr-invite-res", h, ok: true });
}

export function handleFriendDisconnect(ws) {
    const st = ws._fr;
    if (!st) return;
    for (const t of st.announce) {
        indexDel(announceIndex, t, ws);
        for (const l of listenIndex.get(t) || []) {
            if (l !== ws) send(l, { type: "fr-offline", t, peer: st.id });
        }
    }
    for (const t of st.listen) indexDel(listenIndex, t, ws);
    for (const h of st.invites) dropHolder(h, ws);
    peers.delete(st.id);
    ws._fr = null;
}

/* For tests. */
export function _friendsStats() {
    return { tokens: totalTokens, peers: peers.size, invites: invites.size, tagOwners: tagOwners.size };
}
export function _tagOwnersFlush() { saveTagOwners(); }
export function _tagOwnersReset() { tagOwners.clear(); ipClaims.clear(); }
