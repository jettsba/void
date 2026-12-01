/* Phones / tablets: no screen share there (the button is hidden, css/screencast.css). */
const TOUCH_ONLY = matchMedia("(hover: none) and (pointer: coarse)");

async function tryJoin() {
    flushMediaTeardown();
    /* currentRoomCode != null — вход уже идёт (ждём микрофон/сокет/ответ).
       Второй Enter/клик слал повторный join, его confirm сервер отбивал, и
       человека выкидывало из только что открытой комнаты. Все пути отказа
       (abortJoinAttempt, tearDownRoomState) код сбрасывают. */
    if (isJoined || currentRoomCode) return;

    hideEntryError();

    const code = (codeInput.value || "").trim().toUpperCase();
    /* B16: проверяем по серверному формату (4-8 символов A-Z0-9), а не
       хардкодом length === 5. Иначе при смене длины в generateRoomCode
       клиент молча отказывал бы вводить валидный код. */
    if (!ROOM_CODE_RX.test(code)) {
        codeInput.focus();
        return;
    }

    currentRoomCode = code;
    setEntryPending(joinBtn);
    /* Тап по «войти» с открытой клавиатурой (js/fast-tap.js сам фокус не
       снимает) — прячем её, дальше комната. */
    codeInput.blur();

    await runEntry(() => sendSocket({
        type: "join-room",
        code,
        userId: clientId,
        nickname: currentUsername,
        caps: CLIENT_CAPS,
        confirm: true,
        ...roomJoinExtras(code)
    }));
}

/**
 * Обёртка над initMedia() с pre-flight проверкой permission state.
 *
 * Зачем: на Chrome / Firefox / Android Chrome можно узнать состояние ДО
 * вызова getUserMedia — и реагировать осмысленно:
 *   - "denied" → не дёргаем getUserMedia вообще (он бросит NotAllowedError
 *     с дефолтным prompt-popup'ом дополнительно к нашей mic-blocked-модалке;
 *     лишний UI), сразу проваливаемся в catch → mic-blocked.
 *   - "prompt" → показываем info-тост «сейчас браузер спросит про микрофон»,
 *     чтобы юзер ожидал системный prompt и не растерялся (особенно на телефоне,
 *     где системный prompt появляется не у адресной строки).
 *   - "granted" → молча через.
 *
 * Safari iOS не поддерживает Permissions API для микрофона (бросает или
 * возвращает null) — тогда фоллбэк на старое поведение, прямой getUserMedia.
 *
 * User-gesture context: на iOS getUserMedia требует user-gesture в стеке.
 * Но iOS API не поддерживается → ветка `prompt` не запускается → await на
 * permissions.query не съест gesture. На Chrome activation окно ~5s,
 * await на быстрый query внутри click handler'а не критичен.
 */
/* Вход (создать / войти по коду): микрофон, сокет и сертификат кода
   безопасности поднимаются параллельно, а запрос сервер получает одним
   сообщением с `confirm: true` (lib/handlers.js confirmInline) — один
   round-trip вместо двух.

   Если микрофон на этом устройстве уже давали (void:mic-ok), системного
   вопроса не будет: запрос уходит сразу, не дожидаясь микрофона, а ответ
   сервера и offer'ы соседей придерживаются (holdInbound в socket.js), пока
   микрофон не готов — peer без своего звука не собрать. Первый раз — по-старому:
   сначала микрофон, иначе соседи видели бы, как человек заходит, пока он
   читает системный вопрос, и выходит, если откажет.

   Замер (tests/e2e/bench-entry.mjs, RTT 300 мс): было микрофон + 2 RTT
   ≈ 900 мс до комнаты, стало ≈ max(микрофон, 1 RTT). */
let _entryAttempt = null;
const MIC_OK_KEY = "void:mic-ok";

function micGrantedBefore() {
    try { return localStorage.getItem(MIC_OK_KEY) === "1"; } catch { return false; }
}

