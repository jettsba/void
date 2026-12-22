/* ========= ADMIN CONSOLE VIEW =========
 * Отрисовка дашборда админки (admin.*). Статичный хедер и два экрана:
 * «numbers» (цифры) и «charts» (графики); между ними переключает полоса у
 * края экрана (скрипт — CONSOLE_JS ниже, отдаётся как /console.js).
 *
 * Данные те же stats/rooms, что и раньше. Здесь — только представление и
 * производные метрики, которых в сырых счётчиках нет: воронка комнат
 * (создана → зашли → поговорили), неделя-к-неделе, ритм по дням недели,
 * доля успешных соединений по дням, страны тех, кто сейчас в комнатах.
 *
 * Всё, что пришло от клиента (failure-лог), — строго через esc().
 */

import { rooms, stats } from "./state.js";
import { dayKey, DAY_KEY_RX } from "./stats.js";
import { countryOf } from "./privacy.js";
import { activeAnnounce, ANNOUNCE_TTL_HOURS, ANNOUNCE_MAX } from "./announce.js";

const VALID_PERIODS = new Set(["7", "14", "30", "90", "all"]);
const DAY_MS = 86400000;

/* Дата, с которой статистика считается полной. Всё, что раньше, — «начальный»
   период: часть метрик тогда не собиралась вовсе (visitorsUnique, soloSeconds,
   retention), и графики рисовали бы НУЛИ там, где на деле «не измеряли».
   По умолчанию такие дни скрыты; по переключателю «initial» показываются
   приглушёнными и отделёнными полосой. */
