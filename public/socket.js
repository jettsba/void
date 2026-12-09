/* ========= SOCKET ========= */

let socket = null;

/**
 * F9: «намеренное закрытие» теперь живёт на самом ws-объекте (`ws._intentional`),
 * а не в модульной переменной. Без этого быстрый leave→join создавал гонку:
 * новый сокет уже создан, но close-event СТАРОГО сокета ещё в очереди.
 * Старый handler смотрел на глобальный `intentionalClose`, который мог быть
 * сброшен новым connectSocket'ом, и портил новую сессию.
 * Также close-handler теперь проверяет `ws === socket`: events от устаревших
 * сокетов просто игнорятся, не трогая глобальную ссылку.
 */

/**
 * Расписание попыток реконнекта в миллисекундах. Подобрано так, чтобы за ~1 минуту
 * мы успели сделать ~8 попыток с растущими паузами между ними. Если за это время
 * связь не восстановилась — считаем, что соединение потеряно окончательно.
 */
const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 10000, 10000, 10000, 10000];

/**
 * То же расписание, но для ПЛАНОВОГО рестарта: сервер перед выкаткой шлёт
 * `server-restarting` (см. shutdownGracefully). Мы знаем, что он вернётся через
 * секунду-две, поэтому первые попытки жмём чаще — окно, в котором сигналинг
 * недоступен, сжимается до почти незаметного. Хвост оставляем прежним: если
 * выкатка не удалась и сервер не поднялся, дальше ведём себя как при обычном
 * обрыве. Длина массива совпадает с обычным — общее число попыток то же.
 */
const PLANNED_RESTART_DELAYS_MS = [400, 700, 1200, 2000, 4000, 8000, 10000, 10000];

/** Сколько считаем рестарт «плановым» после анонса. */
const PLANNED_RESTART_WINDOW_MS = 30_000;
let _plannedRestartUntil = 0;

let reconnectAttempt = 0;
let reconnectTimer = null;
let _reconnectInFlight = false;
let reconnecting = false;

/**
 * F3: liveness watchdog. Сервер шлёт data-frame `{type:"keepalive"}` раз в
 * 30 секунд (HEARTBEAT_INTERVAL_MS на сервере). Если timeout секунд подряд
 * от сервера НИЧЕГО не пришло — значит TCP-туннель мёртв, хотя
 * `readyState===1` лжёт. Принудительно закрываем сокет, чтобы стандартный
 * reconnect-флоу подхватился.
 *
 * Desktop: 45s = 30s heartbeat + 15s страховки на сетевое дрожание.
 * Mobile (M5.3, v0.9.21): 35s — 4G→5G handoff и переход между башнями
 * рвут TCP-туннель чаще, чем стационарный Wi-Fi. Чем меньше timeout, тем
 * быстрее юзер видит «reconnecting…» и быстрее восстанавливается связь.
 * Меньше 35s не делаем: keepalive раз в 30s + jitter сети может дать
 * 32-33s между пакетами, false-positive разрыва.
 *
 * Любое входящее сообщение (keepalive, signalling, broadcast'ы) обнуляет таймер. */
const LIVENESS_TIMEOUT_MS = matchMedia("(hover: none) and (pointer: coarse)").matches
    ? 35_000
    : 45_000;
const LIVENESS_CHECK_MS = 10_000;
let _lastServerMsgAt = 0;
let _livenessTimer = null;

function startLivenessWatchdog() {
    stopLivenessWatchdog();
    _lastServerMsgAt = Date.now();
    _livenessTimer = setInterval(() => {
        if (!socket || socket.readyState !== 1) return;
        if (Date.now() - _lastServerMsgAt > LIVENESS_TIMEOUT_MS) {
            log.warn("ws", "liveness timeout, forcing reconnect");
            try { socket.close(); } catch (_) {}
        }
    }, LIVENESS_CHECK_MS);
}

function stopLivenessWatchdog() {
    if (_livenessTimer) {
        clearInterval(_livenessTimer);
        _livenessTimer = null;
    }
}