/* Вход отменили (сокет не открылся), пока микрофон ещё поднимался: когда он
   всё-таки поднимется, его надо погасить — иначе висит индикатор записи. */
function releaseOrphanMic(ready) {
    ready.then(() => {
        if (!_entryAttempt && !isJoined) closeAllConnections();
    }, () => {});
}

async function runEntry(sendRequest) {
    flushMediaTeardown();
    const attempt = _entryAttempt = {};
    const live = () => _entryAttempt === attempt;

    const socketReady = connectSocket();
    socketReady.catch(() => { /* ждём ниже или бросаем вместе с сокетом */ });
    const mic = tryAcquireMic();
    mic.catch(() => {});
    // Сертификат для кода безопасности должен быть готов до первого peer'а.
    const ready = Promise.all([mic, window.VoidSafety?.ready]);
    ready.catch(() => {});

    let sent = false;
    const send = async (hold) => {
        try {
            await socketReady;
        } catch {
            if (live()) abortJoinAttempt("connection-failed");
            return false;
        }
        if (!live()) return false;
        if (hold) holdInbound(ready);
        sendRequest();
        sent = true;
        return true;
    };

    if (micGrantedBefore() && !await send(true)) {
        releaseOrphanMic(ready);
        return;
    }

    try {
        await ready;
    } catch {
        if (!live()) return;
        /* Сервер уже мог посадить нас в комнату — уходим явно, иначе соседи
           2 минуты видели бы «отвалившегося» (DROP_GRACE). */
        if (sent) sendSocket({ type: "leave-room" });
        try { localStorage.removeItem(MIC_OK_KEY); } catch {}
        abortJoinAttempt("mic-blocked");
        return;
    }
    if (!live()) { releaseOrphanMic(ready); return; }
    try { localStorage.setItem(MIC_OK_KEY, "1"); } catch {}

    if (!sent) await send();
}

async function tryAcquireMic() {
    let permState = null;
    if (navigator.permissions?.query) {
        try {
            const status = await navigator.permissions.query({ name: "microphone" });
            permState = status.state;
        } catch (_) {
            /* "microphone" name не поддержан (Safari) — фоллбэк на прямой getUserMedia. */
        }
    }

    if (permState === "denied") {
        throw new Error("mic-denied-preflight");
    }

    let previewToast = false;
    if (permState === "prompt") {
        /* В приложении на маке спрашивает не браузер, а система (окно TCC). */
        const hint = window.VoidPlatform === "desktop" && window.VoidIsMac
            ? "hints.mic-permission-incoming.macos"
            : "hints.mic-permission-incoming";
        window.VoidToast?.showToast(_t(hint), {
            priority: "info",
            duration: 8000
        });
        previewToast = true;
    }

    try {
        await initMedia();
    } finally {
        /* clearToast снимает только тост (если есть), invite-hint при этом
           восстановится сам. Если другой код выставил свой тост между нами
           и initMedia — мы его погасим, но это edge-case без последствий
           (entry-флоу — единственный путь к tryAcquireMic). */
        if (previewToast) window.VoidToast?.clearToast();
    }
}

function hideEntryError() {
    clearTimeout(entryErrorHideTimer);
    entryErrorHideTimer = null;
    if (entryErrorEl) {
        entryErrorEl.classList.remove("is-visible");
        entryErrorEl.setAttribute("aria-hidden", "true");
    }
}

function showEntryError(reason) {
    const key = ENTRY_ERROR_KEYS.has(reason) ? reason : "unknown";
    const text = _t("errors." + key);
    if (!entryErrorEl || !entryErrorTextEl) return;

    clearTimeout(entryErrorHideTimer);
    entryErrorHideTimer = null;

    entryErrorTextEl.textContent = text;
    /* Double-rAF: меняем класс is-visible через два кадра после
       removeClass+textContent, чтобы браузер успел применить «исходное»
       состояние и затем плавно перейти в is-visible. Без этого при
       повторном showEntryError'е (юзер несколько раз кликнул join до
       того как тост сам угас) перехода нет — класс уже стоял. */
    entryErrorEl.classList.remove("is-visible");
    entryErrorEl.setAttribute("aria-hidden", "false");

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            entryErrorEl.classList.add("is-visible");
        });
    });

    /* Эвристика длительности: длинные тексты показываем дольше, минимум
       3 сек чтобы юзер успел прочитать «room-not-found» и т.п. */
    const displayMs = Math.max(3000, 1500 + text.length * 25);
    entryErrorHideTimer = setTimeout(() => {
        hideEntryError();
    }, displayMs);
}