const STATS_EPOCH_DAY = "2026-09-05";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * HTML-escape. Обязателен для всего, что пришло от клиента (failure-лог: ua,
 * тексты ICE-ошибок, url'ы) — иначе XSS в собственной админке.
 */
export function esc(v) {
    return String(v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function fmtN(n) { return Number(n || 0).toLocaleString("en-US"); }

/* Только часы, без перевода в дни: «105d 4h» не сравнить с другим периодом,
   не умножив в уме обратно. Меньше минуты — секунды: «0m» читалось бы как
   «время не считается». */
function fmtDur(seconds) {
    const total = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    if (h > 0) return `${fmtN(h)}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${total}s`;
}

/* Для крупных цифр: от 100 часов минуты — шум, и строка вылезает из колонки. */
function fmtDurBig(seconds) {
    const h = Math.floor((seconds || 0) / 3600);
    return h >= 100 ? `${fmtN(h)}h` : fmtDur(seconds);
}

function pct(a, b) { return b > 0 ? Math.round((a / b) * 100) : 0; }

/** Округление верха шкалы до «красивого» числа. */
function niceMax(v) {
    const safe = Math.max(1, v);
    const exp = Math.pow(10, Math.floor(Math.log10(safe)));
    for (const m of [1, 2, 2.5, 5, 10]) {
        if (m * exp >= safe) return m * exp;
    }
    return safe;
}

function dayTitle(d) {
    const t = Date.parse(d + "T00:00:00Z");
    return `${WEEKDAYS[new Date(t).getUTCDay()]} · ${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8)}`;
}

/* ================================================================ model */

/* Lifetime под переключатель «initial»: счётчики в `stats` накопительные с
   первого дня, вычесть из них начальный период нельзя — поэтому «только
   актуальное» = пересумма дневных бакетов с эпохи. Пики — максимум. */
const LIFE_SUM = ["roomsCreated", "roomsUsed", "roomsWithCall", "usersRegistered",
    "visitorsUnique", "visitorsNew", "visitorsReturning", "visitorsReturnedOnce",
    "participantSeconds", "callSeconds", "soloSeconds",
    "iceDirect", "iceRelay", "iceFailed", "iceDropped",
    "iceRelayUdp", "iceRelayTcp", "iceRelayTls",
    "installerDownloads", "portableDownloads", "dmgDownloads"];
const LIFE_MAX = ["peakConcurrentRooms", "peakConcurrentUsers"];

const EMPTY_DAY = Object.freeze(Object.fromEntries([...LIFE_SUM, ...LIFE_MAX].map(k => [k, 0])));

function buildModel(query) {
    const now = Date.now();
    const today = dayKey(now);
    const todayStartMs = Date.parse(today + "T00:00:00Z");
    const day = (typeof query.day === "string" && DAY_KEY_RX.test(query.day)) ? query.day : today;
    const period = VALID_PERIODS.has(query.period) ? query.period : "90";
    const showLegacy = query.legacy === "1";

    /* ---- live ----
       «Сейчас» = люди, реально сидящие в комнатах (room.users), а не все
       сокеты: лобби-вкладки и зомби-сокеты в окно реконнекта врали бы.
       Идущие разговоры/ожидания ещё не записаны в callSeconds/soloSeconds
       (интервал закрывается позже) — доливаем их, обрезав по полуночи UTC
       для «сегодня»: bumpDaily пишет интервал в день его НАЧАЛА. */
    const live = {
        users: 0, rooms: 0, talkingRooms: 0, talkingUsers: 0, aloneRooms: 0,
        longestCall: 0, presence: 0, presenceToday: 0,
        call: 0, callToday: 0, solo: 0, soloToday: 0, sizes: [], countries: new Map()
    };
    for (const r of rooms.values()) {
        const n = r.users.size;
        if (n > 0) {
            live.rooms += 1;
            live.sizes.push(n);
        }
        live.users += n;
        if (n >= 2) { live.talkingRooms += 1; live.talkingUsers += n; }
        if (n === 1) live.aloneRooms += 1;
        for (const u of r.users.values()) {
            const cc = countryOf(u.ws && u.ws._ip);
            live.countries.set(cc, (live.countries.get(cc) || 0) + 1);
            if (!u.ws || !u.ws._joinedAt) continue;
            live.presence += (now - u.ws._joinedAt) / 1000;
            live.presenceToday += (now - Math.max(u.ws._joinedAt, todayStartMs)) / 1000;
        }
        if (r._callStartedAt) {
            const s = (now - r._callStartedAt) / 1000;
            live.call += s;
            live.callToday += (now - Math.max(r._callStartedAt, todayStartMs)) / 1000;
            live.longestCall = Math.max(live.longestCall, s);
        }
        if (r._soloStartedAt) {
            live.solo += (now - r._soloStartedAt) / 1000;
            live.soloToday += (now - Math.max(r._soloStartedAt, todayStartMs)) / 1000;
        }
    }

    /* ---- выбранный день ---- */
    const dayB = { ...EMPTY_DAY, ...(stats.daily[day] || {}) };
    if (day === today) {
        dayB.participantSeconds += live.presenceToday;
        dayB.callSeconds += live.callToday;
        dayB.soloSeconds += live.soloToday;
    }

    const allDays = Object.keys(stats.daily);
    if (!allDays.includes(today)) allDays.push(today);
    allDays.sort();
    const dayIdx = allDays.indexOf(day);
    const prevDay = dayIdx > 0 ? allDays[dayIdx - 1] : null;
    const nextDay = (dayIdx >= 0 && dayIdx < allDays.length - 1) ? allDays[dayIdx + 1] : null;

    /* ---- lifetime ---- */
    const life = (() => {
        const out = { ...EMPTY_DAY };
        if (showLegacy) {
            for (const k of Object.keys(out)) out[k] = stats[k] || 0;
        } else {
            for (const [d, b] of Object.entries(stats.daily)) {
                if (d < STATS_EPOCH_DAY) continue;
                for (const k of LIFE_SUM) out[k] += b[k] || 0;
                for (const k of LIFE_MAX) out[k] = Math.max(out[k], b[k] || 0);
            }
        }
        out.participantSeconds += live.presence;
        out.callSeconds += live.call;
        out.soloSeconds += live.solo;
        return out;
    })();

    /* ---- ряд дней для графиков: всегда НЕПРЕРЫВНЫЙ (дни без бакета — нули),
       иначе пауза в три дня рисовалась бы как соседние столбцы ---- */
    const chartDays = [];
    if (period === "all") {
        const first = allDays[0] || today;
        for (let t = Date.parse(first + "T00:00:00Z"); t <= todayStartMs; t += DAY_MS) chartDays.push(dayKey(t));
    } else {
        const n = parseInt(period, 10);
        for (let i = n - 1; i >= 0; i--) chartDays.push(dayKey(now - i * DAY_MS));
    }
    const series = (showLegacy ? chartDays : chartDays.filter(d => d >= STATS_EPOCH_DAY)).map(d => {
        const b = { ...EMPTY_DAY, ...(stats.daily[d] || {}) };
        const isToday = d === today;
        const legacy = d < STATS_EPOCH_DAY;
        return {
            day: d,
            legacy,
            /* До эпохи visitorsUnique не собирался — рисуем по opens, честно
               помечая это в подсказке. */
            visitors: legacy ? b.usersRegistered : b.visitorsUnique,
            newPeople: b.visitorsNew,
            opens: b.usersRegistered,
            created: b.roomsCreated,
            used: b.roomsUsed,
            withCall: b.roomsWithCall,
            presence: b.participantSeconds + (isToday ? live.presenceToday : 0),
            call: b.callSeconds + (isToday ? live.callToday : 0),
            solo: b.soloSeconds + (isToday ? live.soloToday : 0),
            dlI: b.installerDownloads, dlP: b.portableDownloads, dlM: b.dmgDownloads,
            dl: b.installerDownloads + b.portableDownloads + b.dmgDownloads,
            iceD: b.iceDirect, iceR: b.iceRelay, iceF: b.iceFailed
        };
    });

    /* ---- неделя к неделе: 7 ПОЛНЫХ дней до вчера против 7 перед ними.
       Сегодняшний неполный день занизил бы свежую неделю. ---- */
    const sumDays = (fromAgo, toAgo, fn) => {
        let s = 0;
        for (let i = fromAgo; i <= toAgo; i++) {
            const b = stats.daily[dayKey(now - i * DAY_MS)];
            if (b) s += fn(b);
        }
        return s;
    };
    const weekBucket = (fromAgo, toAgo) => {
        const out = { ...EMPTY_DAY };
        for (let i = fromAgo; i <= toAgo; i++) {
            const b = stats.daily[dayKey(now - i * DAY_MS)];
            if (!b) continue;
            for (const k of LIFE_SUM) out[k] += b[k] || 0;
            for (const k of LIFE_MAX) out[k] = Math.max(out[k], b[k] || 0);
        }
        return out;
    };
    const week = { a: weekBucket(1, 7), b: weekBucket(8, 14) };

    /* лучший день по людям — только с эпохи: раньше людей не считали */
    let best = null;
    for (const [d, b] of Object.entries(stats.daily)) {
        if (d < STATS_EPOCH_DAY) continue;
        if (!best || (b.visitorsUnique || 0) > best.n) best = { day: d, n: b.visitorsUnique || 0 };
    }

    /* ритм недели: среднее людей по дню недели за выбранный период (без
       сегодняшнего неполного дня и без начальных дней — там людей нет) */
    const wk = Array.from({ length: 7 }, () => ({ sum: 0, days: 0, talk: 0 }));
    for (const s of series) {
        if (s.legacy || s.day === today) continue;
        const w = wk[new Date(Date.parse(s.day + "T00:00:00Z")).getUTCDay()];
        w.sum += s.visitors;
        w.talk += s.call;
        w.days += 1;
    }

    return {
        now, today, day, period, showLegacy, prevDay, nextDay,
        failsOpen: query.fails === "1",
        msgOpen: query.msg === "1",
        annState: query.ann,
        live, dayB, life, series, week, best, wk
    };
}

/* ================================================================ charts */

const VB_W = 1000;
const VB_H = 300;

/* Ось X: первая точка на левой границе, справа свободна половина шага —
   там подписи шкалы. У столбцов c = половина ширины, чтобы первый касался края. */
function xstep(n) { return VB_W / Math.max(0.5, n - 0.5); }
function xc(i, n, c = 0) { return c + i * xstep(n); }
function barC(n, share = barShare(n)) { return xstep(n) * share / 2; }

/* Монотонная кубическая интерполяция (Fritsch–Carlson): без перелётов — линия
   не уходит ниже нуля и не рисует пиков, которых нет. Касательные ослаблены
   (SMOOTH): углы скруглены, но форма ближе к ломаной и читается по точкам. */
const SMOOTH = 0.45;
function monoPath(pts) {
    const n = pts.length;
    if (n === 0) return "";
    if (n === 1) return `M${pts[0][0] - 8},${pts[0][1]}H${pts[0][0] + 8}`;
    const dx = [], m = [], t = [];
    for (let i = 0; i < n - 1; i++) {
        dx[i] = pts[i + 1][0] - pts[i][0];
        m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
    }
    t[0] = m[0];
    t[n - 1] = m[n - 2];
    for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
        if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
        const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
        if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
    }
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
        const h = dx[i] / 3;
        d += `C${(pts[i][0] + h * SMOOTH).toFixed(1)},${(pts[i][1] + t[i] * h * SMOOTH).toFixed(1)} `
            + `${(pts[i + 1][0] - h * SMOOTH).toFixed(1)},${(pts[i + 1][1] - t[i + 1] * h * SMOOTH).toFixed(1)} `
            + `${pts[i + 1][0].toFixed(1)},${pts[i + 1][1].toFixed(1)}`;
    }
    return d;
}

const NS = `vector-effect="non-scaling-stroke"`;

/**
 * Общий каркас графика. SVG растягивается на всю ячейку
 * (preserveAspectRatio=none, штрихи non-scaling), подписи — HTML поверх:
 * так графики резиновые и текст не плющится.
 * spec: { id, title, legend, aside, n, max, yFmt, body, labels, legacyIdx,
 *         rows (подсказка по индексу), dots (доли высоты линий), sync, now }
 */
function chartFrame(spec, store) {
    const { id, n } = spec;
    const c = spec.bars ? barC(n, spec.bars === true ? undefined : spec.bars) : 0;
    const labels = typeof spec.labels === "function" ? spec.labels(c) : spec.labels;
    store[id] = { rows: spec.rows, dots: spec.dots || [], titles: spec.titles };
    if (n === 0) {
        return `<figure class="chart ${spec.cls || ""}"><figcaption><span class="c-t">${spec.title}</span></figcaption><div class="empty">no data yet</div></figure>`;
    }
    const band = spec.legacyIdx > 0
        ? `<rect class="band" x="0" y="0" width="${Math.max(0, xc(spec.legacyIdx, n, c) - xstep(n) / 2)}" height="${VB_H}"/>` : "";
    const bandLab = spec.legacyIdx > 0 ? `<span class="band-lab">initial</span>` : "";
    const ylab = spec.max ? `<div class="yl">${spec.noTop ? "" : `<span style="top:0">${spec.yFmt(spec.max)}</span>`}<span style="top:50%">${spec.yFmt(spec.max / 2)}</span></div>` : "";
    const nowDot = spec.now != null
        ? `<i class="now" style="left:${(xc(n - 1, n, c) / VB_W * 100).toFixed(2)}%;top:${(spec.now * 100).toFixed(2)}%"></i>` : "";
    return `<figure class="chart ${spec.cls || ""}" data-chart="${id}">
    <figcaption><span class="c-t">${spec.title}</span><span class="c-l">${spec.legend || ""}</span><span class="c-a">${spec.aside || ""}</span></figcaption>
    <div class="plot" data-n="${n}" data-c="${(c / VB_W).toFixed(5)}" data-sync="${spec.sync === false ? 0 : 1}">
        ${ylab}
        <svg viewBox="0 0 ${VB_W} ${VB_H}" preserveAspectRatio="none" aria-hidden="true">
            <defs><linearGradient id="fade-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ececee" stop-opacity=".16"/><stop offset="1" stop-color="#ececee" stop-opacity="0"/></linearGradient></defs>
            ${band}${spec.body}
        </svg>
        ${bandLab}${nowDot}
        <i class="cross"></i><div class="tip"></div>
    </div>
    <div class="xl">${labels}</div>
</figure>`;
}

function dayLabels(days, c = 0) {
    const n = days.length;
    const every = n <= 8 ? 1 : n <= 16 ? 2 : n <= 31 ? 5 : Math.ceil(n / 8);
    let prevShown = null;
    return days.map((d, i) => {
        const last = i === n - 1;
        if (!(i % every === 0 || last)) return "";
        if (!last && n - 1 - i < every * 0.6) return "";
        const txt = !prevShown || prevShown.slice(5, 7) !== d.slice(5, 7)
            ? `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8)}` : String(+d.slice(8));
        prevShown = d;
        return `<span style="left:${(xc(i, n, c) / VB_W * 100).toFixed(2)}%">${txt}</span>`;
    }).join("");
}

/* Доля полосы дня под столбец: на неделе столбцы иначе выходят кирпичами. */
function barShare(n) { return n <= 8 ? 0.22 : n <= 16 ? 0.34 : n <= 40 ? 0.5 : 0.62; }

function yOf(v, max) { return VB_H - (v / max) * VB_H; }

function linePath(values, max, n) {
    return monoPath(values.map((v, i) => [xc(i, n), yOf(v, max)]));
}

function areaPath(values, max, n) {
    const line = linePath(values, max, n);
    if (!line) return "";
    return `${line}L${xc(n - 1, n).toFixed(1)},${VB_H}L${xc(0, n).toFixed(1)},${VB_H}Z`;
}

function barRects(values, max, n, cls, { offset = 0, legacy = [] } = {}) {
    const bw = 2 * barC(n);
    return values.map((v, i) => {
        if (!v) return "";
        const h = Math.max(VB_H * 0.012, (v / max) * VB_H);
        const x = xc(i, n) + offset * xstep(n);
        return `<rect class="${cls}${legacy[i] ? " old" : ""}" x="${x.toFixed(1)}" y="${(VB_H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/>`;
    }).join("");
}

function stackRects(layers, max, n, { legacy = [] } = {}) {
    const bw = 2 * barC(n);
    let out = "";
    for (let i = 0; i < n; i++) {
        let base = 0;
        for (const L of layers) {
            const v = L.values[i];
            if (!v) continue;
            const h = (v / max) * VB_H;
            out += `<rect class="${L.cls}${legacy[i] ? " old" : ""}" x="${xc(i, n).toFixed(1)}" y="${(VB_H - base - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/>`;
            base += h;
        }
    }
    return out;
}

const key = (cls, label) => `<span><i class="k ${cls}"></i>${label}</span>`;

function renderCharts(M, store) {
    const S = M.series;
    const n = S.length;
    const days = S.map(s => s.day);
    const legacy = S.map(s => s.legacy);
    const legacyIdx = S.findIndex(s => !s.legacy);
    const titles = days.map(d => dayTitle(d) + (d === M.today ? " · so far" : ""));
    const labels = c => dayLabels(days, c);
    const sum = f => S.reduce((a, s) => a + f(s), 0);
    const intFmt = v => Number.isInteger(v) ? fmtN(v) : v.toFixed(1);
    const hourFmt = v => v >= 3600 ? `${+(v / 3600).toFixed(v >= 36000 ? 0 : 1)}h` : `${Math.round(v / 60)}m`;

    /* ---- people ---- */
    const pMax = niceMax(Math.max(1, ...S.map(s => Math.max(s.visitors, s.opens))));
    const people = chartFrame({
        id: "people", cls: "c-wide", title: "people", n, max: pMax, yFmt: intFmt, labels, titles,
        legacyIdx,
        legend: key("k-area", "visitors") + key("k-lo", "first time") + key("k-dash", "opens"),
        aside: `${fmtN(sum(s => s.legacy ? 0 : s.visitors))} visitor-days · ${fmtN(sum(s => s.newPeople))} new`,
        body: `<path class="ar" d="${areaPath(S.map(s => s.visitors), pMax, n)}" fill="url(#fade-people)"/>
            <path class="ln ln-dash" d="${linePath(S.map(s => s.opens), pMax, n)}" ${NS}/>
            <path class="ln ln-lo" d="${linePath(S.map(s => s.newPeople), pMax, n)}" ${NS}/>
            <path class="ln ln-hi" d="${linePath(S.map(s => s.visitors), pMax, n)}" ${NS}/>`,
        dots: [S.map(s => yOf(s.visitors, pMax) / VB_H), S.map(s => yOf(s.newPeople, pMax) / VB_H)],
        now: S.length && S[n - 1].day === M.today ? yOf(S[n - 1].visitors, pMax) / VB_H : null,
        rows: S.map(s => s.legacy
            ? [["opens", fmtN(s.opens)], ["visitors", "not tracked yet"]]
            : [["visitors", fmtN(s.visitors)], ["first time", fmtN(s.newPeople)], ["opens", fmtN(s.opens)],
               ["opens / person", s.visitors ? (s.opens / s.visitors).toFixed(1) : "—"]])
    }, store);

    /* ---- weekday rhythm (своя ось — не синхронизируется с днями) ---- */
    const order = [1, 2, 3, 4, 5, 6, 0];
    const wkAvg = order.map(i => M.wk[i].days ? M.wk[i].sum / M.wk[i].days : 0);
    const wMax = niceMax(Math.max(1, ...wkAvg));
    const wTop = Math.max(...wkAvg);
    const weekday = chartFrame({
        id: "weekday", cls: "c-side", title: "rhythm", n: 7, max: wMax, yFmt: v => (+v.toFixed(1)).toString(), sync: false,
        titles: order.map(i => WEEKDAYS[i]),
        legend: key("k-bar", "avg people"),
        aside: wTop > 0 ? `peaks on ${WEEKDAYS[order[wkAvg.indexOf(wTop)]]}` : "",
        bars: 0.34, labels: order.map((i, k) => `<span style="left:${(xc(k, 7, barC(7, 0.34)) / VB_W * 100).toFixed(2)}%">${WEEKDAYS[i]}</span>`).join(""),
        body: order.map((i, k) => {
            const v = wkAvg[k];
            if (!v) return "";
            const bw = 2 * barC(7, 0.34);
            const h = (v / wMax) * VB_H;
            return `<rect class="${v === wTop ? "b-hi" : "b-mid"}" x="${xc(k, 7).toFixed(1)}" y="${(VB_H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/>`;
        }).join(""),
        rows: order.map(i => {
            const w = M.wk[i];
            return w.days
                ? [["avg people", (w.sum / w.days).toFixed(1)], ["avg talk", fmtDur(w.talk / w.days)], ["days counted", String(w.days)]]
                : [["no full days", "—"]];
        })
    }, store);

    /* ---- time ---- */
    /* шкала времени — «круглая» в часах или минутах, а не в секундах */
    const tPeak = Math.max(60, ...S.map(s => Math.max(s.call, s.solo)));
    const tMax = tPeak > 3600 ? niceMax(tPeak / 3600) * 3600 : niceMax(tPeak / 60) * 60;
    const time = chartFrame({
        id: "time", cls: "c-l", title: "time", n, max: tMax, yFmt: hourFmt, labels, titles, legacyIdx,
        legend: key("k-area", "talk") + key("k-dash", "alone"),
        aside: `${fmtDurBig(sum(s => s.call))} talked`,
        body: `<path class="ar" d="${areaPath(S.map(s => s.call), tMax, n)}" fill="url(#fade-time)"/>
            <path class="ln ln-dash" d="${linePath(S.map(s => s.solo), tMax, n)}" ${NS}/>
            <path class="ln ln-hi" d="${linePath(S.map(s => s.call), tMax, n)}" ${NS}/>`,
        dots: [S.map(s => yOf(s.call, tMax) / VB_H), S.map(s => yOf(s.solo, tMax) / VB_H)],
        rows: S.map(s => [["talk", fmtDur(s.call)], ["alone", fmtDur(s.solo)], ["presence", fmtDur(s.presence)],
            ["avg call", s.withCall ? fmtDur(s.call / s.withCall) : "—"]])
    }, store);

    /* ---- rooms: три слоя друг в друге — создано ⊇ зашли ⊇ поговорили ---- */
    const rMax = niceMax(Math.max(1, ...S.map(s => s.created)));
    const roomsC = chartFrame({
        id: "rooms", title: "rooms", n, bars: true, max: rMax, yFmt: intFmt, labels, titles, legacyIdx,
        legend: key("k-bar-lo", "created") + key("k-bar-mid", "entered") + key("k-bar", "talked"),
        aside: `${pct(sum(s => s.withCall), sum(s => s.created))}% end in a call`,
        body: barRects(S.map(s => s.created), rMax, n, "b-lo", { legacy })
            + barRects(S.map(s => s.used), rMax, n, "b-mid", { legacy })
            + barRects(S.map(s => s.withCall), rMax, n, "b-hi", { legacy }),
        rows: S.map(s => [["created", fmtN(s.created)], ["entered", `${fmtN(s.used)} · ${pct(s.used, s.created)}%`],
            ["talked", `${fmtN(s.withCall)} · ${pct(s.withCall, s.created)}%`]])
    }, store);

    /* ---- network: доля исходов по дням (100%), дни без отчётов пустые ---- */
    const share = S.map(s => {
        const t = s.iceD + s.iceR + s.iceF;
        return t ? { d: s.iceD / t * 100, r: s.iceR / t * 100, f: s.iceF / t * 100, t } : { d: 0, r: 0, f: 0, t: 0 };
    });
    const nT = sum(s => s.iceD + s.iceR + s.iceF);
    const net = chartFrame({
        id: "net", cls: "c-side", noTop: true, title: "network", n, bars: true, max: 100, yFmt: v => `${Math.round(v)}%`, labels, titles, legacyIdx,
        legend: key("k-bar", "direct") + key("k-bar-mid", "relay") + key("k-bar-bad", "failed"),
        aside: nT ? `${pct(sum(s => s.iceD + s.iceR), nT)}% connect` : "",
        body: stackRects([
            { values: share.map(x => x.d), cls: "b-hi" },
            { values: share.map(x => x.r), cls: "b-mid" },
            { values: share.map(x => x.f), cls: "b-bad" }
        ], 100, n, { legacy }),
        rows: S.map((s, i) => share[i].t
            ? [["direct", `${fmtN(s.iceD)} · ${Math.round(share[i].d)}%`], ["relay", `${fmtN(s.iceR)} · ${Math.round(share[i].r)}%`],
               ["failed", `${fmtN(s.iceF)} · ${Math.round(share[i].f)}%`]]
            : [["no reports", "—"]])
    }, store);

    /* ---- downloads: один столбец на день — сумма всех платформ.
       Разбивка по платформам — в подсказке. ---- */
    const dTotal = S.reduce((x, s) => x + s.dl, 0);
    const dMax = niceMax(Math.max(1, ...S.map(s => s.dl)));
    const dl = chartFrame({
        id: "dl", title: "downloads", n, bars: true, max: dMax, yFmt: intFmt, labels, titles, legacyIdx,
        aside: `${fmtN(dTotal)} total`,
        body: barRects(S.map(s => s.dl), dMax, n, "b-hi", { legacy }),
        rows: S.map(s => [["total", fmtN(s.dl)], ["windows", fmtN(s.dlI)], ["portable", fmtN(s.dlP)], ["macos", fmtN(s.dlM)]])
    }, store);

    return { people, weekday, time, roomsC, net, dl };
}

/* ================================================================ numbers */

function delta(a, b) {
    if (!a && !b) return `<span class="dl flat">—</span>`;
    if (!b) return `<span class="dl up">new</span>`;
    const p = Math.round(((a - b) / b) * 100);
    if (p === 0) return `<span class="dl flat">0%</span>`;
    return `<span class="dl ${p > 0 ? "up" : "down"}">${p > 0 ? "↑" : "↓"} ${Math.abs(p)}%</span>`;
}

const li = (k, v, cls = "") => `<li class="${cls}"><span>${k}</span><b>${v}</b></li>`;

function funnel(created, used, call) {
    const row = (k, v, base) => `<div class="f-row">
            <span class="f-k">${k}</span>
            <span class="f-bar"><i style="width:${created ? Math.max(v ? 1.5 : 0, (v / created) * 100).toFixed(1) : 0}%"></i></span>
            <span class="f-v">${fmtN(v)}</span>
            <span class="f-p">${base == null ? "" : pct(v, base) + "%"}</span>
        </div>`;
    return `<div class="funnel">${row("created", created, null)}${row("entered", used, created)}${row("talked", call, created)}</div>`;
}

function split(talk, alone) {
    const t = talk + alone;
    if (!t) return `<div class="split is-empty"></div>`;
    return `<div class="split"><i class="sp-a" style="flex:${talk.toFixed(0)}"></i><i class="sp-b" style="flex:${alone.toFixed(0)}"></i></div>
        <div class="split-k"><span>talk ${pct(talk, t)}%</span><span>alone ${pct(alone, t)}%</span></div>`;
}

/* ---- матрица: строки — масштаб времени (день / неделя / всё время),
   колонки — тема (люди, комнаты, разговор, пик, скачивания). Глаз идёт
   по строке «как дела сейчас», по колонке — «как это менялось». ---- */

const COLS = [
    ["people", "who came"],
    ["rooms", "ended in a call"],
    ["talk", "2+ in a room"],
    ["peak", "people at once"],
    ["downloads", "desktop"]
];

/* одна ячейка: подпись (видна только в мобильной раскладке), крупное число,
   опциональная дельта, мелкие строки */
function cell(i, big, { d = "", sub = "", title = "" } = {}) {
    return `<div class="cl"${title ? ` title="${title}"` : ""}>
        <div class="m-k">${COLS[i][0]}</div>
        <div class="m-v">${big}${d}</div>
        ${sub}
    </div>`;
}

function dlList(b) {
    return `<ul class="kv">${li("windows", fmtN(b.installerDownloads))}${li("portable", fmtN(b.portableDownloads))}${li("macos", fmtN(b.dmgDownloads))}</ul>`;
}

function rowDay(M) {
    const b = M.dayB;
    const v = b.visitorsUnique;
    return [
        cell(0, fmtN(v), { title: "unique browsers this day", sub: `<ul class="kv">
            ${li("first time", fmtN(b.visitorsNew))}${li("returning", fmtN(b.visitorsReturning))}
            ${li("opens", `${fmtN(b.usersRegistered)}<small>${v ? (b.usersRegistered / v).toFixed(1) + "×" : ""}</small>`)}</ul>` }),
        cell(1, fmtN(b.roomsWithCall), { sub: funnel(b.roomsCreated, b.roomsUsed, b.roomsWithCall) }),
        cell(2, fmtDurBig(b.callSeconds), { title: fmtDur(b.callSeconds), sub: split(b.callSeconds, b.soloSeconds)
            + `<ul class="kv">${li("avg call", b.roomsWithCall ? fmtDur(b.callSeconds / b.roomsWithCall) : "—")}</ul>` }),
        cell(3, fmtN(b.peakConcurrentUsers), { sub: `<ul class="kv">${li("rooms", fmtN(b.peakConcurrentRooms))}</ul>` }),
        cell(4, fmtN(b.installerDownloads + b.portableDownloads + b.dmgDownloads), { sub: dlList(b) })
    ].join("");
}

function rowLife(M) {
    const b = M.life;
    return [
        cell(0, fmtN(b.visitorsNew), { title: "people: one per browser, no identifier stored", sub: `<ul class="kv">
            ${li("came back", `${fmtN(b.visitorsReturnedOnce)}<small>${pct(b.visitorsReturnedOnce, b.visitorsNew)}%</small>`)}
            ${M.best && M.best.n ? li("best day", `${fmtN(M.best.n)}<small>${dayTitle(M.best.day).split(" · ")[1]}</small>`) : ""}
            ${li("opens", fmtN(b.usersRegistered))}</ul>` }),
        cell(1, fmtN(b.roomsWithCall), { sub: funnel(b.roomsCreated, b.roomsUsed, b.roomsWithCall) }),
        cell(2, fmtDurBig(b.callSeconds), { title: fmtDur(b.callSeconds), sub: split(b.callSeconds, b.soloSeconds)
            + `<ul class="kv">${li("avg call", b.roomsWithCall ? fmtDur(b.callSeconds / b.roomsWithCall) : "—")}</ul>` }),
        cell(3, fmtN(b.peakConcurrentUsers), { sub: `<ul class="kv">${li("rooms", fmtN(b.peakConcurrentRooms))}</ul>` }),
        cell(4, fmtN(b.installerDownloads + b.portableDownloads + b.dmgDownloads), { sub: dlList(b) })
    ].join("");
}

/* ---- темп: эта неделя против прошлой. Каждая метрика — строка с
   расходящейся полосой от центра: вправо рост, влево падение. Шкала общая
   для всех строк (по самому большому изменению), так что длины сравнимы. ---- */
function renderPace(M) {
    const { a, b } = M.week;
    const dl = (x) => x.installerDownloads + x.portableDownloads + x.dmgDownloads;
    const rate = (x) => x.roomsCreated ? (x.roomsWithCall / x.roomsCreated) * 100 : 0;
    const avg = (x) => x.roomsWithCall ? x.callSeconds / x.roomsWithCall : 0;
    const rows = [
        ["people", a.visitorsUnique, b.visitorsUnique, fmtN],
        ["first time", a.visitorsNew, b.visitorsNew, fmtN],
        ["rooms talked", a.roomsWithCall, b.roomsWithCall, fmtN],
        ["end in a call", rate(a), rate(b), (v) => `${Math.round(v)}%`, true],
        ["talk time", a.callSeconds, b.callSeconds, fmtDurBig],
        ["avg call", avg(a), avg(b), fmtDur],
        ["peak", a.peakConcurrentUsers, b.peakConcurrentUsers, fmtN],
        ["downloads", dl(a), dl(b), fmtN]
    ].map(([k, now, was, fmt, points]) => {
        /* для доли — разница в пунктах, для остального — в процентах */
        const ch = points ? now - was : was ? ((now - was) / was) * 100 : (now ? 100 : 0);
        return { k, now: fmt(now), was: fmt(was), ch: Math.round(ch), unit: points ? " pt" : "%" };
    });
    const scale = Math.max(20, ...rows.map(r => Math.abs(r.ch)));
    const body = rows.map(r => {
        const w = Math.min(50, (Math.abs(r.ch) / scale) * 50);
        const cls = r.ch > 0 ? "up" : r.ch < 0 ? "down" : "flat";
        return `<div class="pr">
            <span class="pr-k">${r.k}</span>
            <b class="pr-now">${r.now}</b>
            <span class="pr-bar"><i class="${cls}" style="${r.ch >= 0 ? "left" : "right"}:50%;width:${w.toFixed(1)}%"></i></span>
            <span class="pr-d ${cls}">${r.ch > 0 ? "+" : r.ch < 0 ? "−" : ""}${Math.abs(r.ch)}${r.unit}</span>
            <span class="pr-was">${r.was}</span>
        </div>`;
    }).join("");
    return `<section class="pane pace">
        ${body}
        <div class="pr pr-head"><span class="pr-k"></span><span class="pr-now">this week</span><span class="pr-bar"><i class="axis"></i></span><span class="pr-d">change</span><span class="pr-was">before</span></div>
    </section>`;
}

/* ---- сеть: кольцо долей direct / relay / failed (то же кольцо, что в знаке
   void), в центре — сколько соединений вообще собралось. ---- */
function renderNet(M) {
    const s = M.life;
    const direct = s.iceDirect, relay = s.iceRelay, failed = s.iceFailed, dropped = s.iceDropped;
    const total = direct + relay + failed;
    const failedRatio = total ? failed / total : 0;
    const verdict = total === 0 ? ["no samples yet", ""]
        : failedRatio < 0.02 ? ["p2p holds", "v-good"]
        : failedRatio <= 0.08 ? ["borderline — keep watching", "v-warn"]
        : ["too many fail — look at turn", "v-bad"];
    const vU = s.iceRelayUdp, vT = s.iceRelayTcp, vS = s.iceRelayTls;
    /* статус — тонкое кольцо внутри диаграммы: зелёное / жёлтое / красное */
    const st = verdict[1] === "v-good" ? "st-good" : verdict[1] === "v-warn" ? "st-warn" : verdict[1] === "v-bad" ? "st-bad" : "st-none";
    /* дуги на окружности с pathLength=100; маленький зазор между сегментами */
    let at = 0;
    const arc = (v, cls) => {
        if (!total || !v) return "";
        const len = (v / total) * 100;
        const gap = len > 1.2 ? 0.6 : 0;
        const out = `<circle class="${cls}" cx="60" cy="60" r="52" pathLength="100" stroke-dasharray="${(len - gap).toFixed(2)} ${(100 - len + gap).toFixed(2)}" stroke-dashoffset="${(-at).toFixed(2)}"/>`;
        at += len;
        return out;
    };
    const ring = `<svg class="donut" viewBox="0 0 120 120" aria-hidden="true">
        <circle class="d-bg" cx="60" cy="60" r="52"/>
        <circle class="st-ring ${st}" cx="60" cy="60" r="46.6"><title>${verdict[0]}</title></circle>
        <g transform="rotate(-90 60 60)">${arc(direct, "d-d")}${arc(relay, "d-r")}${arc(failed, "d-f")}</g>
    </svg>`;
    const row = (cls, k, v, p) => `<li><i class="sw ${cls}"></i><span>${k}</span><b>${fmtN(v)}</b><small>${p}%</small></li>`;
    return `<section class="pane net">
        <div class="donut-w">${ring}<div class="donut-c"><b>${total ? pct(direct + relay, total) : "—"}${total ? "<small>%</small>" : ""}</b><em>connect</em></div></div>
        <ul class="lg">
            ${row("sw-d", "direct", direct, pct(direct, total))}
            ${row("sw-r", "relay", relay, pct(relay, total))}
            ${vU + vT + vS ? `<li class="sub"><span>udp ${fmtN(vU)} · tcp ${fmtN(vT)} · tls ${fmtN(vS)}</span></li>` : ""}
            <li><i class="sw sw-f"></i><span><a class="fl-open js-nav" href="?${qs(M, { fails: "1" })}">failed</a></span><b>${fmtN(failed)}</b><small>${pct(failed, total)}%</small></li>
            <li class="sep"><i class="sw"></i><span>dropped later</span><b>${fmtN(dropped)}</b><small>${pct(dropped, direct + relay)}%</small></li>
        </ul>
    </section>`;
}

/* Live-статус в хедере: коротко «N in M rooms», подробности — в подсказке. */
function renderPulse(M) {
    const L = M.live;
    if (!L.users) return `<div class="pulse" id="pulse"><i></i><span>silence</span></div>`;
    const cc = [...L.countries.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => `${c} ${k}`).join(", ");
    const tip = [
        `talking: ${L.talkingRooms} room${L.talkingRooms === 1 ? "" : "s"}, ${L.talkingUsers} people`,
        `alone: ${L.aloneRooms}`,
        L.longestCall ? `longest call: ${fmtDur(L.longestCall)}` : "",
        cc ? `from: ${cc}` : ""
    ].filter(Boolean).join(" · ");
    return `<div class="pulse on" id="pulse" title="${esc(tip)}"><i></i><span><b>${L.users}</b> in <b>${L.rooms}</b> room${L.rooms === 1 ? "" : "s"}${L.talkingRooms ? ` · ${L.talkingRooms} talking` : ""}</span></div>`;
}

function renderNumbers(M) {
    const isToday = M.day === M.today;
    const dayNav = `<span class="dnav">
        <a class="js-nav${M.prevDay ? "" : " off"}" href="${M.prevDay ? `?${qs(M, { day: M.prevDay })}` : "#"}" aria-label="previous day">‹</a>
        <span class="dn-cur">${isToday ? "today" : dayTitle(M.day).split(" · ")[1]}</span>
        <a class="js-nav${M.nextDay ? "" : " off"}" href="${M.nextDay ? `?${qs(M, { day: M.nextDay })}` : "#"}" aria-label="next day">›</a>
    </span>`;
    return `<div class="nx">
        <section class="strip">
            <div class="ph">${dayNav}</div>
            <div class="cells">${rowDay(M)}</div>
        </section>
        <section class="strip">
            <div class="ph"><span>all time</span></div>
            <div class="cells">${rowLife(M)}</div>
        </section>
        <div class="duo">${renderPace(M)}${renderNet(M)}</div>
    </div>`;
}

/* ================================================================ page */

function qs(M, extra = {}) {
    const p = new URLSearchParams();
    p.set("day", M.day);
    p.set("period", M.period);
    if (M.showLegacy) p.set("legacy", "1");
    for (const [k, v] of Object.entries(extra)) {
        if (v === null) p.delete(k); else p.set(k, v);
    }
    return p.toString().replace(/&/g, "&amp;");
}

/**
 * Полная страница дашборда. tokens — подписи для форм (выдаёт admin-stats.js:
 * ключ у него, здесь только разметка).
 */
export function renderStatsHtml(query = {}, tokens = {}) {
    const M = buildModel(query);
    const store = {};
    const C = renderCharts(M, store);
    const live = activeAnnounce();

    const periodBtns = ["7", "14", "30", "90", "all"].map(p =>
        `<a class="js-nav${p === M.period ? " on" : ""}" href="?${qs(M, { period: p })}">${p === "all" ? "all" : p + "d"}</a>`).join("");

    const numbers = renderNumbers(M);

    const charts = `
<div class="c-bar">
    <span class="c-h">${M.period === "all" ? "all time" : `last ${M.period} days`}</span>
    <span class="seg">${periodBtns}</span>
</div>
<div class="c-grid">
    ${C.people}${C.weekday}
    ${C.time}${C.roomsC}${C.dl}${C.net}
    <button class="side-tg" type="button" aria-label="toggle side charts" title="rhythm · network"></button>
</div>`;

    const data = JSON.stringify(store).replace(/</g, "\\u003c");

    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="color-scheme" content="dark">
<title>void</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<style>${CSS}</style>
</head>
<body class="side-off" data-screen="0" data-pause="${M.failsOpen ? 1 : 0}">
<header class="top">
    ${renderPulse(M)}
    <a class="mark" href="/"><i class="ring"></i><span>void</span></a>
    <nav class="tools">
        <a class="tool${live ? " on" : ""}" href="#announce">message</a>
        <span class="tool-pair">
            <a class="tool js-nav${M.showLegacy ? " on" : ""}" href="?${qs(M, { legacy: M.showLegacy ? null : "1" })}">initial</a>
            <a class="tool tool-q" href="#about-stats" title="why there are two eras of statistics">?</a>
        </span>
        <span class="clock" id="clock">${new Date(M.now).toISOString().slice(11, 19)}</span>
    </nav>
</header>

<div class="viewport"><div class="track">
    <section class="screen s-numbers" id="s-numbers">${numbers}</section>
    <section class="screen s-charts" id="s-charts">${charts}</section>
</div></div>

<button class="edge edge-r" data-go="1" type="button" aria-label="charts"></button>
<button class="edge edge-l" data-go="0" type="button" aria-label="numbers"></button>

${renderAbout()}
${renderAnnounce(M, live, tokens)}
<div id="fails-slot">${M.failsOpen ? renderFailsPanel(stats, `?${qs(M)}`, tokens.failsClear) : ""}</div>

<script type="application/json" id="cdata">${data}</script>
<script src="/console.js"></script>
</body></html>`;
}

/* ================================================================ modals */

/* Справка к переключателю «initial». Пишется раз и для будущего себя: через
   полгода «почему у статистики две эпохи» — неочевидный вопрос. */
function renderAbout() {
    return `
<div class="modal-wrap" id="about-stats">
    <a class="modal-back" href="#"></a>
    <div class="modal">
        <div class="modal-head"><span>two eras of statistics</span><a class="modal-x" href="#" aria-label="close">&times;</a></div>
        <div class="modal-body">
            <dl class="ab">
                <dt>what happened</dt>
                <dd>On ${STATS_EPOCH_DAY} the stats layer was reworked. Before that date part of the metrics
                did not exist — unique visitors, waiting-alone time, retention and the connectivity funnel
                were either not collected or counted differently.</dd>
                <dt>why it matters</dt>
                <dd>For older days those values are zero, and a zero reads as &ldquo;no traffic&rdquo;,
                not &ldquo;not measured&rdquo; — the opposite conclusion.</dd>
                <dt>initial</dt>
                <dd>Off (default): every number covers ${STATS_EPOCH_DAY} onward; all-time totals are
                re-summed from daily buckets. On: the full history comes back; on charts the old era
                sits in a shaded band.</dd>
            </dl>
            <p class="note">With initial off, retention reads a little high for now: someone whose first
            visit predates the cutoff counts as a return without counting as a first visit. This washes
            out as the new era grows. Cutoff: <code>STATS_EPOCH_DAY</code> in <code>lib/admin-view.js</code>.</p>
        </div>
    </div>
</div>`;
}

/* Сообщение от разработчика: форма в :target-модалке. Тип выбирается радио
   вне обеих форм: у каждой формы свои required-поля, и скрытое поле никогда
   не блокирует отправку. */
function renderAnnounce(M, live, tokens) {
    const ann = String(M.annState || "");
    const note = ann === "empty" ? `<p class="ann-note is-bad">fill in every field — nothing was sent</p>`
        : /^\d+$/.test(ann) ? `<p class="ann-note">sent live to ${Number(ann)} open client${ann === "1" ? "" : "s"}; the rest get it when they connect</p>` : "";
    const liveHtml = live ? `
            <div class="ann-live">
                <div><span class="ann-k">live</span>${esc(live.kind)} · &ldquo;${esc(live.title)}&rdquo; · ends in ${fmtDur(Math.max(0, Math.round((live.exp - Date.now()) / 1000)))}</div>
                <form class="act-form" method="post" action="/announce/clear?t=${tokens.announceClear}">
                    <button class="act" type="submit">take back</button>
                </form>
            </div>` : `<div class="ann-live is-empty"><span class="ann-k">live</span>nothing</div>`;
    const ttlOpts = `<option value="" selected disabled hidden>choose</option>` + ANNOUNCE_TTL_HOURS.map(h =>
        `<option value="${h}">${h < 24 ? h + " h" : h / 24 + " d"}</option>`).join("");
    /* Одна форма на оба типа: отличается только второе поле (заголовок окна /
       число прогонов) — при смене типа плавно меняется только оно. */
    const form = `<form class="ann-form" method="post" action="/announce?t=${tokens.announce}" autocomplete="off">
            <div class="ann-type">
                <label><input type="radio" name="kind" value="short" id="ann-k-short" required>short · ticker</label>
                <label><input type="radio" name="kind" value="long" id="ann-k-long" required>long · window</label>
            </div>
            <label class="ann-f"><span>banner title</span><input name="title" maxlength="${ANNOUNCE_MAX.title}" required autocomplete="off"></label>
            <div class="ann-f ann-swap">
                <label class="sw-short"><span>ticker runs</span><input name="repeat" type="number" min="1" max="10" step="1" required placeholder="1–10" autocomplete="off"></label>
                <label class="sw-long"><span>window title</span><input name="modalTitle" maxlength="${ANNOUNCE_MAX.modalTitle}" required autocomplete="off" disabled></label>
            </div>
            <label class="ann-f"><span>text</span><textarea name="text" rows="6" maxlength="${ANNOUNCE_MAX.short}" data-max-short="${ANNOUNCE_MAX.short}" data-max-long="${ANNOUNCE_MAX.long}" required autocomplete="off"></textarea></label>
            <div class="ann-end">
                <label class="ann-f"><span>lifetime</span><select name="ttl" required>${ttlOpts}</select></label>
                <button class="act ann-send" type="submit" disabled>send</button>
            </div>
        </form>`;
    const close = "#";
    return `
<div class="modal-wrap" id="announce">
    <a class="modal-back" href="${close}"></a>
    <div class="modal">
        <div class="modal-head"><span>message to everyone online</span><a class="modal-x" href="${close}" aria-label="close">&times;</a></div>
        <div class="modal-body">
            ${note}
            ${liveHtml}
            ${form}
        </div>
    </div>
</div>`;
}

/* ========= FAILED-CONNECTION LOG =========
 * Счётчик failed отвечает «сколько», лог — «почему». Слепок собирает клиент при
 * переходе peer в failed (см. reportFailure в public/webrtc.js), сервер копит
 * последние 100 (lib/stats.js). Всё, что тут рендерится, пришло от клиента —
 * поэтому строго через esc().
 */

/**
 * Автовердикт по слепку: самая вероятная причина провала. Порядок проверок = от
 * самого однозначного диагноза к самому общему; первый сработавший и выигрывает.
 */
export function diagnoseFailure(e) {
    const local = e.local || {};
    const remote = e.remote || {};
    const pairs = e.pairs || {};
    const errs = e.errs || [];
    const remoteTotal = (remote.host || 0) + (remote.srflx || 0) + (remote.prflx || 0) + (remote.relay || 0);
    /* Ошибки, пришедшие именно от НАШЕГО TURN (url `turn:` / `turns:`). Публичные
       STUN'ы сыпят 701 «host lookup» пачками у клиентов с зарезанным DNS — если не
       разделять, их шум перебивает настоящую причину. */
    const turnErrs = errs.filter(x => /^turns?:/i.test(x.url || ""));

    if (errs.some(x => x.code === 401 || x.code === 403)) {
        return { text: "turn auth rejected — check TURN_SECRET / realm", cls: "v-bad" };
    }
    /* 486 = Allocation Quota Reached (RFC 5766). Это НЕ проблема клиента и не NAT:
       coturn отказал в аллокации, упёршись в user-quota/total-quota. Диагноз
       однозначный и чинится конфигом сервера, поэтому идёт раньше всех прочих. */
    if (turnErrs.some(x => x.code === 486)) {
        return { text: "turn refused allocation (486 quota) — raise coturn user-quota/total-quota", cls: "v-bad" };
    }
    /* Пары СОБРАЛИСЬ и прошли проверки, а соединение всё равно объявлено провалом:
       ICE тут ни при чём, дальше ломается DTLS/медиа. Раньше такие записи получали
       вердикт про turn reachability — вводило в заблуждение ровно в тех случаях,
       где TURN отработал штатно (в проде это записи с ms 240s+). */
    /* Поля с 2026-11-29. ICE сходился, а соединение так и не поднялось — ломался
       DTLS. Раньше такие записи (ice=disconnected, conn=failed за <1 s) уходили в
       «no pairs formed», потому что к моменту getStats транспорт уже снесён. */
    if (e.dtls === "failed") {
        return { text: "dtls handshake failed after ice — not nat/turn", cls: "v-bad" };
    }
    if (e.iceUp === true) {
        return { text: "ice connected, connection never came up — dtls/handshake, not nat/turn", cls: "v-bad" };
    }
    if ((pairs.succeeded || 0) > 0) {
        return { text: "ice connected, pairs ok — media/dtls never started, not a turn issue", cls: "v-bad" };
    }
    /* До нас не доехал ни один ответ от TURN. Отдельно от «0 relay-кандидатов»:
       там аллокация была отвергнута, здесь сервер вообще молчит — обычно UDP
       к нему зарезан у провайдера или порт закрыт. */
    if (turnErrs.length && !local.relay) {
        return { text: "turn unreachable from this client — udp to turn blocked or server down", cls: "v-bad" };
    }
    if (remoteTotal === 0) {
        /* `rc` — прямой счётчик доехавших по сигналингу кандидатов. Он сильнее
           любых догадок по состояниям, поэтому идёт первым. Если поля нет
           (запись старее счётчика) — падаем в прежние эвристики, а не выдумываем. */
        if (typeof e.rc === "number") {
            if (e.rc === 0) {
                if (e.sig === "have-local-offer" || e.sig === "have-remote-offer") {
                    return { text: "peer never answered — no sdp and no candidates arrived", cls: "v-warn" };
                }
                return { text: "sdp exchanged, zero candidates delivered — signalling lost them", cls: "v-bad" };
            }
            /* Кандидаты доехали, а пар в слепке нет. Это не «пары не сложились»:
               Chromium удаляет мёртвые пары до того, как мы снимаем слепок. */
            if ((e.addErr || 0) > 0) {
                return { text: "browser rejected peer candidates — stale session (rebuild race)", cls: "v-bad" };
            }
            if (!Object.keys(local).length && !Object.keys(pairs).length) {
                return { text: "stats empty — peer torn down before snapshot, cause unknown", cls: "v-warn" };
            }
            if (e.rcTypes?.host && !e.rcTypes.srflx && !e.rcTypes.relay) {
                return { text: "only the peer's local addresses arrived — its stun/turn gave nothing", cls: "v-bad" };
            }
            return { text: "candidates arrived, every pair died — path blocked or peer gone", cls: "v-bad" };
        }
        /* Раньше на этот случай всегда писали «signalling lost», и он собирал
           89% лога — то есть не различал ничего. Дальше разводим по signalingState:
           он и говорит, дошёл ли до нас SDP второй стороны. */
        if (e.sig === "have-local-offer" || e.sig === "have-remote-offer") {
            return { text: "peer never answered — sdp exchange never completed", cls: "v-warn" };
        }
        /* stable = offer/answer разошлись успешно, но ни одного кандидата пира так
           и не приехало. Кандидаты — единственный сигналинг без ретрая, поэтому
           это про потерю trickle, а не про то, что пир «не ответил». */
        if (e.sig === "stable") {
            return { text: "sdp exchanged but zero remote candidates — ice trickle lost", cls: "v-bad" };
        }
        if (e.gather === "gathering") {
            return { text: "peer never answered — left early or answer/ice never arrived", cls: "v-warn" };
        }
        return { text: "no remote candidates — signalling or ice trickle lost", cls: "v-bad" };
    }
    if (e.turn && !local.relay) {
        return { text: "turn configured but 0 relay candidates — allocation failed", cls: "v-bad" };
    }
    if (!e.turn) {
        return { text: "no turn on this client — stun-only peer", cls: "v-warn" };
    }
    if (!local.srflx && !local.relay) {
        return { text: "no srflx/relay gathered — udp likely blocked", cls: "v-bad" };
    }
    if (local.relay && remote.relay) {
        return { text: "relay pairs existed but checks failed — turn reachability", cls: "v-warn" };
    }
    if (local.relay && !remote.relay) {
        return { text: "peer gathered no relay — turn failed on the other side", cls: "v-warn" };
    }
    return { text: "symmetric nat / udp blocked on both ends", cls: "v-warn" };
}

/* Короткое имя клиента из UA: «chrome 135 · android 16». Полный UA — под катом. */
function uaShort(ua = "") {
    const m = (re) => (ua.match(re) || [])[1];
    const browser = m(/YaBrowser\/(\d+)/) ? `yandex ${m(/YaBrowser\/(\d+)/)}`
        : m(/Edg\/(\d+)/) ? `edge ${m(/Edg\/(\d+)/)}`
        : m(/OPR\/(\d+)/) ? `opera ${m(/OPR\/(\d+)/)}`
        : m(/Firefox\/(\d+)/) ? `firefox ${m(/Firefox\/(\d+)/)}`
        : m(/Chrome\/(\d+)/) ? `chrome ${m(/Chrome\/(\d+)/)}`
        : m(/Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari/) ? `safari ${m(/Version\/(\d+)/)}` : "";
    const os = m(/Android (\d+)/) ? `android ${m(/Android (\d+)/)}`
        : /iPhone|iPad/.test(ua) ? `ios ${(m(/OS (\d+)_/) || "")}`.trim()
        : /Windows/.test(ua) ? "windows"
        : /Mac OS X/.test(ua) ? "macos"
        : /Linux/.test(ua) ? "linux" : "";
    return [browser, os].filter(Boolean).join(" · ") || "unknown client";
}

/* Лог провалов: журнал по дням, у каждой записи слева время, справа диагноз
   крупно, под ним кто/как одной строкой и технические детали плотным блоком. */
function renderFailsPanel(s, closeHref, clearToken) {
    const list = s.iceFailLog || [];

    const cands = (obj) => ["host", "srflx", "prflx", "relay"]
        .filter(k => k === "relay" || obj[k])
        .map(k => `<span${k === "relay" && !obj[k] ? ' class="zero"' : ""}>${k} ${obj[k] || 0}</span>`)
        .join(" ");
    const pairs = (obj) => {
        const keys = Object.keys(obj);
        return keys.length ? keys.map(k => `${esc(k)} ${obj[k]}`).join(" · ") : `<span class="zero">none</span>`;
    };
    const shortUrl = (u = "") => esc(u.replace(/^(stun|turns?):/, "$1 ").replace(/\?transport=/, " "));

    let lastDay = "";
    const rows = list.slice().reverse().map(e => {
        const v = diagnoseFailure(e);
        const d = new Date(e.at);
        const day = d.toISOString().slice(0, 10);
        const dayHead = day !== lastDay ? `<h3 class="fl-day">${dayTitle(day)}</h3>` : "";
        lastDay = day;
        const meta = [
            uaShort(e.ua),
            e.platform,
            e.effType,
            e.turn ? "turn" : "no turn",
            e.relayOnly ? "force-relay" : "",
            e.attempt > 1 ? `try ${e.attempt}` : "",
            e.room ? `room ${e.room}` : ""
        ].filter(Boolean).map(esc).join(" · ");
        const errs = (e.errs || []).map(x =>
            `<li><span class="code">${x.code}</span>${shortUrl(x.url || "—")}${x.text ? `<em>${esc(x.text)}</em>` : ""}${x.count > 1 ? `<i>×${x.count}</i>` : ""}</li>`).join("");
        return `${dayHead}<article class="fail">
            <div class="fl-when"><b>${d.toISOString().slice(11, 16)}</b><span>${(e.ms / 1000).toFixed(1)}s</span></div>
            <div class="fl-main">
                <p class="fl-v ${v.cls}">${esc(v.text)}</p>
                <p class="fl-meta">${meta}</p>
                <dl class="fl-kv">
                    <dt>state</dt><dd>${esc(e.conn || "?")} · ice ${esc(e.ice || "?")} · gather ${esc(e.gather || "?")} · sig ${esc(e.sig || "?")}</dd>
                    <dt>mine</dt><dd>${cands(e.local || {})}</dd>
                    <dt>peer's</dt><dd>${cands(e.remote || {})}${typeof e.rc === "number" ? ` <span class="dim">· ${e.rc} delivered${e.rcTypes ? ` (${pairs(e.rcTypes)})` : ""}</span>` : ""}</dd>
                    <dt>pairs</dt><dd>${pairs(e.pairs || {})}</dd>
                </dl>
                ${errs ? `<ul class="fl-err">${errs}</ul>` : ""}
                <details class="fl-ua"><summary>user agent</summary>${esc(e.ua || "unknown")}</details>
            </div>
        </article>`;
    }).join("");

    const body = list.length ? rows : `<p class="fl-empty">no failures recorded</p>`;

    /* Скачивание — обычная ссылка (GET, ничего не меняет), очистка — форма с
       POST и токеном (см. actionToken в admin-stats.js). */
    const actions = list.length
        ? `<a class="act" href="/fails.json" download>download</a>
           <form class="act-form" method="post" action="/fails/clear?t=${clearToken}">
               <button class="act act-danger" type="submit">clear</button>
           </form>`
        : "";

    return `<div class="fails-overlay">
        <a class="fails-backdrop js-nav" href="${closeHref}" aria-label="close"></a>
        <div class="fails-panel">
            <div class="fails-head">
                <span class="fh-t">failed connections<i>${list.length}</i></span>
                <span class="fails-actions">
                    ${actions}
                    <a class="x js-nav" href="${closeHref}" aria-label="close">&times;</a>
                </span>
            </div>
            <div class="fails-list">${body}</div>
        </div>
    </div>`;

}

/* ================================================================ style
 * Палитра — графит приложения и почти монохром: цвет только там, где он что-то
 * значит (провал, предупреждение). Цифры — JetBrains Mono Thin, подписи — Light.
 */
const GRAIN = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='.5'/></svg>";

const CSS = `
@font-face{font-family:'JetBrains Mono';font-weight:100;font-display:swap;src:url('/static/fonts/JetBrainsMono-Thin.woff2') format('woff2')}
@font-face{font-family:'JetBrains Mono';font-weight:300;font-display:swap;src:url('/static/fonts/JetBrainsMono-Light.woff2') format('woff2')}
@font-face{font-family:'JetBrains Mono';font-weight:400;font-display:swap;src:url('/static/fonts/JetBrainsMono-Regular.woff2') format('woff2')}
*{box-sizing:border-box}
:root{
    --bg:#0a0a0b;--bg-1:#0f0f10;--bg-2:#151517;
    --hair:rgba(255,255,255,.055);--hair-2:rgba(255,255,255,.1);
    --fg:#e6e6e8;--fg-2:#a8a8ad;--fg-3:#77777d;--fg-4:#4f4f54;
    --warn:#c9a46a;--bad:#c86f69;--good:#9db8a2;
    --top:56px;--side:64px;--grid:rgba(255,255,255,.05);--edge:46px;
    --ease:cubic-bezier(.7,0,.2,1);
}
html,body{margin:0;background:var(--bg);overflow-x:hidden}
html{scrollbar-width:none;overflow-x:hidden;overscroll-behavior-x:none}
html::-webkit-scrollbar{display:none}
body{color:var(--fg);font:300 13px/1.5 'JetBrains Mono',ui-monospace,monospace;-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums;animation:fade .9s ease both}
body::before{content:"";position:fixed;inset:0;background:url("${GRAIN}");opacity:.05;pointer-events:none;z-index:0;mix-blend-mode:overlay}
body::after{content:"";position:fixed;left:50%;top:56%;width:130vh;height:130vh;border-radius:50%;
    border:1px solid rgba(255,255,255,.014);transform:translate(-50%,-50%);pointer-events:none;z-index:0;
    animation:halo 14s ease-in-out infinite}
a{color:inherit}
small{font-size:.8em;color:var(--fg-3);margin-left:6px;letter-spacing:.02em}

/* ── header: live слева, знак по центру, инструменты справа ── */
.top{position:fixed;top:0;left:0;right:0;height:var(--top);z-index:20;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;
    padding:0 var(--side);background:rgba(10,10,11,.82);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,.03)}
.mark{justify-self:center;display:flex;align-items:center;gap:13px;text-decoration:none;font-size:11px;letter-spacing:.42em;color:var(--fg-2)}
.mark .ring{width:17px;height:17px;border-radius:50%;border:1.3px solid rgba(230,230,232,.88);animation:breathe 6.5s ease-in-out infinite}
.pulse{justify-self:start;display:flex;align-items:center;gap:12px;font-size:10px;letter-spacing:.22em;color:var(--fg-4);text-transform:uppercase;cursor:default}
.pulse i{width:5px;height:5px;border-radius:50%;background:var(--fg-4);flex:none}
.pulse b{font-weight:400;color:var(--fg)}
.pulse.on{color:var(--fg-3)}
.pulse.on i{background:var(--fg);animation:beat 2.6s ease-in-out infinite}
.tools{justify-self:end;display:flex;align-items:center;gap:28px;font-size:9.5px;letter-spacing:.26em;text-transform:uppercase}
.tool{color:var(--fg-3);text-decoration:none;transition:color .4s}
.tool:hover,.tool.on{color:var(--fg)}
.tool{position:relative}
.tool.on::before{content:"";position:absolute;left:-10px;top:50%;width:3px;height:3px;margin-top:-2px;border-radius:50%;background:currentColor}
.tool-pair{display:inline-flex;align-items:center;gap:9px}
.tool-q{display:inline-grid;place-items:center;width:15px;height:15px;border:1px solid var(--hair-2);border-radius:50%;font-size:8.5px;letter-spacing:0;transition:color .4s,border-color .4s}
.tool-q:hover{border-color:rgba(255,255,255,.35)}
.clock{color:var(--fg-4);letter-spacing:.16em;min-width:8ch;text-align:right}

/* ── screens ── */
/* Скроллит сама страница (нативный скролл — тачпад, колесо, клавиши работают
   везде). Оба экрана лежат в одной ячейке грида и разъезжаются transform'ом;
   неактивный сжат по высоте до экрана, чтобы не удлинять страницу. */
.viewport{position:relative;z-index:1;padding-top:var(--top);overflow-x:clip}
.track{display:grid}
.screen{grid-area:1/1;min-width:0;padding:14px calc(var(--edge) + 30px) 34px}
.ready .screen{transition:transform 1s var(--ease),opacity 1s var(--ease),filter 1s var(--ease),visibility 0s}
.s-charts{height:calc(100vh - var(--top))}
body[data-screen="1"] .s-numbers,body[data-screen="0"] .s-charts{opacity:0;filter:blur(6px);visibility:hidden;pointer-events:none;
    max-height:calc(100vh - var(--top));overflow:hidden}
body[data-screen="1"] .s-numbers{transform:translateX(-100%)}
body[data-screen="0"] .s-charts{transform:translateX(100%)}
.ready[data-screen="1"] .s-numbers,.ready[data-screen="0"] .s-charts{transition:transform 1s var(--ease),opacity 1s var(--ease),filter 1s var(--ease),visibility 0s 1s}

/* ── edge switch: только линия, на наведении светится. Свечение уходит и под
   хедер (z-index выше хедера, псевдоэлементы событий не ловят), иначе хедер
   срезал бы его ровной кромкой. ── */
.edge{position:fixed;top:var(--top);bottom:0;width:var(--edge);z-index:25;background:none;border:0;padding:0;margin:0;
    cursor:pointer;opacity:0;pointer-events:none;transition:opacity .6s}
.edge-r{right:0}.edge-l{left:0}
body[data-screen="0"] .edge-r,body[data-screen="1"] .edge-l{opacity:1;pointer-events:auto}
.edge::before{content:"";position:absolute;top:calc(8% - var(--top) / 2);bottom:8%;width:1px;pointer-events:none;
    background:linear-gradient(transparent,rgba(255,255,255,.75) 25%,rgba(255,255,255,.75) 75%,transparent);
    opacity:.13;transition:opacity .7s var(--ease),filter .7s var(--ease)}
.edge-r::before{right:12px}.edge-l::before{left:12px}
.edge::after{content:"";position:absolute;top:calc(-1 * var(--top));bottom:0;left:0;right:0;opacity:0;pointer-events:none;transition:opacity .9s var(--ease)}
.edge-r::after{background:linear-gradient(to left,rgba(255,255,255,.035),transparent)}
.edge-l::after{background:linear-gradient(to right,rgba(255,255,255,.035),transparent)}
.edge:hover::after,.edge:focus-visible::after{opacity:1}
.edge:hover::before,.edge:focus-visible::before{opacity:1;filter:drop-shadow(0 0 3px rgba(255,255,255,.55)) drop-shadow(0 0 8px rgba(255,255,255,.18))}
.edge:focus-visible{outline:none}

/* ── numbers: две полосы (today, all time) + темп и сеть ── */
.nx{position:relative;z-index:1}
/* Свободный от полосы-переключателя край экрана выравниваем по хедеру:
   цифры слева — по левому краю шапки, графики справа — по часам. */
@media (min-width:1181px){
    .s-numbers{padding-left:calc(var(--side) - 30px)}
    .s-charts{padding-right:var(--side)}
    .s-charts .c-bar{padding-right:0}
}
/* На десктопе экран цифр — ровно высота окна: полосы по контенту, низ (темп и
   сеть) забирает остаток. Размеры выше завязаны на vh, чтобы ужиматься. */
@media (min-width:1181px) and (min-height:600px){
    .s-numbers{height:calc(100vh - var(--top));padding-top:clamp(4px,1vh,14px);padding-bottom:clamp(8px,1.6vh,20px)}
    .nx{height:100%;display:flex;flex-direction:column}
    .duo{flex:1;min-height:0}
    .duo > .pane{min-height:0;overflow:hidden}
    .pace{display:flex;flex-direction:column}
    .pace .pr:not(.pr-head){flex:1 1 0;min-height:0;max-height:44px}
}
.ph{display:flex;align-items:baseline;gap:14px;margin:0 0 clamp(6px,1.4vh,14px)}
.ph span{font-size:10px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg)}
.strip{padding:clamp(6px,1.3vh,14px) 30px clamp(8px,1.8vh,18px);border-bottom:1px solid var(--hair)}
.strip:first-child{padding-top:8px}
.cells{display:grid;grid-template-columns:repeat(5,minmax(0,1fr))}
.cl{padding:0 26px;border-left:1px solid var(--hair);min-width:0}
.cl:first-child{padding-left:0;border-left:0}
.m-k{font-size:9.5px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-3);margin-bottom:clamp(3px,.8vh,8px)}
.m-v{font-weight:100;font-size:clamp(24px,min(2.5vw,4.2vh),38px);line-height:1;letter-spacing:-.04em;margin:0 0 clamp(5px,1.2vh,12px);white-space:nowrap}
.m-v small{font-size:.24em;letter-spacing:.24em;text-transform:uppercase;margin-left:10px;vertical-align:middle;color:var(--fg-3)}
.kv{list-style:none;margin:0;padding:0}
.kv li{display:flex;align-items:baseline;gap:12px;padding:clamp(2px,.5vh,5px) 0;border-top:1px solid var(--hair);font-size:11px;color:var(--fg-3)}
.kv li:first-child{border-top:0}
.kv li span{flex:1;white-space:nowrap}
.kv li b{font-weight:300;color:var(--fg);white-space:nowrap}
.kv li b small{margin-left:8px;color:var(--fg-4)}
.dl{font-size:10.5px}
.up{color:var(--good)}.down{color:var(--bad)}.flat{color:var(--fg-4)}
.dnav{display:flex;align-items:baseline;gap:6px;margin-left:-6px}
/* место под дату зарезервировано: «today» и «dec 16» стоят по центру слота, стрелки не двигаются */
.dnav .dn-cur{width:6.6em;text-indent:.34em;text-align:center;font-size:10px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg);white-space:nowrap}
.dnav a{width:14px;text-align:center}
.dnav a{text-decoration:none;color:var(--fg-3);font-size:15px;line-height:1;transition:color .4s}
.dnav a:hover{color:var(--fg)}
.dnav .off{opacity:.2;pointer-events:none}
.funnel{display:flex;flex-direction:column}
.f-row{display:grid;grid-template-columns:52px 1fr auto 30px;align-items:center;gap:10px;font-size:10.5px;color:var(--fg-3);padding:clamp(1px,.3vh,3px) 0}
.f-bar{height:2px;background:var(--hair)}
.f-bar i{display:block;height:100%;background:var(--fg-2)}
.f-row:last-child .f-bar i{background:var(--fg)}
.f-v{color:var(--fg);text-align:right}.f-p{text-align:right;color:var(--fg-4)}
.split{display:flex;gap:2px;height:3px;background:var(--hair)}
.split i{display:block}.sp-a{background:var(--fg)}.sp-b{background:var(--fg-4)}
.split-k{display:flex;justify-content:space-between;margin:clamp(4px,.7vh,7px) 0 clamp(3px,.6vh,6px);font-size:10px;color:var(--fg-4);letter-spacing:.06em}
.split.is-empty{margin-bottom:24px}
.duo{display:grid;grid-template-columns:minmax(0,1fr) clamp(300px,26vw,400px)}
.pane{padding:clamp(8px,1.6vh,16px) 30px clamp(8px,1.8vh,18px);min-width:0}
.pane + .pane{border-left:1px solid var(--hair)}
/* темп */
.pr{display:grid;grid-template-columns:110px 92px minmax(0,1fr) 64px 80px;align-items:center;gap:16px;padding:clamp(1px,.45vh,5px) 0;font-size:11px;line-height:1.1;color:var(--fg-3)}
.pr + .pr{border-top:1px solid var(--hair)}
.pr-head{padding-bottom:0;font-size:9px;letter-spacing:.24em;text-transform:uppercase;color:var(--fg-4)}
.pr-now{font-weight:300;font-size:13px;color:var(--fg);text-align:right;white-space:nowrap}
.pr-head .pr-now{font-size:9px;font-weight:400;color:var(--fg-4)}
.pr-bar{position:relative;height:9px}
.pr-bar::before{content:"";position:absolute;left:50%;top:-4px;bottom:-4px;width:1px;background:var(--hair-2)}
.pr-bar i{position:absolute;top:2px;height:5px;border-radius:1px}
.pr-bar i.up{background:var(--good)}.pr-bar i.down{background:var(--bad)}.pr-bar i.flat{display:none}
.pr-head .pr-bar::before{display:none}
.pr-d{text-align:right;white-space:nowrap}
.pr-was{text-align:right;color:var(--fg-4);white-space:nowrap}
/* сеть: точка статуса и иконка лога сверху, крупное кольцо, строки прижаты к низу */
.net{display:flex;flex-direction:column;min-height:0}
.donut .st-ring{fill:none;stroke-width:.9px;vector-effect:non-scaling-stroke;stroke:var(--fg-4);animation:str 9s ease-in-out infinite}
.donut .st-ring.st-good{stroke:#8fd19e}.donut .st-ring.st-warn{stroke:#e3b35e}.donut .st-ring.st-bad{stroke:#e2645c}
.fl-open{color:inherit;text-decoration:none;border-bottom:1px dotted var(--hair-2);padding-bottom:1px;transition:color .4s,border-color .4s}
.fl-open:hover{color:var(--fg);border-color:var(--fg-3)}
.donut-w{position:relative;flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center;margin:0 0 clamp(10px,2vh,22px)}
.donut{height:100%;max-height:230px;max-width:100%;aspect-ratio:1;width:auto;display:block}
.donut circle{fill:none;stroke-width:4.5}
.d-bg{stroke:var(--hair)}
.d-d{stroke:var(--fg)}.d-r{stroke:var(--fg-3)}.d-f{stroke:var(--bad)}
.donut-c{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px}
.donut-c b{font-weight:100;font-size:clamp(26px,4.4vh,48px);letter-spacing:-.04em;line-height:1}
.donut-c b small{font-size:.36em;margin-left:2px;color:var(--fg-3)}
.donut-c em{font-style:normal;font-size:8.5px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-3)}
.lg{list-style:none;margin:0;padding:0;flex:none}
.lg li{display:flex;align-items:baseline;gap:10px;padding:clamp(1px,.4vh,5px) 0;font-size:11px;color:var(--fg-3)}
.lg li span{flex:1;white-space:nowrap}
.lg li b{font-weight:300;color:var(--fg)}
.lg li small{min-width:3.5ch;text-align:right;color:var(--fg-4)}
.lg li.sub{padding:0 0 4px 18px;font-size:9.5px;color:var(--fg-4)}
.lg li.sep{border-top:1px solid var(--hair);margin-top:clamp(2px,.4vh,4px);padding-top:clamp(4px,.9vh,9px)}
.sw{width:8px;height:8px;border-radius:50%;flex:none;align-self:center;border:1px solid var(--hair-2)}
.sw-d{background:var(--fg);border-color:var(--fg)}.sw-r{background:var(--fg-3);border-color:var(--fg-3)}.sw-f{background:var(--bad);border-color:var(--bad)}
.lnk{text-decoration:none;transition:color .4s}.lnk:hover{color:var(--fg)}