/**
 * F4: буфер исходящих на время разрыва WS. На реконнекте `handleSocketReconnected`
 * пере-анонсирует основное состояние (mic/screen — через applyAudioState,
 * nickname — через join-room), НО в окне между «WS уже мёртв» и «реконнект
 * заметил» юзер мог щёлкнуть микрофоном/настройкой ника несколько раз. Без
 * буфера эти изменения молча уйдут в null, потому что sendSocket no-op'ит при
 * readyState!==1. Кешируем последнее значение по типу (toggling mic 5 раз
 * подряд → буфер хранит финал), флашим после успешного user-list.
 *
 * Whitelist жёсткий: signalling (offer/answer/ice) НЕ буферим. После реконнекта
 * mesh пересобирается с нуля через closeRemotePeerConnections — старые SDP
 * и кандидаты устарели в момент close().
 */
const _BUFFERABLE_TYPES = new Set(["audio-state", "screencast-state", "camera-state", "nickname-update"]);
const _OUTGOING_BUFFER_TTL_MS = 10_000;
const _outgoingBuffer = new Map(); // type → {data, addedAt}

function flushOutgoingBuffer() {
    if (_outgoingBuffer.size === 0) return;
    if (!socket || socket.readyState !== 1) return;
    const now = Date.now();
    const queue = [..._outgoingBuffer.values()];
    _outgoingBuffer.clear();
    for (const entry of queue) {
        if (now - entry.addedAt > _OUTGOING_BUFFER_TTL_MS) continue;
        try { socket.send(JSON.stringify(entry.data)); } catch (_) {}
    }
}

/** Колбэки, которые вешает script.js — сообщить ему о ходе реконнекта. */
let onReconnectAttempt = null;     // (attempt, total) => void
let onReconnectSuccess = null;     // () => void  -> здесь script.js перезайдёт в комнату
let onReconnectFailed = null;      // () => void  -> здесь script.js выкидывает из комнаты

function setReconnectHandlers({ onAttempt, onSuccess, onFailed }) {
    onReconnectAttempt = onAttempt || null;
    onReconnectSuccess = onSuccess || null;
    onReconnectFailed = onFailed || null;
}

/** Закрыть сокет штатно (вызывается из script.js при leaveRoom / отмене). */
function resetSocketConnection() {
    _inboundHeld = null;
    cancelReconnect();
    stopLivenessWatchdog();
    _outgoingBuffer.clear();
    if (socket) {
        /* F9: помечаем именно ЭТОТ ws — его close-handler потом увидит флаг и
           не запустит reconnect. Глобальной «намеренности» больше нет. */
        socket._intentional = true;
        try {
            socket.close();
        } catch (_) {}
        socket = null;
    }
}

function cancelReconnect() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    reconnecting = false;
    reconnectAttempt = 0;
}

/* Вход параллельно с микрофоном (room.js): запрос в комнату уходит, пока
   микрофон ещё поднимается, а всё, что сервер ответит за это время (user-list,
   offer'ы соседей), ждёт здесь в исходном порядке — peer без своего звука
   собирать нельзя. Отпускаем, когда `until` разрешился; отказ (вход отменён) —
   очередь выбрасывается вместе с сокетом. */
let _inboundHeld = null;

function holdInbound(until) {
    const queue = [];
    _inboundHeld = queue;
    until.then(() => {
        if (_inboundHeld !== queue) return;
        _inboundHeld = null;
        for (const data of queue) handleSocketMessage(data);
    }, () => {
        if (_inboundHeld === queue) _inboundHeld = null;
    });
}

function connectSocket() {
    /* Сокет уже открывается (лобби после выхода, прогрев) — ждём его, а не
       плодим второй: на медленной сети «создать» сразу после выхода открывало
       параллельный сокет, и старый потом гас с переподключением. */
    if (socket && socket.readyState === 0 && socket._ready) return socket._ready;
    const ready = openSocket();
    if (socket && socket.readyState === 0) socket._ready = ready;
    return ready;
}