/* Нажатие видно сразу, ещё до микрофона и сервера: на медленной сети до
   комнаты несколько round-trip'ов, и без отклика казалось, что тап не прошёл. */
function setEntryPending(btn) {
    for (const b of [createBtn, joinBtn]) b?.classList.toggle("is-pending", b === btn);
    if (btn) setConnectionState("connecting");
}

function abortJoinAttempt(reason) {
    setEntryPending(null);
    _entryAttempt = null;
    // Если уже сидим в комнате (например, при реконнекте сервер ответил join-failed) —
    // надо полностью вернуться в entry-режим, не только закрыть пиров.
    if (isJoined || _roomPreview) {
        tearDownRoomState();
    } else {
        closeAllConnections();
        if (typeof resetSocketConnection === "function") {
            resetSocketConnection();
        }
        currentRoomCode = null;
        setConnectionState("ready");
    }

    /* mic-blocked — особый кейс: пользователь не понимает что произошло
       и что делать. Короткий тост ему не объяснит. Открываем sticky-диалог
       с инструкцией; короткий тост через showEntryError тоже оставляем
       (как подложку, если модалку не получится открыть). */
    if (reason === "mic-blocked") {
        openMicBlockedModal();
    }
    showEntryError(reason);
}

function openMicBlockedModal() {
    if (!micBlockedModal) return;
    micBlockedModal.classList.add("is-open");
    micBlockedModal.removeAttribute("inert");
    micBlockedModal.setAttribute("aria-hidden", "false");
    setTimeout(() => micBlockedCloseBtn?.focus(), 60);

    // Esc — закрыть. Глобальный слушатель, чтобы не зависеть от фокуса
    // внутри модалки. Снимается в closeMicBlockedModal.
    _micBlockedEscHandler = (e) => {
        if (e.key === "Escape") {
            e.preventDefault();
            closeMicBlockedModal();
        }
    };
    document.addEventListener("keydown", _micBlockedEscHandler);
}

function closeMicBlockedModal() {
    if (!micBlockedModal) return;
    micBlockedModal.classList.remove("is-open");
    micBlockedModal.setAttribute("inert", "");
    micBlockedModal.setAttribute("aria-hidden", "true");
    if (_micBlockedEscHandler) {
        document.removeEventListener("keydown", _micBlockedEscHandler);
        _micBlockedEscHandler = null;
    }
}

/**
 * Полный сброс UI и сетевого состояния комнаты. Используется и при штатном leave,
 * и при потере соединения. НЕ отправляет ничего на сервер — это ответственность
 * вызывающего (leaveRoom отсылает leave-room до вызова, handleConnectionLost не отсылает).
 */
