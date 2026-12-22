/* ========= ADMIN STATS ENDPOINT =========
 * Админка — HTML-дашборд с live/daily/lifetime метриками и SVG-графиком
 * за период (7/14/30/90/all дней). Живёт в корне своего поддомена admin.*
 * (прод — admin.void-room.space, локально — admin.localhost:3000); на app и
 * лендинге её маршрутов нет вовсе. Вход — своя страница с одним полем пароля
 * (ADMIN_STATS_PASSWORD; не задан — админка не работает), дальше подписанная
 * сессионная кука.
 *
 * mountAdminStats(app) — вешает middleware на express-приложение. Здесь —
 * доступ, маршруты и действия; отрисовка дашборда — lib/admin-view.js.
 */

import crypto from "node:crypto";
import { log } from "./log.js";
import { stats } from "./state.js";
import { dayKey, flushStats } from "./stats.js";
import { getClientIp } from "./security.js";
import { publishAnnounce, retractAnnounce } from "./announce.js";
import { renderStatsHtml, CONSOLE_JS, diagnoseFailure } from "./admin-view.js";

export { diagnoseFailure };

const ADMIN_STATS_PASSWORD = process.env.ADMIN_STATS_PASSWORD || "";

/**
 * Сравнивает строки за константное время — атакующий не может узнать длину
 * пароля или его префикс по разнице RTT. На разных длинах compare всё равно
 * запускается на буфере одинаковой длины, чтобы и здесь не утекало время.
 */
function safeEqualString(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const ab = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    if (ab.length !== bb.length) {
        // Холостой compare на буфере той же длины, чтобы early-return не палил
        // несоответствие длин.
        crypto.timingSafeEqual(ab, ab);
        return false;
    }
    return crypto.timingSafeEqual(ab, bb);
}

/**
 * Anti-brute-force для единственного пароля админки.
 *
 * IP-fence НЕ используем (у владельца динамический IP + VPN — allowlist его же
 * и заблокировал бы). Лок — PER-IP и проверяется ДО пароля: с адреса, который
 * начал перебирать, следующие попытки не доходят до сравнения вовсе, то есть
 * темп перебора с одного IP упирается в лок.
 *
 * Раньше лок был ГЛОБАЛЬНЫМ (чтобы ловить и распределённый перебор с ротацией
 * IP). Обратная сторона оказалась хуже: 5 неверных попыток с ЛЮБОГО адреса
 * закрывали панель для всех, включая владельца с верным паролем, и 48 запросов
 * в сутки держали её закрытой круглосуточно — слепота ровно тогда, когда идёт
 * атака. Распределённый перебор длинного случайного пароля (см. .env.example)
 * на практике недостижим, а все провалы по-прежнему пишутся в лог.
 *
 * Первые FAIL_THRESHOLD промахов — без задержки (право на опечатку). Дальше
 * блокировка с экспоненциальным ростом 30s→1m→2m→…→30m(потолок). Счётчик IP
 * сбрасывается ТОЛЬКО при успешном входе с него — медленный «trickle»-перебор
 * всё равно накопится и упрётся в лок. Состояние in-memory: рестарт = сброс.
 */
const FAIL_THRESHOLD = 5;
const LOCK_BASE_MS = 30 * 1000;
const LOCK_MAX_MS = 30 * 60 * 1000;
/* Запись IP забываем, когда лок истёк и с последнего промаха прошли сутки. */
const FAIL_MEMORY_MS = 24 * 60 * 60 * 1000;
const adminFails = new Map(); // ip -> { count, lockedUntil, lastAt }

function adminLockRemainingMs(ip) {
    const e = adminFails.get(ip);
    return e ? Math.max(0, e.lockedUntil - Date.now()) : 0;
}

function noteAdminFail(ip) {
    const now = Date.now();
    const e = adminFails.get(ip) || { count: 0, lockedUntil: 0, lastAt: 0 };
    e.count += 1;
    e.lastAt = now;
    if (e.count >= FAIL_THRESHOLD) {
        const over = e.count - FAIL_THRESHOLD; // 0,1,2,…
        e.lockedUntil = now + Math.min(LOCK_BASE_MS * 2 ** over, LOCK_MAX_MS);
    }
    adminFails.set(ip, e);
    return e.count;
}

function noteAdminSuccess(ip) {
    adminFails.delete(ip);
}

setInterval(() => {
    const now = Date.now();
    for (const [ip, e] of adminFails) {
        if (e.lockedUntil <= now && now - e.lastAt > FAIL_MEMORY_MS) adminFails.delete(ip);
    }
}, 60 * 60 * 1000).unref?.();

