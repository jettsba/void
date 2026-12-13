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
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener("touchstart", (e) => {
        tap = null;
        if (e.touches.length !== 1) return;
        const el = targetFor(e.target);
        if (!el || scrolledUnder(el, e.timeStamp)) return;
        const t = e.touches[0];
        tap = { el, x: t.clientX, y: t.clientY, at: e.timeStamp };
    }, { capture: true, passive: true });

    document.addEventListener("touchmove", (e) => {
        if (!tap) return;
        const t = e.touches[0];
        if (!t || Math.hypot(t.clientX - tap.x, t.clientY - tap.y) > SLOP) tap = null;
    }, { capture: true, passive: true });

    document.addEventListener("touchcancel", () => { tap = null; }, { capture: true, passive: true });

    document.addEventListener("touchend", (e) => {
        const cur = tap;
        tap = null;
        if (!cur || e.touches.length) return;
        const t = e.changedTouches[0];
        if (!t || e.timeStamp - cur.at > MAX_MS) return;
        if (Math.hypot(t.clientX - cur.x, t.clientY - cur.y) > SLOP) return;
        if (!cur.el.isConnected) return;
        /* Lifted over the same button (not one that slid in under the finger). */
        const under = document.elementFromPoint(t.clientX, t.clientY);
        if (!under || targetFor(under) !== cur.el) return;
        /* Uncancelable: a browser click will follow. Cancelled: one should
           not, but iOS sometimes sends it anyway — owed for a short while. */
        if (e.cancelable) e.preventDefault();
        pruneOwed(performance.now());
        owed.push({ el: cur.el, at: performance.now(), ms: e.cancelable ? OWED_CANCELLED_MS : OWED_MS });
        cur.el.click();
    }, { capture: true, passive: false });
})();
