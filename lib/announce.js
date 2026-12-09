/**
 * Announcements from the developer: admin panel → a banner on every open
 * client (public/js/announce.js).
 *
 * One live message at a time. It lives `ttl` hours: sent live to every main
 * socket that asked for it (`announce-get`, sent on each connect), and to
 * whoever connects later until it expires. Persisted to ./data so a deploy
 * mid-way doesn't drop it. The client shows an id once per browser.
 *
 * Only the main (signalling) socket asks (`announce-get`), so the friends
 * socket of the same tab never gets a second copy, and old clients that
 * don't know the type never see it.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { log } from "./log.js";

export const ANNOUNCE_FILE = process.env.ANNOUNCE_FILE || "./data/announce.json";
export const ANNOUNCE_TTL_HOURS = [1, 2, 6, 24, 72, 168];
export const ANNOUNCE_MAX = { title: 80, modalTitle: 80, short: 400, long: 4000 };

let current = load();
let sink = null;                       // (raw) => void — server.js, all subscribed sockets

function load() {
    try {
        const a = JSON.parse(fs.readFileSync(ANNOUNCE_FILE, "utf8"));
        return a && a.exp > Date.now() ? a : null;
    } catch (_) { return null; }
}
function save() {
    try {
        if (!current) { fs.rmSync(ANNOUNCE_FILE, { force: true }); return; }
        fs.mkdirSync(path.dirname(ANNOUNCE_FILE), { recursive: true });
        const tmp = ANNOUNCE_FILE + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(current));
        fs.renameSync(tmp, ANNOUNCE_FILE);
    } catch (e) {
        log.warn("announce", "persist failed", { err: e.message });
    }
}

/* C0/C1 controls out (newlines and tabs stay: the long text has paragraphs) */
const clean = (v, max) => String(v ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/g, "")
    .trim()
    .slice(0, max);

export function setAnnounceSink(fn) { sink = fn; }

export function activeAnnounce() {
    if (current && current.exp <= Date.now()) { current = null; save(); }
    return current;
}

export function announcePayload() {
    const a = activeAnnounce();
    return a ? JSON.stringify({ type: "announce", ...a }) : null;
}

/** Validates, stores and sends. → { ok, reason?, announce? } */
export function publishAnnounce(input = {}) {
    /* every field is filled by hand: no defaults, anything missing → nothing is sent */
    const kind = input.kind === "long" || input.kind === "short" ? input.kind : "";
    const title = clean(input.title, ANNOUNCE_MAX.title);
    const text = clean(input.text, kind === "long" ? ANNOUNCE_MAX.long : ANNOUNCE_MAX.short);
    const modalTitle = kind === "long" ? clean(input.modalTitle, ANNOUNCE_MAX.modalTitle) : "";
    const ttl = ANNOUNCE_TTL_HOURS.includes(+input.ttl) ? +input.ttl : 0;
    const repeat = /^\d+$/.test(String(input.repeat ?? "").trim()) ? +input.repeat : 0;
    if (!kind || !title || !text || !ttl) return { ok: false, reason: "empty" };
    if (kind === "long" ? !modalTitle : repeat < 1 || repeat > 10) return { ok: false, reason: "empty" };
    const now = Date.now();
    current = {
        id: crypto.randomBytes(6).toString("hex"),
        kind, title, modalTitle, text,
        repeat: kind === "short" ? repeat : undefined,
        at: now,
        exp: now + ttl * 3600 * 1000,
    };
    save();
    const raw = announcePayload();
    const sent = sink ? sink(raw) : 0;
    log.info("announce", "published", { id: current.id, kind, ttl, sent });
    return { ok: true, announce: current, sent };
}

/** Takes the live message back (banners still up close). */
export function retractAnnounce() {
    if (!current) return false;
    const id = current.id;
    current = null;
    save();
    if (sink) sink(JSON.stringify({ type: "announce-clear", id }));
    log.info("announce", "retracted", { id });
    return true;
}
