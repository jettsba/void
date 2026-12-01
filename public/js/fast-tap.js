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
   timing uses the events' own timestamps (a busy thread delivers them late),
   and only a scroll of a container the button sits in vetoes a tap. */
(function () {
    "use strict";

    if (!("ontouchstart" in window)) return;

    const TAP_SEL = 'button, [role="button"], [role="tab"], [role="menuitem"], [role="option"]';
    const SLOP = 10;            // px the finger may wander and still be a tap
    const MAX_MS = 600;         // longer is a long press: native
    const SCROLL_QUIET_MS = 100; // a touch that stops a fling is not a tap

    const DEDUPE_MS = 800;      // the browser's own click after ours
    let tap = null;
    let lastScroll = { at: 0, el: null };
    let synth = null;           // { el, at } — our last click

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

    /* The browser's own click after ours (touchend was uncancelable). */
    document.addEventListener("click", (e) => {
        if (!synth || !e.isTrusted) return;
        if (e.timeStamp - synth.at > DEDUPE_MS) { synth = null; return; }
        if (!(e.target instanceof Node) || !synth.el.contains(e.target)) return;
        synth = null;
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

    document.addEventListener("touchstart", (e) => {
        tap = null;
        synth = null;           // a new touch: whatever comes next is its own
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
        if (e.cancelable) e.preventDefault();
        synth = { el: cur.el, at: e.timeStamp };
        cur.el.click();
    }, { capture: true, passive: false });
})();
