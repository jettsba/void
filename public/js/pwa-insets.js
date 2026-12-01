/* Height of the iOS home-screen app (navigator.standalone).

   iOS paints a home-screen app only as far down as the document reaches, up
   to the screen: with html/body at 100% the page came out 812 tall on a 874
   screen (the screen less the 62pt status bar), and the rest was a black
   system strip the DOM could not reach (WebKit bug 301994 describes the
   symptom). A document at least as tall as the screen, in PIXELS, gets the
   whole screen painted — 100%/dvh follow the short viewport and keep it short.
   Same fix as Lightweight (src/lib/viewport.ts).

   - --screen-h: the screen height, the body's min-height (base.css);
   - --app-h: what is actually painted (the screen; innerHeight lags behind
     it on launch), the .app height. Not
     re-read while a field has focus: the keyboard moves it then and the
     layout must hold.
   Browsers keep the CSS fallbacks (100%, 100dvh), which they get right.
   Android is left out: its screen.height includes the system bars. */
(function () {
    if (!navigator.standalone) return;
    const root = document.documentElement.style;
    const portrait = matchMedia("(orientation: portrait)");
    const screenH = () => portrait.matches
        ? Math.max(screen.width, screen.height)
        : Math.min(screen.width, screen.height);
    const typing = () => {
        const el = document.activeElement;
        return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    };

    function set() {
        root.setProperty("--screen-h", screenH() + "px");
        if (typing()) return;
        /* Painted area = the screen once the body reaches it, but innerHeight
           catches up late, sometimes only on the first tap (the centre block
           sat high, the logo — pinned to the top — did not). The screen
           height is known from the first frame: never go below it. */
        root.setProperty("--app-h", Math.max(window.innerHeight, screenH()) + "px");
        /* The keyboard scrolls the page to show a field and iOS does not always
           scroll it back (same as Lightweight). */
        if (window.scrollY !== 0) window.scrollTo(0, 0);
    }
    const later = (ms) => () => setTimeout(set, ms);

    /* innerHeight grows to the screen only once the taller body is laid out,
       and on a cold start iOS sometimes settles it later still, with no resize
       event: the app kept the short height (controls sat high, as if above an
       address bar) until the first tap made something re-read it. Re-read a
       few times while it settles — on launch and on every return to the app. */
    const settle = () => { set(); [120, 350, 800, 1600].forEach(ms => setTimeout(set, ms)); };
    settle();
    window.addEventListener("load", settle, { once: true });
    window.addEventListener("pageshow", settle);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) settle(); });
    window.addEventListener("resize", later(50));
    window.visualViewport?.addEventListener("resize", later(50));
    /* After the keyboard goes, iOS settles its sizes a beat after the blur. */
    document.addEventListener("focusout", () => { setTimeout(set, 80); setTimeout(set, 400); });
    portrait.addEventListener("change", later(100));
})();