function tearDownRoomState({ deferMedia = false, beforeMedia = null } = {}) {
    flushMediaTeardown();
    closePingPanel();
    stopConnQualityMonitor();
    resetInviteHint();
    if (typeof resetChatOnLeave === "function") {
        resetChatOnLeave();
    }

    if (isScreencasting) {
        stopScreenShare();
        isScreencasting = false;
    }
    /* Камера: трек стоп (гаснет диод), сцена назад в голос. До
       closeAllConnections — сендеры ещё живы, но слать уже некуда. */
    window.VoidCam?.reset();
    roomScreencasterId = null;
    closeScreenOverlay();
    updateScreencastButton(false);
    screencastBtn.classList.add("control-btn-stub");
    screencastBtn.setAttribute("aria-disabled", "true");
    screencastBtn.setAttribute("aria-label", _t("controls.screencast.soon"));

    nicknameMap.clear();
    leaveToken = null;
    window.VoidSafety?.reset();
    if (typeof resetRoomCloseState === "function") resetRoomCloseState();

    /* Сокет закрываем сразу: никаких сообщений комнаты в лобби. Второй раз
       его не трогать — лобби тут же поднимает новый (присутствие друзей). */
    if (typeof resetSocketConnection === "function") {
        resetSocketConnection();
    }
    if (deferMedia) {
        const run = () => closeAllConnections();
        _pendingMediaTeardown = run;
        /* rAF — перед отрисовкой, таймер из него — уже после неё. Фолбэк —
           скрытая вкладка, где rAF не идёт. Новый вход флашит раньше.
           beforeMedia (выход на телефоне) сам доводит до flush. */
        let kicked = false;
        const kick = () => {
            if (kicked || _pendingMediaTeardown !== run) return;
            kicked = true;
            if (beforeMedia) beforeMedia(); else flushMediaTeardown();
        };
        requestAnimationFrame(() => setTimeout(kick, 0));
        setTimeout(kick, 300);
    } else {
        closeAllConnections();
    }

    isJoined = false;
    _roomPreview = false;
    setEntryPending(null);
    _entryAttempt = null;
    window.VoidWakeLock?.stop();
    currentRoomCode = null;
    _peerTrouble = false;

    if (window.VoidDesktop) window.VoidDesktop.setTrayState({ inRoom: false, roomCode: null, micMuted: false, screenSharing: false });

    if (typeof closeInvitePanel === "function") closeInvitePanel();
    if (roomInfo) {
        roomInfo.classList.add("hidden");
    }

    renderRoomCodeLabel(null);
    if (codeInput) {
        codeInput.value = "";
        codeInput.closest(".entry-code-field")?.classList.remove("has-value");
    }

    if (app) app.dataset.mode = "entry";

    hideEntryError();
    removeAllParticipants();
    setConnectionState("ready");

    // После выхода из комнаты пересобираем lobby-коннект, чтобы юзер снова
    // считался "active" в live-статистике пока он сидит в лобби.
    enterLobby();
}

/**
 * Вызывается из socket.js после успешного восстановления WebSocket-соединения.
 *
 * КЛЮЧЕВОЕ: наш сервер — только сигналинг. Звук, демка и чат идут P2P (или через
 * coturn, он живёт отдельным контейнером и выкаткой не трогается) и разрыв WS
 * не переживают, а просто его не замечают. Поэтому если пиры ещё живы — рвать
 * их НЕЛЬЗЯ: именно это и превращало 2-секундную выкатку в оборванный разговор.
 *
 * Два режима:
 *  - mesh жив (типовой случай: рестарт контейнера, короткий сетевой блип) —
 *    оставляем всё как есть, UI не трогаем, просто перезаходим на сигналинге;
 *  - mesh мёртв (долгий обрыв, ICE отвалился) — старое поведение: сносим пиров
 *    и чистим UI, чтобы пересобраться с нуля.
 *
 * `resume: true` разрешает серверу поднять комнату обратно, если он сам только
 * что перезапустился и её не помнит (см. handleJoinRoom). Решение принимает
 * сервер по своему аптайму — клиент лишь сообщает, что был здесь.
 */
