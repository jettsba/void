/* ========= SEASON: new year («00:00» theme) =========
   Self-contained holiday layer. Touches no app logic: watches the DOM
   (#app data-mode, #participants, #chatMessages) and draws on its own canvas.

   Theme id «nye». Its window and phases live in js/themes.js (VoidThemes);
   the switch is settings → interface → theme. Out of the window: off.

   Calendar (local time):
     dec 1 … jan 15  — snowfall, drift at the bottom, snow on buttons/panels,
                       lights in chat and settings
     dec 15 … jan 15 — hats on every ring
     dec 31 23:00    — countdown in the footer
     jan 1 00:00     — the moment: fireworks, «2027» written across the dimmed
                       screen, a finale; then the developer's letter banner
     jan 1 … jan 7   — the letter banner once more for whoever missed it

   Snow is passive: it just falls, always the same, and slowly piles up at
   the bottom. Nothing in the app speeds it up or melts it.

   Easter eggs: click your own ring (the hat bounces to three «ho!»),
   «с новым годом» / «happy new year» and friends in chat (fireworks for
   everyone who sees it).

   Dev: ?ny (or ?theme=nye) forces the season + hats; your own chat message «dev2027» plays
   the new-year moment (marks nothing as seen). VoidSeason.fireworks(),
   VoidSeason.tick(sec), VoidSeason.moment(). */