/**
 * Админка отвечает только на поддомене admin.* — по Host, который Caddy
 * пробрасывает как есть. Подделать Host у чужого домена бессмысленно: в ответ
 * всё равно та же страница входа.
 */
function isAdminHost(req) {
    const host = String((req.headers && req.headers.host) || "").toLowerCase().replace(/:\d+$/, "");
    return host.startsWith("admin.");
}

/**
 * Сессия — кука `<exp>.<hmac(пароль, exp)>`: на сервере ничего не храним, а
 * смена пароля разом гасит все выданные сессии. HttpOnly + SameSite=Strict:
 * скрипты её не видят, на запросы с чужих сайтов браузер её не прикладывает.
 * Без Domain — кука живёт только на admin.*, на app её нет.
 */
const SESSION_COOKIE = "void_admin";
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function sessionSig(exp) {
    return crypto.createHmac("sha256", ADMIN_STATS_PASSWORD).update(`session|${exp}`).digest("hex");
}

function issueSession(req, res) {
    const exp = Date.now() + SESSION_TTL_MS;
    /* Secure только за HTTPS (прод за Caddy). Локально admin.localhost по http. */
    const secure = req.secure || req.headers["x-forwarded-proto"] === "https";
    res.set("Set-Cookie", `${SESSION_COOKIE}=${exp}.${sessionSig(exp)}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`);
}