/* ── charts ── */
.c-bar{display:flex;align-items:baseline;justify-content:space-between;padding:10px 26px 14px;position:relative;z-index:1}
.c-h{font-size:9.5px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-3)}
.seg{display:flex;gap:22px;font-size:9.5px;letter-spacing:.26em;text-transform:uppercase}
.seg a{text-decoration:none;color:var(--fg-4);transition:color .4s}
.seg a:hover,.seg a.on{color:var(--fg)}
.c-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1fr);grid-template-rows:minmax(250px,1.2fr) minmax(220px,1fr);
    height:calc(100% - 52px);position:relative;z-index:1;transition:grid-template-columns .65s var(--ease)}
/* Порядок: при раскрытии сначала расходится место, потом проявляются графики;
   при сворачивании — наоборот: графики гаснут, затем место схлопывается. */
body.side-off .c-grid{grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,0fr);transition-delay:.28s}
.chart.c-side{grid-column:4;overflow:hidden;transition:opacity .45s ease .6s}
.chart[data-chart="weekday"]{grid-row:1}.chart[data-chart="net"]{grid-row:2}
body.side-off .chart.c-side{opacity:0;pointer-events:none;transition:opacity .25s ease 0s}
.chart.c-side > *{min-width:240px}
/* черта-переключатель на левой границе бокового столбца; в свёрнутом — у правого края */
.side-tg{position:absolute;top:0;bottom:0;left:75%;width:18px;margin-left:-9px;padding:0;border:0;background:none;cursor:pointer;z-index:3;transition:left .65s var(--ease)}
body.side-off .side-tg{transition-delay:.28s}
body.side-off .side-tg{left:100%}
.side-tg::before{content:"";position:absolute;left:50%;top:8%;bottom:8%;width:1px;background:linear-gradient(transparent,rgba(255,255,255,.75) 25%,rgba(255,255,255,.75) 75%,transparent);opacity:.14;transition:opacity .7s var(--ease),filter .7s var(--ease)}
.side-tg:hover::before{opacity:1;filter:drop-shadow(0 0 3px rgba(255,255,255,.55)) drop-shadow(0 0 8px rgba(255,255,255,.18))}
.chart{margin:0;padding:22px 26px 12px;display:flex;flex-direction:column;border-top:1px solid var(--hair);border-left:1px solid var(--hair);min-width:0;min-height:0}
.chart.c-wide{grid-column:span 3;border-left:0}
.chart.c-l{border-left:0}
figcaption{display:flex;align-items:baseline;gap:20px;margin-bottom:16px;font-size:9.5px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-3);white-space:nowrap;overflow:hidden}
.c-l{display:flex;gap:14px;min-width:0;overflow:hidden;letter-spacing:.1em;text-transform:lowercase;color:var(--fg-4)}
.c-a{flex:none;margin-left:auto;text-transform:none;letter-spacing:.08em;color:var(--fg-2)}
.k{display:inline-block;width:12px;height:0;border-top:1.5px solid var(--fg);vertical-align:middle;margin:0 6px 2px 0}
.k-lo{border-color:rgba(230,230,232,.32)}
.k-dash{border-top-style:dashed;border-color:rgba(230,230,232,.45)}
.k-area{border-color:var(--fg);box-shadow:0 4px 6px -3px rgba(255,255,255,.25)}
.k-bar,.k-bar-mid,.k-bar-lo,.k-bar-bad{width:6px;height:9px;border:0;background:rgba(236,236,238,.9);margin-bottom:0}
.k-bar-mid{background:rgba(236,236,238,.42)}.k-bar-lo{background:rgba(236,236,238,.16)}.k-bar-bad{background:var(--bad)}
/* тело графика — почти на всю ячейку: 8px слева, справа поле под шкалу;
   линии сетки тянутся до разделителей ячейки */