function openSocket() {
    return new Promise((resolve, reject) => {

        if (socket && socket.readyState === 1) {
            resolve();
            return;
        }

        let connectionResolved = false;
        /* Сокет, который так и не открылся (error/timeout), отказ уже отдал
           через reject — вызывающий сам решит про повтор. Его поздний close
           не должен ставить ВТОРОЙ реконнект: так в логах телефона шли две
           параллельные попытки и двойной rejoin. */
        let opened = false;
        // В bundled-desktop (tauri://localhost) host="localhost" — относительный
        // ws://host упирается в никуда. Поэтому используем VoidWsBase (выставлен
        // в desktop-bootstrap.js): web/dev → wss/ws://host, prod desktop →
        // wss://app.void-room.space явно. Mixed content scheme corectness тоже
        // там разрулена.
        const ws = new WebSocket(window.VoidWsBase || `wss://${window.location.host}`);
        /* F9: per-socket флаг «намеренного закрытия». Глобальной модульной
           переменной больше нет — она ломала рейс leave→join: новый ws
           создаётся, старый close-event прилетает позже и видит сброшенный
           глобал → запускает reconnect к мёртвому сокету. */
        ws._intentional = false;
        socket = ws;

        const timeoutId = setTimeout(() => {
            if (!connectionResolved) {
                connectionResolved = true;
                try {
                    ws.close();
                } catch (_) {}
                socket = null;
                reject(new Error("timeout"));
            }
        }, 15000);

        ws.addEventListener("open", () => {
            if (connectionResolved) return;
            connectionResolved = true;
            opened = true;
            clearTimeout(timeoutId);

            log.debug("ws", "connected");
            if (typeof setConnectionState === "function") {
                setConnectionState("connecting");
            }

            ws.addEventListener("message", (event) => {
                /* F3: любое входящее сообщение — признак, что туннель жив.
                   Обновляем timestamp до парсинга, чтобы даже невалидный JSON
                   (но реально пришедший с сервера) сбрасывал watchdog. */
                _lastServerMsgAt = Date.now();
                /* B8: битый JSON (поломанный промежуточным proxy фрейм, баг
                   сервера) не должен прокидывать throw в global error —
                   просто логируем и игнорируем сообщение. */
                let data;
                try {
                    data = JSON.parse(event.data);
                } catch (err) {
                    log.warn("ws", "invalid message", { err: err?.message || String(err) });
                    return;
                }
                if (_inboundHeld) { _inboundHeld.push(data); return; }
                handleSocketMessage(data);
            });

            startLivenessWatchdog();
            /* developer announcements (js/announce.js): subscribe on every
               connect; the server answers with the live one, if any */
            try { ws.send(JSON.stringify({ type: "announce-get" })); } catch (_) {}
            resolve();
        });

        ws.addEventListener("close", () => {
            /* F9: события устаревшего сокета (старый ws, чей close прилетел
               после того, как мы уже создали новый) — игнорируем, чтобы не
               перетереть `socket`-ссылку на актуальный ws и не запустить
               лишний reconnect. */
            if (socket !== null && socket !== ws) return;

            stopLivenessWatchdog();
            if (!connectionResolved) {
                connectionResolved = true;
                clearTimeout(timeoutId);
                socket = null;
                reject(new Error("ws-closed"));
                return;
            }
            if (!opened) return;

            log.debug("ws", "socket closed");
            socket = null;

            // Аварийное закрытие во время активной комнаты — пробуем восстановиться.
            // Если пользователь сам нажал leave / мы вне комнаты — просто молчим.
            if (!ws._intentional && typeof isJoined !== "undefined" && isJoined) {
                scheduleReconnect(ws);
            } else if (typeof setConnectionState === "function") {
                setConnectionState("ready");
            }
        });

        ws.addEventListener("error", () => {
            if (!connectionResolved) {
                connectionResolved = true;
                clearTimeout(timeoutId);
                try {
                    ws.close();
                } catch (_) {}
                socket = null;
                reject(new Error("ws-error"));
            }
            // Если уже подключены — реальную обработку сделает 'close', который придёт следом.
        });
    });
}