function hasSession(req) {
    const raw = String(req.headers.cookie || "");
    const m = raw.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=(\\d+)\\.([0-9a-f]{64})(?:;|$)`));
    if (!m) return false;
    const exp = Number(m[1]);
    if (!(exp > Date.now())) return false;
    return safeEqualString(m[2], sessionSig(m[1]));
}

function sendDisabled(res) {
    res.status(503).type("text/plain").send("admin disabled — set ADMIN_STATS_PASSWORD env var");
}

/**
 * Вход. Лок IP проверяется ДО пароля (иначе он не ограничивал бы темп
 * перебора). Наружу никаких различий: неверный пароль и лок для страницы
 * выглядят одинаково — введённое просто тихо исчезает. Страница шлёт пароль
 * fetch'ем с X-Gate: 1 и получает голый статус; без JS (форма) — та же
 * страница входа заново.
 */
function handleLogin(req, res) {
    const viaGate = req.headers["x-gate"] === "1";
    const deny = (code) => {
        if (viaGate) res.status(code).end();
        else res.status(code).type("text/html; charset=utf-8").send(renderLoginHtml());
    };

    const ip = getClientIp(req);
    const lockMs = adminLockRemainingMs(ip);
    if (lockMs > 0) {
        const sec = Math.ceil(lockMs / 1000);
        log.warn("security", "adminstats locked (brute-force backoff)", { ip, retryAfterSec: sec });
        res.set("Retry-After", String(sec));
        deny(429);
        return;
    }

    const body = req.body || {};
    const pass = typeof body.p === "string" ? body.p : "";
    if (!safeEqualString(pass, ADMIN_STATS_PASSWORD)) {
        const fails = noteAdminFail(ip);
        /* Логируем все провалы — без этого никто не заметит перебор.
           Слои: timing-safe сравнение + эскалирующий per-IP лок + лог. */
        log.warn("security", "adminstats auth failed", {
            ip,
            ua: req.headers["user-agent"] || "",
            fails
        });
        deny(401);
        return;
    }

    noteAdminSuccess(ip);
    log.info("security", "adminstats login", { ip });
    issueSession(req, res);
    if (viaGate) res.status(204).end();
    else res.redirect(303, "/");
}

/**
 * Фавикон админки: кольцо void с точкой в центре — отличить вкладку от приложения.
 * Safari на macOS подкладывает плашку под тёмный квадрат (и под тёмное кольцо),
 * поэтому ему — голое белое кольцо, остальным — кольцо на графитовой плитке.
 */
const ICON_RING = `<defs><filter id="g" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6"/></filter></defs>
<circle cx="32" cy="32" r="19" fill="none" stroke="#fff" stroke-width="6" opacity=".55" filter="url(#g)"/>
<circle cx="32" cy="32" r="19" fill="none" stroke="#fff" stroke-width="4"/>
<circle cx="32" cy="32" r="4.2" fill="#fff"/>`;
function adminIcon(ua) {
    const macSafari = /Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR/.test(ua);
    const tile = macSafari ? "" : `<rect width="64" height="64" rx="14" fill="#0a0a0b"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${tile}${ICON_RING}</svg>`;
}

/**
 * Скрипт страницы входа — отдельным файлом (/gate.js), чтобы CSP админки
 * обходилась без 'unsafe-inline' для скриптов. Сам input невидим: точки и
 * каретку рисуем сами (у нативной каретки ни формы, ни мигания не настроить).
 * Неверный пароль — точки гаснут и поле молча очищается, без сигнала.
 */
const GATE_JS = `(() => {
    const body = document.body;
    const ring = document.querySelector(".ring");
    const form = document.querySelector("form");
    const input = form.querySelector("input");
    const dots = document.querySelector(".dots");
    let busy = false;

    /* точки — отдельные кружки: новая проявляется, лишние убираются */
    const render = () => {
        const n = input.value.length;
        while (dots.children.length > n) dots.lastElementChild.remove();
        while (dots.children.length < n) dots.appendChild(document.createElement("i"));
    };
    input.addEventListener("input", render);

    /* Сначала только кольцо. Клик по нему — кольцо отходит вверх, под ним
       прорисовывается линия поля, фокус в поле. Esc на пустом поле — назад. */
    const open = () => {
        if (body.classList.contains("is-open")) { input.focus(); return; }
        body.classList.add("is-open");
        input.focus();
    };
    const close = () => {
        if (busy) return;
        body.classList.remove("is-open");
        input.value = "";
        render();
        input.blur();
    };
    ring.addEventListener("click", open);
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !input.value) close();
        else if (!body.classList.contains("is-open") && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); open(); }
    });
    document.addEventListener("pointerdown", (e) => {
        if (body.classList.contains("is-open") && e.target !== input && e.target !== ring) setTimeout(() => input.focus(), 0);
    });

    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (busy || !input.value) return;
        busy = true;
        let ok = false;
        try {
            const r = await fetch("/login", {
                method: "POST",
                headers: { "X-Gate": "1" },
                body: new URLSearchParams({ p: input.value }),
                credentials: "same-origin"
            });
            ok = r.status === 204;
        } catch (_) {}
        if (ok) {
            input.blur();
            body.classList.add("is-in");
            setTimeout(() => location.replace("/"), 2600);
            return;
        }
        dots.classList.add("is-fading");
        setTimeout(() => {
            input.value = "";
            render();
            dots.classList.remove("is-fading");
            busy = false;
            input.focus();
        }, 420);
    });
})();
`;

/**
 * Страница входа: графитовый фон приложения, дышащее кольцо-эклипс войда и
 * невидимое поле с собственной кареткой. Ни кнопки, ни подписей, ни линий —
 * Enter отправляет.
 */
function renderLoginHtml() {
    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="color-scheme" content="dark">
<title>void</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>
@font-face{font-family:'JetBrains Mono';font-weight:300;font-display:swap;src:url('/static/fonts/JetBrainsMono-Light.woff2') format('woff2')}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#0a0a0b}
body{
    display:grid;place-items:center;min-height:100dvh;
    color:#e6e6e8;font-family:'JetBrains Mono',ui-monospace,monospace;font-weight:300;
    -webkit-font-smoothing:antialiased;
    transition:opacity .38s ease;
}
.gate{
    display:flex;flex-direction:column;align-items:center;
    transform:translateY(-3vh);
    animation:appear 1.8s cubic-bezier(.2,.7,.2,1) both;
}
.ring{
    display:block;width:108px;height:108px;padding:0;border-radius:50%;cursor:pointer;
    background:none;border:1.5px solid rgba(230,230,232,.9);outline:none;
    animation:breathe 6.5s ease-in-out infinite;
    -webkit-tap-highlight-color:transparent;
}
/* поле свёрнуто в ноль — кольцо стоит ровно по центру; открылось — кольцо
   плавно уходит вверх, освобождая место */
form{position:relative;margin:0;width:260px;height:34px;max-height:0;margin-top:0;overflow:hidden;
    transition:max-height 1.1s cubic-bezier(.45,0,.2,1),margin-top 1.1s cubic-bezier(.45,0,.2,1)}
body.is-open form{max-height:34px;margin-top:64px}
input{
    position:absolute;inset:0;width:100%;height:100%;
    margin:0;padding:0;border:0;outline:none;background:transparent;
    color:transparent;caret-color:transparent;opacity:0;font-size:16px;
    -webkit-text-security:disc;
}
.field{
    position:absolute;inset:0;display:flex;align-items:flex-end;justify-content:center;padding-bottom:14px;
    pointer-events:none;
}
.field::after{
    content:"";position:absolute;left:0;right:0;bottom:0;height:1px;
    background:linear-gradient(90deg,transparent,rgba(230,230,232,.4) 22%,rgba(230,230,232,.4) 78%,transparent);
    transform:scaleX(0);opacity:0;
    transition:transform 1.2s cubic-bezier(.45,0,.2,1),opacity 1s ease;
}
body.is-open .field::after{transform:none;opacity:1;transition-delay:.45s}
.dots{
    display:flex;align-items:center;justify-content:center;gap:9px;
    transition:opacity .4s ease;overflow:hidden;max-width:100%;
}
.dots i{
    flex:none;width:3px;height:3px;border-radius:50%;background:rgba(230,230,232,.62);
    animation:dot .3s ease-out both;
}
@keyframes dot{from{opacity:0}to{opacity:1}}
.dots.is-fading{opacity:0}
/* вход: точки и линия гаснут, кольцо наливается светом и растворяется */
body.is-in .dots{opacity:0;transition:opacity .6s ease}
body.is-in .field::after{opacity:0;transition:opacity .8s ease}
body.is-in .ring{animation:bloom 2.3s cubic-bezier(.45,0,.25,1) .25s forwards}
@keyframes appear{from{opacity:0}to{opacity:1}}
@keyframes breathe{
    0%,100%{opacity:.58;transform:scale(1);filter:drop-shadow(0 0 1px rgba(255,255,255,.10))}
    50%{opacity:.95;transform:scale(1.035);filter:drop-shadow(0 0 4px rgba(255,255,255,.16))}
}
@keyframes bloom{
    0%{opacity:.75;transform:scale(1);filter:drop-shadow(0 0 1px rgba(255,255,255,.1))}
    45%{opacity:1;transform:scale(1.035);filter:drop-shadow(0 0 6px rgba(255,255,255,.2))}
    100%{opacity:0;transform:scale(1.14);filter:drop-shadow(0 0 12px rgba(255,255,255,0))}
}
@media (prefers-reduced-motion:reduce){.ring,.gate{animation:none}}
</style>
</head>
<body>
<main class="gate">
    <button class="ring" type="button" aria-label="enter"></button>
    <form method="post" action="/login">
        <input type="text" name="p" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" data-form-type="other" tabindex="-1">
        <div class="field" aria-hidden="true"><span class="dots"></span></div>
    </form>
</main>
<script src="/gate.js"></script>
</body></html>`;
}