function handleSocketReconnected() {
    if (!isJoined || !currentRoomCode) return;

    /* Достаточно одного живого пира: остальные подтянутся своими механизмами
       (recovery state machine + zombie-watchdog). */
    const meshAlive = typeof peers !== "undefined"
        && [...peers.values()].some(pc => pc && pc.connectionState === "connected");

    log.info("ws", "rejoining after reconnect", { code: currentRoomCode, meshAlive });

    if (!meshAlive) {
        if (typeof closeRemotePeerConnections === "function") {
            closeRemotePeerConnections();
        }

        // Убираем всех участников из UI кроме себя — они переедут заново через user-list.
        document.querySelectorAll(".participant").forEach(el => {
            if (el.dataset.userId === clientId) return;
            if (el.classList.contains("pop-out")) return;

            const arc = el.querySelector(".volume-arc");
            if (arc) arc._cleanup?.();

            /* `.is-in` остаётся — из его opacity:1 гаснет pop-out (participants.js). */
            el.classList.remove("pop-in");
            el.classList.add("pop-out");
            /* F18: fallback таймер — `animationend` не всегда стреляет. */
            _onAnimationEndOrFallback(el);
        });

        // nicknameMap чистим, но себя оставляем — нужен для ping-панели и т.п.
        nicknameMap.clear();
        if (currentUsername) {
            nicknameMap.set(clientId, currentUsername);
        }
    }

    setConnectionState("connecting");

    /* token — доказательство, что это наша сессия: сервер подменит наш
       старый сокет (если ещё считает его живым) или пустит обратно после
       обрыва. Без него наш userId в окне возврата занят за нами для всех. */
    sendSocket({
        type: "join-room",
        code: currentRoomCode,
        userId: clientId,
        nickname: currentUsername,
        resume: true,
        ...(leaveToken ? { token: leaveToken } : {}),
        ...roomJoinExtras(currentRoomCode)
    });
}

/**
 * Вызывается из socket.js когда все попытки реконнекта исчерпаны.
 * Выкидываем пользователя из комнаты с тостом, не дёргая сервер (его всё равно нет).
 */
function handleConnectionLost() {
    if (!isJoined) return;

    log.warn("ws", "connection lost permanently, leaving room");

    playLeaveSound();
    tearDownRoomState();
    showEntryError("connection-lost");
}

/* Работает и для ещё не подтверждённой комнаты («создать» рисует её сразу,
   previewRoomUI): leave-room уходит следом за create-room, сервер обработает
   по порядку, а tearDownRoomState гасит недоделанный вход. */
/* Выход в две фазы. Экран — сразу, в обработчике тапа. Медиа (стоп
   микрофона, закрытие пиров и аудиоконтекста) — после отрисовки лобби: на
   iPhone эти вызовы держат главный поток ~секунду, и раньше всё это время
   человек смотрел на замёрзшую комнату. */
let _pendingMediaTeardown = null;

function flushMediaTeardown() {
    const run = _pendingMediaTeardown;
    _pendingMediaTeardown = null;
    if (run) run();
}

function leaveRoom() {

    /* Телефон: звук — после остановки микрофона. Пока захват жив, iOS держит
       звук в режиме звонка; выключение микрофона перестраивает аудиосессию,
       и клип, начатый до этого, обрывался или переигрывался громче. */
    const soundLater = TOUCH_ONLY.matches;
    window.VoidSounds?.stopRoomClips?.();
    if (!soundLater) playLeaveSound();

    /* F10: 100ms ожидание flush не гарантировано на медленных аплинках —
       сообщение могло не выйти из TCP-буфера, и сервер чистил нас через
       60s heartbeat. Полагаемся на clean-close handshake (initiated в
       resetSocketConnection → socket.close(1000)): браузер flushит pending
       data ДО отправки FIN, а серверный handleDisconnect функционально
       эквивалентен handleLeaveRoom (broadcast participant-left +
       captureSessionDuration). Сообщение leave-room оставляем как
       «попытка дойти первым» — если успеет, отлично; нет — close-handler
       сервера сделает всё то же. */
    sendSocket({
        type: "leave-room",
        userId: clientId,
        room: currentRoomCode
    });

    if (typeof forgetRoomPass === "function") forgetRoomPass();
    /* Телефон: после отрисовки лобби сперва только микрофон, через 150мс
       (iOS перестроил сессию) — звук, и лишь затем тяжёлая разборка пиров.
       Раньше звук ждал всю разборку и опаздывал на секунду. Если новый вход
       успел зафлашить разборку раньше — звук выхода уже неуместен. */
    tearDownRoomState({ deferMedia: true, beforeMedia: soundLater ? () => {
        const pending = _pendingMediaTeardown;
        stopLocalMedia();
        setTimeout(() => {
            if (_pendingMediaTeardown !== pending) return;
            playLeaveSound();
            setTimeout(flushMediaTeardown, 0);
        }, 150);
    } : null });
}