.plot{position:relative;flex:1;min-height:90px;margin:0 10px 0 -26px}
.plot::before{content:"";position:absolute;top:0;bottom:0;left:0;right:-36px;pointer-events:none;
    background:linear-gradient(var(--grid),var(--grid)) top/100% 1px no-repeat,linear-gradient(var(--grid),var(--grid)) center/100% 1px no-repeat,linear-gradient(var(--grid),var(--grid)) bottom/100% 1px no-repeat}
.plot svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.band{fill:rgba(255,255,255,.022)}
.band-lab{position:absolute;top:4px;left:8px;font-size:8px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-4)}
.ln{fill:none;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}
.ln-hi{stroke:#ececee}
.ln-lo{stroke:rgba(230,230,232,.32);stroke-width:1.2}
.ln-dash{stroke:rgba(230,230,232,.4);stroke-width:1.1;stroke-dasharray:2 5}
.b-hi{fill:rgba(236,236,238,.88)}.b-mid{fill:rgba(236,236,238,.36)}.b-lo{fill:rgba(236,236,238,.13)}.b-bad{fill:rgba(200,111,105,.85)}
.old{opacity:.4}
/* подписи шкалы — в правом поле графика, на своей линии (фон рвёт линию под текстом) */
.yl span{position:absolute;left:calc(100% + 4px);transform:translateY(-50%);padding:0 3px;background:var(--bg);z-index:1;font-size:9px;letter-spacing:.08em;color:var(--fg-4)}
.xl{position:relative;height:16px;margin:9px 10px 0 -26px}
.xl span:first-child{transform:none}
/* правый столбец: тело графика с отступом от разделителя, сетка — до него */
.chart.c-side .plot,.chart.c-side .xl{margin-left:-8px}
.chart.c-side .plot::before{left:-18px}
.xl span{position:absolute;transform:translateX(-50%);font-size:9px;letter-spacing:.08em;color:var(--fg-4);white-space:nowrap}
.empty{flex:1;display:grid;place-items:center;color:var(--fg-4);font-size:9.5px;letter-spacing:.34em;text-transform:uppercase}
.cross{position:absolute;top:-6px;bottom:0;width:1px;margin-left:-.5px;pointer-events:none;opacity:0;transition:opacity .25s;
    background:linear-gradient(transparent,rgba(255,255,255,.24) 18%,rgba(255,255,255,.24) 92%,transparent)}
.plot.is-x .cross{opacity:1}
.tip{position:absolute;top:0;z-index:3;min-width:168px;padding:11px 13px 9px;pointer-events:none;opacity:0;transition:opacity .2s;
    background:rgba(13,13,14,.9);border:1px solid var(--hair-2);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.plot.is-on .tip{opacity:1}
.tip h4{margin:0 0 7px;font-weight:300;font-size:9px;letter-spacing:.26em;text-transform:uppercase;color:var(--fg-3)}
.tip div{display:flex;justify-content:space-between;gap:22px;font-size:10.5px;line-height:1.75;color:var(--fg-3)}
.tip b{font-weight:300;color:var(--fg)}
.pt{position:absolute;width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;background:var(--bg);border:1.4px solid var(--fg);pointer-events:none;z-index:2}
.pt + .pt{border-color:rgba(230,230,232,.45)}
.now{position:absolute;width:5px;height:5px;margin:-2.5px 0 0 -2.5px;border-radius:50%;background:var(--fg);pointer-events:none;animation:ping 2.8s ease-out infinite}

/* ── modals: без коробки — колонка на тёмной вуали, поля одной линией ── */
.modal-wrap{display:none;position:fixed;inset:0;z-index:60;place-items:center}
.modal-wrap:target{display:grid}
.modal-wrap.out .modal-back{animation:fadeOut .35s ease forwards}
.modal-wrap.out .modal{animation:sinkOut .35s var(--ease) forwards}
.modal-back{position:absolute;inset:0;background:rgba(6,6,7,.86);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);animation:fade .5s ease both}
.modal{position:relative;width:min(560px,90vw);max-height:86vh;overflow:auto;scrollbar-width:none;animation:rise .7s var(--ease) both}
.modal-head{display:flex;justify-content:space-between;align-items:baseline;padding:0 0 26px;font-size:10px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg)}
.modal-x{color:var(--fg-3);text-decoration:none;font-size:18px;line-height:1;transition:color .4s}.modal-x:hover{color:var(--fg)}
.modal-body{font-size:12px;line-height:1.75;color:var(--fg-2)}
.modal-body p{margin:0 0 14px}.modal-body b{font-weight:400;color:var(--fg)}
.note{color:var(--fg-4);font-size:10.5px;line-height:1.7}
code{color:var(--fg-2)}
/* справка: подпись слева, текст справа */
.ab{display:grid;grid-template-columns:110px minmax(0,1fr);gap:18px 26px;margin:0}
.ab dt{padding-top:4px;font-size:9px;letter-spacing:.3em;text-transform:uppercase;color:var(--fg-4)}
.ab dd{margin:0;color:var(--fg-2)}
.ab + .note{margin-top:26px;padding-top:18px;border-top:1px solid var(--hair)}
/* сообщение */
.ann-live{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:0 0 22px;margin:0 0 22px;border-bottom:1px solid var(--hair);font-size:11px;color:var(--fg)}
.ann-live.is-empty{color:var(--fg-4)}
.ann-k{font-size:9px;letter-spacing:.3em;text-transform:uppercase;color:var(--fg-4);margin-right:14px}
.ann-note{color:var(--fg)}.ann-note.is-bad{color:var(--bad)}
.ann-type{display:flex;gap:28px;margin:0 0 24px}
.ann-type label{position:relative;cursor:pointer;padding:6px 0;font-size:9.5px;letter-spacing:.3em;text-transform:uppercase;color:var(--fg-4);transition:color .4s}
.ann-type label:hover{color:var(--fg-2)}
.ann-type input{position:absolute;opacity:0;pointer-events:none}
.ann-type label::after{content:"";position:absolute;left:0;right:.3em;bottom:0;height:1px;background:var(--fg);transform:scaleX(0);transform-origin:left;transition:transform .6s var(--ease)}
.ann-type label:has(input:checked){color:var(--fg)}
.ann-type label:has(input:checked)::after{transform:none}
.ann-f.ann-swap{display:grid}
.ann-swap > label{grid-area:1/1;transition:opacity .45s ease,visibility 0s}
.ann-swap > label:has(input:disabled){opacity:0;visibility:hidden;transition:opacity .3s ease,visibility 0s .3s}
.ann-swap > label > span{display:block;margin-bottom:6px;font-size:9px;letter-spacing:.3em;text-transform:uppercase;color:var(--fg-4)}
.ann-end{display:flex;align-items:flex-end;gap:26px}
.ann-end .ann-f{flex:1;margin:0}
.ann-f{display:block;margin:0 0 20px}
.ann-f>span:first-child{display:block;margin-bottom:6px;font-size:9px;letter-spacing:.3em;text-transform:uppercase;color:var(--fg-4)}
.ann-f input,.ann-f textarea,.ann-f select{width:100%;background:transparent;border:0;border-bottom:1px solid var(--hair-2);color:var(--fg);font:inherit;font-size:12.5px;padding:7px 0;border-radius:0;transition:border-color .4s}
.ann-f textarea{resize:vertical;min-height:110px;line-height:1.6;border:1px solid var(--hair);padding:10px 12px}
.ann-f select{appearance:none;-webkit-appearance:none;cursor:pointer}
.ann-f select option{background:var(--bg-1)}
.ann-f input:focus,.ann-f textarea:focus,.ann-f select:focus{outline:none;border-color:rgba(255,255,255,.35)}
.ann-send{flex:none;padding:8px 0;transition:color .4s,opacity .4s}
.ann-send:disabled{opacity:.25;cursor:default}
.ann-send:disabled:hover{color:var(--fg-2)}
.act{display:inline-block;background:none;border:0;padding:4px 0;color:var(--fg-2);font:inherit;font-size:9.5px;letter-spacing:.3em;text-transform:uppercase;cursor:pointer;text-decoration:none;transition:color .4s}
.act:hover{color:var(--fg)}
.ann-send::after{content:" →";letter-spacing:0}
.act-danger{color:var(--bad)}.act-danger:hover{color:#e2645c}
.act-form{display:inline;margin:0}

/* ── failure log drawer ── */
.fails-overlay{position:fixed;inset:0;z-index:50}
.fails-backdrop{position:absolute;inset:0;background:rgba(6,6,7,.62);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);animation:fade .55s ease both}
.fails-panel{position:absolute;top:0;right:0;bottom:0;width:min(760px,96vw);display:flex;flex-direction:column;background:var(--bg);border-left:1px solid var(--hair);animation:slide .7s var(--ease) .08s both}
.fails-overlay.out .fails-backdrop{animation:fadeOut .35s ease forwards}
.fails-overlay.out .fails-panel{animation:slideOut .35s var(--ease) forwards}
.fails-head{display:flex;justify-content:space-between;align-items:center;padding:0 var(--side) 0 34px;height:var(--top);border-bottom:1px solid var(--hair);flex:none}
.fh-t{font-size:10px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg)}
.fh-t i{font-style:normal;margin-left:14px;letter-spacing:.06em;color:var(--fg-4)}
.fails-actions{display:flex;align-items:center;gap:26px}
.fails-head .x{color:var(--fg-3);text-decoration:none;font-size:18px;line-height:1;transition:color .4s}
.fails-head .x:hover{color:var(--fg)}
.fails-list{overflow:auto;padding:6px 34px 40px;scrollbar-width:thin;scrollbar-color:var(--hair-2) transparent}
.fl-day{margin:26px 0 6px;font-weight:400;font-size:9.5px;letter-spacing:.34em;text-transform:uppercase;color:var(--fg-4)}
.fail{display:grid;grid-template-columns:62px minmax(0,1fr);gap:0 22px;padding:18px 0;border-top:1px solid var(--hair)}
.fl-day + .fail{border-top:0}
.fl-when{display:flex;flex-direction:column;gap:5px}
.fl-when b{font-weight:300;font-size:15px;color:var(--fg);letter-spacing:.02em}
.fl-when span{font-size:9.5px;color:var(--fg-4)}
.fl-v{margin:1px 0 6px;font-size:12.5px;line-height:1.45;color:var(--fg)}
.fl-v::before{content:"";display:inline-block;width:5px;height:5px;border-radius:50%;margin:0 10px 2px 0;vertical-align:middle;background:var(--fg-3)}
.fl-v.v-bad::before{background:var(--bad)}.fl-v.v-warn::before{background:var(--warn)}
.fl-meta{margin:0 0 12px;font-size:10.5px;color:var(--fg-3)}
.fl-kv{display:grid;grid-template-columns:56px minmax(0,1fr);gap:4px 14px;margin:0;font-size:10.5px}
.fl-kv dt{color:var(--fg-4)}
.fl-kv dd{margin:0;color:var(--fg-2)}
.fl-kv .zero,.fl-err .zero{color:var(--bad)}
.fl-kv .dim{color:var(--fg-4)}
.fl-err{list-style:none;margin:10px 0 0;padding:10px 0 0;border-top:1px dashed var(--hair);font-size:10px;color:var(--fg-3)}
.fl-err li{padding:2px 0;word-break:break-word}
.fl-err .code{display:inline-block;min-width:3ch;margin-right:10px;color:var(--warn)}
.fl-err em{font-style:normal;color:var(--fg-4);margin-left:8px}
.fl-err i{font-style:normal;color:var(--fg-4);margin-left:6px}
.fl-ua{margin-top:8px;font-size:9.5px;color:var(--fg-4);word-break:break-all}
.fl-ua summary{cursor:pointer;list-style:none;letter-spacing:.2em;text-transform:uppercase;font-size:8.5px;color:var(--fg-4);transition:color .3s}
.fl-ua summary::-webkit-details-marker{display:none}
.fl-ua summary:hover,.fl-ua[open] summary{color:var(--fg-3)}
.fl-ua[open]{padding-bottom:2px}
.fl-ua[open] summary{margin-bottom:6px}
.fl-empty{padding:80px 0;text-align:center;color:var(--fg-4);font-size:10px;letter-spacing:.3em;text-transform:uppercase}