(function () {
    "use strict";

    const T = window.VoidThemes;
    const ID = "nye";
    if (!T || !T.isAvailable(ID)) return;

    const root = document.documentElement;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const isRu = () => (window.VoidSettings?.getLang?.() || "ru").startsWith("ru");
    root.classList.add("ny-season");

    const wantOn = () => T.isOn(ID);
    let on = false;

    function rnd(seed) { const x = Math.sin(seed * 127.1) * 43758.5453; return x - Math.floor(x); }
    const store = {
        get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
        set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    };
    const f1 = v => v.toFixed(1), f2 = v => v.toFixed(2);

    /* closed or open catmull-rom through the points → a smooth svg path */
    function smoothPath(pts, closed) {
        const n = pts.length, at = i => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
        let d = `M${f2(pts[0][0])} ${f2(pts[0][1])}`;
        for (let i = 0; i < (closed ? n : n - 1); i++) {
            const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
            d += ` C${f2(p1[0] + (p2[0] - p0[0]) / 6)} ${f2(p1[1] + (p2[1] - p0[1]) / 6)}` +
                ` ${f2(p2[0] - (p3[0] - p1[0]) / 6)} ${f2(p2[1] - (p3[1] - p1[1]) / 6)} ${f2(p2[0])} ${f2(p2[1])}`;
        }
        return closed ? d + "Z" : d;
    }

    /* ======================= snowfall canvas ======================= */
    const cv = document.createElement("canvas");
    cv.className = "ny-snow";
    cv.setAttribute("aria-hidden", "true");
    const ctx = cv.getContext("2d");
    /* fireworks get their own canvas: in the new-year moment it rises over
       the dim while the snow (and its drift) stays in the shade with the app */
    const fcv = document.createElement("canvas");
    fcv.className = "ny-fw";
    fcv.setAttribute("aria-hidden", "true");
    const fctx = fcv.getContext("2d");
    let W = 0, H = 0, DPR = 1, fwDirty = false;

    /* Flake sprites by depth: a crisp disc with a thin soft rim (no glow
       halo), cool grey-white. Far = a speck, near = ~3px. */
    const sprites = [];
    const SPRITES = 6;
    function buildSprites() {
        sprites.length = 0;
        for (let i = 0; i < SPRITES; i++) {
            const r = 0.55 + i * 0.36;                 // 0.55 … 2.35 px
            const s = Math.ceil((r * 2 + 2) * DPR);
            const c = document.createElement("canvas");
            c.width = c.height = s;
            const g = c.getContext("2d");
            const R = r * DPR, o = s / 2;
            const grad = g.createRadialGradient(o, o, 0, o, o, R + DPR);
            grad.addColorStop(0, "rgba(232,237,244,1)");
            grad.addColorStop(R / (R + DPR) * 0.8, "rgba(226,232,240,0.95)");
            grad.addColorStop(1, "rgba(226,232,240,0)");
            g.fillStyle = grad;
            g.fillRect(0, 0, s, s);
            sprites.push({ c, size: s / DPR });
        }
    }

    function resize() {
        DPR = Math.min(window.devicePixelRatio || 1, 2);
        const oldW = W, oldH = H;
        W = window.innerWidth; H = window.innerHeight;
        for (const [c, x] of [[cv, ctx], [fcv, fctx]]) {
            c.width = Math.round(W * DPR); c.height = Math.round(H * DPR);
            c.style.width = W + "px"; c.style.height = H + "px";
            x.setTransform(DPR, 0, 0, DPR, 0, 0);
        }
        buildSprites();
        initDrift();
        /* a grown window: the new strip already snows, it doesn't wait for
           flakes to fall into it from the top edge */
        if (oldW && oldH) {
            if (W > oldW) fillSky(oldW, W, 0, H);
            if (H > oldH) fillSky(0, Math.min(W, oldW), oldH, H);
        }
    }

    const flakes = [];      // {x,y,z,vy,ph,sw,a}
    const sparks = [];
    const rockets = [];
    const fwTimers = [];
    let mode = "entry";
    let melting = 0;
    let last = 0, raf = 0, spawnAcc = 0, simT = 0;

    /* Drift along the bottom edge: a height map in 6px bins, fed only by
       flakes that reach the floor — slowly, up to DRIFT_MAX, and only from
       DRIFT_DELAY s after the snow starts (it opens on a sky already full of
       snow, a bare floor that whitens later). */
    const BIN = 6, DRIFT_MAX = 18, DRIFT_DELAY = 30;
    let driftFrom = Infinity;
    let drift = new Float32Array(0);
    function initDrift() {
        const n = Math.ceil(W / BIN) + 2;
        const old = drift;
        drift = new Float32Array(n);
        for (let i = 0; i < Math.min(n, old.length); i++) drift[i] = old[i];
    }
    function addDrift(x, amt) {
        const i = Math.round(x / BIN);
        for (let k = -4; k <= 4; k++) {
            const j = i + k;
            if (j < 0 || j >= drift.length) continue;
            drift[j] = Math.min(DRIFT_MAX, drift[j] + amt * (1 - Math.abs(k) / 5));
        }
    }
    const driftAt = x => drift[Math.max(0, Math.min(drift.length - 1, Math.round(x / BIN)))] || 0;
    const hasDrift = () => drift.some(v => v > 0.4);

    const ambientRate = () => on && !reduced.matches ? 10 : 0;   // flakes/s per 1200px of width

    /* z: depth 0 (far: a slow dim speck) … 1 (near: bigger, faster).
       Most of the snow is far away (z skewed low), so it reads as depth
       and stays out of the way; only a few flakes come close. */
    function flake(x, y, z = Math.pow(Math.random(), 1.8)) {
        flakes.push({ x, y, z, vy: 9 + z * 30 + Math.random() * 5,
            ph: Math.random() * Math.PI * 2, sw: 2 + z * 9, a: 0.14 + z * 0.36 });
    }

    /* Snow a rect as if it had been falling there all along: replay the
       spawns of one slowest-flake lifetime above its columns and keep the
       flakes that would be inside it now (slow flakes linger, so they
       outnumber the fast ones, as in the live sky). */
    function fillSky(x0, x1, y0, y1) {
        if (!on || reduced.matches || melting || !flakes.length) return;
        const T = (H + 8) / 9;
        const n = Math.round(ambientRate() * T * (x1 - x0) / 1200);
        for (let i = 0; i < n; i++) {
            flake(x0 + Math.random() * (x1 - x0), 0);
            const f = flakes[flakes.length - 1];
            f.y = -8 + f.vy * Math.random() * T;
            if (f.y < y0 || f.y > y1) flakes.pop();
        }
    }

    function step(dt) {
        simT += dt;
        const rate = melting === 0 ? ambientRate() : 0;
        spawnAcc += rate * dt * (W / 1200);
        while (spawnAcc >= 1) { spawnAcc--; flake(Math.random() * W, -8); }

        for (let i = flakes.length - 1; i >= 0; i--) {
            const f = flakes[i];
            f.x += Math.sin(simT * (0.6 + f.z * 0.5) + f.ph) * f.sw * dt;
            f.y += f.vy * dt;
            if (melting > 0 || !on) f.a -= dt * 1.4;
            if (f.a <= 0 || f.x < -20 || f.x > W + 20) { flakes.splice(i, 1); continue; }
            if (f.y >= H - driftAt(f.x) - 1) {
                if (melting === 0 && on && f.z > 0.2 && simT >= driftFrom) addDrift(f.x, 0.08 + f.z * 0.17);
                flakes.splice(i, 1);
            }
        }

        if (melting > 0) {
            melting = Math.min(1, melting + dt / 1.4);
            const k = Math.pow(0.05, dt);
            for (let i = 0; i < drift.length; i++) drift[i] *= k;
            for (const s of sparks) s.life += dt * 2;
            if (melting >= 1) { drift.fill(0); flakes.length = 0; sparks.length = 0; melting = 0; }
        }

        for (let i = rockets.length - 1; i >= 0; i--) {
            const r = rockets[i];
            r.y += r.vy * dt;
            r.x += Math.sin(simT * 8 + r.ph) * 6 * dt;
            if (r.y <= r.ty) { burst(r.x, r.y, r.col, r.kind, r.k); rockets.splice(i, 1); }
        }
        for (let i = sparks.length - 1; i >= 0; i--) {
            const s = sparks[i];
            s.trail.push(s.x, s.y); if (s.trail.length > s.tl) s.trail.splice(0, 2);
            s.vy += s.g * dt; s.vx *= Math.pow(0.35, dt); s.vy *= Math.pow(0.45, dt);
            s.x += s.vx * dt; s.y += s.vy * dt;
            s.life += dt;
            if (s.life >= s.max) sparks.splice(i, 1);
        }
    }

    function draw() {
        ctx.clearRect(0, 0, W, H);

        if (hasDrift()) {
            ctx.beginPath();
            ctx.moveTo(-BIN, H);
            for (let i = 0; i < drift.length; i++) {
                const x = i * BIN, y = H - drift[i];
                if (i === 0) ctx.lineTo(x, y);
                else {
                    const px = (i - 1) * BIN, py = H - drift[i - 1];
                    ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
                }
            }
            ctx.lineTo(W + BIN, H);
            ctx.closePath();
            const g = ctx.createLinearGradient(0, H - DRIFT_MAX, 0, H);
            g.addColorStop(0, "rgba(242,245,249,0.92)");
            g.addColorStop(1, "rgba(190,201,216,0.85)");
            ctx.fillStyle = g;
            ctx.fill();
        }

        for (const f of flakes) {
            const sp = sprites[Math.min(SPRITES - 1, Math.floor(f.z * SPRITES))];
            if (!sp) continue;
            ctx.globalAlpha = Math.max(0, Math.min(1, f.a));
            ctx.drawImage(sp.c, f.x - sp.size / 2, f.y - sp.size / 2, sp.size, sp.size);
        }
        ctx.globalAlpha = 1;

        /* fireworks: cleared only while something is (or just was) in the air */
        const fw = rockets.length || sparks.length;
        if (!fw && !fwDirty) return;
        fctx.clearRect(0, 0, W, H);
        fwDirty = !!fw;
        for (const r of rockets) {
            fctx.strokeStyle = `rgba(${r.col}, 0.75)`;
            fctx.lineWidth = 1.4;
            fctx.beginPath(); fctx.moveTo(r.x, r.y); fctx.lineTo(r.x, r.y + 16); fctx.stroke();
        }
        fctx.lineCap = "round";
        for (const s of sparks) {
            const a = Math.max(0, 1 - s.life / s.max);
            fctx.globalAlpha = a * 0.95;
            fctx.strokeStyle = s.css;
            fctx.lineWidth = s.r;
            fctx.beginPath();
            const tr = s.trail;
            fctx.moveTo(tr[0] ?? s.x, tr[1] ?? s.y);
            for (let i = 2; i < tr.length; i += 2) fctx.lineTo(tr[i], tr[i + 1]);
            fctx.lineTo(s.x, s.y);
            fctx.stroke();
        }
        fctx.globalAlpha = 1;
    }

    /* The sky already full: run the fall offline for one slowest-flake
       lifetime (coarse steps, nothing drawn), then let the drift clock start. */
    function prewarm() {
        if (!on || reduced.matches || flakes.length) return;
        driftFrom = Infinity;
        const T = H / 9 + 1;
        for (let t = 0; t < T; t += 0.2) step(0.2);
        driftFrom = simT + DRIFT_DELAY;
    }

    const busy = () => flakes.length || sparks.length || rockets.length || fwDirty ||
        ambientRate() > 0 || melting > 0;
    function frame(ts) {
        raf = 0;
        if (document.hidden) return;
        const dt = Math.max(0, Math.min(0.05, (ts - (last || ts)) / 1000));
        last = ts;
        step(dt);
        draw();
        if (busy()) raf = requestAnimationFrame(frame);
    }
    function wake() { if (!raf && !document.hidden) { last = 0; raf = requestAnimationFrame(frame); } }

    /* ======================= fireworks ======================= */
    /* Void gamut: warm white, amber, muted red, the app green, ice blue. */
    const FW_COLORS = ["244,240,230", "222,168,96", "204,96,84", "95,170,122", "140,178,212"];
    /* kinds: peony (a full sphere), ring (one clean circle), willow (long
       golden trails that droop). k scales the size: the finale is bigger. */
    function burst(x, y, col, kind = "peony", k = 1) {
        const ring = kind === "ring", willow = kind === "willow";
        const n = Math.round((ring ? 40 : willow ? 46 : 54 + Math.random() * 20) * Math.sqrt(k));
        const sp = (ring ? 130 : 110 + Math.random() * 70) * k;
        if (willow) col = "222,168,96";
        if (sparks.length > 1400) return;          // the sky is full: skip, don't stall
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + (ring ? 0 : Math.random() * 0.08);
            const v = sp * (ring ? 0.96 + Math.random() * 0.04 : 0.55 + Math.random() * 0.45);
            sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0,
                max: willow ? 2.3 + Math.random() * 0.8 : 1.2 + Math.random() * 0.7,
                r: willow ? 0.9 + Math.random() * 0.4 : 1 + Math.random() * 0.7,
                g: willow ? 95 : 50, tl: willow ? 22 : 10, trail: [],
                css: `rgb(${!willow && Math.random() < 0.18 ? "244,240,230" : col})` });
        }
    }
    const FW_KINDS = ["peony", "peony", "ring", "willow"];
    function launch(i, k = 1, top = 0.12, span = 0.28) {
        if (!on) return;
        rockets.push({ x: W * (0.12 + Math.random() * 0.76), y: H, vy: -(H * 0.85),
            ty: H * (top + Math.random() * span), ph: Math.random() * 6, k,
            kind: FW_KINDS[Math.floor(Math.random() * FW_KINDS.length)],
            col: FW_COLORS[(i + Math.floor(Math.random() * 2)) % FW_COLORS.length] });
        wake();
    }
    /* a volley: n rockets from t0 (ms), every ~gap ms, sometimes in pairs */
    function volley(n, t0, gap, k, top, span) {
        for (let i = 0; i < n; i++) {
            const t = t0 + i * gap + Math.random() * gap * 0.6;
            fwTimers.push(setTimeout(() => {
                launch(i, k, top, span);
                if (Math.random() < 0.3) launch(i + 2, k, top, span);
            }, t));
        }
    }
    function fireworks(shots = 8) {
        flashRings();
        if (reduced.matches || !on) return;
        volley(shots, 0, 520, 1);
        wake();
    }
    function flashRings() {
        const p = document.getElementById("participants");
        if (!p || !on) return;
        p.classList.remove("ny-flash"); void p.offsetWidth; p.classList.add("ny-flash");
        setTimeout(() => p.classList.remove("ny-flash"), 2600);
    }

    /* ======================= static snow caps ======================= */
    /* A cap is an svg drawn for the element's exact width. Snow lies on the
       top edge and thins out towards the ends: wind blows it off a corner,
       so nothing hangs over the sides. Flat underside on the border. */
    const CAP_TARGETS = [
        { sel: ".panel-controls .control-btn", k: 1 },
        { sel: ".entry-code-field", k: 1 },
        { sel: "#joinBtn", k: 0.9 },
        { sel: ".chat-panel-inner", k: 0.8 },
        { sel: ".cat-modal-card, .app-modal-card, .support-card, .bug-card", k: 0.8 },
        { sel: ".mic-blocked-card, .sas-card", k: 0.8 },
        { sel: ".announce", k: 0.75 },
    ];
    const CAP_BASE = 12;                 // svg y of the element's top edge
    let capSeq = 0;
    /* A cap is snow that settled on the element: it stays inside the top
       edge (bare corners, no overhang, no drips) and thins out towards the
       corners on rounded shoulders; the volume comes from the shading — a
       white top, a lit crest and a cool blue-grey underside.
       Seeded per host, so every cap differs and stays the same between
       repaints. svg x=0 / y=CAP_BASE ↔ the element's outer top-left corner. */
    function capSvg(w, seed, k) {
        const id = "nyc" + (++capSeq);
        const base = CAP_BASE, R = i => rnd(seed * 7.13 + i);
        const smooth = t => t * t * (3 - 2 * t);
        /* snow reaches almost to the corners (a px or so bare) and rounds off
           on short shoulders; a square gets an even cushion, a wide host a
           gently uneven top */
        const small = w < 90;
        const inL = 0.6 + R(1) * 1.0, inR = 0.6 + R(2) * 1.0;
        const ramp = Math.min(small ? 11 : 16, w * 0.22);
        const rampL = ramp * (0.85 + R(3) * 0.3), rampR = ramp * (0.85 + R(4) * 0.3);
        const hMax = (small ? 5.4 + R(5) * 0.9 : 5 + R(5) * 1.4) * k;
        const ph = [R(6), R(7), R(8)].map(v => v * 6.283);
        const amp = small ? 0.08 : 0.2;
        const xc = w * (0.5 + (R(9) - 0.5) * 0.14);                  // the crown is a little off-center
        const h = x => {
            const l = Math.min(1, Math.max(0, (x - inL) / rampL));
            const r = Math.min(1, Math.max(0, (w - inR - x) / rampR));
            /* elliptical shoulder: the end is rounded like a loaf, not cut at an angle */
            const sh = t => Math.sqrt(1 - Math.pow(1 - smooth(t), 2));
            const nz = 0.5 * Math.sin(x / 23 + ph[0]) + 0.3 * Math.sin(x / 9.5 + ph[1]) + 0.2 * Math.sin(x / 51 + ph[2]);
            const u = (x - xc) / (w / 2);
            const crown = 1 - (small ? 0.2 : 0.06) * u * u;           // a slightly domed top, never a flat lid
            return hMax * sh(l) * sh(r) * crown * (1 - amp + amp * nz);
        };
        const yb = base + 0.6;                                       // half over the 1px border: seated
        const n = Math.max(16, Math.round((w - inL - inR) / 2.5));
        const T = [];
        for (let i = 0; i <= n; i++) {
            const x = inL + (w - inL - inR) * i / n;
            T.push([x, yb - h(x)]);
        }
        const f = v => v.toFixed(1);
        const d = smoothPath(T, false) + ` L${f(w - inR)} ${yb} L${f(inL)} ${yb}Z`;
        /* lit crest along the top; its ends fade out with the snow */
        const crest = smoothPath(T.slice(Math.round(n * 0.08), Math.round(n * 0.92) + 1), false);
        return `<svg class="ny-cap" viewBox="-4 0 ${w + 8} 22" width="${w + 8}" height="22" style="width:${w + 8}px;height:22px" aria-hidden="true">` +
            `<defs><linearGradient id="${id}" x1="0" y1="${f(base - hMax)}" x2="0" y2="${f(yb)}" gradientUnits="userSpaceOnUse">` +
            `<stop offset="0" stop-color="#ffffff"/><stop offset="0.5" stop-color="#eef2f6"/>` +
            `<stop offset="0.82" stop-color="#d3dbe5"/><stop offset="1" stop-color="#aab7c8"/></linearGradient>` +
            `<linearGradient id="${id}c" x1="${f(inL)}" y1="0" x2="${f(w - inR)}" y2="0" gradientUnits="userSpaceOnUse">` +
            `<stop offset="0.06" stop-color="#fff" stop-opacity="0"/><stop offset="0.28" stop-color="#fff" stop-opacity=".9"/>` +
            `<stop offset="0.72" stop-color="#fff" stop-opacity=".9"/><stop offset="0.94" stop-color="#fff" stop-opacity="0"/>` +
            `</linearGradient></defs><path d="${d}" style="fill:url(#${id});stroke:none"/>` +
            `<path d="${crest}" style="fill:none;stroke:url(#${id}c);stroke-width:.6;stroke-linecap:round"/></svg>`;
    }

    /* caps and lights are absolutely placed: give a static host a box */
    function anchor(el) {
        if (getComputedStyle(el).position === "static") { el.style.position = "relative"; el._nyPos = true; }
    }
    function unanchor(el) { if (el._nyPos) { el.style.position = ""; el._nyPos = false; } }

    const capRO = new ResizeObserver(entries => entries.forEach(e => paintCap(e.target)));
    /* svg x=0 / y=CAP_BASE ↔ the element's outer top-left corner */
    function placeCap(el) {
        const c = el._nyCapEl;
        if (!c) return;
        if (c.parentElement === el) {
            c.style.top = -(CAP_BASE + el.clientTop) + "px";
            c.style.left = -(4 + el.clientLeft) + "px";
        } else {
            /* a box laid exactly over the element: its transforms, % included,
               mean the same thing here as on the element */
            c.style.top = el.offsetTop + "px";
            c.style.left = el.offsetLeft + "px";
            c.style.width = el.offsetWidth + "px";
            c.style.height = el.offsetHeight + "px";
        }
    }
    /* A cap that lives in the parent doesn't move with the element (modal
       open, sheet swipe). Copying the transform from js every frame lagged a
       frame behind the compositor and stuttered whenever the main thread was
       busy — on an iPhone the cap crawled up after the sliding sheet. So the
       cap's box replays the element's own running transform animations on
       the same timeline (both run on the compositor, in lockstep) and takes
       the static value otherwise (a drag sets it inline, no transition).
       Event driven: nothing runs while everything stands still. */
    const outside = el => el._nyCapEl && el._nyCapEl.parentElement !== el;
    function followCap(el) {
        const box = el._nyCapEl;
        if (!box || box.parentElement === el) return;
        (box._nyMirror || []).forEach(m => m.cancel());
        box._nyMirror = [];
        const cs = getComputedStyle(el);   // flushes style: a transition just triggered exists now
        box.style.transform = cs.transform === "none" ? "" : cs.transform;
        box.style.transformOrigin = cs.transformOrigin;
        for (const a of el.getAnimations()) {
            const fx = a.effect;
            if (!fx || a.playState === "finished" || a.playState === "idle") continue;
            const kf = fx.getKeyframes().filter(k => k.transform !== undefined)
                .map(k => ({ offset: k.offset, easing: k.easing, transform: k.transform }));
            if (!kf.length) continue;
            const m = box.animate(kf, { ...fx.getTiming(), fill: "both" });
            m.playbackRate = a.playbackRate;
            if (a.startTime !== null) m.startTime = a.startTime;
            else a.ready.then(() => { if (m.playState !== "idle" && a.startTime !== null) m.startTime = a.startTime; }, () => {});
            box._nyMirror.push(m);
        }
    }
    function capTransition(e) {
        if (e.propertyName === "transform" && outside(e.target)) followCap(e.target);
    }
    /* the element's own style/class (a drag) or its parent's class (modal
       open/close — covers no-transition cases too, e.g. reduced motion) */
    const styleMO = new MutationObserver(ms => ms.forEach(m => {
        if (outside(m.target)) followCap(m.target);
        else for (const k of m.target.children) if (outside(k)) followCap(k);
    }));

    function paintCap(el) {
        if (!on || !el.isConnected) return;
        const w = Math.round(el.offsetWidth);
        if (w < 8) return;
        if (el._nyCapW === w && el._nyCapEl?.isConnected) { placeCap(el); return; }
        el._nyCapW = w;
        el._nySeed = el._nySeed || 1 + Math.floor(Math.random() * 1000);
        el._nyCapEl?.remove();
        /* a clipping box (scrolling panels, modal cards) can't show what
           sticks out of it: the cap goes to the parent, over the top edge,
           in a box that shadows the element (see followCap) */
        const clips = getComputedStyle(el).overflow !== "visible" && el.parentElement;
        const host = clips ? el.parentElement : el;
        anchor(host);
        const svg = capSvg(w, el._nySeed, el._nyK || 1);
        host.insertAdjacentHTML("beforeend", clips ? '<div class="ny-cap-box">' + svg + "</div>" : svg);
        el._nyCapEl = host.lastElementChild;
        el._nyCapEl._nyFor = el;
        if (clips) {
            const c = el._nyCapEl.firstElementChild;
            c._nyFor = el;
            c.style.top = -CAP_BASE + "px";
            c.style.left = "-4px";
        }
        placeCap(el);
        /* the card is often capped mid-open, after its transitionrun:
           pick up whatever is already animating it */
        if (clips) {
            followCap(el);
            styleMO.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
            styleMO.observe(host, { attributes: true, attributeFilter: ["class"] });
        }
        el.classList.add("ny-capped");
    }
    function scanCaps() {
        if (!on) return;
        /* a cap left in a parent whose element is gone (modal swapped) */
        document.querySelectorAll(".ny-cap-box, .ny-cap").forEach(c => { if (!c._nyFor?.isConnected) c.remove(); });
        for (const t of CAP_TARGETS) {
            document.querySelectorAll(t.sel).forEach(el => {
                if (el._nyCapObs) { placeCap(el); return; }
                el._nyCapObs = true;
                el._nyK = t.k;
                capRO.observe(el);
                paintCap(el);
            });
        }
    }
    function clearCaps() {
        document.querySelectorAll(".ny-cap-box, .ny-cap").forEach(c => c.remove());
        document.querySelectorAll(".ny-capped").forEach(el => {
            el.classList.remove("ny-capped"); el._nyCapW = 0; el._nyCapObs = false; el._nyCapEl = null;
            capRO.unobserve(el); unanchor(el); if (el.parentElement) unanchor(el.parentElement);
        });
    }

    /* ======================= hats ======================= */
    /* Drawn in the avatar's own box (0..100): ring = circle r50 at (50,50).
       The hat is pulled down onto the head: the fur brim follows a flat
       ellipse (a brim seen a little from the front), not the ring, dips
       ~10% into it and wraps past the sides. The brim is grown per hat:
       uneven thickness, tufted edges, lumpy ends — no two alike. */
    const HAT_BODY = "M9.9 21.9 C9 -8 24 -34 50 -40 C72 -45 92 -35 99.5 -11 C92 -20 81 -23 73 -16 C79 -2 86 9 90.1 21.9 A52 30 0 0 0 9.9 21.9Z";
    const BRIM = { cx: 50, cy: 40, rx: 52, ry: 30 };
    function furBrim(seed) {
        const R = k => rnd(seed * 17.3 + k);
        const { cx, cy, rx, ry } = BRIM;
        const a0 = Math.PI + 0.34 + (R(1) - 0.5) * 0.1;          // left end
        const a1 = 2 * Math.PI - 0.34 + (R(2) - 0.5) * 0.1;      // right end, over the top
        const N = 56;
        const at = u => {
            const a = a0 + (a1 - a0) * u;
            const c = Math.cos(a), sn = Math.sin(a);
            const tx = -rx * sn, ty = ry * c, tl = Math.hypot(tx, ty);
            const nx = ry * c, ny = rx * sn, nl = Math.hypot(nx, ny);
            return { x: cx + rx * c, y: cy + ry * sn, tx: tx / tl, ty: ty / tl, nx: nx / nl, ny: ny / nl };
        };
        /* thickness: fuller in the middle, a little heavier on one side */
        const lean = (R(3) - 0.5) * 0.24;
        const body = u => (0.78 + 0.22 * Math.sin(Math.PI * u)) * (1 + lean * (1 - 2 * u));
        /* tufts: two beating rows of |sin| bumps plus a slow swell, so the
           bumps differ in size and spacing (fur, not a caterpillar) */
        const bump = v => Math.pow(Math.abs(Math.sin(v)), 0.7) - 0.55;
        const tuft = (u, n, ph, amp) => {
            const w = ph + 0.8 * Math.sin(u * 6.3 + ph * 3);
            return amp * (0.6 * bump(Math.PI * n * u + w) + 0.4 * bump(Math.PI * n * 1.63 * u + ph * 2) +
                0.35 * Math.sin(u * 14.5 + ph * 5));
        };
        const oN = 10 + R(4) * 3, iN = 8 + R(5) * 3, oP = R(6) * 6, iP = R(7) * 6;
        const hO = u => 7.4 * body(u) + tuft(u, oN, oP, 1.5);
        const hI = u => 6.6 * body(u) + tuft(u, iN, iP, 0.9);
        const outer = [], inner = [], mid = [];
        for (let i = 0; i <= N; i++) {
            const u = i / N, p = at(u);
            outer.push([p.x + p.nx * hO(u), p.y + p.ny * hO(u)]);
            inner.push([p.x - p.nx * hI(u), p.y - p.ny * hI(u)]);
            mid.push([p.x - p.nx * 0.6, p.y - p.ny * 0.6]);
        }
        /* lumpy round ends: from the outer edge round to the inner one */
        const cap = (u, dir, sd) => {
            const p = at(u), ho = hO(u), hi = hI(u), r = (ho + hi) / 2, o = (ho - hi) / 2;
            const c = [p.x + p.nx * o, p.y + p.ny * o], pts = [];
            for (let j = 1; j < 7; j++) {
                const al = Math.PI * j / 7, rr = r * (1 + 0.09 * Math.sin(al * 3 + R(sd) * 6));
                const ex = Math.cos(al) * p.nx + Math.sin(al) * p.tx * dir;
                const ey = Math.cos(al) * p.ny + Math.sin(al) * p.ty * dir;
                pts.push([c[0] + ex * rr, c[1] + ey * rr]);
            }
            return pts;
        };
        const ring = [...outer, ...cap(1, 1, 8), ...inner.slice().reverse(), ...cap(0, -1, 9).reverse()];
        const fur = smoothPath(ring, true);
        /* the lower half in shade: centre line → a band past the inner edge,
           clipped by the fur */
        const shade = smoothPath([...mid, ...inner.map(([x, y], i) => {
            const p = at(i / N); return [x - p.nx * 3, y - p.ny * 3];
        }).reverse()], true);
        return { fur, shade };
    }
    let hatSeq = 0;
    function hatSvg() {
        const id = "nyh" + (++hatSeq);
        const b = furBrim(hatSeq * 7 + Math.floor(Math.random() * 500));
        return `<svg class="ny-hat" viewBox="0 0 100 100" aria-hidden="true">` +
            `<defs><clipPath id="${id}"><path d="${HAT_BODY}"/></clipPath>` +
            `<clipPath id="${id}f"><path d="${b.fur}"/></clipPath></defs>` +
            `<g class="ny-hat-g">` +
            `<path class="ny-hat-body" d="${HAT_BODY}"/>` +
            `<g clip-path="url(#${id})">` +
            `<path class="ny-hat-shade" d="M58 -22 C70 -24 80 -20 86 -10 C84 2 88 12 92 24 L66 26 C64 10 62 -6 58 -22Z"/>` +
            `<path class="ny-hat-light" d="M22 14 C22 -6 32 -24 46 -32 C38 -20 32 -4 30 16Z"/>` +
            `</g>` +
            `<path class="ny-hat-fur" d="${b.fur}"/>` +
            `<g clip-path="url(#${id}f)"><path class="ny-hat-fur-shade" d="${b.shade}"/></g>` +
            `<g class="ny-hat-tip"><circle class="ny-hat-pom" cx="99" cy="-8" r="9.5"/>` +
            `<circle class="ny-hat-pom-shade" cx="101.8" cy="-4.6" r="5.6"/></g>` +
            `</g></svg>`;
    }
    const hatsOn = () => on && root.classList.contains("ny-hats");
    function hatify(p) {
        if (!hatsOn()) return;
        const av = p.querySelector(".participant-avatar");
        if (!av || av.querySelector(".ny-hat")) return;
        av.insertAdjacentHTML("beforeend", hatSvg());
    }
    const scanHats = () => document.querySelectorAll("#participants .participant").forEach(hatify);

    /* «ho! ho! ho!»: three belly-laugh jolts. Each one hops the hat off the
       head (gravity, a soft landing bounce) and rocks it on the ring; the
       pompom lags behind and swings (follow-through). Simulated once into
       keyframes, so the motion is a real damped spring, not a canned wiggle.
       Units: the hat's own box, 100 = ring diameter. */
    const HO_KICKS = [0, 0.34, 0.68];
    const HO_SIDE = [1, -1, 1];
    function hoMotion() {
        const dt = 1 / 120, T = 2.6, every = 3;          // keyframe at 40 fps
        /* the last FADE s ease what is left of the swing to rest: the final
           keyframe is 0 anyway, so nothing may snap into it */
        const FADE = 0.55, settle = t => { const x = Math.min(1, (T - t) / FADE); return x * x * (3 - 2 * x); };
        let y = 0, vy = 0, th = 0, vth = 0, ph = 0, vph = 0, ki = 0;
        const hat = [], tip = [];
        for (let i = 0, t = 0; t <= T; i++, t = i * dt) {
            if (ki < HO_KICKS.length && t >= HO_KICKS[ki]) {
                const dv = 78 - ki * 4;
                vy += dv; vph += 0.95 * dv;
                vth += HO_SIDE[ki] * 52; vph -= HO_SIDE[ki] * 30;
                ki++;
            }
            // vertical: free flight under gravity, lands on the head
            vy -= 1250 * dt; y += vy * dt;
            if (y < 0) {
                const land = -vy;
                y = 0; vy = land > 20 ? land * 0.22 : 0;
                vph += 0.55 * land;
            }
            // rocking on the ring: damped spring (2.4 Hz, ζ≈0.22)
            const ath = -227 * th - 6.6 * vth;
            vth += ath * dt; th += vth * dt;
            // pompom: softer spring, driven by the hat's rocking
            const aph = -95 * ph - 3.9 * vph - 0.6 * ath;
            vph += aph * dt; ph += vph * dt;
            if (i % every === 0) {
                const e = settle(t);
                hat.push({ transform: `translate(0px, ${(-y * e).toFixed(2)}px) rotate(${(th * e).toFixed(2)}deg)` });
                tip.push({ transform: `rotate(${(ph * e).toFixed(2)}deg)` });
            }
        }
        hat.push({ transform: "translate(0px, 0px) rotate(0deg)" });
        tip.push({ transform: "rotate(0deg)" });
        return { hat, tip, ms: T * 1000 };
    }
    let hoMotionCache = null;
    let hoLayer = null;
    function hoBubble(av, i) {
        const r = av.getBoundingClientRect();
        if (!r.width) return;
        const R = r.width / 2, cx = r.left + R, cy = r.top + R;
        /* from the sides of the blob, a different spot each time */
        const ang = [-14, -166, -48][i] + (Math.random() - 0.5) * 14;
        const a = ang * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a);
        const fs = Math.max(11, Math.min(19, R * (i === 2 ? 0.26 : 0.22)));
        const el = document.createElement("span");
        el.className = "ny-ho";
        el.textContent = "ho!";
        el.style.fontSize = fs + "px";
        const d0 = R * 1.04 + fs * 1.1, d1 = d0 + R * 0.42 + 10;
        el.style.left = cx + "px";
        el.style.top = cy + "px";
        hoLayer.appendChild(el);
        const tilt = ux * 9;
        const at = (d, lift, s, rot) =>
            `translate(-50%, -50%) translate(${(ux * d).toFixed(1)}px, ${(uy * d - lift).toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${s})`;
        el.animate([
            { transform: at(d0 - 6, 0, 0.55, tilt * 0.4), opacity: 0 },
            { transform: at(d0, 2, 1.08, tilt), opacity: 1, offset: 0.16 },
            { transform: at(d0 + (d1 - d0) * 0.45, 8, 1, tilt), opacity: 1, offset: 0.55 },
            { transform: at(d1, 22, 0.94, tilt * 1.3), opacity: 0 },
        ], { duration: 1250, easing: "cubic-bezier(0.2, 0.7, 0.3, 1)", fill: "both" })
            .finished.then(() => el.remove(), () => el.remove());
    }
    let hoT = [];
    function hoHoHo(p) {
        const h = p.querySelector(".ny-hat");
        const av = p.querySelector(".participant-avatar");
        if (!h || !av || reduced.matches) return;
        if (h._nyBusy) return;                       // let the laugh finish
        h._nyBusy = true;
        const m = hoMotionCache || (hoMotionCache = hoMotion());
        const g = h.querySelector(".ny-hat-g"), tip = h.querySelector(".ny-hat-tip");
        g.animate(m.hat, { duration: m.ms, easing: "linear" });
        tip.animate(m.tip, { duration: m.ms, easing: "linear" })
            .finished.finally(() => { h._nyBusy = false; });
        HO_KICKS.forEach((k, i) => hoT.push(setTimeout(() => { if (on) hoBubble(av, i); }, k * 1000 + 30)));
    }

    /* ======================= garland ======================= */
    /* The string is wound round the divider line by hand: a helix seen from
       the side, centred on the line, but the turns are uneven (pitch and
       radius drift turn to turn). The back half-turns are dim, the front
       ones cross over them. Bulbs sit near the crests, pointing out from the
       line at a random lean; now and then one on a front turn points at the
       viewer (foreshortened). Seeded per host: stable across resizes. */
    const BULB_COLS = ["#dea860", "#c9574a", "#5faa7a", "#8cb2d4", "#efe3c8"];
    const BULB_GLASS = "M0 1.6 C2.5 2.6 2.6 6.3 0 8.3 C-2.6 6.3 -2.5 2.6 0 1.6Z";
    const GAR_H = 28, GAR_MID = 14;
    function bulbHtml(x, y, ang, sy, bi, seed) {
        const R = k => rnd(seed * 13.7 + bi * 3.1 + k);
        const dur = (2.6 + R(1) * 2.4).toFixed(2), del = (-R(2) * 4).toFixed(2);
        return `<g transform="translate(${f2(x)} ${f2(y)}) rotate(${f1(ang)}) scale(1 ${f2(sy)})">` +
            `<g class="ny-bulb" style="--c:${BULB_COLS[bi % BULB_COLS.length]};--d:${dur}s;--dl:${del}s;--i:${bi}">` +
            `<rect class="ny-bulb-cap" x="-1.25" y="-0.2" width="2.5" height="2.3" rx="0.5"/>` +
            `<path class="ny-bulb-glass" d="${BULB_GLASS}"/></g></g>`;
    }
    function garlandSvg(w, seed) {
        const R = k => rnd(seed * 31.7 + k);
        /* crests: k even = bottom of a turn, odd = top; the wire between two
           crests is a half-cosine. Bottom → top half-turns are the front. */
        const P = 21, knots = [];
        let x = -P / 4 - R(0) * P / 2;
        for (let k = 0; x < w + P; k++) {
            const a = 2.3 * (0.72 + R(k + 1) * 0.6);
            knots.push({ x, y: GAR_MID + (k % 2 ? -a : a) });
            x += P / 2 * (0.7 + R(k + 300) * 0.6);
        }
        const seg = i => {
            const k0 = knots[i], k1 = knots[i + 1];
            const xa = Math.max(0, k0.x), xb = Math.min(w, k1.x);
            if (xb <= xa) return "";
            const yAt = xx => { const t = (xx - k0.x) / (k1.x - k0.x);
                return (k0.y + k1.y) / 2 + (k0.y - k1.y) / 2 * Math.cos(Math.PI * t); };
            let d = `M${f2(xa)} ${f2(yAt(xa))}`;
            for (let j = 1; j <= 8; j++) { const xx = xa + (xb - xa) * j / 8; d += ` L${f2(xx)} ${f2(yAt(xx))}`; }
            return d + " ";
        };
        let front = "", back = "";
        for (let i = 0; i < knots.length - 1; i++) {
            if (i % 2 === 0) front += seg(i); else back += seg(i);
        }
        /* bulbs: every 2–4 crests, so up / down no longer strictly alternate */
        let bulbs = "", facing = "", bi = 0;
        for (let k = 1 + Math.floor(R(500) * 2); k < knots.length - 1; k += 2 + Math.floor(R(600 + k) * 2.6)) {
            const kn = knots[k], up = k % 2 === 1;
            const bx = kn.x + (R(700 + k) - 0.5) * 3;
            if (bx < 5 || bx > w - 5) continue;
            if (R(800 + k) < 0.2) {
                /* mid-way along the front half-turn next to this crest
                   (front = from a bottom crest, even k), pointing at us */
                const a0 = knots[up ? k - 1 : k], a1 = knots[up ? k : k + 1];
                const fx = (a0.x + a1.x) / 2;
                if (fx < 5 || fx > w - 5) continue;
                const side = R(900 + k) < 0.5 ? -1 : 1;
                facing += bulbHtml(fx, (a0.y + a1.y) / 2, side * (35 + R(950 + k) * 40), 0.55 + R(990 + k) * 0.15, bi++, seed);
                continue;
            }
            const lean = (R(1000 + k) < 0.5 ? -1 : 1) * (8 + R(1100 + k) * 34);
            bulbs += bulbHtml(bx, kn.y, (up ? 180 : 0) + lean, 0.88 + R(1200 + k) * 0.22, bi++, seed);
        }
        return `<svg class="ny-garland" viewBox="0 0 ${w} ${GAR_H}" width="${w}" height="${GAR_H}" aria-hidden="true">` +
            `<path class="ny-wire is-back" d="${back}"/>${bulbs}<path class="ny-wire" d="${front}"/>${facing}</svg>`;
    }
    const GARLAND_HOSTS = ".chat-header, .settings-header, .cat-modal-header, .app-modal-header, .announce";
    const garRO = new ResizeObserver(entries => entries.forEach(e => paintGarland(e.target)));
    function paintGarland(host) {
        if (!on || !host.isConnected) return;
        const w = Math.round(host.offsetWidth) - 16;
        if (w < 40) return;
        if (host._nyGarW === w && host.querySelector(":scope > .ny-garland")) return;
        host._nyGarW = w;
        host._nySeed = host._nySeed || 1 + Math.floor(Math.random() * 1000);
        host.querySelector(":scope > .ny-garland")?.remove();
        anchor(host);
        host.insertAdjacentHTML("beforeend", garlandSvg(w, host._nySeed));
        /* the svg's middle line sits exactly on the header's bottom border
           (absolute bottom:0 is the border's top edge) */
        const bw = parseFloat(getComputedStyle(host).borderBottomWidth) || 0;
        host.lastElementChild.style.bottom = -(GAR_H - GAR_MID + bw / 2) + "px";
        host.classList.add("ny-lit");
    }
    function scanGarlands() {
        if (!on) return;
        document.querySelectorAll(GARLAND_HOSTS).forEach(h => {
            if (h._nyGarObs) return;
            h._nyGarObs = true;
            garRO.observe(h);
            paintGarland(h);
        });
    }
    function clearGarlands() {
        document.querySelectorAll(".ny-garland").forEach(g => g.remove());
        document.querySelectorAll(".ny-lit").forEach(h => {
            h.classList.remove("ny-lit"); h._nyGarW = 0; h._nyGarObs = false; garRO.unobserve(h); unanchor(h);
        });
    }
    let waveT = 0;
    function garlandWave(all) {
        if (!on) return;
        const gs = all ? document.querySelectorAll(".ny-garland") : document.querySelectorAll(".chat-header .ny-garland");
        gs.forEach(g => { g.classList.remove("is-wave"); void g.getBoundingClientRect(); g.classList.add("is-wave"); });
        clearTimeout(waveT);
        waveT = setTimeout(() => gs.forEach(g => g.classList.remove("is-wave")), 2400);
    }

    /* ======================= chat eggs ======================= */
    /* ru + en, typed loosely: «с новым годом», «с НГ!!», «с наступающим»,
       «с новым 2027», «happy new year», «hny», «happy 2027», «с рождеством»,
       «merry christmas», «merry xmas» */
    const NY_RE = new RegExp([
        "с\\s*нов(ым|ым\\s*год\\S*|ым\\s*20\\d\\d)", "с\\s*нг(?![a-zа-яё])", "с\\s*наступающ",
        "нов(ым|ого)\\s*год", "с\\s*рождеств", "с\\s*праздник\\S*\\s*нов",
        "happy\\s*new\\s*year", "happy\\s*ny(?![a-z])", "(^|[^a-z])hny(?![a-z])", "happy\\s*20\\d\\d",
        "new\\s*year", "merry\\s*(christmas|xmas|x-mas)",
    ].join("|"), "i");
    const DEV_RE = /^\s*dev2027\s*$/i;
    let lastEggAt = 0;
    function onChatMessage(node) {
        garlandWave();
        const text = node.querySelector(".chat-msg-body")?.textContent || "";
        if (on && node.classList.contains("chat-msg-self") && DEV_RE.test(text)) { newYearMoment(true); return; }
        const now = Date.now();
        if (!on || now - lastEggAt < 4000) return;
        if (NY_RE.test(text)) { lastEggAt = now; fireworks(8); }
    }

    /* ======================= countdown & midnight ======================= */
    let cdEl = null;
    function countdown() {
        const d = new Date();
        const eve = d.getMonth() === 11 && d.getDate() === 31 && d.getHours() === 23;
        const footer = document.querySelector(".footer-meta");
        if (!on || !eve || !footer) { cdEl?.remove(); cdEl = null; return; }
        if (!cdEl) {
            cdEl = document.createElement("span");
            cdEl.className = "ny-countdown";
            footer.prepend(cdEl);
        }
        const left = 3600 - d.getMinutes() * 60 - d.getSeconds();
        const t = String(Math.floor(left / 60)).padStart(2, "0") + ":" + String(left % 60).padStart(2, "0");
        const yr = d.getFullYear() + 1;
        cdEl.textContent = isRu() ? `до ${yr} · ${t}` : `${yr} in ${t}`;
        cdEl.classList.toggle("is-last", left <= 10);
    }
    let firedYear = +store.get("void:ny-fired") || 0;
    function checkMidnight() {
        countdown();
        if (!on) return;
        const d = new Date();
        if (d.getMonth() === 0 && d.getDate() === 1 && d.getHours() === 0 && d.getMinutes() < 2 &&
            firedYear !== d.getFullYear()) {
            firedYear = d.getFullYear();
            store.set("void:ny-fired", String(firedYear));
            newYearMoment(false);
        }
    }

    /* ======================= the new-year moment ======================= */
    /* ~17s: a volley of fireworks, the interface dims, the year is written
       across the screen stroke by stroke (a pen, not a fade), a quiet hold,
       the finale, the year and the dim fade away; then the letter banner.
       The canvas rises over the dim (html.ny-moment), so the sky stays lit. */
    /* Digits on a 60×100 cell, baseline y=100: one pen stroke each (two for
       4 and 5), drawn in order. */
    const DIGITS = {
        0: ["M34 4 C14 4 4 30 4 54 C4 80 16 98 32 98 C50 98 58 74 58 48 C58 22 48 4 32 4 C26 4 22 8 19 13"],
        1: ["M12 24 C22 18 32 10 40 2 C36 34 32 66 30 98"],
        2: ["M7 26 C9 10 23 2 35 3 C50 4 57 17 53 31 C48 47 28 66 5 96 C22 91 40 95 58 92"],
        3: ["M8 16 C16 4 44 0 50 16 C54 30 40 42 26 46 C44 46 58 58 56 74 C54 94 30 102 6 88"],
        4: ["M40 4 C30 26 15 48 4 66 C22 64 42 64 60 62", "M47 30 C45 54 44 76 42 98"],
        5: ["M16 6 C14 20 12 32 10 44 C24 36 46 36 54 54 C60 72 50 96 28 98 C18 98 8 92 4 86", "M16 6 C28 5 42 4 56 3"],
        6: ["M48 6 C30 10 8 36 6 66 C4 88 18 98 32 98 C48 98 56 86 56 72 C56 56 44 48 32 48 C20 48 10 58 8 68"],
        7: ["M4 10 C18 6 44 8 58 4 C46 26 34 56 26 98"],
        8: ["M52 18 C52 6 42 2 32 2 C18 2 10 12 12 24 C14 38 30 44 34 50 C40 58 56 66 54 82 C52 96 40 100 30 100 C16 100 6 90 8 78 C10 64 26 56 32 50 C38 44 52 32 52 18"],
        9: ["M52 30 C52 14 42 4 30 4 C16 4 8 16 8 28 C8 42 20 50 32 48 C44 46 52 38 52 30 C52 54 46 80 34 98"],
    };
    function yearSvg(year) {
        const ds = String(year).split(""), CELL = 74;
        const w = ds.length * CELL - 14 + 24;
        let paths = "";
        ds.forEach((d, i) => (DIGITS[d] || []).forEach(p => {
            paths += `<path transform="translate(${12 + i * CELL} 6)" d="${p}"/>`;
        }));
        const svg = (cls, id, stops) => `<svg class="${cls}" viewBox="0 0 ${w} 112" aria-hidden="true">` +
            `<defs><linearGradient id="${id}" x1="0" y1="0" x2="${w}" y2="0" gradientUnits="userSpaceOnUse">` +
            stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("") +
            `</linearGradient></defs><g transform="skewX(-9) translate(9 0)" stroke="url(#${id})">${paths}</g></svg>`;
        /* A neon sign in three layers: the tube (the ink, written stroke by
           stroke — cheap plain strokes), a tight glow and a wide halo. The
           glows are static copies blurred by css once; only opacities
           animate. An animated svg blur re-filters the whole screen every
           frame and froze the first half of the writing. */
        const TUBE = [[0, "#fbf3e2"], [0.55, "#fffaf0"], [1, "#f3cf94"]];
        const GAS = [[0, "#f6c779"], [0.55, "#ffd892"], [1, "#f0a040"]];
        const HALO = [[0, "#e9a54c"], [0.55, "#f2b45a"], [1, "#e0822a"]];
        return `<div class="ny-year"><div class="ny-year-neon">${svg("ny-year-halo", "nyYearHalo", HALO)}` +
            `${svg("ny-year-glow", "nyYearGlow", GAS)}</div>${svg("ny-year-ink", "nyYearInk", TUBE)}</div>`;
    }
    /* the pen: each stroke's length is drawn at a steady hand speed, with a
       breath between strokes */
    function writeYear(svg) {
        let t = 0;
        svg.querySelectorAll(".ny-year-ink path").forEach(p => {
            const len = Math.ceil(p.getTotalLength()) + 1;
            const dur = Math.max(420, len * 3.6);
            p.style.strokeDasharray = `${len} ${len}`;
            p.style.strokeDashoffset = String(len);
            const a = p.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }],
                { duration: dur, delay: t, easing: "cubic-bezier(0.45, 0.05, 0.4, 1)", fill: "forwards" });
            /* the dash trick leaves hairline slivers on a finished stroke: drop it */
            a.onfinish = () => { p.style.strokeDasharray = ""; p.style.strokeDashoffset = ""; a.cancel(); };
            t += dur + 140;
        });
        later(t, () => svg.classList.add("is-lit"));
        return t;
    }
    let momentEl = null;
    const momentT = [];
    const later = (ms, fn) => momentT.push(setTimeout(fn, ms));
    function newYearMoment(dev) {
        if (momentEl || !on) return;
        const app = document.getElementById("app");
        if (!app) return;
        const d = new Date();
        const year = d.getFullYear() + (d.getMonth() === 11 ? 1 : 0);
        const calm = reduced.matches;

        momentEl = document.createElement("div");
        momentEl.className = "ny-moment";
        momentEl.setAttribute("aria-hidden", "true");
        momentEl.innerHTML = yearSvg(year);
        app.appendChild(momentEl);
        root.classList.add("ny-moment-on");
        flashRings();
        const svg = momentEl.firstElementChild;
        if (calm) svg.classList.add("is-lit");

        if (!calm) volley(14, 0, 300, 1, 0.1, 0.34);
        later(calm ? 0 : 1600, () => momentEl?.classList.add("is-dim"));
        later(calm ? 300 : 2600, () => {
            if (!momentEl) return;
            svg.classList.add("is-on");
            if (calm) return;
            const drawn = writeYear(svg);
            volley(4, 1200, 900, 0.9, 0.08, 0.2);
            /* finale once the year is written and has stood a moment */
            later(drawn + 2400, () => volley(18, 0, 170, 1.3, 0.06, 0.4));
            later(drawn + 6200, endMoment);
        });
        if (calm) later(6000, endMoment);
        function endMoment() {
            if (!momentEl) return;
            momentEl.classList.remove("is-dim");
            momentEl.classList.add("is-out");
            const el = momentEl;
            later(1900, () => {
                el.remove();
                if (momentEl === el) momentEl = null;
                root.classList.remove("ny-moment-on");
                showLetter(year, dev);
            });
        }
    }
    function stopMoment() {
        momentT.forEach(clearTimeout); momentT.length = 0;
        momentEl?.remove(); momentEl = null;
        root.classList.remove("ny-moment-on");
    }

    /* ======================= the developer's letter ======================= */
    /* A long announcement (js/announce.js) made on the client: after the
       moment, and for a week after new year for whoever missed midnight.
       Shown once per year per browser; the dev run (dev2027) marks nothing. */
    /* TODO before jan 1: the letter itself (paragraphs; ru and en). */
    /* The developer's letter (paragraphs). null = not written yet: then the
       moment ends without a banner for everyone, and only the dev test
       (dev2027) shows a stub, so a release can never ship the stub to users. */
    const LETTER = {
        ru: [
            "void создавался как прикол, его прототип был собран за ночь. я делал его для себя и пары друзей, и честно не мог ждать, что это превратится во что-то настолько большое",
            "но друзья звали своих друзей, те своих, проект обрастал новыми фичами, и в результате этот год void заканчивает с более чем тысячью активных пользователей",
            "и теперь он уже держится на вас - на каждом, кто проводит вечера в комнатах, зовет своих друзей и сообщает о багах\nспасибо вам! дальше - только больше и лучше",
            "в новом году я желаю вам, чтобы было с кем созвониться и о чем поговорить. а близкие были рядом, хотя бы по голосу",
            "увидимся!",
        ],
        en: [
            "void started as a joke, the prototype was put together in one night. i made it for myself and a couple of friends, and honestly couldn't have expected it to turn into something this big",
            "but friends invited their friends, they invited theirs, the project kept growing new features, and in the end void finishes this year with more than a thousand active users",
            "and now it runs on you - everyone who spends evenings in the rooms, invites their friends and reports bugs\nthank you! from here on, only bigger and better",
            "in the new year i wish you people to call and things to talk about. and the people you love close, even if only by voice",
            "see you!",
        ],
    };
    const LETTER_STUB = { ru: ["тут будет письмо."], en: ["a letter will be here."] };
    function showLetter(year, dev) {
        const A = window.VoidAnnounce;
        const letter = LETTER || (dev ? LETTER_STUB : null);
        if (!A || !on || !letter) return;
        const ru = isRu();
        A.show({
            id: "ny-" + year,
            kind: "long",
            title: ru ? "поздравление от разработчика" : "a note from the developer",
            modalTitle: ru ? "с новым годом" : "happy new year",
            text: (ru ? letter.ru : letter.en).join("\n\n") + "\n\n— jettsba",
            exp: new Date(year, 0, 8).getTime(),
        }, { dev });
    }

    /* ======================= mode & switch ======================= */
    function setMode(next) {
        if (next === mode) return;
        mode = next;
        scanCaps();
        wake();
    }

    function apply() {
        const next = wantOn();
        if (next === on) return;
        on = next;
        root.classList.toggle("ny-on", on);
        if (on) { prewarm(); scanCaps(); scanGarlands(); scanHats(); }
        else {
            clearCaps(); clearGarlands(); stopMoment();
            document.querySelectorAll(".ny-hat").forEach(h => h.remove());
            hoT.forEach(clearTimeout); hoT = [];
            hoLayer?.replaceChildren();
            cdEl?.remove(); cdEl = null;
            fwTimers.forEach(clearTimeout); fwTimers.length = 0;
            if (hasDrift()) melting = 0.001;
        }
        wake();
    }

    function init() {
        const app = document.getElementById("app");
        if (!app) return;
        root.classList.toggle("ny-hats", T.inPhase(ID, "hats"));
        app.insertBefore(cv, document.getElementById("chatPanel") || null);
        app.insertBefore(fcv, document.getElementById("chatPanel") || null);
        hoLayer = document.createElement("div");
        hoLayer.className = "ny-ho-layer";
        hoLayer.setAttribute("aria-hidden", "true");
        app.insertBefore(hoLayer, document.getElementById("chatPanel") || null);
        resize();
        window.addEventListener("resize", () => { resize(); wake(); if (on) scanCaps(); });
        document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
        document.addEventListener("void:theme-changed", apply);
        document.addEventListener("transitionrun", capTransition, true);
        document.addEventListener("transitionend", capTransition, true);
        document.addEventListener("transitioncancel", capTransition, true);

        mode = app.dataset.mode || "entry";
        new MutationObserver(() => setMode(app.dataset.mode || "entry"))
            .observe(app, { attributes: true, attributeFilter: ["data-mode"] });

        apply();
        /* jan 1–7: whoever missed midnight still gets the letter, once */
        const d0 = new Date();
        if (d0.getMonth() === 0 && d0.getDate() <= 7) setTimeout(() => showLetter(d0.getFullYear(), false), 2500);

        const parts = document.getElementById("participants");
        if (parts) {
            new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => {
                if (n.nodeType === 1 && n.classList.contains("participant")) hatify(n);
            }))).observe(parts, { childList: true });
            // own ring has no click of its own: ho! ho! ho!
            parts.addEventListener("click", e => {
                const p = e.target.closest(".participant.self");
                if (p && on) hoHoHo(p);
            });
        }

        const msgs = document.getElementById("chatMessages");
        if (msgs) {
            new MutationObserver(ms => {
                for (const m of ms) for (const n of m.addedNodes) {
                    if (n.nodeType === 1 && n.classList.contains("chat-msg")) { onChatMessage(n); return; }
                }
            }).observe(msgs, { childList: true });
        }

        /* settings, category modals and app modals come and go (and a modal
           swaps its card in place): rescan once per frame on DOM changes,
           ignoring our own svg inserts */
        let scanRaf = 0;
        const ours = n => n.nodeType !== 1 || n.classList.contains("ny-cap") || n.classList.contains("ny-cap-box") ||
            n.classList.contains("ny-garland") || n.classList.contains("ny-ho") || n.classList.contains("ny-hat") ||
            n.classList.contains("ny-moment");
        new MutationObserver(ms => {
            if (!on || scanRaf) return;
            if (!ms.some(m => [...m.addedNodes, ...m.removedNodes].some(n => !ours(n)))) return;
            scanRaf = requestAnimationFrame(() => { scanRaf = 0; scanCaps(); scanGarlands(); });
        }).observe(document.body, { childList: true, subtree: true });

        setInterval(checkMidnight, 1000);
        /* an app left open across days: hats come on dec 15, the theme
           leaves when its window ends (wantOn reads the date each time) */
        setInterval(() => {
            const hats = T.inPhase(ID, "hats");
            if (hats !== root.classList.contains("ny-hats")) {
                root.classList.toggle("ny-hats", hats);
                if (on && hats) scanHats();
            }
            apply();
        }, 60000);
    }

    /* tick(sec): dev fast-forward for screenshots in a throttled tab */
    function tick(sec) {
        for (let t = 0; t < sec; t += 1 / 60) step(1 / 60);
        draw();
    }
    window.VoidSeason = { fireworks, wave: garlandWave, tick, apply, moment: () => newYearMoment(true), ho: () => {
        const p = document.querySelector("#participants .participant.self");
        if (p) hoHoHo(p);
    } };

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
})();