/**
 * Сколько раз молча перегенерировать код при коллизии (server вернёт code-taken).
 * 5 попыток с алфавитом 32^5 ≈ 33M кодов — вероятность исчерпать ничтожна,
 * это просто страховка от вечного цикла на случай бага сервера.
 */
const CREATE_ROOM_MAX_RETRIES = 5;
let createRoomRetryCount = 0;

async function handleCreateClick() {
    flushMediaTeardown();

    /* Защита от двойного клика, как в tryJoin. Код ставим сразу, ещё до
       await'ов — он и есть метка «создание идёт» (sendCreateRoomAttempt его
       перегенерирует). Без этого второй клик создавал вторую комнату на том
       же сокете, а первая оставалась на сервере фантомом. */
    if (isJoined || currentRoomCode) return;
    currentRoomCode = generateRoomCode();
    setEntryPending(createBtn);

    hideEntryError();

    createRoomRetryCount = 0;
    previewRoomUI();
    await runEntry(sendCreateRoomAttempt);
}

/* «Создать» показывает комнату в момент тапа. Код генерируем мы сами, отказ
   сервера тут — редкость (лимит, переполнение), поэтому ждать его ответа,
   чтобы просто нарисовать экран, незачем. Видимая часть enterRoomUI: режим,
   код, свой блоб, звук входа; индикатор честно «подключение…», пока сервер не
   подтвердит (тогда enterRoomUI доделает остальное: isJoined, wake lock, трей).
   Отказ — tearDownRoomState возвращает лобби, и ошибка у поля ввода.
   Для «войти по коду» так не делаем: опечатка в коде = влетел и вылетел. */
let _roomPreview = false;

function previewRoomUI() {
    _roomPreview = true;
    if (app) app.dataset.mode = "room";
    roomInfo.classList.remove("hidden");
    renderRoomCodeLabel(currentRoomCode);
    addParticipant(clientId, currentUsername);
    updateMicUI();
    updateSoundUI();
    updateSelfVisualState();
    playJoinSound();
    if (typeof scheduleParticipantsLayout === "function") scheduleParticipantsLayout(true);
}

/** Сгенерировать новый код и отправить create-room. Используется и при первой
 *  попытке, и при коллизии (room-created с reason="code-taken"). */
function sendCreateRoomAttempt() {
    sendSocket({
        type: "create-room",
        code: currentRoomCode,
        userId: clientId,
        nickname: currentUsername,
        caps: CLIENT_CAPS,
        confirm: true
    });
}

/** Вызывается из socket.js когда сервер ответил code-taken. Молча пробуем
 *  ещё раз с новым кодом. Если попытки исчерпаны — показываем ошибку. */
function retryCreateRoomAfterCollision() {
    createRoomRetryCount += 1;
    if (createRoomRetryCount >= CREATE_ROOM_MAX_RETRIES) {
        log.error("room", "create collision retries exhausted", { max: CREATE_ROOM_MAX_RETRIES });
        abortJoinAttempt("create-failed");
        return;
    }
    log.debug("room", "create collision, retry", { count: createRoomRetryCount, max: CREATE_ROOM_MAX_RETRIES });
    currentRoomCode = generateRoomCode();
    renderRoomCodeLabel(currentRoomCode);
    sendCreateRoomAttempt();
}

