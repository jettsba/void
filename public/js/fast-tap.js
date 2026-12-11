/* Touch: a tap on a button is a click, the first time, every time.

   iOS Safari does not turn every tap into a click. After the finger lifts it
   sends a synthetic mouseover/mousemove and watches the page for a moment: if
   anything becomes visible in that window (an opacity/visibility change, a
   transition, a timer it started), it decides the tap was a "hover" and drops
   the click. In a room something is always changing — the speaking ring and
   the speaking badge on camera tiles flip many times a second, the connection
   badge pulses, toasts come and go — so taps were swallowed at random and
   people pressed the same button 2-4 times. A slower network made it worse:
   more state churn (reconnect badges, peer recovery) inside that window.

   So on touch we own the tap for buttons: a short touch that starts and ends
   on the same button without moving is turned into a click right on
   touchend, and the browser's own (maybe-dropped) click is cancelled with
   preventDefault. Anything that is not a plain tap — a drag, a scroll, a long
   press — is left to the browser. Inputs, selects and labels are never
   touched: only elements matched by TAP_SEL.

   With a camera on, the main thread is busy enough that iOS may deliver the
   touchend uncancelable: preventDefault is ignored, our click and the
   browser's own one both land, and a toggle (mic, deafen, camera) flips
   twice — looks like the tap did nothing, at random. So after our click the
   browser's trusted click on the same button is swallowed for a moment. The
   timing uses the events' own timestamps, and only a scroll of a container
   the button sits in vetoes a tap.

   A busy thread can also hand the browser's click over late — after the
   800 ms window, or after the next touch has already started — and a long
   task between touchstart and touchend made a quick tap look like a long
   press. So: every uncancelable touchend we turned into a click owes exactly
   one browser click, which is swallowed whenever it comes (up to a few
   seconds), not cleared by the next touch; and the long-press cutoff is
   generous.

   Field log (iPhone, iOS 26, camera on): even a CANCELABLE touchend we
   preventDefault'ed was now and then followed by the browser's own click
   ~10 ms later — the mic flipped twice. So a cancelled tap owes a browser
   click too, for a short while (OWED_CANCELLED_MS): it is swallowed if it
   leaks, and nothing else is ours to lose in that window — every plain tap
   on a button goes through touchend, not the browser's click. */
