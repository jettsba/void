/* ========= ANNOUNCE: a banner up top from the developer =========
   window.VoidAnnounce. Sources:
     - the server: admin panel → `announce` over the main WS to every open
       client, re-sent on each connect while it lives (lib/announce.js);
       `announce-clear` takes it back;
     - the client itself: the new-year letter (js/season.js).

   Message: { id, kind: "short"|"long", title, modalTitle?, text, repeat?, exp }
     short — the banner carries the title; the text runs under it as a ticker
             `repeat` times, then the banner leaves on its own;
     long  — the title, «смотреть» on a second line; it opens a modal
             (VoidAppModal) with modalTitle and the text (blank line =
             paragraph).

   An id is shown once per browser (void:announce-seen, last 30): marked when
   it has done its job — closed, opened, or the ticker ran out. A tab closed
   before that shows it again on the next visit while it lives (`exp`).
   { dev: true } (labs, the dev2027 run) ignores and marks nothing.

   Lives inside .app over the room interface (above the snow and the chat),
   under settings and modals. Text is set via textContent only. */
(function () {
    "use strict";

    const SEEN_KEY = "void:announce-seen";
    const SEEN_MAX = 30;
    const TICKER_SPEED = 64;          // px/s
    const ICON = '<svg viewBox="0 0 24 24"><rect x="3.5" y="6" width="17" height="12" rx="1"/><path d="M4 7l8 6 8-6"/></svg>';

    const isRu = () => (window.VoidSettings?.getLang?.() || "ru").startsWith("ru");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

    function seenList() {
        try { const v = JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"); return Array.isArray(v) ? v : []; }
        catch (_) { return []; }
    }
    function markSeen(id) {
        const list = seenList().filter(x => x !== id);
        list.push(id);
        try { localStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-SEEN_MAX))); } catch (_) {}
    }

    const str = (v, max) => typeof v === "string" ? v.slice(0, max) : "";
    function normalize(m) {
        if (!m || typeof m !== "object") return null;
        const a = {
            id: str(m.id, 64),
            kind: m.kind === "long" ? "long" : "short",
            title: str(m.title, 120).trim(),
            modalTitle: str(m.modalTitle, 120).trim(),
            text: str(m.text, 6000).trim(),
            repeat: Math.min(10, Math.max(1, Math.round(+m.repeat || 3))),
            exp: +m.exp || 0,
        };
        return a.id && a.title && a.text ? a : null;
    }

    let el = null, cur = null, curDev = false, ticker = null;

    function close(done) {
        if (!el) return;
        if (done && cur && !curDev) markSeen(cur.id);
        ticker?.cancel(); ticker = null;
        const node = el;
        el = null; cur = null;
        node.classList.remove("is-visible");
        setTimeout(() => node.remove(), 420);
    }

    function show(msg, opts = {}) {
        const a = normalize(msg);
        if (!a) return false;
        const dev = !!opts.dev;
        if (!dev && ((a.exp && a.exp <= Date.now()) || seenList().includes(a.id))) return false;
        if (cur && cur.id === a.id) return true;
        if (el) close(false);

        const ru = isRu();
        cur = a; curDev = dev;
        el = document.createElement("div");
        el.className = "announce";
        el.dataset.kind = a.kind;
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        el.innerHTML =
            `<div class="announce-row">` +
                `<span class="announce-title"></span>` +
                `<button type="button" class="announce-close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` +
            `</div>` +
            (a.kind === "long"
                ? `<button type="button" class="announce-open"><span></span><span class="announce-open-arrow" aria-hidden="true">→</span></button>`
                : `<div class="announce-ticker"><span class="announce-ticker-track"></span></div>`);
        el.querySelector(".announce-title").textContent = a.title;
        el.querySelector(".announce-close").setAttribute("aria-label", ru ? "закрыть" : "close");
        el.querySelector(".announce-close").addEventListener("click", () => close(true));

        if (a.kind === "long") {
            el.querySelector(".announce-open span").textContent = ru ? "смотреть" : "open";
            el.querySelector(".announce-open").addEventListener("click", () => { const m = cur; close(true); openModal(m); });
        } else {
            el.querySelector(".announce-ticker-track").textContent = a.text.replace(/\s+/g, " ");
        }

        (document.getElementById("app") || document.body).appendChild(el);
        const node = el;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            if (node !== el) return;
            node.classList.add("is-visible");
            if (a.kind === "short") runTicker(node, a.repeat);
        }));
        return true;
    }

    /* the ticker: enters from the right edge, leaves past the left one,
       `repeat` times; hover holds it; done → the banner goes with it */
    function runTicker(node, repeat) {
        const box = node.querySelector(".announce-ticker");
        const track = node.querySelector(".announce-ticker-track");
        const bw = box.clientWidth, tw = track.scrollWidth;
        if (reduced.matches) {
            track.classList.add("is-static");
            setTimeout(() => { if (node === el) close(true); }, 9000);
            return;
        }
        ticker = track.animate(
            [{ transform: `translateX(${bw}px)` }, { transform: `translateX(${-tw}px)` }],
            { duration: (bw + tw) / TICKER_SPEED * 1000, iterations: repeat, easing: "linear" });
        node.addEventListener("mouseenter", () => ticker?.pause());
        node.addEventListener("mouseleave", () => ticker?.play());
        ticker.finished.then(() => { if (node === el) close(true); }, () => {});
    }

    function esc(t) {
        return String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }
    function openModal(a) {
        const modal = window.VoidAppModal;
        if (!modal || !a) return;
        const body = a.text.split(/\n\s*\n/).map(p => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");
        modal.open(esc(a.modalTitle || a.title), `<div class="announce-body">${body}</div>`, ICON, "announce-card");
    }

    /* from the server */
    function receive(msg) { show(msg); }
    function retract(id) { if (cur && cur.id === id) close(false); }

    window.VoidAnnounce = { show, receive, retract, close: () => close(false), open: openModal };
})();