/* F20: «peer-trouble» — наслаивается ПОВЕРХ ws-состояния "connected".
   Когда сокет жив, но хотя бы один peer ушёл в failed / активно
   восстанавливается, индикатор показывает warn-pulse, чтобы юзер не
   видел зелёное "connected" пока его на самом деле не слышно. На
   ws-уровни (reconnecting/error/ready) флаг не влияет — там свой
   рендер с приоритетом. Обновляется из webrtc.js через setPeerTrouble. */
let _peerTrouble = false; // false | "unstable" | "nolink"

function setPeerTrouble(trouble) {
    const next = trouble || false;
    if (next === _peerTrouble) return;
    _peerTrouble = next;
    if (_lastConnState === "connected") {
        setConnectionState("connected", _lastConnOpts);
    }
}

function setConnectionState(state, opts = {}) {
    _lastConnState = state;
    _lastConnOpts = opts || {};
    if (!connDot || !connLabel) return;

    connDot.classList.remove("live", "warn", "pulse");

    if (state === "connected") {
        if (_peerTrouble) {
            connDot.classList.add("warn", "pulse");
            connLabel.textContent = _t(_peerTrouble === "nolink" ? "footer.nolink" : "footer.unstable");
        } else {
            connDot.classList.add("live");
            connLabel.textContent = _t("footer.connected");
        }
        return;
    }

    if (state === "reconnecting") {
        connDot.classList.add("warn", "pulse");
        if (opts.attempt && opts.total) {
            connLabel.textContent = _t("footer.reconnecting.attempt", {
                attempt: opts.attempt, total: opts.total
            });
        } else {
            connLabel.textContent = _t("footer.reconnecting");
        }
        return;
    }

    if (state === "error") {
        connDot.classList.add("warn");
        connLabel.textContent = _t("footer.error");
        return;
    }

    if (state === "connecting") {
        connLabel.textContent = _t("footer.connecting");
        return;
    }

    connLabel.textContent = _t("footer.ready");
}

function enterRoomUI() {

    hideEntryError();
    setEntryPending(null);

    isJoined = true;
    window.VoidWakeLock?.start();

    if (window.VoidDesktop) window.VoidDesktop.setTrayState({ inRoom: true, roomCode: currentRoomCode });

    if (app) app.dataset.mode = "room";

    roomInfo.classList.remove("hidden");

    renderRoomCodeLabel(currentRoomCode);

    addParticipant(clientId, currentUsername);
    applyAudioState();
    setConnectionState("connected");

    /* Touch devices can't share a screen: the button stays a hidden stub. */
    if (!TOUCH_ONLY.matches) {
        screencastBtn.classList.remove("control-btn-stub");
        screencastBtn.setAttribute("aria-label", _t("controls.screencast.share"));
        syncScreencastBtnBlocked();
    }

    startConnQualityMonitor();

    if (!_roomPreview) playJoinSound();
    _roomPreview = false;

    /* Комната открыта, controls видимы → чистая раскладка короны по актуальной
       геометрии (addParticipant уже дёрнул, но здесь — гарантия после смены режима). */
    if (typeof scheduleParticipantsLayout === "function") scheduleParticipantsLayout(true);
}

/* ========= LOCALE / STREAMER REACT =========
   После смены языка перерисовываем те куски UI, чьё содержимое не выражено
   через data-i18n: динамические надписи коннекта, код комнаты, aria-label
   кнопки скринкаста, а также текстовое содержимое отрисованных watch-кнопок. */
document.addEventListener("void:locale-changed", () => {
    setConnectionState(_lastConnState, _lastConnOpts);
    renderRoomCodeLabel(currentRoomCode);

    if (screencastBtn) {
        if (screencastBtn.classList.contains("control-btn-stub")) {
            screencastBtn.setAttribute("aria-label", _t("controls.screencast.soon"));
        } else {
            const isOn = screencastBtn.classList.contains("active");
            screencastBtn.setAttribute("aria-label", isOn ? _t("controls.screencast.stop") : _t("controls.screencast.share"));
        }
    }
});

document.addEventListener("void:streamer-changed", () => {
    renderRoomCodeLabel(currentRoomCode);
});