/**
 * Поставить следующую попытку реконнекта. Если попытки кончились — финальный фейл.
 * Вызывает onReconnectAttempt перед самой попыткой и onReconnectSuccess/Failed по результату.
 */
function scheduleReconnect(closedWs) {
    /* F19: раньше тут было `if (!socket || socket._intentional) return;` —
       и это был мёртвый сценарий. close-handler нулит socket ДО вызова
       scheduleReconnect, так что `!socket` всегда true → реконнект никогда
       не запускался. Пользователь терял аудио молча и видел «connected» в
       футере (setConnectionState("reconnecting") живёт только тут).
       Проверяем флаг на самом закрытом ws, который пришёл явным аргументом.
       attemptReconnect() ниже передаёт null — там проверять нечего,
       cancelReconnect() из resetSocketConnection всё равно прибил бы таймер. */
    if (closedWs && closedWs._intentional) return;

    reconnecting = true;

    if (reconnectAttempt >= RECONNECT_DELAYS_MS.length) {
        log.warn("ws", "reconnect attempts exhausted");
        cancelReconnect();
        if (typeof onReconnectFailed === "function") {
            onReconnectFailed();
        }
        return;
    }

    /* F15: jitter ±30% сверху, чтобы при массовом дисконнекте (рестарт сервера,
       проблема у провайдера на участке) клиенты не лупили синхронно одной
       волной — это thundering herd, сервер захлёбывается на open. */
    const schedule = Date.now() < _plannedRestartUntil
        ? PLANNED_RESTART_DELAYS_MS
        : RECONNECT_DELAYS_MS;
    const baseDelay = schedule[reconnectAttempt];
    const delay = Math.round(baseDelay + Math.random() * baseDelay * 0.3);
    reconnectAttempt += 1;
    const total = schedule.length;

    if (typeof setConnectionState === "function") {
        setConnectionState("reconnecting", { attempt: reconnectAttempt, total });
    }
    if (typeof onReconnectAttempt === "function") {
        onReconnectAttempt(reconnectAttempt, total);
    }

    log.debug("ws", "reconnect attempt", { attempt: reconnectAttempt, total, delayMs: delay });

    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        attemptReconnect();
    }, delay);
}

async function attemptReconnect() {
    /* F9: «намеренное» означает «мы только что resetSocketConnection
       и socket=null». Если socket не null и НЕ помечен intentional —
       продолжаем попытку реконнекта. */
    if (socket && socket._intentional) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
        // Сети нет — не тратим попытку, ждём события 'online'.
        log.debug("ws", "offline, defer reconnect");
        return;
    }
    /* Одна попытка за раз: событие online посреди идущей попытки иначе
       открывало второй сокет поверх первого. */
    if (_reconnectInFlight) return;
    _reconnectInFlight = true;

    try {
        await connectSocket();
        _reconnectInFlight = false;
        log.info("ws", "reconnected");
        cancelReconnect();
        if (typeof onReconnectSuccess === "function") {
            onReconnectSuccess();
        }
    } catch (err) {
        _reconnectInFlight = false;
        log.debug("ws", "reconnect attempt failed", { err: err.message });
        if (reconnecting) scheduleReconnect();
    }
}

/**
 * Браузерные события сети — мгновенный сигнал что инет вернулся / пропал.
 * При возврате — если мы в режиме реконнекта, не ждём backoff-таймер, пробуем сразу.
 * При пропаже — отменяем активный таймер чтобы не тратить попытку впустую.
 */
if (typeof window !== "undefined") {
    window.addEventListener("online", () => {
        const intentional = socket?._intentional === true;
        if (reconnecting && !reconnectTimer && !intentional) {
            log.info("ws", "back online, retrying immediately");
            attemptReconnect();
        }
    });
    window.addEventListener("offline", () => {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
    });
}