/**
 * Токен для мутирующих действий админки (очистка лога).
 *
 * Зачем: второй слой поверх SameSite=Strict у сессионной куки — если браузер
 * всё же приложит куку к POST со стороннего сайта, чужая страница не сотрёт лог.
 * Токен выводится из пароля, попадает в форму на самой странице, и подделать
 * его, не зная пароля, нельзя.
 *
 * В токен входят сутки (UTC): раньше он был вечным до смены пароля, и однажды
 * утёкший URL с токеном работал бы всегда. Принимаем сегодняшний и вчерашний —
 * страница, открытая до полуночи, после неё не ломается.
 */
function actionToken(action, dayOffset = 0) {
    const day = new Date(Date.now() - dayOffset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return crypto.createHmac("sha256", ADMIN_STATS_PASSWORD)
        .update(`${action}|${day}`)
        .digest("hex")
        .slice(0, 32);
}

function actionTokenValid(action, token) {
    const t = String(token || "");
    return safeEqualString(t, actionToken(action, 0)) || safeEqualString(t, actionToken(action, 1));
}

export function mountAdminStats(app, formParser) {
    const routes = {
        "GET /": (req, res) => {
            res.type("text/html; charset=utf-8").send(renderStatsHtml(req.query, {
                announce: actionToken("announce"),
                announceClear: actionToken("announce-clear"),
                failsClear: actionToken("fails-clear")
            }));
        },

        "GET /console.js": (req, res) => {
            res.type("application/javascript; charset=utf-8").send(CONSOLE_JS);
        },

        /**
         * Выгрузка failure-лога одним JSON-файлом: скачал → отправил → разбор без
         * угадывания формата. Кладём и воронку целиком, потому что без неё записи
         * не с чем соотнести («20 провалов» — это много или мало?).
         */
        "GET /fails.json": (req, res) => {
            const list = stats.iceFailLog || [];
            const payload = {
                meta: {
                    generatedAt: new Date().toISOString(),
                    source: "void admin",
                    entries: list.length,
                    /* Счётчики считают ОТЧЁТЫ: каждое соединение отчитывают обе
                       стороны, поэтому соединений примерно вдвое меньше. */
                    funnel: {
                        direct: stats.iceDirect || 0,
                        relay: stats.iceRelay || 0,
                        failed: stats.iceFailed || 0,
                        dropped: stats.iceDropped || 0,
                        relayVia: {
                            udp: stats.iceRelayUdp || 0,
                            tcp: stats.iceRelayTcp || 0,
                            tls: stats.iceRelayTls || 0
                        },
                        note: "counts are REPORTS; both peers report the same connection"
                    },
                    /* Сколько отчётов отбито лимитом. Растёт — кто-то засоряет журнал. */
                    rejectedReports: stats.iceReportRejected || 0,
                    fields: {
                        ms: "peer lifetime before the failure was reported",
                        attempt: "which reconnect attempt failed (report is sent once per peer)",
                        effType: "navigator.connection.effectiveType — link speed class, NOT network type",
                        conn: "RTCPeerConnection.connectionState — the state that declares the failure",
                        rc: "remote ICE candidates actually delivered over signalling (absent on older snapshots)",
                        rcTypes: "the same delivered candidates by type (since 1.16.3)",
                        local: "locally gathered ICE candidates by type",
                        remote: "remote ICE candidates by type",
                        pairs: "candidate pairs by state"
                    }
                },
                entries: list.slice().reverse().map(e => ({
                    ...e,
                    at: new Date(e.at).toISOString(),
                    verdict: diagnoseFailure(e).text
                }))
            };

            const stamp = dayKey(Date.now());
            res.set("Cache-Control", "no-store");
            res.set("Content-Disposition", `attachment; filename="void-failconns-${stamp}.json"`);
            res.type("application/json; charset=utf-8").send(JSON.stringify(payload, null, 2));
        },

        /**
         * Сообщение от разработчика всем открытым клиентам (lib/announce.js).
         * POST + токен, как у очистки лога.
         */
        "POST /announce": (req, res) => {
            if (!actionTokenValid("announce", req.query.t)) {
                log.warn("security", "adminstats announce rejected (bad token)", { ip: getClientIp(req) });
                res.status(403).type("text/plain").send("bad token");
                return;
            }
            const r = publishAnnounce(req.body || {});
            res.redirect(303, r.ok ? `/?msg=1&ann=${r.sent}#announce` : "/?msg=1&ann=empty#announce");
        },

        "POST /announce/clear": (req, res) => {
            if (!actionTokenValid("announce-clear", req.query.t)) {
                res.status(403).type("text/plain").send("bad token");
                return;
            }
            retractAnnounce();
            res.redirect(303, "/?msg=1#announce");
        },

        /** Очистка лога. POST + токен — см. actionToken. */
        "POST /fails/clear": (req, res) => {
            if (!actionTokenValid("fails-clear", req.query.t)) {
                log.warn("security", "adminstats clear rejected (bad token)", {
                    ip: getClientIp(req)
                });
                res.status(403).type("text/plain").send("bad token");
                return;
            }

            const removed = (stats.iceFailLog || []).length;
            stats.iceFailLog = [];
            flushStats();
            log.info("stats", "failure log cleared", { removed });

            // 303 — чтобы обновление страницы не повторяло POST.
            res.redirect(303, "/?fails=1");
        },
    };

    app.use((req, res, next) => {
        if (!isAdminHost(req)) return next();
        res.set("Cache-Control", "no-store");
        res.set("X-Robots-Tag", "noindex, nofollow");
        if (!ADMIN_STATS_PASSWORD) return sendDisabled(res);

        const method = req.method === "HEAD" ? "GET" : req.method;
        const key = `${method} ${req.path}`;
        if (key === "POST /login") return formParser(req, res, () => handleLogin(req, res));
        /* После неверного пароля в адресной строке остаётся /login — F5 по нему не должен давать 404. */
        if (key === "GET /login") return res.redirect(303, "/");
        if (key === "GET /icon.svg") {
            res.set("Vary", "User-Agent");
            res.type("image/svg+xml").send(adminIcon(req.get("user-agent") || ""));
            return;
        }
        if (key === "GET /gate.js") {
            res.type("application/javascript; charset=utf-8").send(GATE_JS);
            return;
        }

        const fn = routes[key];
        if (!fn) {
            res.status(404).type("text/plain").send("Not Found");
            return;
        }
        if (!hasSession(req)) {
            if (key === "GET /") res.type("text/html; charset=utf-8").send(renderLoginHtml());
            else if (method === "GET") res.redirect(303, "/");
            else res.status(401).type("text/plain").send("auth required");
            return;
        }
        if (method === "POST") return formParser(req, res, () => fn(req, res));
        fn(req, res);
    });
}