@keyframes breathe{0%,100%{opacity:.55}50%{opacity:1}}
@keyframes beat{0%,100%{box-shadow:0 0 0 0 rgba(255,255,255,.35)}50%{box-shadow:0 0 0 5px rgba(255,255,255,0)}}
@keyframes ping{0%{box-shadow:0 0 0 0 rgba(255,255,255,.45)}80%,100%{box-shadow:0 0 0 9px rgba(255,255,255,0)}}
@keyframes halo{0%,100%{opacity:.6;transform:translate(-50%,-50%) scale(1)}50%{opacity:1;transform:translate(-50%,-50%) scale(1.015)}}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
@keyframes str{0%,100%{opacity:.12}50%{opacity:.7}}
@keyframes sinkOut{from{opacity:1;transform:none}to{opacity:0;transform:translateY(8px)}}
@keyframes fadeOut{from{opacity:1}to{opacity:0}}
@keyframes slideOut{from{transform:none;opacity:1}to{transform:translateX(40px);opacity:0}}
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes slide{from{transform:translateX(40px);opacity:0}to{transform:none;opacity:1}}

/* низкое окно: сеть компактнее — кольцо меньше, без разбивки relay по транспортам */
@media (min-width:1181px) and (max-height:800px){
    .lg li.sub{display:none}
    .donut-c em{display:none}
}
@media (max-width:1180px){
    .cells{grid-template-columns:repeat(2,minmax(0,1fr));gap:26px 0}
    .cl{border-left:0;padding:0 20px 0 0}
    .duo{grid-template-columns:1fr}
    .pane + .pane{border-left:0;border-top:1px solid var(--hair)}
    .pr{grid-template-columns:90px 80px minmax(0,1fr) 54px 64px;gap:10px}
    .c-grid{grid-template-columns:1fr;grid-template-rows:none;height:auto}
    .s-charts{height:auto}
    .chart,.chart.c-wide{grid-column:auto;border-left:0;height:300px}
    .chart.c-side{grid-column:auto;grid-row:auto}
    .side-tg{display:none}
    body.side-off .chart.c-side{opacity:1;pointer-events:auto}
    .mark span{display:none}
}
@media (max-width:640px){
    :root{--edge:30px}
    .top{padding:0 18px}
    .screen{padding:10px calc(var(--edge) + 8px) 30px}
    .cells{grid-template-columns:1fr}
    .pr{grid-template-columns:80px 64px minmax(0,1fr) 48px;}
    .pr-was{display:none}
    .donut-w{flex:none;height:170px}
    .clock{display:none}
    .tools{gap:16px}
}
@media (hover:none){.edge::before{background:linear-gradient(transparent,rgba(255,255,255,.3) 30%,rgba(255,255,255,.3) 70%,transparent)}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
`;

/* ================================================================ script
 * Отдаётся как /console.js (CSP админки разрешает скрипты только со своего
 * домена). Что делает:
 *   - переключает экраны (полоса у края, ← →);
 *     выбранный экран помнит sessionStorage — переходы по дням/периодам его
 *     не сбрасывают;
 *   - подсказки на графиках: перекрестие синхронно на всех графиках по дням,
 *     в наведённом — карточка с числами дня и точки на линиях;
 *   - тихо обновляет данные раз в 15 с без перезагрузки (на паузе, пока
 *     открыта модалка/лог, страница скрыта или курсор на графике);
 *   - часы в хедере.
 */
export const CONSOLE_JS = `(() => {
    const body = document.body;
    const KEY = "void-admin-screen";
    let data = JSON.parse(document.getElementById("cdata").textContent || "{}");

    const setScreen = (i, save = true) => {
        if (body.dataset.screen !== String(i) && save) window.scrollTo({ top: 0, behavior: "smooth" });
        body.dataset.screen = String(i);
        if (save) try { sessionStorage.setItem(KEY, String(i)); } catch (_) {}
    };
    try { const s = sessionStorage.getItem(KEY); if (s === "1") setScreen(1, false); } catch (_) {}
    requestAnimationFrame(() => requestAnimationFrame(() => body.classList.add("ready")));

    /* боковой столбец по умолчанию свёрнут (класс приходит с сервера), раскрытие запоминаем */
    const SIDE = "void-admin-side-open";
    try { if (localStorage.getItem(SIDE) === "1") body.classList.remove("side-off"); } catch (_) {}
    document.addEventListener("click", (e) => {
        const b = e.target.closest("[data-go]");
        if (b) setScreen(+b.dataset.go);
        if (e.target.closest(".side-tg")) {
            const off = body.classList.toggle("side-off");
            try { localStorage.setItem(SIDE, off ? "0" : "1"); } catch (_) {}
        }
    });
    document.addEventListener("keydown", (e) => {
        if (e.target.closest("input,textarea,select") || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "ArrowRight") setScreen(1);
        if (e.key === "ArrowLeft") setScreen(0);
    });

    /* ---- chart hover ---- */
    let hovering = false;
    const plots = () => [...document.querySelectorAll(".plot")];
    const clearAll = () => plots().forEach(p => {
        p.classList.remove("is-x", "is-on");
        p.querySelectorAll(".pt").forEach(d => d.remove());
    });
    const show = (plot, i) => {
        const n = +plot.dataset.n;
        const sync = plot.dataset.sync === "1";
        const at = (p, k) => (+p.dataset.c + k / Math.max(0.5, +p.dataset.n - 0.5)) * 100;
        const left = at(plot, i).toFixed(3) + "%";
        plots().forEach(p => {
            const same = p === plot;
            if (!same && !(sync && p.dataset.sync === "1" && +p.dataset.n === n)) {
                p.classList.remove("is-x", "is-on");
                p.querySelectorAll(".pt").forEach(d => d.remove());
                return;
            }
            p.classList.add("is-x");
            p.querySelector(".cross").style.left = at(p, i).toFixed(3) + "%";
            p.classList.toggle("is-on", same);
            p.querySelectorAll(".pt").forEach(d => d.remove());
        });
        const id = plot.closest(".chart").dataset.chart;
        const c = data[id];
        if (!c) return;
        for (const ys of c.dots || []) {
            const pt = document.createElement("i");
            pt.className = "pt";
            pt.style.left = left;
            pt.style.top = (ys[i] * 100).toFixed(3) + "%";
            plot.appendChild(pt);
        }
        const tip = plot.querySelector(".tip");
        tip.replaceChildren();
        const h = document.createElement("h4");
        h.textContent = (c.titles || [])[i] || "";
        tip.appendChild(h);
        for (const [k, v] of (c.rows || [])[i] || []) {
            const row = document.createElement("div");
            const a = document.createElement("span"); a.textContent = k;
            const b = document.createElement("b"); b.textContent = v;
            row.append(a, b);
            tip.appendChild(row);
        }
        const w = plot.clientWidth, x = at(plot, i) / 100 * w, tw = tip.offsetWidth;
        tip.style.left = (x + 16 + tw > w ? Math.max(0, x - 16 - tw) : x + 16) + "px";
    };
    document.addEventListener("pointermove", (e) => {
        const plot = e.target.closest && e.target.closest(".plot");
        if (!plot) { if (hovering) { hovering = false; clearAll(); } return; }
        hovering = true;
        const r = plot.getBoundingClientRect();
        const n = +plot.dataset.n;
        const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width - +plot.dataset.c) * Math.max(0.5, n - 0.5))));
        if (plot._i === i && plot.classList.contains("is-on")) return;
        plots().forEach(p => { p._i = -1; });
        plot._i = i;
        show(plot, i);
    });
    document.addEventListener("pointerleave", () => { hovering = false; clearAll(); });

    /* Подмена DOM перезапускает CSS-анимации (кольцо статуса, точка «сейчас»).
       Привязываем их к началу таймлайна — фаза не сбивается при обновлении. */
    const syncAnims = () => document.querySelectorAll(".st-ring,.now").forEach(el =>
        el.getAnimations().forEach(a => { a.startTime = 0; }));
    syncAnims();

    /* Подписи дней: первая прижата к левому краю и шире прочих — на узких
       графиках налезает на соседнюю. Прячем те, что упираются в предыдущую. */
    const fitLabels = () => document.querySelectorAll(".xl").forEach(xl => {
        let edge = -Infinity;
        const spans = [...xl.children];
        spans.forEach(sp => { sp.style.visibility = ""; });
        spans.forEach((sp, k) => {
            const r = sp.getBoundingClientRect();
            if (r.left < edge + 8 && k !== spans.length - 1) { sp.style.visibility = "hidden"; return; }
            edge = r.right;
        });
    });
    fitLabels();
    window.addEventListener("load", fitLabels);
    if (document.fonts) document.fonts.ready.then(fitLabels);
    window.addEventListener("resize", fitLabels);
    document.addEventListener("transitionend", (e) => { if (e.target.classList && e.target.classList.contains("c-grid")) fitLabels(); });

    /* ---- clock ---- */
    setInterval(() => {
        const c = document.getElementById("clock");
        if (c) c.textContent = new Date().toISOString().slice(11, 19);
    }, 1000);

    /* Отметка «сообщение отправлено» живёт в query (?msg=1&ann=…) — показали и
       убрали из адреса, чтобы обновление/навигация её не тащили дальше. */
    {
        const u = new URL(location.href);
        if (u.searchParams.has("msg") || u.searchParams.has("ann")) {
            u.searchParams.delete("msg");
            u.searchParams.delete("ann");
            history.replaceState(null, "", u.pathname + u.search + u.hash);
        }
    }

    /* ---- подмена данных без перезагрузки: период, день, initial, тихий refresh ---- */
    const swap = (doc) => {
        for (const id of ["s-numbers", "s-charts"]) {
            const n = doc.getElementById(id);
            if (n) document.getElementById(id).replaceChildren(...n.childNodes);
        }
        const np = doc.getElementById("pulse");
        if (np) document.getElementById("pulse").replaceWith(np);
        const nt = doc.querySelector(".tools");
        if (nt) document.querySelector(".tools").replaceWith(nt);
        const nf = doc.getElementById("fails-slot");
        if (nf) document.getElementById("fails-slot").replaceChildren(...nf.childNodes);
        body.dataset.pause = doc.body.dataset.pause || "0";
        syncAnims();
        fitLabels();
        const nd = doc.getElementById("cdata");
        if (nd) data = JSON.parse(nd.textContent || "{}");
    };
    let loading = false;
    const load = async (url) => {
        if (loading) return false;
        loading = true;
        try {
            const r = await fetch(url, { credentials: "same-origin", cache: "no-store" });
            if (!r.ok || r.redirected) { location.href = url; return false; }
            const doc = new DOMParser().parseFromString(await r.text(), "text/html");
            if (!doc.getElementById("s-numbers")) { location.href = url; return false; }
            swap(doc);
            return true;
        } catch (_) {
            return false;
        } finally {
            loading = false;
        }
    };
    document.addEventListener("click", async (e) => {
        const a = e.target.closest && e.target.closest("a.js-nav");
        if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        /* закрытие лога: сначала даём панели уехать, потом меняем страницу */
        const ov = a.closest(".fails-overlay");
        if (ov) { ov.classList.add("out"); await new Promise(r => setTimeout(r, 340)); }
        if (await load(a.href)) history.pushState(null, "", a.href);
    });
    window.addEventListener("popstate", () => load(location.href));

    /* ---- модалки: плавное закрытие, переключение типа, send только при заполненной форме ---- */
    document.addEventListener("click", (e) => {
        const a = e.target.closest && e.target.closest(".modal-back,.modal-x");
        if (!a) return;
        e.preventDefault();
        const w = a.closest(".modal-wrap");
        w.classList.add("out");
        setTimeout(() => {
            w.classList.remove("out");
            location.hash = "";
            history.replaceState(null, "", location.pathname + location.search);
        }, 340);
    });
    document.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        const x = document.querySelector(".modal-wrap:target .modal-x");
        if (x) x.click();
    });
    const annSync = (f) => {
        const k = f.querySelector("input[name=kind]:checked");
        const long = k && k.value === "long";
        f.querySelector("[name=repeat]").disabled = long;
        f.querySelector("[name=modalTitle]").disabled = !long;
        const t = f.querySelector("textarea[name=text]");
        t.maxLength = +(long ? t.dataset.maxLong : t.dataset.maxShort);
        f.querySelector(".ann-send").disabled = !f.checkValidity();
    };
    for (const ev of ["input", "change"]) document.addEventListener(ev, (e) => {
        const f = e.target.closest && e.target.closest(".ann-form");
        if (f) annSync(f);
    });

    /* ---- quiet refresh ---- */
    const paused = () => document.hidden || hovering || loading || location.hash.length > 1
        || body.dataset.pause === "1" || (document.activeElement && document.activeElement.closest("form"));
    setInterval(() => { if (!paused()) load(location.href); }, 15000);
})();
`;