function sendSocket(data) {
    if (socket && socket.readyState === 1) {
        socket.send(JSON.stringify(data));
        return;
    }
    /* F4: WS не готов — если тип буферизуемый, сохраняем последнее значение.
       После реконнекта flushOutgoingBuffer пройдётся по очереди. */
    if (data && _BUFFERABLE_TYPES.has(data.type)) {
        _outgoingBuffer.set(data.type, { data, addedAt: Date.now() });
    }
}

/* Что этот клиент умеет показывать (lib/security.js sanitizeCaps). "cam" —
   камеры соседей: без него они нам камеру не шлют (старый клиент считал бы
   её демкой). Принимать камеру можно и без своей. */
const CLIENT_CAPS = ["cam"];

function handleSocketMessage(data) {
    switch (data.type) {
        case "keepalive":
            /* F3: серверный пульс. Сам факт получения сообщения уже сбросил
               liveness timer выше в onmessage; здесь просто признаём тип, чтобы
               не оставлять «висящих» сообщений в switch'е. */
            return;

        case "announce":
            window.VoidAnnounce?.receive(data);
            return;

        case "announce-clear":
            window.VoidAnnounce?.retract(data.id);
            return;

        case "server-restarting":
            /* Выкатка. Сервер сейчас уйдёт и через секунду-две вернётся. Ничего
               не рвём: сигналинг нам в разговоре не нужен, звук идёт P2P. Только
               взводим окно быстрого реконнекта — обычные 1s/2s/4s тут излишне
               осторожны и растягивают дыру, в которую не пройдёт join. */
            _plannedRestartUntil = Date.now() + PLANNED_RESTART_WINDOW_MS;
            log.info("ws", "server announced restart, fast reconnect armed");
            return;

        case "room-created":
            if (data.success) {
                sendSocket({
                    type: "join-room-confirm",
                    code: data.code,
                    userId: clientId,
                    nickname: currentUsername,
                    caps: CLIENT_CAPS
                });
            } else if (data.reason === "code-taken"
                && typeof retryCreateRoomAfterCollision === "function") {
                // Молча пробуем ещё раз с новым кодом. Пользователь даже не узнает.
                retryCreateRoomAfterCollision();
            } else {
                // Та же причина, что и у join-failed: без записи в лог багрепорт
                // показывает обрыв входа, но не объясняет его.
                log.warn("ws", "create room failed", { reason: data.reason || "unknown" });
                if (typeof abortJoinAttempt === "function") {
                    abortJoinAttempt(data.reason || "create-failed");
                }
            }
            break;

        case "join-success":
            sendSocket({
                type: "join-room-confirm",
                code: data.code,
                userId: clientId,
                nickname: currentUsername,
                caps: CLIENT_CAPS
            });
            break;

        case "join-failed":
            /* id-collision после WS-реконнекта раньше был гонкой с heartbeat'ом
               (сервер ещё считал наш старый сокет живым), и мы пересылали
               join-room, пока тот не умрёт. Теперь реконнект несёт токен сессии,
               и сервер сразу подменяет старый сокет нашим. id-collision значит,
               что токен не подошёл (сессия потеряна) — ждать бесполезно, а
               тихие повторы только копили бы отказы. Одна попытка и честная
               ошибка: «обнови страницу». */
            /* Причину пишем в лог обязательно, без этой строки такой отчёт неразбираем. */
            log.warn("ws", "join failed", { reason: data.reason || "unknown" });
            if (typeof abortJoinAttempt === "function") {
                abortJoinAttempt(data.reason || "room-not-found");
            }
            break;

        case "audio-state":
            updateParticipantAudioState(data.userId, data.mic, data.sound);
            break;

        case "nickname-changed":
            /* Кто-то из соседей сменил ник в настройках. Обновляем кеш и
               перерисовываем blob (addParticipant идемпотентен — обновит имя
               in-place, не плодя дублей). Ping-панель и chat-инициалы читают
               nicknameMap при следующем re-render. */
            if (typeof nicknameMap !== "undefined" && typeof data.userId === "string") {
                nicknameMap.set(data.userId, data.nickname);
            }
            if (typeof addParticipant === "function") {
                addParticipant(data.userId, data.nickname);
            }
            break;

        case "screencast-state":
            try { window.VoidScreenLab?.event("peer-screencast-state", { userId: data.userId, screen: !!data.screen }); } catch (_) {}
            if (typeof handleScreencastStateMsg === "function") {
                handleScreencastStateMsg(data);
            }
            window.VoidCam?.onScreencastState(data.userId, !!data.screen);
            /* Звук скринкаста слышат все в комнате (self играет у себя в момент
               тоггла; сюда приходит только чужой стейт — не self-эхо). */
            if (window.VoidSounds) VoidSounds.screencast(!!data.screen);
            break;

        case "camera-state":
            window.VoidCam?.onPeerState(data.userId, !!data.cam, data.sid);
            break;

        case "screencast-rejected":
            if (typeof handleScreencastRejected === "function") {
                handleScreencastRejected();
            }
            break;

        case "participant-left":
            /* B15: если ушедший участник был активным скринкастером — сбрасываем
               roomScreencasterId, иначе у остальных кнопка screencast навсегда
               остаётся «sc-btn-blocked» (лечилось только реджойном).
               preserveAutoReopen: сервер шлёт participant-left и при «реальном»
               уходе, и при WS-reconnect стримера (см. handlers.js handleJoinConfirm
               при ws.readyState!==1). Не сбрасываем lastWatched — если это
               реконнект, через секунду придёт new-participant + новый трек →
               auto-reopen восстановит просмотр. Если ушёл реально — TTL
               истечёт через 30s, ничего не сломается. */
            if (typeof roomScreencasterId !== "undefined" && roomScreencasterId === data.userId) {
                roomScreencasterId = null;
                if (typeof syncScreencastBtnBlocked === "function") syncScreencastBtnBlocked();
                if (typeof closeScreenOverlay === "function") closeScreenOverlay({ preserveAutoReopen: true });
            }
            removeParticipant(data.userId);
            // Закрываем peer + audio + analyser + health timer.
            cleanupPeerSlot(data.userId);
            window.VoidCam?.forget(data.userId);
            // Звук выхода другого участника (вариант 0) — слышат все в комнате.
            if (window.VoidSounds) VoidSounds.peerLeave();
            break;

        case "new-participant": {
            addParticipant(data.userId, data.nickname);
            /* caps/камера — до callUser: createPeer сразу решает, слать ли ему
               нашу камеру. */
            window.VoidCam?.onPeerInfo(data.userId, data);
            const existingPeer = peers.get(data.userId);
            /* Пир под этим userId ЖИВ — значит это не новый человек и не призрак,
               а сосед, который перезашёл на сигналинге (наша выкатка, его блип).
               P2P-канал между нами всё это время работал: сервер в медиапути не
               участвует. Пересобирать такой пир — рвать звук на ровном месте,
               поэтому не трогаем его вовсе и звук входа не играем (никто не
               входил). Если связь на самом деле односторонне мертва, её поймает
               zombie-watchdog по inbound-пакетам (порог 5s) и пересоберёт сам. */
            if (existingPeer && existingPeer.connectionState === "connected") {
                log.debug("ws", "peer still connected on new-participant, keeping", { userId: data.userId });
                break;
            }
            /* F1: если в нашей карте peer'ов уже есть запись под тем же userId —
               это призрак прошлой сессии (тот человек реконнектился). Сервер
               только что подтвердил, что под этим userId сидит свежий сокет,
               значит наш старый peer заведомо мёртв. Без явного cleanup ICE
               state machine будет ждать grace (5s) + restart (8s) + polite
               passive (15s) — до 28 секунд тишины. Сносим сразу, callUser
               создаст новый peer и handshake пройдёт заново. */
            if (existingPeer) {
                log.debug("ws", "stale peer on new-participant, rebuilding", { userId: data.userId });
                cleanupPeerSlot(data.userId);
            }
            callUser(data.userId);
            // Звук входа другого участника (вариант 0) — слышат все в комнате.
            if (window.VoidSounds) VoidSounds.peerJoin();
            break;
        }

        case "user-list": {
            /* Токен сессии: с ним sendBeacon на pagehide выписывает нас из комнаты
               (app.js), и с ним же реконнект возвращает нас на своё место
               (handleSocketReconnected). Без него ни то ни другое не работает —
               защита от кика и от захвата нашего userId чужими руками. */
            if (typeof data.leaveToken === "string") leaveToken = data.leaveToken;
            /* TURN-креды — до любого peer'а: соседи начнут звонить нам только
               после этого сообщения. */
            if ("turn" in data && typeof applyTurnCredentials === "function") applyTurnCredentials(data.turn);
            const wasJoined = isJoined;
            if (!wasJoined) {
                enterRoomUI();
            } else {
                if (typeof setConnectionState === "function") {
                    // Реконнект-сценарий: enterRoomUI уже отработал ранее, нам
                    // нужно только вернуть индикатор в "connected" — mesh
                    // пересоберётся через приходящие следом new-participant /
                    // offer / answer.
                    setConnectionState("connected");
                }
                /* F4: дренируем буфер исходящих, накопленных пока WS был мёртв.
                   Делаем ДО applyAudioState/broadcastScreencastState — те же
                   типы (audio-state/screencast-state) сейчас будут отправлены
                   с актуальным локальным состоянием, перебивая буферные. */
                flushOutgoingBuffer();
                // Сервер при handleJoinConfirm сбрасывает наш `screen`, `mic`,
                // `sound` к дефолтам (true/true/false). Если до реконнекта мы
                // вещали или были в нестандартном audio-state — пере-анонсируем,
                // иначе у соседей UI-индикаторы (halo вокруг скринкастера,
                // muted/deaf-классы) не восстановятся.
                if (typeof applyAudioState === "function") {
                    applyAudioState();
                }
                if (typeof isScreencasting !== "undefined" && isScreencasting
                    && typeof broadcastScreencastState === "function") {
                    broadcastScreencastState(true);
                }
                window.VoidCam?.reannounce();
            }
            data.users.forEach(user => {
                addParticipant(user.id, user.nickname);
                updateParticipantAudioState(user.id, user.mic, user.sound);
                if (user.screen && typeof handleScreencastStateMsg === "function") {
                    handleScreencastStateMsg({ userId: user.id, screen: true });
                }
                window.VoidCam?.onPeerInfo(user.id, user);
                if (user.screen) window.VoidCam?.onScreencastState(user.id, true);
            });

            /* Реконнект: сверяем состав вместо оптового сноса. Раньше
               handleSocketReconnected выкидывал из DOM всех и ждал, что
               user-list вернёт их обратно — аватарки мигали на каждом блипе,
               а с живым mesh'ем (см. там же) сносить некого и подавно. Здесь
               убираем ровно тех, кто в наше отсутствие реально ушёл: их
               participant-left мы пропустили, пока WS был мёртв.
               Себя в списке нет (сервер исключает получателя) — добавляем. */
            if (wasJoined) {
                const alive = new Set(data.users.map(u => u.id));
                alive.add(clientId);

                [...peers.keys()].forEach(userId => {
                    if (!alive.has(userId)) cleanupPeerSlot(userId);
                });
                document.querySelectorAll(".participant").forEach(el => {
                    const userId = el.dataset.userId;
                    if (!userId || alive.has(userId)) return;
                    if (el.classList.contains("pop-out")) return;
                    removeParticipant(userId);
                });
                nicknameMap.forEach((_, userId) => {
                    if (!alive.has(userId)) nicknameMap.delete(userId);
                });
            }
            if (typeof applyRoomCloseState === "function") applyRoomCloseState(data);
            break;
        }

        case "room-close-state":
            if (typeof applyRoomCloseState === "function") applyRoomCloseState(data);
            break;

        case "turn-credentials":
            if (typeof applyTurnCredentials === "function") applyTurnCredentials(data.turn);
            break;

        case "offer":
            handleOffer(data);
            break;

        case "answer":
            handleAnswer(data);
            break;

        case "ice":
            handleIce(data);
            break;
    }
}
