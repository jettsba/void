/* ============================================================================
void – landing behaviors
   ============================================================================ */

/* ----------------------------------------------------------------------------
   Smooth inertial scroll via Lenis (loaded from CDN in <head>).
   Lenis is the industry-standard smooth-scroll lib used by Apple, Cuberto,
   Studio Freight et al. – handles wheel/touch/keyboard with proper momentum
   and frame-rate-independent easing. We just configure and start its rAF loop.

   Skipped on prefers-reduced-motion. Touch uses native momentum (syncTouch
   off – Lenis-smoothed touch can feel laggy vs. iOS rubber-band).
   ---------------------------------------------------------------------------- */
/* #хэш перехвачен инлайн-скриптом в <head> (до нативного фрагмент-скролла) и
   снят с URL; цель лежит в window.__voidEntrance. Здесь только плавно доезжаем.
   window.scrollTo(0,0) – страховка на случай, если браузер все же успел скакнуть. */
var __voidEntrance = window.__voidEntrance || null;
if (__voidEntrance) { try { window.scrollTo(0, 0); } catch (_) {} }

/* Apple-платформы. macOS и iOS дают инерцию скролла на уровне СИСТЕМЫ: трекпад
   и Magic Mouse шлют браузеру уже затухающий поток событий. Lenis поверх этого –
   вторая инерция: перелет цели, ватная остановка, долгий выбег после того, как
   пальцы уже убраны. Поэтому на Apple скролл отдаем системе (он там и без нас
   плавный), а плавность якорных переходов добираем нативным scrollIntoView.
   Windows/Linux не трогаем: там колесо шлет дискретные щелчки без всякой
   инерции – ее Lenis и добавляет, ради этого он тут и стоит.
   iPadOS представляется как Mac, поэтому одной проверкой закрыты обе. */
const IS_APPLE = /mac|iphone|ipad|ipod/i.test(
    (navigator.userAgentData && navigator.userAgentData.platform) ||
    navigator.platform || navigator.userAgent || ''
);

