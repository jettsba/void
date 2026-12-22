/* ========= PUBLIC STATS =========
 * GET /api/public-stats — цифры void за все время для внешних сайтов
 * (портфолио автора). Только агрегаты, поля перечислены руками: сам объект
 * stats наружу не отдаём, в нём лежит и то, что видно только в админке.
 *
 * Origin любой: данные публичные, кук и доступа тут нет.
 */

import { stats } from "./state.js";

const CACHE_SEC = 600;

export function publicStats() {
    const total = stats.iceDirect + stats.iceRelay + stats.iceFailed;
    const share = (n) => total ? Math.round(n / total * 100) : 0;
    const direct = share(stats.iceDirect);
    const relay = share(stats.iceRelay);
    return {
        people: stats.visitorsNew,
        rooms: stats.roomsCreated,
        talkHours: Math.round(stats.callSeconds / 3600),
        direct,
        relay,
        // остаток, а не своё округление: три доли всегда дают ровно 100
        failed: total ? Math.max(0, 100 - direct - relay) : 0
    };
}

export function mountPublicStats(app) {
    app.get("/api/public-stats", (req, res) => {
        res.set("Access-Control-Allow-Origin", "*");
        res.set("Cache-Control", `public, max-age=${CACHE_SEC}`);
        res.json(publicStats());
    });
}