(function () {
    "use strict";

    if (!("ontouchstart" in window)) return;

    const TAP_SEL = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"]';
    const SLOP = 10;            // px the finger may wander and still be a tap
    const MAX_MS = 1500;        // longer is a long press: native
    const SCROLL_QUIET_MS = 100; // a touch that stops a fling is not a tap

    const OWED_MS = 3000;       // how late the browser's own click may come
    const OWED_CANCELLED_MS = 800; // a leaked click after a cancelled touchend
    let tap = null;
    let lastScroll = { at: 0, el: null };
    const owed = [];            // { el, at, ms } — browser clicks still to swallow

    /* Field diagnostics: ?tapdebug=1 (once; ?tapdebug=0 turns it off) prints
       every tap decision on screen, so a missed tap on a real phone shows
       where it died. Off by default, costs nothing then. An installed PWA
       has no address bar (and on iOS its own storage): 5 quick taps on the
       «history» window title toggle it too (js/changelog.js → VoidTapDebug). */
    let dbg = null;
    try {
        const q = new URLSearchParams(location.search).get("tapdebug");
        if (q !== null) localStorage.setItem("void-tapdebug", q === "0" ? "" : "1");
        if (localStorage.getItem("void-tapdebug")) dbg = [];
    } catch (_) {}
    const nm = (n) => !n ? "-" : n === document ? "doc" : n.id ? "#" + n.id :
        (n.tagName || "?").toLowerCase() + (typeof n.className === "string" && n.className ? "." + n.className.split(" ")[0] : "");
    /* The whole session is kept (up to 2000 lines), the last 14 are on
       screen; «copy log» puts the journal on the clipboard to send over. */
    function log(msg) {
        if (!dbg) return;
        dbg.push((performance.now() / 1000).toFixed(2) + " " + msg);
        if (dbg.length > 2000) dbg.shift();
        let box = document.getElementById("tapDebug");
        if (!box) {
            box = document.createElement("pre");
            box.id = "tapDebug";
            box.style.cssText = "position:fixed;left:4px;right:4px;top:env(safe-area-inset-top,0);z-index:99999;" +
                "margin:0;padding:4px 6px;font:10px/1.3 monospace;color:#9f9;background:rgba(0,0,0,.8);" +
                "pointer-events:none;white-space:pre-wrap;";
            document.body.appendChild(box);
            const copy = document.createElement("button");
            copy.type = "button";
            copy.id = "tapDebugCopy";
            copy.textContent = "copy log";
            copy.setAttribute("data-native-tap", "");
            copy.style.cssText = "position:fixed;right:6px;bottom:calc(env(safe-area-inset-bottom,0px) + 6px);" +
                "z-index:99999;padding:6px 10px;font:11px monospace;color:#9f9;background:#000;border:1px solid #9f9;";
            copy.addEventListener("click", () => {
                const text = navigator.userAgent + "\n" + dbg.join("\n");
                navigator.clipboard?.writeText(text).then(
                    () => { copy.textContent = "copied " + dbg.length; },
                    () => { copy.textContent = "copy failed"; });
            });
            document.body.appendChild(copy);
        }
        box.textContent = dbg.slice(-14).join("\n");
    }
    window.VoidTapDebug = {
        toggle() {
            const on = !dbg;
            try { localStorage.setItem("void-tapdebug", on ? "1" : ""); } catch (_) {}
            if (on) { dbg = []; log("tap log on"); }
            else { dbg = null; document.getElementById("tapDebug")?.remove(); document.getElementById("tapDebugCopy")?.remove(); }
            return on;
        }
    };
    {
        /* what reaches the buttons, ours (untrusted) and the browser's; bound always, log() is a no-op while off */
        document.addEventListener("click", (e) => {
            const b = e.target instanceof Element && e.target.closest(TAP_SEL);
            if (b) log("click " + nm(b) + (e.isTrusted ? " NATIVE" : " ours") + (e.defaultPrevented ? " (swallowed)" : ""));
        }, false);
        document.addEventListener("scroll", (e) => log("scroll " + nm(e.target)), { capture: true, passive: true });
    }

    function targetFor(node) {
        const el = node instanceof Element ? node.closest(TAP_SEL) : null;
        if (!el || el.closest("[data-native-tap]")) return null;
        if (el.disabled || el.getAttribute("aria-disabled") === "true") return null;
        return el;
    }

    document.addEventListener("scroll", (e) => {
        lastScroll = { at: e.timeStamp, el: e.target };
    }, { capture: true, passive: true });

    /* A scroll vetoes the tap only if it moved what the button is in. */
    function scrolledUnder(el, now) {
        if (now - lastScroll.at >= SCROLL_QUIET_MS) return false;
        const sc = lastScroll.el;
        if (!sc || sc === document || sc === window) return true;
        return sc instanceof Node && sc.contains(el);
    }

    function pruneOwed(now) {
        for (let k = owed.length - 1; k >= 0; k--) if (now - owed[k].at > owed[k].ms) owed.splice(k, 1);
    }

    /* The browser's own click after ours (it should not come, but may). */
    document.addEventListener("click", (e) => {
        if (!owed.length || !e.isTrusted) return;
        pruneOwed(performance.now());
        const i = e.target instanceof Node ? owed.findIndex(o => o.el.contains(e.target)) : -1;
        if (i < 0) return;
        owed.splice(i, 1);
        log("click " + nm(e.target) + " NATIVE swallowed (owed)");
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener("touchstart", (e) => {
        tap = null;
        if (e.touches.length !== 1) { log("start: " + e.touches.length + " touches"); return; }
        const el = targetFor(e.target);
        if (!el) { if (dbg && !e.target.closest?.("[data-native-tap]")) log("start on " + nm(e.target) + " (no button)"); return; }
        if (scrolledUnder(el, e.timeStamp)) { log("start " + nm(el) + ": VETO scroll " + nm(lastScroll.el)); return; }
        log("start " + nm(el) + " on " + nm(e.target));
        const t = e.touches[0];
        tap = { el, x: t.clientX, y: t.clientY, at: e.timeStamp };
    }, { capture: true, passive: true });

    document.addEventListener("touchmove", (e) => {
        if (!tap) return;
        const t = e.touches[0];
        if (!t || Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > SLOP) { log("move: past slop"); tap = null; }
    }, { capture: true, passive: true });

    document.addEventListener("touchcancel", () => { if (tap) log("touchcancel " + nm(tap.el)); tap = null; }, { capture: true, passive: true });

    document.addEventListener("touchend", (e) => {
        const cur = tap;
        tap = null;
        if (!cur || e.touches.length) {
            if (!cur && dbg && targetFor(e.target)) log("end " + nm(targetFor(e.target)) + ": no start");
            return;
        }
        const t = e.changedTouches[0];
        const held = Math.round(e.timeStamp - cur.at);
        if (!t || held > MAX_MS) { log("end " + nm(cur.el) + ": too long " + held + "ms"); return; }
        if (Math.hypot(t.clientX - cur.x, t.clientY - cur.y) > SLOP) { log("end " + nm(cur.el) + ": moved"); return; }
        if (!cur.el.isConnected) { log("end " + nm(cur.el) + ": detached"); return; }
        /* Lifted over the same button (not one that slid in under the finger). */
        const under = document.elementFromPoint(t.clientX, t.clientY);
        if (!under || targetFor(under) !== cur.el) { log("end " + nm(cur.el) + ": under " + nm(under)); return; }
        /* Uncancelable: a browser click will follow. Cancelled: one should
           not, but iOS sometimes sends it anyway — owed for a short while. */
        if (e.cancelable) e.preventDefault();
        pruneOwed(performance.now());
        owed.push({ el: cur.el, at: performance.now(), ms: e.cancelable ? OWED_CANCELLED_MS : OWED_MS });
        log("end " + nm(cur.el) + " " + held + "ms " + (e.cancelable ? "cancelable" : "UNCANCELABLE owed=" + owed.length));
        cur.el.click();
    }, { capture: true, passive: false });
})();