(function initLenis() {
    /* Якоря без Lenis: нативный smooth-скролл. Тот же контракт – перехватываем
       клик по #ссылке, доезжаем плавно, кладем хэш в историю. */
    function startNative() {
        document.addEventListener('click', (e) => {
            const a = e.target.closest('a[href^="#"]');
            if (!a) return;
            const id = a.getAttribute('href').slice(1);
            if (!id) return;
            const el = document.getElementById(id);
            if (!el) return;
            e.preventDefault();
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            try { history.pushState(null, '', '#' + id); } catch (_) {}
        });
        if (__voidEntrance) {
            const target = document.getElementById(__voidEntrance);
            /* Та же пауза, что и в Lenis-ветке: сначала дать увидеть верх
               страницы, потом уехать к секции. */
            if (target) setTimeout(() => {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 750);
        }
    }

    function start() {
        if (IS_APPLE) {
            startNative();
            return;
        }
        if (typeof Lenis === 'undefined') {
            /* Lenis не загрузился – но хэш уже убран и мы наверху, поэтому
               доставим юзера к секции напрямую (без анимации). */
            if (__voidEntrance) {
                const t = document.getElementById(__voidEntrance);
                if (t) t.scrollIntoView();
            }
            return;
        }
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const lenis = new Lenis({
            // lerp mode: position chases target each frame at a fixed fraction
            // of the remaining distance. Lower = floatier + longer coast.
            // 0.07 gives a clearly visible "doезжает at stop" coast without
            // dragging on; combined with a wheelMultiplier > 1, each notch
            // covers more ground so the page still feels responsive.
            lerp: 0.07,
            smoothWheel: true,
            syncTouch: false,           // touch keeps native iOS momentum
            wheelMultiplier: 1.35,      // each wheel notch covers more ground
            touchMultiplier: 1.5,
        });

        function raf(time) {
            lenis.raf(time);
            requestAnimationFrame(raf);
        }
        requestAnimationFrame(raf);

        // anchor links – route through Lenis so internal nav coasts smoothly too
        document.addEventListener('click', (e) => {
            const a = e.target.closest('a[href^="#"]');
            if (!a) return;
            const id = a.getAttribute('href').slice(1);
            if (!id) return;
            const el = document.getElementById(id);
            if (!el) return;
            e.preventDefault();
            lenis.scrollTo(el, {
                offset: 0,
                duration: 1.8,
                easing: (t) => 1 - Math.pow(1 - t, 4),  // quartic ease-out: silky landing
            });
            try { history.pushState(null, '', '#' + id); } catch (_) {}
        });

        window.__lenis = lenis;        // expose for debugging

        /* Хэш уже убран и страница наверху (captureEntrance) – теперь на глазах
           плавно доезжаем до секции. lenis immediate синхронизирует внутреннюю
           позицию Lenis с верхом перед анимацией. */
        if (__voidEntrance) {
            const target = document.getElementById(__voidEntrance);
            if (target) {
                lenis.scrollTo(0, { immediate: true });
                setTimeout(() => {
                    lenis.scrollTo(target, {
                        offset: 0,
                        duration: 2.4,
                        easing: (t) => 1 - Math.pow(1 - t, 4),  // тот же silky ease-out
                    });
                }, 750);
            }
        }
    }

    // Lenis is loaded with `defer`, so it's ready by DOMContentLoaded.
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else if (IS_APPLE || typeof Lenis !== 'undefined') {
        start();
    } else {
        window.addEventListener('load', start);
    }
})();

/* ----------------------------------------------------------------------------
   Шейдерный фон (тот же прием, что в приложении, см. public/js/background.js).

   Градиент блоба на почти черном фоне занимает 5-7 градаций яркости на полэкрана.
   В 8 битах это обязано рисоваться террасами: замер живой страницы давал плато
   шириной до двухсот пикселей. Пленка шума сверху их не лечит – она рвет границу,
   но у каждой террасы остается свое среднее, а глаз видит именно среднее.
   Лечит дизеринг ДО округления, а сделать его можно только в шейдере: в canvas 2D
   каждая заливка сразу попадает в 8-битный буфер.

   Один полноэкранный проход, без альфы/глубины/стенсила, powerPreference
   low-power – дискретную карту не будим. Нет WebGL → возвращаемся на прежний
   canvas-путь, он рабочий, просто с полосами.
   ---------------------------------------------------------------------------- */
const BG_MAX_LOBES = 8;

function initBlobGL(canvas) {
    let gl = null;
    try {
        const opts = { alpha: false, antialias: false, depth: false, stencil: false,
                       preserveDrawingBuffer: false, powerPreference: 'low-power' };
        gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    } catch (_) { return null; }
    if (!gl) return null;

    const VERT = 'attribute vec2 aPos; void main(){ gl_Position = vec4(aPos,0.0,1.0); }';
    const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform vec3  uBase;
uniform int   uCount;
uniform vec4  uLobe[${BG_MAX_LOBES}];
uniform vec3  uTint[${BG_MAX_LOBES}];
uniform vec2  uVig;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
void main() {
    vec2 fc = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < ${BG_MAX_LOBES}; i++) {
        if (i >= uCount) break;
        vec4 L = uLobe[i];
        float t = clamp(distance(fc, L.xy) / L.z, 0.0, 1.0);
        acc += uTint[i] * (pow(1.0 - t, 1.4) * L.w);
    }
    vec3 col = uBase + acc;
    vec2 q = (fc - 0.5 * uRes) / vec2(1.2 * uRes.x, 0.8 * uRes.y);
    float v = clamp((length(q) - uVig.x) / max(1.0 - uVig.x, 0.001), 0.0, 1.0);
    col *= 1.0 - uVig.y * v * v;
    /* Дизер: равномерный шум ±полградации перед округлением до 8 бит. */
    col += (hash(fc) - 0.5) / 255.0;
    gl_FragColor = vec4(col, 1.0);
}`;

    function compile(type, src) {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
        return sh;
    }
    let prog;
    try {
        prog = gl.createProgram();
        gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT));
        gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG));
        gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (_) { return null; }

    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const u = {};
    for (const n of ['uRes','uBase','uCount','uLobe','uTint','uVig']) u[n] = gl.getUniformLocation(prog, n);
    const lobes = new Float32Array(BG_MAX_LOBES * 4);
    const tints = new Float32Array(BG_MAX_LOBES * 3);
    let dpr = 1;

    let lost = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; }, { passive: false });

    return {
        get lost() { return lost; },
        resize(cssW, cssH) {
            /* Нативный dpr: дизер обязан ложиться на реальные пиксели экрана,
               при масштабировании композитор усреднил бы соседние значения. */
            dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
            canvas.width  = Math.max(1, Math.round(cssW * dpr));
            canvas.height = Math.max(1, Math.round(cssH * dpr));
            canvas.style.width  = cssW + 'px';
            canvas.style.height = cssH + 'px';
            gl.viewport(0, 0, canvas.width, canvas.height);
        },
        draw(list) {
            const n = Math.min(list.length, BG_MAX_LOBES);
            for (let i = 0; i < n; i++) {
                const L = list[i];
                lobes[i*4] = L.x * dpr; lobes[i*4+1] = L.y * dpr;
                lobes[i*4+2] = L.r * dpr; lobes[i*4+3] = L.a;
                tints[i*3] = L.tint[0]/255; tints[i*3+1] = L.tint[1]/255; tints[i*3+2] = L.tint[2]/255;
            }
            gl.uniform2f(u.uRes, canvas.width, canvas.height);
            gl.uniform3f(u.uBase, 10/255, 10/255, 11/255);
            gl.uniform1i(u.uCount, n);
            gl.uniform2f(u.uVig, 0.40, 0.55);
            gl.uniform4fv(u.uLobe, lobes);
            gl.uniform3fv(u.uTint, tints);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
    };
}

(function () {
    /* -------------------------------------------------- deep-field blobs
       Тот же прием, что и в app/public/js/background.js:
       - 4 пятна с легкими холодными/теплыми тонами;
       - `globalCompositeOperation = 'lighter'` – пересечения просто светлеют,
         не дают видимых границ;
       - многостоповый eased градиент – без изломов наклона и mach band.
       Слой лежит ПОД bgCanvas (звезды) – DOM-порядок задает стопку. */
    const blob = document.getElementById('bgBlobs');
    /* На мобильном blob'ы убираем: они мелко дергаются (URL-бар то появляется,
       то прячется → resize → reseed → прыжок) и выглядят криво на узком экране. */
    const blobMobile = window.matchMedia('(max-width: 760px)').matches
        || window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    if (blob && blobMobile) {
        blob.style.display = 'none';
    } else if (blob) {
        /* Сначала пробуем шейдер (он единственный умеет дизер до округления),
           и только если WebGL нет – обычный 2D-контекст. Контекст у canvas
           берется один раз и навсегда, поэтому порядок именно такой. */
        const bgl = initBlobGL(blob);
        if (bgl) document.documentElement.dataset.bgGl = '1';
        const bctx = bgl ? null : blob.getContext('2d');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const TINTS = [
            [200, 205, 220],
            [205, 195, 180],
            [185, 195, 210],
            [220, 220, 224],
        ];
        let BW = 0, BH = 0;
        let blobs = [];
        /* prefers-reduced-motion: рендерим blob'ы статично (один кадр), без
           рАФ-цикла. Юзеры с включенной настройкой "уменьшить движение" в
           OS видят фон, но без анимации – vestibular-safe. */
        const blobReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        function bfit() {
            BW = document.documentElement.clientWidth  || window.innerWidth  || 0;
            BH = document.documentElement.clientHeight || window.innerHeight || 0;
            if (bgl) { bgl.resize(BW, BH); return; }
            blob.width  = Math.max(1, Math.round(BW * dpr));
            blob.height = Math.max(1, Math.round(BH * dpr));
            blob.style.width  = BW + 'px';
            blob.style.height = BH + 'px';
            bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        function bseed() {
            blobs = [];
            for (let i = 0; i < 4; i++) {
                blobs.push({
                    x: Math.random() * BW,
                    y: Math.random() * BH,
                    r: 320 + Math.random() * 280,
                    vx: (Math.random() - 0.5) * 0.05,
                    vy: (Math.random() - 0.5) * 0.05,
                    a: 0.022 + Math.random() * 0.014,
                    tint: TINTS[i % TINTS.length],
                });
            }
        }
        bfit(); bseed();
        /* Под reduced-motion – на resize только перерисовать (без анимации). */
        window.addEventListener('resize', () => { bfit(); bseed(); if (blobReducedMotion) bpaint(); });

        function bdrift() {
            if (blobReducedMotion) return;
            for (const b of blobs) {
                b.x += b.vx; b.y += b.vy;
                if (b.x < -b.r) b.x = BW + b.r;
                if (b.x > BW + b.r) b.x = -b.r;
                if (b.y < -b.r) b.y = BH + b.r;
                if (b.y > BH + b.r) b.y = -b.r;
            }
        }

        function bpaint() {
            bdrift();
            if (bgl) {
                if (!bgl.lost) bgl.draw(blobs);
                if (!blobReducedMotion) requestAnimationFrame(bpaint);
                return;
            }
            bctx.clearRect(0, 0, BW, BH);
            bctx.globalCompositeOperation = 'lighter';
            for (const b of blobs) {
                const [r, g, bl] = b.tint;
                /* 16 стопов с плавным falloff вместо четырех. Между стопами
                   браузер интерполирует линейно → на каждом стопе излом наклона,
                   а на градиенте в пол-экрана шириной и всего в 5-6 градаций
                   яркости излом читается как кольцо. Показатель 1.4 повторяет
                   прежнюю кривую (0.65^1.4 ≈ 0.55, 0.3^1.4 ≈ 0.19): вид тот же,
                   изломов нет. Синхронно с public/js/background.js. */
                const grad = bctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
                for (let i = 0; i <= 16; i++) {
                    const t = i / 16;
                    const k = Math.pow(1 - t, 1.4);
                    grad.addColorStop(t, `rgba(${r},${g},${bl},${(b.a * k).toFixed(4)})`);
                }
                bctx.fillStyle = grad;
                bctx.beginPath();
                bctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
                bctx.fill();
            }
            bctx.globalCompositeOperation = 'source-over';
            if (!blobReducedMotion) requestAnimationFrame(bpaint);
        }
        requestAnimationFrame(bpaint);
    }

    /* -------------------------------------------------- ambient background */
    const bg = document.getElementById('bgCanvas');
    if (bg) {
        const ctx = bg.getContext('2d');
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        let W = 0, H = 0;
        function fit() {
            // clientWidth/Height of <html> matches what `inset: 0` covers
            // (excludes scrollbar) – keeps buffer aligned with the layout
            // viewport. We ALSO explicitly set CSS style.width/height in CSS
            // pixels – without that, canvas (a replaced element) renders at its
            // intrinsic size = bufferWidth, which differs from the viewport at
            // dpr != 1, causing star positions to drift right/down at dpr>1 and
            // left/up at dpr<1. (Same fix lives in intro.js – see comments there.)
            W = document.documentElement.clientWidth  || window.innerWidth  || 0;
            H = document.documentElement.clientHeight || window.innerHeight || 0;
            bg.width  = Math.max(1, Math.round(W * dpr));
            bg.height = Math.max(1, Math.round(H * dpr));
            bg.style.width  = W + 'px';
            bg.style.height = H + 'px';
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        fit();
        window.addEventListener('resize', fit);

        const N = Math.min(70, Math.max(28, Math.floor((W * H) / 28000)));
        const stars = [];
        for (let i = 0; i < N; i++) {
            stars.push({
                x: Math.random() * W,
                y: Math.random() * H,
                z: 0.3 + Math.random() * 0.7,
                r: 0.4 + Math.random() * 1.2,
                tw: Math.random() * Math.PI * 2,
            });
        }

        const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        let t0 = performance.now();
        function tick(t) {
            const dt = Math.min(0.05, (t - t0) / 1000);
            t0 = t;
            ctx.clearRect(0, 0, W, H);
            for (const s of stars) {
                if (!prefersReducedMotion) {
                    s.y += dt * 6 * s.z;
                    s.tw += dt * 0.6 * s.z;
                    if (s.y > H + 4) { s.y = -4; s.x = Math.random() * W; }
                }
                const tw = (Math.sin(s.tw) + 1) / 2;
                const a = (0.18 + 0.35 * tw) * s.z;
                ctx.beginPath();
                ctx.fillStyle = `rgba(230, 230, 232, ${a})`;
                ctx.shadowColor = `rgba(255,255,255,${a * 0.6})`;
                ctx.shadowBlur = 3 * s.z;
                ctx.arc(s.x, s.y, s.r * s.z, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.shadowBlur = 0;
            requestAnimationFrame(tick);
        }
        requestAnimationFrame((t) => { t0 = t; tick(t); });
    }

    /* -------------------------------------------------- header scroll state +
       hero scroll-fade. parallax via transform would fight the .reveal
       transition (which also owns `transform`), so we only modulate opacity
       – that composes cleanly and never causes a "snap back" flicker.
       all writes batched in rAF to avoid layout thrash. */
    const brandLock  = document.getElementById('brandLockup');
    const brandSlot  = document.getElementById('brandLogoSlot');
    const hero       = document.querySelector('.hero');
    const heroCopy   = document.querySelector('.hero-copy');
    const heroVis    = document.querySelector('.hero-vis');
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* reveal the "void" wordmark a short beat AFTER the intro orb lands in the
       header slot. intro.js adds `.is-ready` on brandLogoSlot when the eclipse
       is in place; we wait for that, then add `.is-revealed` on the lockup so
       the text slides out from behind the orb. */
    function scheduleBrandReveal() {
        if (!brandLock || !brandSlot) return;
        const reveal = () => setTimeout(() => brandLock.classList.add('is-revealed'), 450);
        if (brandSlot.classList.contains('is-ready')) { reveal(); return; }
        const mo = new MutationObserver(() => {
            if (brandSlot.classList.contains('is-ready')) { mo.disconnect(); reveal(); }
        });
        mo.observe(brandSlot, { attributes: true, attributeFilter: ['class'] });
    }
    scheduleBrandReveal();

    /* clicking the lockup scrolls to top (#top via Lenis). pin the wordmark
       as shown for the duration of that scroll so it doesn't blink-out when
       the cursor/finger leaves – flushScroll releases .is-pinned once y<=20.
       Safety: if already near the top (no scroll will fire) or on touch where
       :hover doesn't apply, release on a short timeout so it doesn't stick. */
    if (brandLock) {
        let pinTimer = null;
        brandLock.addEventListener('click', () => {
            brandLock.classList.add('is-pinned');
            if (pinTimer) clearTimeout(pinTimer);
            // covers: (a) already at top, no scroll happens; (b) touch devices
            // where :hover sticks after tap. 1800ms = comfortably longer than
            // the Lenis scroll-to-top from anywhere on the page.
            pinTimer = setTimeout(() => {
                brandLock.classList.remove('is-pinned');
                pinTimer = null;
            }, 1800);
        });
    }

    let scrollY = 0;
    let scrollTicking = false;
    let revealsSettled = false;
    setTimeout(() => { revealsSettled = true; }, 1400); // after reveal transitions finish

    function flushScroll() {
        scrollTicking = false;
        const y = scrollY;

        if (brandLock) {
            if (y > 20) brandLock.classList.add('is-collapsed');
            else        brandLock.classList.remove('is-collapsed');
            // .is-pinned holds the wordmark visible after a click on the lockup
            // even when the cursor leaves. Release it once we're back at the
            // top – at that point .is-collapsed is gone so the text stays shown
            // for the right reason (not collapsed) instead of the sticky one.
            if (y <= 20) brandLock.classList.remove('is-pinned');
        }

        if (prefersReducedMotion || !hero || !revealsSettled) return;
        const heroH = hero.offsetHeight || 1;
        const p = Math.max(0, Math.min(1, y / (heroH * 0.85)));
        // soft fade on hero copy + vis as you leave the section – feels like
        // the content is being absorbed into the void below.
        if (heroCopy) heroCopy.style.opacity = `${1 - p * 0.55}`;
        if (heroVis)  heroVis.style.opacity  = `${1 - p * 0.40}`;
    }

    function onScroll() {
        scrollY = window.scrollY || window.pageYOffset;
        if (!scrollTicking) {
            scrollTicking = true;
            requestAnimationFrame(flushScroll);
        }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    /* -------------------------------------------------- scroll reveals.
       Elements with [data-type="cursor"] also get a typing animation:
       a blinking caret appears first, pauses, then types the text in. */
    function triggerTyping(el) {
        /* trim() обязателен. В разметке строка лежит на своей строке с отступом,
           поэтому textContent начинается переводом строки и четырнадцатью
           пробелами и ими же заканчивается. Печатались они наравне с буквами:
           первые ~2 секунды каретка мигала на пустом месте, «набирая» отступ,
           а хвостовой пробел оставался в узле НАВСЕГДА – между текстом и
           каретка-спаном он не схлопывается (схлопывается только пробел в самом
           конце строки, а тут за ним идет инлайновый элемент). Отсюда и зазор
           после точки, и смещение всей центрированной строки влево на полпробела. */
        const text = el.textContent.trim();
        el.textContent = '';
        const textNode = document.createTextNode('');
        const cursor   = document.createElement('span');
        cursor.className = 'type-cursor';
        cursor.setAttribute('aria-hidden', 'true');
        el.appendChild(textNode);
        el.appendChild(cursor);

        const CARET_PAUSE = 850;   // cursor blinks before any character appears
        const PER_CHAR    = 145;   // typing cadence – feels deliberate, not rushed

        setTimeout(() => {
            let i = 0;
            const id = setInterval(() => {
                i++;
                textNode.data = text.slice(0, i);
                if (i >= text.length) clearInterval(id);
            }, PER_CHAR);
        }, CARET_PAUSE);
    }

    const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (e.isIntersecting) {
                e.target.classList.add('in');
                io.unobserve(e.target);
                if (e.target.dataset.type === 'cursor') triggerTyping(e.target);
                /* Drop the compositing hint once the reveal settles. Leaving
                   will-change (i.e. a permanent composite layer) on the element
                   makes Chrome fall back to the DEFAULT blue ::selection – our
                   custom grayscale highlight only paints on non-promoted layers.
                   transitionend also fires (near-instantly) under reduced motion. */
                e.target.addEventListener('transitionend', () => {
                    e.target.style.willChange = 'auto';
                }, { once: true });
            }
        }
    }, { rootMargin: '0px 0px -80px 0px', threshold: 0.05 });
    document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

    /* -------------------------------------------------- one-shot typewriter
       Distinct from triggerTyping above: no permanent caret, no lead-in pause,
       fires once when an element with [data-type-once] enters the viewport,
       then leaves the static text in place. Used on the `what` section's
       definition line – a quiet "the void writes itself" detail that the
       visitor only catches the first time. Skipped if prefers-reduced-motion
       is set (the global `transition-duration: 0.001s` rule would race the
       interval and produce visible flicker – cleaner to just no-op). */
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function triggerTypeOnce(el) {
        if (reducedMotion) return;
        /* trim() – по той же причине, что и в triggerTyping: иначе первые
           символы набора уходят на отступ из разметки. */
        const text = el.textContent.trim();
        if (!text) return;
        /* Резервируем ИТОГОВУЮ высоту до опустошения.

           Строка набирается посимвольно, растет в ширину и в какой-то момент
           переносится на вторую строку – и ровно в этот кадр все, что ниже,
           уезжало вниз на высоту строки. Выглядит как рывок страницы.

           CSS min-height (1.4em) от этого не спасает: он задан на ОДНУ строку,
           а сколько их будет – зависит от ширины окна, размера шрифта по clamp
           и длины перевода. Поэтому меряем фактическую высоту с полным текстом
           и держим ее на время набора. По окончании снимаем: текст на месте,
           высота ровно та же, зато дальше элемент снова живет по CSS и
           переживает ресайз. */
        const reserved = el.getBoundingClientRect().height;
        if (reserved > 0) el.style.minHeight = reserved + 'px';
        el.textContent = '';
        const PER_CHAR = 22;
        let i = 0;
        const id = setInterval(() => {
            i++;
            el.textContent = text.slice(0, i);
            if (i >= text.length) {
                clearInterval(id);
                el.style.minHeight = '';
            }
        }, PER_CHAR);
    }

    const typeIo = new IntersectionObserver((entries) => {
        for (const e of entries) {
            if (e.isIntersecting) {
                typeIo.unobserve(e.target);
                triggerTypeOnce(e.target);
            }
        }
    }, { rootMargin: '0px 0px -10% 0px', threshold: 0.6 });
    document.querySelectorAll('[data-type-once]').forEach((el) => typeIo.observe(el));


    /* -------------------------------------------------- howto step cycle */
    const steps = Array.from(document.querySelectorAll('.step'));
    const flowDots = {
        you:  document.querySelector('.flow-node.you'),
        peer: document.querySelector('.flow-node.peer'),
        srv:  document.querySelector('.flow-node.srv'),
    };
    const flowPath = document.getElementById('flowPath');
    let stepIdx = 0;
    let stepHover = false;

    function setStep(i) {
        stepIdx = (i + steps.length) % steps.length;
        steps.forEach((s, k) => s.classList.toggle('is-active', k === stepIdx));
        if (flowPath) {
            const state = ['create', 'share', 'talk', 'close'][stepIdx] || 'create';
            flowPath.setAttribute('data-state', state);
            if (flowDots.you)  flowDots.you.classList.toggle('lit', state === 'share' || state === 'talk');
            if (flowDots.peer) flowDots.peer.classList.toggle('lit', state === 'share' || state === 'talk');
            if (flowDots.srv)  flowDots.srv.classList.toggle('lit', state === 'share');
        }
    }
    function nextStep() { if (!stepHover) setStep(stepIdx + 1); }

    steps.forEach((s, k) => {
        s.addEventListener('mouseenter', () => { stepHover = true;  setStep(k); });
        s.addEventListener('mouseleave', () => { stepHover = false; });
        s.addEventListener('click',      () => { setStep(k); });
    });
    if (steps.length > 0) {
        setStep(0);
        setInterval(nextStep, 3600);
    }

    /* -------------------------------------------------- room peers – animated arcs */
    document.querySelectorAll('.room-peer').forEach((peer) => {
        const arc = peer.querySelector('[data-arc]');
        if (!arc) return;
        const isLive = peer.classList.contains('live');
        const isMuted = peer.classList.contains('muted');
        if (isMuted) { arc.setAttribute('stroke-dashoffset', '999'); return; }
        if (!isLive) { arc.setAttribute('stroke-dashoffset', '180'); return; }
        // animate dashoffset between two values via inline keyframe-ish loop
        const dur = 1600 + Math.random() * 1200;
        const phase = Math.random() * Math.PI * 2;
        function step() {
            const t = (performance.now() / dur) * 2 * Math.PI + phase;
            const v = 90 + (Math.sin(t) + 1) * 0.5 * 110; // 90..200
            arc.setAttribute('stroke-dashoffset', v.toFixed(1));
            requestAnimationFrame(step);
        }
        step();
    });

    /* -------------------------------------------------- screen-share cursor – click / type / erase loop */
    (function () {
        const cursor    = document.getElementById('screenCursor');
        const screenBody = document.getElementById('screenBody');
        const liveLine  = document.getElementById('liveLine');
        const liveText  = document.getElementById('liveText');
        if (!cursor || !screenBody || !liveLine || !liveText) return;

        const snippets = [
            "peer.send('hello');",
            "room.invite('jun');",
            "chat.share(file);",
            "screen.start();"
        ];

        const wait = (ms) => new Promise(r => setTimeout(r, ms));

        function moveTo(x, y, dur = 700) {
            cursor.style.transition = `transform ${dur}ms cubic-bezier(.4,.1,.3,1)`;
            cursor.style.transform  = `translate(${x}px, ${y}px)`;
            return wait(dur);
        }

        async function click() {
            cursor.classList.remove('is-clicking');
            // force reflow so the animation re-triggers
            void cursor.offsetWidth;
            cursor.classList.add('is-clicking');
            await wait(360);
            cursor.classList.remove('is-clicking');
        }

        async function typeText(text, perChar = 70) {
            liveText.textContent = '';
            for (const ch of text) {
                liveText.textContent += ch;
                // small jitter so it doesn't feel mechanical
                await wait(perChar + Math.random() * 40);
            }
        }
        async function eraseAll(perChar = 28) {
            while (liveText.textContent.length > 0) {
                liveText.textContent = liveText.textContent.slice(0, -1);
                await wait(perChar);
            }
        }

        function targetXY() {
            const br = screenBody.getBoundingClientRect();
            const lr = liveLine.getBoundingClientRect();
            const tx = (lr.left - br.left) + 36;   // a touch past the line number
            const ty = (lr.top  - br.top)  + 2;
            return { tx, ty, br };
        }

        let alive = true;
        async function loop() {
            const { br } = targetXY();
            // start at a relaxed lower-right idle position
            cursor.style.transition = 'none';
            cursor.style.transform = `translate(${br.width * 0.7}px, ${br.height * 0.72}px)`;
            await wait(700);

            let i = 0;
            while (alive) {
                const { tx, ty } = targetXY();
                await moveTo(tx, ty, 800);
                await wait(120);
                await click();
                await wait(160);

                const text = snippets[i % snippets.length];
                await typeText(text);
                await wait(1100);
                await eraseAll();
                await wait(420);

                // drift cursor away briefly before next snippet
                const { br: br2 } = targetXY();
                await moveTo(br2.width * 0.62, br2.height * 0.78, 520);
                await wait(420);
                i++;
            }
        }
        loop();
    })();

    /* -------------------------------------------------- camera – two voidiks on a call
       A small randomised "conversation": turns of talking, listener reactions
       (^^ laugh, -- ok), "ну чё там" dots before answering, glances and
       independent blinks. Every beat picks durations / reactions at random,
       so the loop never replays the same way and the two never mirror each
       other. Paused while off-screen. Reduced motion: one static frame. */
    (function initVoidiks() {
        const vis = document.querySelector('.cam-vis');
        if (!vis) return;
        const make = (side) => {
            const tile = vis.querySelector(`[data-vk="${side}"]`);
            return tile && { tile, vk: tile.querySelector('.vk') };
        };
        const A = make('a'), B = make('b');
        if (!A || !B || !A.vk || !B.vk) return;
        A.toward = 1; B.toward = -1;   // a sits left → looks right at b

        const face = (p, f) => { p.vk.dataset.face = f; };
        const look = (p, lx, ly = 0) => {
            p.vk.style.setProperty('--lx', lx);
            p.vk.style.setProperty('--ly', ly);
        };
        const talk = (p, on) => {
            p.vk.classList.toggle('is-talking', on);
            p.tile.classList.toggle('speaking', on);
        };

        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            talk(A, true); look(A, 0.5); face(B, 'happy');
            return;
        }

        let visible = false;
        const waiters = [];
        new IntersectionObserver(([e]) => {
            visible = e.isIntersecting;
            if (visible) waiters.splice(0).forEach((r) => r());
        }).observe(vis);
        const rnd = (a, b) => a + Math.random() * (b - a);
        const chance = (p) => Math.random() < p;
        const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
        const sleep = async (ms) => {
            await new Promise((r) => setTimeout(r, ms));
            while (!visible) await new Promise((r) => waiters.push(r));
        };

        // blinks run on their own clock per voidik
        const blinker = async (p) => {
            for (;;) {
                await sleep(rnd(2200, 5600));
                const f = p.vk.dataset.face;
                if (f === 'happy' || f === 'ok') continue;
                const times = chance(0.2) ? 2 : 1;
                for (let i = 0; i < times; i++) {
                    p.vk.classList.add('is-blink');
                    await new Promise((r) => setTimeout(r, 130));
                    p.vk.classList.remove('is-blink');
                    if (i < times - 1) await new Promise((r) => setTimeout(r, 160));
                }
            }
        };

        const turn = async (sp, ls) => {
            face(sp, 'idle'); face(ls, 'idle');
            look(sp, sp.toward * rnd(0.3, 0.8));
            look(ls, ls.toward);
            talk(sp, true);
            const len = rnd(1800, 3600);
            const reactAt = rnd(0.35, 0.65) * len;
            await sleep(reactAt);
            const r = pick(['happy', 'happy', 'ok', null, null]);
            if (r) {
                face(ls, r);
                const hold = rnd(900, 1500);
                await sleep(Math.min(hold, len - reactAt));
                face(ls, 'idle');
                if (hold < len - reactAt) await sleep(len - reactAt - hold);
            } else {
                if (chance(0.4)) look(sp, 0, -0.5);   // speaker glances up mid-thought
                await sleep(len - reactAt);
            }
            talk(sp, false);
            look(sp, sp.toward * 0.5);
        };

        const conversation = async () => {
            let sp = A, ls = B;
            for (;;) {
                await turn(sp, ls);
                await sleep(rnd(300, 900));
                if (chance(0.22)) {
                    // quiet moment: one looks away, the other waits
                    const p = pick([A, B]);
                    look(p, -p.toward * rnd(0.4, 1), rnd(-0.6, 0.2));
                    await sleep(rnd(1200, 2200));
                    look(p, p.toward * 0.5);
                }
                // usually the other one answers, sometimes the same one goes on
                if (chance(0.75)) [sp, ls] = [ls, sp];
                if (chance(0.3)) {
                    face(sp, 'dots'); look(sp, 0);
                    await sleep(rnd(1200, 2000));
                }
            }
        };

        look(A, 0.5); look(B, -0.5);
        blinker(A); blinker(B);
        conversation();
    })();

    /* -------------------------------------------------- year stamp */
    const y = document.getElementById('year');
    if (y) y.textContent = new Date().getFullYear();

    /* -------------------------------------------------- live app version
       Fetches /api/version (served by server.js from package.json) and writes
       it into every `.app-version` element on the page. If the fetch fails
       (no node server behind – e.g. when opened via VSCode Live Server), the
       element keeps its `data-version-fallback` text so the eyebrow doesn't
       go blank. Cached client-side for 1 hour. */
    (function injectVersion() {
        const slots = document.querySelectorAll('.app-version');
        if (slots.length === 0) return;
        fetch('/api/version', { cache: 'default' })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
                if (!data || !data.version) return;
                const text = 'v' + data.version;
                slots.forEach(el => { el.textContent = text; });
            })
            .catch(() => { /* keep data-version-fallback as-is */ });
    })();

    /* -------------------------------------------------- contributors section
       Three responsibilities:

       1. fetchContributors()  primary `/api/contributors` (server parses
                               PREMIUM_NICKNAMES at boot, filters the same
                               non-contributor nicks: jettsba / casheaterr / void).
                               Fallback: live-server / file:// has no node, so
                               we re-parse public/js/config.js client-side with
                               the identical regex. In production the API
                               always succeeds first – fallback never runs.

       2. renderMarquee()      builds <li>name + "/"-separator</li> items and
                               appends them TWICE into #contribList so the CSS
                               `translateX(-50%)` infinite-loop lands on an
                               identical item – visually seamless. Also writes
                               the count into #contribCount.

       3. startAnnouncer()     cycles 1..3 lines from #contribAnnouncer's
                               data-line-N attributes (per-locale copy lives in
                               HTML, JS stays language-agnostic). ~36ms/char
                               typewriter with 3.2s hold between lines.
                               Bails on prefers-reduced-motion – leaves the
                               first line statically visible.

       Empty list (both fetch paths failed) → section.hidden = true. A
       "people who help" block with no people reads worse than no section. */
    async function fetchContributors() {
        try {
            const r = await fetch('/api/contributors', { cache: 'default' });
            if (r.ok) {
                const data = await r.json();
                if (data && Array.isArray(data.names) && data.names.length) return data.names;
            }
        } catch (_) { /* fall through to dev parse */ }
        try {
            const r = await fetch('/public/js/config.js', { cache: 'default' });
            if (r.ok) {
                const src = await r.text();
                const block = src.match(/PREMIUM_NICKNAMES\s*=\s*new\s+Set\s*\(\s*\[([\s\S]*?)\]\s*\)/);
                if (block) {
                    return [...block[1].matchAll(/["']([^"']+)["']/g)]
                        .map(m => m[1].trim().toLowerCase())
                        .filter(Boolean)
                        .filter(n => !['casheaterr', 'jettsba', 'void'].includes(n));
                }
            }
        } catch (_) { /* both paths failed */ }
        return [];
    }

    function renderMarquee(names) {
        const list  = document.getElementById('contribList');
        const count = document.getElementById('contribCount');
        if (!list) return;
        list.innerHTML = '';
        if (count) count.textContent = String(names.length);

        // placeholder copy is locale-specific, lives on the <ul>'s
        // data-placeholder attr ("+ ваше_имя" / "+ your_name"); skipped if
        // absent so the function stays defensive about partial markup.
        const placeholder = list.dataset.placeholder || '';

        const buildItem = (name, isPlaceholder) => {
            const li  = document.createElement('li');
            const nm  = document.createElement('span');
            const sep = document.createElement('span');
            nm.className  = isPlaceholder ? 'contrib-name placeholder' : 'contrib-name';
            sep.className = 'contrib-sep';
            nm.textContent  = name;
            sep.textContent = '/';
            sep.setAttribute('aria-hidden', 'true');
            li.appendChild(nm);
            li.appendChild(sep);
            return li;
        };

        // Two passes: original + aria-hidden duplicate. The CSS animation
        // translateX(-50%) ends on the duplicate's first item – identical to
        // the original's first item, so the loop is visually seamless. The
        // placeholder slot sits at the end of each pass – "next seat in the
        // list" reads as an open invitation to contribute.
        const frag = document.createDocumentFragment();
        names.forEach((n) => frag.appendChild(buildItem(n, false)));
        if (placeholder) frag.appendChild(buildItem(placeholder, true));
        names.forEach((n) => {
            const li = buildItem(n, false);
            li.setAttribute('aria-hidden', 'true');
            frag.appendChild(li);
        });
        if (placeholder) {
            const ph = buildItem(placeholder, true);
            ph.setAttribute('aria-hidden', 'true');
            frag.appendChild(ph);
        }
        list.appendChild(frag);

        /* Перезапуск анимации после инжекта. CSS-анимация contrib-roll стартует
           на ПУСТОМ <ul> еще до прихода данных (fetch async), и к моменту вставки
           уже «уехала» по фазе с неверной шириной трека – на мобильных это
           читается как «не двигается / пусто». Сброс + reflow синхронизирует ее
           от translateX(0) с уже корректной шириной. */
        list.style.animation = 'none';
        void list.offsetWidth;
        list.style.animation = '';
    }

    function startAnnouncer() {
        const el = document.getElementById('contribAnnouncer');
        if (!el) return;
        const lines = [el.dataset.line1, el.dataset.line2, el.dataset.line3].filter(Boolean);
        if (!lines.length) return;

        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            el.textContent = lines[0];
            return;
        }

        let cancelled = false;
        let timer = null;
        const wait = (ms) => new Promise((res) => { timer = setTimeout(res, ms); });

        (async () => {
            while (!cancelled) {
                for (const line of lines) {
                    for (let i = 0; i <= line.length; i++) {
                        if (cancelled) return;
                        el.textContent = line.slice(0, i);
                        await wait(36);
                    }
                    await wait(3200);
                    if (cancelled) return;
                }
            }
        })();

        window.addEventListener('pagehide', () => {
            cancelled = true;
            if (timer) clearTimeout(timer);
        }, { once: true });
    }

    (function injectContributors() {
        const section = document.getElementById('contributors');
        if (!section) return;
        fetchContributors().then((names) => {
            if (!names.length) { section.hidden = true; return; }
            renderMarquee(names);
            startAnnouncer();
        });
    })();

})();

/* ----------------------------------------------------------------------------
   Download split-button: главная половина качает windows-installer, стрелка
   справа раскрывает меню (desktop + portable); рядом – кнопка «macos» (dmg). Загрузку триггерим из временного
   <a download>, а не через href на кнопке – поэтому браузер не показывает
   длинный github-URL в статус-баре при наведении. Меню закрывается по клику
   вне, по Esc и после выбора варианта.
   ---------------------------------------------------------------------------- */
(function initDownload() {
    function triggerDownload(url) {
        if (!url) return;
        // Клик-счетчик: шлем намерение скачать на свой бэкенд (см. lib/dl-beacon.js).
        // GitHub-счетчик отвалился – загрузки переехали на свой домен. Fire-and-forget.
        try {
            const asset = url.includes('void_installer') ? 'installer'
                        : url.includes('void_portable') ? 'portable'
                        : url.endsWith('.dmg') ? 'dmg' : null;
            if (asset && navigator.sendBeacon) {
                navigator.sendBeacon(
                    '/api/dl-hit',
                    new Blob([JSON.stringify({ asset })], { type: 'application/json' })
                );
            }
        } catch (_) {}
        // Ассеты раздаются с нашего же домена (void-room.space/dl) → download-
        // атрибут same-origin honored, файл качается, со страницы не уводит.
        const a = document.createElement('a');
        a.href = url;
        a.rel = 'noopener';
        a.download = '';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    function init() {
        const dl = document.querySelector('[data-dl]');
        if (!dl) return;
        const toggle = dl.querySelector('[data-dl-toggle]');

        const close = () => {
            dl.dataset.open = 'false';
            if (toggle) toggle.setAttribute('aria-expanded', 'false');
        };
        const open = () => {
            dl.dataset.open = 'true';
            if (toggle) toggle.setAttribute('aria-expanded', 'true');
        };

        // главная кнопка, опции меню и соседняя «macos» несут data-dl-url →
        // качают по клику
        const row = dl.closest('.actions--dl') || dl;
        row.querySelectorAll('[data-dl-url]').forEach((btn) => {
            btn.addEventListener('click', () => {
                triggerDownload(btn.dataset.dlUrl);
                close();
            });
        });

        if (toggle) {
            toggle.addEventListener('click', (e) => {
                e.stopPropagation();
                if (dl.dataset.open === 'true') close(); else open();
            });
        }

        document.addEventListener('click', (e) => {
            if (!dl.contains(e.target)) close();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') close();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

/* ----------------------------------------------------------------------------
   Antivirus explainer (ВРЕМЕННЫЙ БЛОК – до подписи сборок сертификатом).
   Модалка объясняет, почему smartscreen/defender ругаются на неподписанный exe.

   Лендинг под модалкой не скроллится, содержимое панели – скроллится.
   Страницу держим двумя замками: класс на body И lenis.stop() (Lenis крутит
   страницу своим rAF-циклом поверх нативного скролла, overflow:hidden его не
   останавливает). Панель при этом листается нативно благодаря
   [data-lenis-prevent] на ней: Lenis не трогает wheel над этим элементом и не
   делает preventDefault – без атрибута колесо над панелью умирало бы вообще.
   ---------------------------------------------------------------------------- */
(function initAntivirusModal() {
    function init() {
        const modal = document.querySelector('[data-av-modal]');
        const trigger = document.querySelector('[data-av-open]');
        if (!modal || !trigger) return;

        const panel = modal.querySelector('.av-panel');
        const closeBtn = modal.querySelector('.av-close');
        let hideTimer = null;

        const open = () => {
            if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
            modal.hidden = false;
            document.body.classList.add('av-lock');
            if (window.__lenis) window.__lenis.stop();
            // форсим reflow: без него снятие [hidden] и добавление .is-open
            // схлопнутся в один кадр и переход не проиграется
            void modal.offsetHeight;
            modal.classList.add('is-open');
            if (panel) panel.scrollTop = 0;
            if (closeBtn) closeBtn.focus();
        };

        const close = () => {
            if (modal.hidden) return;
            modal.classList.remove('is-open');
            document.body.classList.remove('av-lock');
            if (window.__lenis) window.__lenis.start();
            // [hidden] возвращаем только после фейда, иначе панель пропадет рывком
            hideTimer = setTimeout(() => {
                modal.hidden = true;
                hideTimer = null;
            }, 400);
            trigger.focus();
        };

        /* Вкладки windows / macos. Каждое открытие начинается с windows –
           большинство приходит отсюда, и так договорились. Стрелки ←/→
           переключают, как в любом tablist. */
        const tabs = Array.from(modal.querySelectorAll('[data-av-tab]'));
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
        let resizeEnd = null;
        /* Вкладки разной высоты (mac длиннее): без анимации панель прыгала
           за один кадр. Замеряем высоту до и после смены и ведем ее
           transition'ом; по окончании возвращаем auto, чтобы панель снова
           подстраивалась под окно (max-height). */
        const animateHeight = (from) => {
            if (!panel || reduceMotion.matches) return;
            const to = panel.offsetHeight;
            if (Math.abs(to - from) < 2) return;
            if (resizeEnd) resizeEnd();
            panel.style.height = `${from}px`;
            panel.classList.add('is-resizing');
            void panel.offsetHeight;           // зафиксировать стартовую высоту
            panel.style.height = `${to}px`;
            const done = (e) => {
                if (e && (e.target !== panel || e.propertyName !== 'height')) return;
                panel.removeEventListener('transitionend', done);
                panel.classList.remove('is-resizing');
                panel.style.height = '';
                resizeEnd = null;
            };
            resizeEnd = done;
            panel.addEventListener('transitionend', done);
        };
        const selectTab = (name, focus, animate = true) => {
            const fromHeight = panel ? panel.offsetHeight : 0;
            tabs.forEach((tab) => {
                const on = tab.dataset.avTab === name;
                tab.setAttribute('aria-selected', String(on));
                tab.tabIndex = on ? 0 : -1;
                if (on && focus) tab.focus();
            });
            modal.querySelectorAll('[data-av-pane]').forEach((pane) => {
                pane.hidden = pane.dataset.avPane !== name;
            });
            if (panel) panel.scrollTop = 0;
            if (animate) animateHeight(fromHeight);
        };
        tabs.forEach((tab, i) => {
            tab.addEventListener('click', () => selectTab(tab.dataset.avTab, false));
            tab.addEventListener('keydown', (e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
                selectTab(next.dataset.avTab, true);
            });
        });

        trigger.addEventListener('click', () => {
            selectTab('win', false, false);   // панель еще скрыта – анимировать нечего
            open();
        });
        modal.querySelectorAll('[data-av-close]').forEach((el) => {
            el.addEventListener('click', close);
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') close();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
