/* ========= WEBRTC ========= */

let localStream = null;
let processedStream = null;
let peers = new Map();
let audioContext = null;
let analyserMap = new Map();
let audioMap = new Map();
let volumeMap = new Map();

/**
 * Граф обработки локального микрофона: source → highpass → lowpass →
 * compressor → destination. Ссылки нужны, чтобы при teardown пройтись по
 * всем нодам и вызвать `disconnect()`. Без этого WebAudio удерживает
 * MediaStreamSource живым, AudioContext не закрывается, на долгих сессиях
 * течёт RAM. См. B14 / M1 / M2 в audit.md.
 */
let audioGraph = null;

let screenStream = null;
/* Desktop-only: AudioContext + Tauri Channel для нативного loopback-захвата
   звука демки (см. startNativeScreenAudio / src-tauri/src/screen_audio.rs).
   Reset в stopNativeScreenAudio. */
let screenAudioCtx = null;
let screenAudioChannel = null;
/* Запомненные параметры активной screen-share: используется в
   applyDirectScreenVideoParams (при добавлении screen-sender'а в новый peer,
   например — re-join во время трансляции). Reset в stopScreenShare. */
let screenTargetHeight = 1080;
let screenTargetFps = 30;
/* fps, выбранный человеком в окне демки, — до переопределения из dev-журнала.
   Нужен, чтобы вернуть «авто» в панели журнала посреди трансляции. */
let screenChosenFps = 30;
/* Суммарный бюджет аплоада демки (бит/с), делится между зрителями (mesh: один
   video-track уходит N отдельными потоками, аплоад шарера иначе = N × потолок).
   28M подобран как СТРОГО без регресса для нынешних размеров комнаты: при ≤4
   зрителях (комната ≤5) 1080p30-потолок 7M не жмётся (28/4=7M) — байт-в-байт как
   раньше; дальше плавный спад (6 зр → 4.7M, 9 зр → ~3.1M, крепкое 720p+). 60fps-
   потолок (11.2M) на многих зрителях подрежется — осознанно, 45M аплоада на 4
   зрителя всё равно нереалистичен. Основную relay-нагрузку coturn держит отдельный
   3.0M-cap в applyRelayBitrateLimits; бюджет — прежде всего про direct-аплоад
   шарера (иначе 9 зр × 7M = 63M). См. screenViewerCount / reapplyScreenVideoBudget. */
const SCREEN_UPLOAD_BUDGET = 28_000_000;
/* Потолок video демки на relay-плече (на зрителя, до деления бюджета). */
const RELAY_SCREEN_MAX_BITRATE = 8_000_000;
const videoMap = new Map();
const screenSenders = new Map();

/**
 * Таймеры health-check для каждого пира.
 * Ключ — userId, значение — id таймера. Используется чтобы при следующем
 * изменении состояния отменить предыдущий запланированный recovery.
 */
const peerHealthTimers = new Map();

/**
 * T1.2: zombie peer watchdog. Когда peer в `connected`, ждём, что растёт хотя бы
 * один из двух счётчиков: audio-пакеты ИЛИ трафик candidate-pair. Если 5+ сек
 * не растёт НИ ОДИН — peer truly dead (kill -9 / BSOD / выдернули LAN ДО
 * pagehide), не дожидаемся ICE-таймаута (до 13+ сек), сразу rebuildPeer.
 * Одних audio-пакетов мало: они замирают и у живого peer'а (свёрнутая вкладка,
 * interrupted AudioContext на iOS), и пересборка по ним рвала здоровые связи.
 *
 * peerZombieWatchers: userId → { timer, lastCount, lastGrowthAt, startedAt }
 * peerZombieRebuilds: userId → { count, firstAt } — circuit breaker, чтобы
 *   при структурном баге не уйти в бесконечный rebuild-loop.
 */
const peerZombieWatchers = new Map();
const peerZombieRebuilds = new Map();
const ZOMBIE_CHECK_INTERVAL_MS = 2000;
const ZOMBIE_THRESHOLD_MS = 5000;
/* Не триггерим watchdog в первые секунды после connected — нужно дать времени
   первым audio-пакетам долететь и поднять счётчик с нуля. На быстром direct'е
   первый inbound-rtp.packetsReceived появляется за <500мс, на TURN-relay'е
   через high-latency путь может быть до 2 сек. */
const ZOMBIE_WARMUP_MS = 3000;
const ZOMBIE_MAX_REBUILDS_PER_MINUTE = 2;

/**
 * Watchdog'и «черного экрана» по userId. Видео-трек приехал через ontrack,
 * но frame'ы не декодируются (perfect negotiation race, codec mismatch,
 * direction='inactive' из-за глюка SDP). Через 5s после ontrack проверяем
 * inbound-rtp.framesDecoded — если 0, дёргаем ICE restart. Чистится в
 * cleanupPeerSlot. */
const videoDecodeWatchdogs = new Map();
const VIDEO_DECODE_WATCHDOG_MS = 5000;

/**
 * Watchdog'и «застрял в negotiation»: если signalingState вышел из stable
 * (offer отправлен, answer не пришёл — или наоборот) и не вернулся в stable
 * за SIG_STUCK_TIMEOUT_MS, дёргаем ICE restart. Без этого peer может висеть
 * в have-local-offer часами (мы получили реальный кейс на v0.9.10 — стрим
 * шёл, потом юзер пере-запустил screencast с другими параметрами,
 * перенeгоциация утонула, на той стороне чёрный экран). */
const sigStuckTimers = new Map();
const SIG_STUCK_TIMEOUT_MS = 12_000;

/** Сколько ждём перед попыткой восстановления, если peer ушёл в "disconnected".
 *  За это время transient проблемы (NAT mapping refresh, кратковременная потеря
 *  пакетов) обычно сами рассасываются. */
const PEER_DISCONNECT_GRACE_MS = 5000;

/** Новый peer, не дошедший до connected за это время, — «нет связи» в футере.
 *  Нормальная установка (в т.ч. через relay) укладывается в 1-3 с; без этого
 *  футер честно показывал ws-«подключено», пока собеседника не было слышно. */
const PEER_CONNECT_TROUBLE_MS = 6000;

/** Сколько ждём результата ICE restart, прежде чем переходить к полному rebuild. */
const PEER_ICE_RESTART_TIMEOUT_MS = 8000;

/** Сколько polite-сторона ждёт прежде чем взять recovery в свои руки.
 *  Больше чем grace + ICE restart timeout impolite-стороны — даём ей шанс
 *  починить первой и не плодить встречные restart'ы. */
const PEER_PASSIVE_REBUILD_TIMEOUT_MS = 15000;

/** `failed` в первые секунды жизни peer'а — ещё не провал. Первым от соседа
 *  прилетает его домашний адрес (192.168.x), coturn отвечает на него 403
 *  (denied-peer-ip), и если других пар у нас нет, Chromium и Safari сразу
 *  объявляют failed. Как только доезжает srflx/relay соседа, соединение
 *  оживает само, а restart в этот момент выбрасывает уже собранные кандидаты
 *  и сжигает попытки recovery. */
const PEER_EARLY_FAIL_GRACE_MS = 5000;

/**
 * Состояние ПО userId, переживающее пересборку peer'а (rebuild создаёт новый
 * RTCPeerConnection, все поля `peer._x` обнуляются). Чистится в
 * `closeAllConnections` вместе с `peerZombieRebuilds`.
 *
 * peerFailReports: userId → { count } — сколько раз этот peer уже провалился за
 *   сессию. Отчёт в статистику уходит ТОЛЬКО с первого раза: один сломанный
 *   звонок раньше печатал по записи на каждую пересборку (в проде поймали 19
 *   записей из одной комнаты за 4 минуты), из-за чего счётчик failed считал
 *   попытки, а не сломанные соединения.
 * peerRebuilds: userId → { count, firstAt } — circuit breaker пути
 *   `failed → attemptPeerRecovery → rebuildPeer`. У zombie-watchdog такой
 *   тормоз был всегда, а у этого пути не было: peer долбился в пересборку
 *   каждые ~5 с бесконечно.
 */
const peerFailReports = new Map();
const peerRebuilds = new Map();
const PEER_MAX_REBUILDS = 4;
const PEER_REBUILD_WINDOW_MS = 60_000;
/* Пауза перед пересборкой растёт с попытками: мгновенный retry имеет смысл один
   раз (transient glitch), дальше он только жжёт CPU и плодит SDP-обмен. */
const PEER_REBUILD_BACKOFF_MS = [0, 3000, 8000, 20_000];

/* Детектор «тихо дохнущего direct» (журнал 2026-11-10, RU↔GE): прямой UDP
   первые ~10 с летает, потом потери 14% → 98% → ноль пакетов, а ICE мигает
   disconnected↔connected каждые ~8 с. Каждый флап короче grace (5 с), поэтому
   recovery не стартовал ни разу — звонок 3+ минуты висел на мёртвом пути, хотя
   relay на той же сети давал 0% потерь. Признаки дохлого direct:
   - DIRECT_FLAP_LIMIT уходов в disconnected за DIRECT_FLAP_WINDOW_MS;
   - входящие потери > DIRECT_LOSS_RATIO DIRECT_LOSS_TICKS тиков zombie-watchdog
     подряд (2 с тик → ~6 с), при минимуме DIRECT_LOSS_MIN_PKTS потерь за тик.
   Реакция — pinPeerToRelay: эта пара до конца сессии в комнате идёт только
   через TURN. relayPinnedPeers переживает rebuild (createPeer читает его) и
   чистится в closeAllConnections; peerDirectFlaps — userId → [ts]. */
const relayPinnedPeers = new Set();
const peerDirectFlaps = new Map();
const DIRECT_FLAP_LIMIT = 3;
const DIRECT_FLAP_WINDOW_MS = 45_000;
const DIRECT_LOSS_RATIO = 0.3;
const DIRECT_LOSS_TICKS = 3;
const DIRECT_LOSS_MIN_PKTS = 10;

function buildMicConstraints() {
    /* Если в настройках выбран конкретный микрофон — просим именно его.
       Иначе — системный default. Пустую строку в deviceId передавать
       нельзя, поэтому ветвим. */
    /* M4.2: на дешёвых Android-микрофонах AGC вместе с AEC даёт эффект
       «обрезанных слов» («при…ро…рот») — слышно у собеседника, потому что
       AGC качает gain туда-сюда, а AEC при этом подавляет «эхо» собственной
       речи. У нас в Web-Audio графе есть свой DynamicsCompressor (см.
       applyAudioProcessing) — он берёт на себя выравнивание динамики
       вместо браузерного AGC. NS и AEC оставляем: NS компенсирует фон,
       AEC обязателен на спикерфоне, без него собеседник слышит своё эхо. */
    const isAndroid = /Android/.test(navigator.userAgent);
    /* RNNoise активируется автоматически при наличии AudioWorklet (все Chromium
       66+, Firefox 76+, Safari 14.1+). В этом случае штатный chromium NS
       отключаем — двойная обработка ухудшает сигнал. Если AudioWorklet нет
       (древний браузер / WebView) — fallback на chromium NS. */
    const audioWorkletSupported = typeof AudioWorkletNode !== "undefined";
    /* Пользовательский тумблер шумоподавления (настройки → аудио). Когда выключен —
       не просим штатный NS и не вставляем RNNoise (см. applyAudioProcessing). */
    const noiseEnabled = window.VoidSettings?.getNoiseSuppression?.() !== false;
    const audioConstraints = {
        echoCancellation: true,
        noiseSuppression: noiseEnabled && !audioWorkletSupported,
        autoGainControl: !isAndroid,
        channelCount: 1,
    };
    const savedMicId = window.VoidSettings?.getAudioInId?.() || "";
    if (savedMicId) audioConstraints.deviceId = { exact: savedMicId };
    return audioConstraints;
}

/**
 * getUserMedia для микрофона с откатом на системный дефолт.
 *
 * В настройках можно закрепить конкретное устройство — оно уходит в
 * констрейнты как `deviceId: {exact}`. Если устройства сейчас нет, спека
 * ОБЯЗЫВАЕТ браузер отклонить запрос (OverconstrainedError), а не молча взять
 * соседнее. На маке это дежурный сценарий, а не редкость: AirPods отвалились,
 * внешний интерфейс не запитан, Bluetooth переключился на другой профиль.
 * Отдельно Safari: он выдаёт НОВЫЕ deviceId на каждую сессию, поэтому
 * сохранённый id там протухает всегда.
 *
 * Раньше отказ поднимался до tryAcquireMic и открывал модалку «доступ к
 * микрофону заблокирован» — диагноз неверный: разрешение на месте, нет
 * железки. Человек шёл разбираться с настройками ОС вместо того, чтобы
 * просто войти. Ловим ровно этот класс ошибок, повторяем запрос без
 * deviceId и снимаем протухшую привязку, чтобы она не всплыла снова.
 */
async function acquireMicStream() {
    const constraints = buildMicConstraints();
    try {
        return await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
    } catch (err) {
        const name = err?.name;
        const deviceGone = constraints.deviceId
            && (name === "OverconstrainedError" || name === "NotFoundError");
        if (!deviceGone) throw err;
        log.warn("rtc", "saved mic device unavailable, falling back to default", { err: name });
        delete constraints.deviceId;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
        try { window.VoidSettings?.setAudioInId?.(""); } catch (_) {}
        try {
            window.VoidToast?.showToast(_micT("errors.mic-device-gone"), { priority: "warn" });
        } catch (_) {}
        return stream;
    }
}

async function initMedia() {
    localStream = await acquireMicStream();

    /* Web Audio пайплайн поверх браузерного NS:
       - highpass 85Hz душит гул вентиляторов и низкочастотный rumble;
       - lowpass 8kHz режет верх, где живут «клики» мыши и удары клавиш;
       - compressor выравнивает динамику, чтобы тихая речь не тонула
         на фоне громких транзиентов.
       Анализатор «speaking» по-прежнему сидит на сыром localStream —
       UI отзывается на реальный голос пользователя, а не на отфильтрованный. */
    processedStream = await applyAudioProcessing(localStream);

    /* F5: микрофонный трек может умереть посреди звонка (USB-устройство
       выдернули, переключили Bluetooth, OS отозвала audio session). Tracks
       уходят в `ended`, peer'ы продолжают передавать тишину, юзер этого
       не знает. Слушаем onended → toast + попытка пересобрать через
       getUserMedia + replaceTrack для всех peers. */
    watchLocalMicTrack(localStream);

    createVolumeAnalyser(localStream, clientId);
    log.debug("rtc", "mic granted");
    /* TURN-креды здесь больше не ждём: сервер кладёт их в user-list, а он
       приходит раньше любого peer'а (соседи начинают звонить нам только после
       нашего входа). Гонки «первые peer'ы без relay» больше нет по построению. */
}

function watchLocalMicTrack(stream) {
    const track = stream?.getAudioTracks?.()[0];
    if (!track) return;
    track.addEventListener("ended", onLocalMicEnded, { once: true });
    /* Mobile OSes take the mic away without ending the track: iOS mutes it
       when the PWA goes to background / Control Center opens, Android Chrome
       when the screen turns off. WebKit often never unmutes it on return
       (the capture stays dead while the track looks "live"), so a mute is a
       cue to re-check once the app is back in front. */
    track.addEventListener("mute", () => scheduleMicHealthCheck("mute"));
}

let _micReinitInFlight = false;
let _micCheckTimer = null;
let _micGestureRetryArmed = false;

function onLocalMicEnded() {
    log.warn("rtc", "local mic track ended unexpectedly");
    /* Hidden (iOS kills capture on background): getUserMedia would fail or
       hang there, so leave it to the visibility handler on return. */
    if (document.visibilityState === "visible") recoverLocalMic("ended");
}

/* Focus matters only for the mute path: with Control Center / the shade
   open the page is still "visible", but the OS holds the mic until it closes. */
function _micInForeground() {
    return document.visibilityState === "visible"
        && (typeof document.hasFocus !== "function" || document.hasFocus());
}

/* Silent self-heal: no toast while we can still recover on our own. If
   getUserMedia fails here (iOS can refuse it without a user gesture right
   after resume), the next tap anywhere retries; only a failure on that
   explicit retry is worth telling the user about. */
let _micRecoveryTimes = [];

async function recoverLocalMic(reason, fromGesture = false) {
    if (_micReinitInFlight) return;
    if (typeof isJoined !== "undefined" && !isJoined) return;
    /* Cap automatic rebuilds: if the OS keeps handing us a muted track
       (mic held by a phone call), don't spin getUserMedia every second.
       A tap still goes through. */
    const now = Date.now();
    _micRecoveryTimes = _micRecoveryTimes.filter(ts => now - ts < 30000);
    if (!fromGesture && _micRecoveryTimes.length >= 3) {
        armMicGestureRetry(reason);
        return;
    }
    _micRecoveryTimes.push(now);
    _micReinitInFlight = true;
    try {
        if (fromGesture && audioContext && audioContext.state !== "running") {
            await audioContext.resume().catch(() => {});
        }
        log.info("rtc", "mic recovery", { reason, fromGesture });
        const ok = await reinitLocalMic();
        if (ok) return;
        if (!fromGesture) armMicGestureRetry(reason);
        else if (typeof showRoomToast === "function") showRoomToast(_micT("errors.mic-lost.failed"));
    } finally {
        _micReinitInFlight = false;
    }
}

function armMicGestureRetry(reason) {
    if (_micGestureRetryArmed) return;
    _micGestureRetryArmed = true;
    const retry = () => {
        window.removeEventListener("pointerdown", retry, true);
        window.removeEventListener("keydown", retry, true);
        _micGestureRetryArmed = false;
        if (micNeedsRecovery()) recoverLocalMic(reason, true);
    };
    window.addEventListener("pointerdown", retry, true);
    window.addEventListener("keydown", retry, true);
}

function micNeedsRecovery() {
    if (typeof isJoined !== "undefined" && !isJoined) return false;
    if (!localStream) return false;
    const t = localStream.getAudioTracks?.()[0];
    return !t || t.readyState === "ended" || t.muted;
}

/* A mute can be transient (an OS sound, a quick shade pull), so give the
   track a moment to unmute by itself and only rebuild if it is still dead
   while the app is in front. While hidden we wait: the visibility/focus
   handlers re-run this on return. */
function scheduleMicHealthCheck(reason, delay = 1200) {
    clearTimeout(_micCheckTimer);
    _micCheckTimer = setTimeout(() => {
        _micCheckTimer = null;
        if (!_micInForeground() || !micNeedsRecovery()) return;
        const t = localStream.getAudioTracks?.()[0];
        log.warn("rtc", "mic dead in foreground, recovering", { reason, track: t?.readyState, muted: t?.muted });
        recoverLocalMic(reason);
    }, delay);
}

function _micT(key) {
    if (typeof _t === "function") return _t(key);
    if (window.VoidI18n?.t) return window.VoidI18n.t(key);
    return key;
}

/**
 * Полная пересборка локального микрофона: новый getUserMedia, новый Web Audio
 * граф, замена трека во всех peer-соединениях через `replaceTrack` (без
 * renegotiation — sender'у можно подменить track в горячую, m=audio остаётся).
 * Возвращает true если получилось, false если getUserMedia провалился.
 */
async function reinitLocalMic() {
    clearTimeout(_micCheckTimer);
    _micCheckTimer = null;

    /* Acquire first, tear down after: a failed getUserMedia (no gesture,
       OS still holding the mic) must not leave us with no graph at all —
       the old one stays wired and the next trigger retries. */
    let fresh;
    try {
        fresh = await acquireMicStream();
    } catch (err) {
        log.error("rtc", "mic re-acquire failed", { err: err?.message || String(err) });
        return false;
    }
    /* Left the room while getUserMedia was pending. */
    if (typeof isJoined !== "undefined" && !isJoined) {
        fresh.getTracks().forEach(t => t.stop());
        return false;
    }

    const oldRaw = localStream;
    const oldProcessed = processedStream;
    teardownAudioGraph();
    localStream = fresh;
    processedStream = null;
    oldRaw?.getTracks().forEach(t => t.stop());
    oldProcessed?.getTracks().forEach(t => t.stop());

    if (audioContext && audioContext.state !== "running") {
        audioContext.resume().catch(() => {});
    }
    processedStream = await applyAudioProcessing(localStream);
    watchLocalMicTrack(localStream);

    // Self analyser завязан на старый (мёртвый) stream — пересоздаём на новом.
    analyserMap.delete(clientId);
    createVolumeAnalyser(localStream, clientId);

    const newAudioTrack = (processedStream || localStream).getAudioTracks()[0];
    if (newAudioTrack) {
        for (const peer of peers.values()) {
            const sender = peer._micSender;
            if (!sender) continue;
            try {
                await sender.replaceTrack(newAudioTrack);
            } catch (err) {
                log.warn("rtc", "mic replaceTrack failed", { userId: peer._userId, err: err?.message || String(err) });
            }
        }
    }

    /* Применяем текущее isMicOn — getUserMedia всегда возвращает enabled=true,
       а юзер мог быть в muted-режиме. Без applyAudioState peer'ы услышат звук
       вопреки его выключенному микрофону. */
    if (typeof applyAudioState === "function") applyAudioState();

    log.info("rtc", "mic re-initialized");
    return true;
}

/**
 * Единая точка создания AudioContext с webkit-fallback. Раньше
 * `applyAudioProcessing` делал fallback, а `createVolumeAnalyser` — голый
 * `new AudioContext()`, и старый Safari падал на self-стриме (B11).
 * Возвращает null, если Web Audio не поддерживается вообще.
 */
function getOrCreateAudioContext() {
    if (audioContext) return audioContext;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    /* Просим 48 kHz: RNNoise работает строго на этой частоте. На многих
       Windows-конфигах source idle 44.1 kHz, без явного указания AudioContext
       подхватывает source-rate и RNNoise отключается с reason="sampleRate=...".
       Браузер сам делает resample 44.1→48, overhead копеечный. Fallback на
       дефолт если конструктор отверг опцию (старый Safari <14.5). */
    try {
        audioContext = new Ctx({ sampleRate: 48000 });
    } catch (_) {
        audioContext = new Ctx();
    }
    /* iOS Safari создаёт AudioContext в state="suspended"; destination.stream
       при этом выдаёт ТИШИНУ, хотя mic-track active. Self-analyser сидит на
       raw localStream — поэтому свой mic-индикатор работает, а собеседник не
       слышит ничего. Лечится явным resume() после user-gesture;
       getOrCreateAudioContext зовётся из initMedia, который запускается из
       click-handler tryJoin / handleCreateClick → user-gesture в стеке.
       statechange-листенер ловит interrupted (входящий звонок / Siri /
       переключение приложений на iOS) и снова resume'ит на возврате. */
    const resumeIfNeeded = () => {
        if (!audioContext) return;
        if (audioContext.state === "suspended" || audioContext.state === "interrupted") {
            audioContext.resume().catch(err =>
                log.warn("rtc", "audio context resume failed", { state: audioContext?.state, err: err?.message || String(err) })
            );
        }
    };
    resumeIfNeeded();
    audioContext.addEventListener("statechange", resumeIfNeeded);
    return audioContext;
}

/* AudioWorklet module load — кэшируем промис addModule НА самом AudioContext
   (`ctx._rnnoiseModulePromise`), а НЕ в модульной переменной. AudioWorklet-
   модули регистрируются per-context; при leave→join старый ctx закрывается
   (stopAllMedia: audioContext.close() + null) и создаётся новый. Глобальный кэш
   тогда отдавал резолв ЗАКРЫТОГО ctx — `await` проходил мгновенно, а
   `new AudioWorkletNode(новый ctx)` падал с «AudioWorklet does not have a valid
   AudioWorkletGlobalScope … addModule first». Свойство на ctx живёт ровно
   столько же, сколько сам ctx: новый ctx ⇒ новый addModule. */
/* rnnoise-sync.js is 1.6 MB on the wire (base64 WASM barely compresses). On a
   phone fetching it at the "create" tap cost seconds; pull it into the HTTP
   cache while the entry screen idles, so the worklet's addModule later only
   revalidates (304). Skipped when noise suppression is off. */
function warmRnnoise() {
    if (window.VoidSettings?.getNoiseSuppression?.() === false) return;
    for (const url of ["audio/rnnoise-processor.js", "audio/rnnoise-sync.js"]) {
        fetch(url, { priority: "low" }).then(r => r.arrayBuffer()).catch(() => { /* offline: loads on demand */ });
    }
}
window.addEventListener("load", () => {
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
    idle(warmRnnoise, { timeout: 3000 });
}, { once: true });

async function createRnnoiseNode(ctx) {
    if (!ctx || !ctx.audioWorklet) return null;
    try {
        if (!ctx._rnnoiseModulePromise) {
            ctx._rnnoiseModulePromise = ctx.audioWorklet.addModule("audio/rnnoise-processor.js");
        }
        await ctx._rnnoiseModulePromise;
        const node = new AudioWorkletNode(ctx, "rnnoise-processor", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: 1,
            channelCountMode: "explicit",
            channelInterpretation: "speakers"
        });
        node.port.onmessage = (e) => {
            const t = e.data?.type;
            if (t === "ready") log.info("rtc", "rnnoise ready");
            else if (t === "disabled") log.warn("rtc", "rnnoise disabled", { reason: e.data.reason });
            else if (t === "error") log.warn("rtc", "rnnoise error", { msg: e.data.message });
        };
        return node;
    } catch (err) {
        log.warn("rtc", "rnnoise init failed — fallback to passthrough", { err: err?.message || String(err) });
        _rnnoiseModulePromise = null;
        return null;
    }
}

async function applyAudioProcessing(rawStream) {
    /* Контекст берём ОДИН раз в локальную переменную и дальше пользуемся только
       ею. Раньше весь граф строился по модульной `audioContext`, которую функция
       перечитывала ПОСЛЕ `await` на загрузку RNNoise, — а за это время
       closeAllConnections мог обнулить её, и следующая попытка входа создавала
       новый контекст. Тогда «застрявшая» попытка достраивала свой граф уже на
       ЧУЖОМ контексте, обе перезаписывали `audioGraph` — и один из noise-gate
       циклов оставался осиротевшим: teardown его больше не находил и не
       останавливал. Он крутился до следующего выхода из комнаты и падал с
       «Cannot read properties of null (reading 'currentTime')» (поймано
       багрепортом от 2026-08-02: 15 быстрых попыток входа подряд). */
    const ctx = getOrCreateAudioContext();
    if (!ctx) return rawStream;

    const source = ctx.createMediaStreamSource(rawStream);

    /* RNNoise node вставляется ПЕРЕД filtering — сначала ML-денойз убирает
       стационарный шум (вентилятор, клавиатура, фоновый speech), потом
       наши highpass/lowpass/compressor работают на чистом сигнале. Если
       worklet не поднялся (старый браузер) — фallback на источник напрямую,
       штатный NS в этом случае был включён в buildMicConstraints. Если юзер
       выключил шумоподавление в настройках — RNNoise не вставляем вовсе. */
    const noiseEnabled = window.VoidSettings?.getNoiseSuppression?.() !== false;
    const rnnoise = noiseEnabled ? await createRnnoiseNode(ctx) : null;

    /* Highpass: 110Hz на десктопе режет гул вентилятора / холодильника /
       сабвуферный rumble. На мобильном — 80Hz: iPhone в speakerphone-режиме
       пишет голос с fundamental 90-110Hz (микрофон у нижней грани, далеко
       от рта), и 110Hz делает голос «тонким, бубнящим». 80Hz держит body
       голоса, при этом всё ещё режет rumble от тряски телефона в руке
       (физическая дрожь обычно <60Hz, системные NS его не лечат). */
    const _isMobile = matchMedia("(hover: none) and (pointer: coarse)").matches;
    const highpass = ctx.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = _isMobile ? 80 : 110;
    highpass.Q.value = 0.7;

    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 8000;
    lowpass.Q.value = 0.7;

    /* Compressor чуть агрессивнее (ratio 5 вместо 4, threshold -30 вместо
       -28) — лучше выравнивает динамику, тихая речь не теряется на фоне
       громких транзиентов. Не доводим до «wall of sound» — knee 12 даёт
       плавный заход. */
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -30;
    compressor.knee.value = 12;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.12;

    /* Noise gate: AnalyserNode меряет RMS на выходе компрессора, отдельный
       GainNode (gateGain) гасит сигнал ниже порога. Hysteresis (ON порог
       выше OFF) + hold timer гасят флапание на коротких паузах между
       словами. Лечит тихий фоновый шум (вентилятор, ambient) — то что Chrome
       NS пропускает потому что считает «полезным сигналом». Громкий фон
       (машина за окном, чужие голоса) gate не возьмёт — он выше порога. */
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.2;
    const analyserData = new Float32Array(analyser.fftSize);

    const gateGain = ctx.createGain();
    gateGain.gain.value = 1;
    const GATE_ON_LIN = Math.pow(10, -50 / 20);   // ~0.00316  (≈ -50 dBFS)
    const GATE_OFF_LIN = Math.pow(10, -56 / 20);  // ~0.00158  (≈ -56 dBFS, hysteresis)
    const GATE_HOLD_MS = 180;
    const GATE_ATTACK_S = 0.01;   // быстро открыть (не cut начало слова)
    const GATE_RELEASE_S = 0.20;  // медленно закрыть (не cut концы фраз)
    const gateState = { open: true, lastSoundAt: performance.now(), running: true, vadSpeech: false };
    /* VAD от RNNoise (rnnoise-processor.js шлёт только смену состояния) —
       ПОДСКАЗКА гейту, а не замена порога: речь, подтверждённая моделью,
       открывает гейт и с уровня ниже GATE_ON (тихий голос), и держит его на
       затухающих концах фраз. Закрыть гейт VAD не может — значит, и
       обрезать речь своей ошибкой тоже. Шумодав выключен → VAD нет,
       гейт работает по одному RMS, как раньше. */
    if (rnnoise) {
        rnnoise.port.addEventListener("message", (e) => {
            if (e.data?.type === "vad") gateState.vadSpeech = e.data.speech === true;
        });
    }

    function gateTick() {
        if (!gateState.running) return;
        /* Второй пояс к локальному `ctx` выше. teardownAudioGraph гасит только
           тот gate, который лежит в текущем `audioGraph`; цикл, осиротевший при
           наложении попыток входа, он не найдёт — и тот тикал бы вечно. Сверяем
           сами: контекст закрыт или граф уже не наш → выходим. */
        if (ctx.state === "closed" || (audioGraph && audioGraph.gateState !== gateState)) {
            gateState.running = false;
            return;
        }
        /* T2-bg-fix: rAF в свёрнутой вкладке Chromium троттлится до 1 Гц или
           вовсе паузится. Если gate в этот момент был закрыт (юзер молчал) —
           он залипает до возврата вкладки, и собеседник не слышит ничего,
           даже когда юзер начинает говорить (gate не успевает оценить и
           открыться, пока rAF замёрз). Пока вкладка hidden — форс-открываем
           gate и пропускаем оценку. visibilitychange→hidden ниже делает то
           же самое превентивно (до того как rAF успеет затроттлиться). */
        if (typeof document !== "undefined" && document.hidden) {
            if (!gateState.open) {
                gateState.open = true;
                const t = ctx.currentTime;
                gateGain.gain.cancelScheduledValues(t);
                gateGain.gain.setValueAtTime(1, t);
            }
            requestAnimationFrame(gateTick);
            return;
        }
        analyser.getFloatTimeDomainData(analyserData);
        let sumSq = 0;
        for (let i = 0; i < analyserData.length; i++) {
            const v = analyserData[i];
            sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / analyserData.length);
        const now = performance.now();
        if (rms > GATE_ON_LIN || (gateState.vadSpeech && rms > GATE_OFF_LIN)) {
            gateState.lastSoundAt = now;
            if (!gateState.open) {
                gateState.open = true;
                const t = ctx.currentTime;
                gateGain.gain.cancelScheduledValues(t);
                gateGain.gain.setValueAtTime(gateGain.gain.value, t);
                gateGain.gain.linearRampToValueAtTime(1, t + GATE_ATTACK_S);
            }
        } else if (!gateState.vadSpeech && rms < GATE_OFF_LIN && now - gateState.lastSoundAt > GATE_HOLD_MS) {
            if (gateState.open) {
                gateState.open = false;
                const t = ctx.currentTime;
                gateGain.gain.cancelScheduledValues(t);
                gateGain.gain.setValueAtTime(gateGain.gain.value, t);
                gateGain.gain.linearRampToValueAtTime(0, t + GATE_RELEASE_S);
            }
        }
        requestAnimationFrame(gateTick);
    }
    requestAnimationFrame(gateTick);

    /* GainNode в конце цепи — управляется ползунком «усиление» из настроек.
       1.0 = unity (нет изменений), <1 = тише, >1 = бустим. Меняется в
       реалтайме без renegotiation — peer.addTrack привязан к выходному
       destination.stream, дальше всё внутри Web Audio. */
    const gain = ctx.createGain();
    const savedGain = window.VoidSettings?.getAudioInGain?.();
    gain.gain.value = typeof savedGain === "number" ? savedGain : 1.0;

    const destination = ctx.createMediaStreamDestination();

    if (rnnoise) {
        source.connect(rnnoise);
        rnnoise.connect(highpass);
    } else {
        source.connect(highpass);
    }
    highpass.connect(lowpass);
    lowpass.connect(compressor);
    compressor.connect(analyser);
    analyser.connect(gateGain);
    /* Мьют живёт здесь, последней нодой перед отправкой (см. setMicSendMuted).
       Отдельно от `gain`: тот принадлежит ползунку «усиление» в настройках. */
    const muteGain = ctx.createGain();
    muteGain.gain.value = (isMicOn && isSoundOn) ? 1 : 0;

    gateGain.connect(gain);
    gain.connect(muteGain);
    muteGain.connect(destination);

    // Сохраняем ссылки для teardownAudioGraph(). gateState хранит флаг
    // running — устанавливается в false при teardown, чтобы rAF-loop
    // вышел сам, не плодя зомби-циклы.
    audioGraph = { source, rnnoise, highpass, lowpass, compressor, analyser, gateGain, gain, muteGain, destination, gateState };

    return destination.stream;
}

/**
 * Выключение микрофона для собеседников. Возвращает false, если графа нет
 * (Web Audio недоступен) — тогда вызывающий глушит сам трек, как раньше.
 *
 * Раньше мьют был `track.enabled = false` на СЫРОМ микрофоне — источнике всего
 * графа. Это меняло состояние захвата на лету: граф получал цифровой ноль,
 * Firefox/Safari через пару секунд отпускают устройство (Bluetooth-гарнитура
 * при этом переключает профиль), и ровно на время мьюта у человека хрипели
 * голоса собеседников, пропадая в момент включения. Теперь захват, шумодав,
 * gate и анализатор в мьюте работают так же, как без него, — меняется только
 * множитель на выходе. Короткий рамп — чтобы обрыв фразы не щёлкал.
 */
const MIC_MUTE_RAMP_S = 0.015;

function setMicSendMuted(muted) {
    if (!audioGraph || !audioGraph.muteGain || !audioContext) return false;
    localStream?.getAudioTracks().forEach(t => { t.enabled = true; });
    const g = audioGraph.muteGain.gain;
    const target = muted ? 0 : 1;
    const t = audioContext.currentTime;
    g.cancelScheduledValues(t);
    if (audioContext.state === "running") {
        g.setValueAtTime(g.value, t);
        g.linearRampToValueAtTime(target, t + MIC_MUTE_RAMP_S);
    } else {
        /* Контекст стоит — время не идёт, рамп не доедет до конца. */
        g.value = target;
    }
    return true;
}

/**
 * Разрывает граф обработки микрофона. Зовётся в `closeAllConnections` перед
 * закрытием AudioContext'а — чтобы WebAudio отпустил MediaStreamSource и
 * связанные с ним audioWorkletNode'ы.
 */
function teardownAudioGraph() {
    if (!audioGraph) return;
    /* gateState — служебный объект (не AudioNode), останавливаем его rAF-loop. */
    if (audioGraph.gateState) audioGraph.gateState.running = false;
    for (const [key, node] of Object.entries(audioGraph)) {
        if (key === "gateState") continue;
        try { node.disconnect(); } catch (_) {}
    }
    audioGraph = null;
}

/* ========= AUDIO IO (settings ↔ peers) =========
 *
 * Output device — `audio.setSinkId(id)` для каждого пир-`<audio>` и для
 * системных звуков (ambient/welcome/join/leave/message). API Chromium / FF 116+;
 * в Safari отсутствует, тогда всё идёт в системный default.
 *
 * Output volume — мастер-множитель (settings.audioOutGain ∈ [0..1]) поверх
 * per-peer (volumeMap[userId] ∈ [0..1]). Финал = clamp(per × master).
 *
 * Input gain — `audioGraph.gain.gain.value` (ровно последняя нода в цепи).
 * Меняется на лету, без renegotiation; peer.addTrack привязан к выходу
 * destination, граф «внутри» не виден другой стороне.
 *
 * Input device — `getUserMedia({audio:{deviceId:...}})`. Заменять трек на
 * лету через `replaceTrack` оставлено на будущее; пока — apply on rejoin.
 */

function getMasterOutputGain() {
    const v = window.VoidSettings?.getAudioOutGain?.();
    return typeof v === "number" ? v : 1.0;
}

function applyOutputVolumeForUser(userId) {
    const audio = audioMap.get(userId);
    if (!audio) return;
    const per = volumeMap.get(userId) ?? 1;
    const master = getMasterOutputGain();
    audio.volume = Math.max(0, Math.min(1, per * master));
}

function applyOutputVolumeAll() {
    for (const userId of audioMap.keys()) {
        applyOutputVolumeForUser(userId);
    }
    /* Системные звуки тоже подчиняются мастеру. Их базовые громкости
       заданы в audio.js (0.2 ambient, 0.4 join/leave/welcome) — умножаем
       master, не перебивая базу. */
    const master = getMasterOutputGain();
    applyMasterToSystemSound(window.ambientSound, 0.2 * master);
    applyMasterToSystemSound(window.welcomeSound, 0.4 * master);
    /* Событийные звуки (join/leave/mic/sound/screencast/message) — синтез
       (js/void-sfx.js); мастер уходит в VoidSounds (js/audio.js). */
    if (window.VoidSounds) VoidSounds.setMaster(master);
}

function applyMasterToSystemSound(el, finalVolume) {
    if (!el) return;
    el.volume = Math.max(0, Math.min(1, finalVolume));
}

async function applyOutputSinkToAudio(audio) {
    if (!audio || typeof audio.setSinkId !== "function") return;
    const id = window.VoidSettings?.getAudioOutId?.() || "";
    try {
        await audio.setSinkId(id);
    } catch (_) {
        /* устройство пропало / отозвали permission — fallback на default,
           уже стоит. Молчим. */
    }
}

function applyOutputSinkToAll() {
    for (const audio of audioMap.values()) applyOutputSinkToAudio(audio);
    /* Системные звуки тоже маршрутизируем в выбранный output. */
    applyOutputSinkToAudio(window.ambientSound);
    applyOutputSinkToAudio(window.welcomeSound);
    // Событийные звуки — синтез (AudioContext.setSinkId через VoidSounds).
    if (window.VoidSounds) VoidSounds.setSink(window.VoidSettings?.getAudioOutId?.() || "");
}

function applyInputGain() {
    if (!audioGraph?.gain) return;
    const v = window.VoidSettings?.getAudioInGain?.();
    audioGraph.gain.gain.value = typeof v === "number" ? v : 1.0;
}

/* Settings-события: слушаем глобально один раз. Хендлер выживает между
   join/leave (audioMap/audioGraph пересоздаются — это нормально). */
document.addEventListener("void:audio-in-gain-changed", applyInputGain);
document.addEventListener("void:audio-out-gain-changed", applyOutputVolumeAll);
document.addEventListener("void:audio-out-device-changed", applyOutputSinkToAll);
/* audio-in-device-changed — применяем при следующем initMedia (apply on
   rejoin). Тут только пишем подсказку в лог, без принудительного reconnect. */
document.addEventListener("void:audio-in-device-changed", (e) => {
    log.info("rtc", "input device queued", { deviceId: e?.detail?.deviceId || "default" });
});

/* Шумоподавление — переключаем на лету: если уже в комнате, пересобираем
   локальный mic-граф (reinitLocalMic читает настройку в buildMicConstraints +
   applyAudioProcessing). Вне комнаты — применится при следующем initMedia. */
document.addEventListener("void:noise-suppression-changed", () => {
    if (typeof isJoined !== "undefined" && isJoined && typeof localStream !== "undefined" && localStream) {
        reinitLocalMic().catch((err) =>
            log.warn("rtc", "noise toggle reinit failed", { err: err?.message || String(err) }));
    }
});


/* visibility recovery: при возврате вкладки в foreground на iOS контекст
   часто остаётся в "interrupted" — statechange-листенер в
   getOrCreateAudioContext должен это поймать, но на старых WebKit
   событие иногда не стреляет, state «тихо» залипает. Здесь — страховка:
   при visible форсим resume() и для каждого peer-<audio> элемента
   повторно дёргаем play() (после background'а audio часто оказывается
   paused, а play()-promise рапортует фейлом без user-gesture, поэтому
   catch silenced).
   Также: если M1.4 не сработает и звука всё ещё нет, юзер всегда может
   тапнуть на любой контрол (mic/sound toggle) — это пере-эмитит
   user-gesture, и следующий resume() гарантированно пройдёт. */
document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
        /* T2-bg-fix: превентивно форс-открываем mic gate ДО того как rAF
           успеет затроттлиться. Если бы оставили оценку — gate мог закрыться
           в последнем тике и залипнуть, пока вкладка свёрнута: rAF в hidden
           tab у Chromium идёт ~1 Гц или паузится, gate не может оценить и
           открыться. gateTick тоже проверяет document.hidden как safety net. */
        forceOpenMicGate();
        return;
    }

    if (audioContext && (audioContext.state === "suspended" || audioContext.state === "interrupted")) {
        audioContext.resume().catch(() => {});
    }

    /* T2-bg-fix: gate уже принудительно открыт в hidden-ветке, но если был
       какой-то race (visibilitychange→hidden не выстрелил, сразу пришло
       visible) — на возврате тоже форс-открываем. Безопасно: если юзер
       молчит, gateTick через ~200мс закроет gate обратно. */
    forceOpenMicGate();

    /* Диагностика на случай если есть ещё какие-то невидимые баги с mic'ом
       на возврате из background'а — track.muted = true указывал бы на
       Yandex/Energy Saver killed mic, processedStream.active = false на
       отвалившийся audio graph, audioContext.state ≠ "running" на failed
       resume. Все три — повод для toast'а или авто-reinit'а. */
    if (typeof isJoined !== "undefined" && isJoined && localStream) {
        const t = localStream.getAudioTracks?.()[0];
        if (t) {
            log.debug("rtc", "visibility-visible audio check", {
                track: t.readyState,
                muted: t.muted,
                enabled: t.enabled,
                sendMuted: audioGraph?.muteGain ? audioGraph.muteGain.gain.value === 0 : null,
                ctx: audioContext?.state || "none",
                processed: processedStream?.active ?? null
            });
        }
        /* Track ended or stuck muted after background (iOS PWA, Android
           screen-off) — re-check and silently rebuild. Short delay lets an
           honest track unmute by itself first. */
        if (micNeedsRecovery()) scheduleMicHealthCheck("visible", 600);
    }

    for (const audio of audioMap.values()) {
        if (audio.paused) {
            const p = audio.play?.();
            if (p?.catch) p.catch(() => {});
        }
    }
});

/* Closing Control Center / the notification shade on iOS returns focus
   without any visibilitychange, and a PWA resumed from the app switcher can
   come back via pageshow only. Same silent check on both. */
["focus", "pageshow"].forEach(ev => window.addEventListener(ev, () => {
    if (audioContext && (audioContext.state === "suspended" || audioContext.state === "interrupted")) {
        audioContext.resume().catch(() => {});
    }
    if (micNeedsRecovery()) scheduleMicHealthCheck(ev, 600);
}));

/**
 * T2-bg-fix: мгновенно открыть mic gate (без ramp'а). Используется в
 * visibilitychange handler'ах — gate-loop с rAF в hidden-tab'е не может
 * сам это сделать. Безопасно вызывать когда graph ещё/уже не создан
 * (early return на null'ах). audioGraph пересоздаётся в applyAudioProcessing
 * на каждый initMedia/reinitLocalMic — текущая ссылка всегда указывает
 * на актуальный live граф.
 */
function forceOpenMicGate() {
    if (!audioGraph || !audioGraph.gateGain || !audioContext) return;
    try {
        const t = audioContext.currentTime;
        audioGraph.gateGain.gain.cancelScheduledValues(t);
        audioGraph.gateGain.gain.setValueAtTime(1, t);
        if (audioGraph.gateState) {
            audioGraph.gateState.open = true;
            audioGraph.gateState.lastSoundAt = performance.now();
        }
    } catch (_) {}
}

/**
 * STUN-серверы — fallback-список для NAT-discovery. WebRTC опрашивает их
 * параллельно и берёт первый ответивший: если один лёг или заблокирован
 * провайдером, остальные подхватят. Чем разнообразнее провайдеры — тем устойчивее.
 *
 * Эти всегда присутствуют в iceServers. TURN-сервер (если сконфигурирован
 * на бэке) добавляется отдельно — см. `applyTurnCredentials` ниже.
 */
/* Три сервера, не пять. По разбору failure-лога `stun.nextcloud.com:443` дал 9
   таймаутов на 54 записи (худший результат), а третий google-адрес не добавлял
   ничего сверх первых двух. Каждый мёртвый STUN — это лишнее ожидание в
   gathering и мусорные 701-ошибки в диагностике, из-за которых не видно
   настоящую причину провала. Cloudflare оставлен как независимый от Google
   резерв: его ошибки в логе — это отказы резолва у клиента (падали разом все
   пять серверов), а не проблема самого сервиса. */
const STATIC_STUN_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" }
];

/**
 * Кешированный iceServers-массив + время истечения TURN-credentials.
 * createPeer читает _iceServersCached СИНХРОННО — это намеренно, чтобы
 * не каскадить async по всем callsite (callUser/handleOffer/rebuildPeer).
 *
 * TURN-креды выдаёт только участнику комнаты: сервер кладёт их в наш
 * персональный user-list и присылает новые по нашему WS-запросу `turn-refresh`
 * (lib/turn.js). Раньше их отдавал открытый HTTP-адрес любому желающему —
 * бесплатный relay через наш сервер. До входа в комнату массив = только STUN;
 * peer'ов там и нет. `turn === false` — TURN на сервере не настроен
 * (dev/portable), остаёмся STUN-only до конца сессии.
 */
let _iceServersCached = STATIC_STUN_SERVERS;
let _turnExpiresAt = 0;
let _turnRefreshAskedAt = 0;

function applyTurnCredentials(turn) {
    if (turn === false) {
        _iceServersCached = STATIC_STUN_SERVERS;
        _turnExpiresAt = Number.MAX_SAFE_INTEGER;
        return;
    }
    if (!turn || !Array.isArray(turn.iceServers)) return;
    /* Свои серверы ПЕРВЫМИ, публичные STUN — хвостом-подстраховкой. У части
       клиентов публичные адреса не резолвятся вовсе (в логе это пачки
       «STUN host lookup received error» разом по всем трём), и сбор
       кандидатов упирается в их таймауты. Свой хост отвечает и на STUN, и
       на TURN, поэтому именно он должен идти первым. */
    _iceServersCached = [...turn.iceServers, ...STATIC_STUN_SERVERS];
    // Обновляемся за 5 минут до истечения — анти-race с активными звонками.
    const ttl = Number(turn.ttl) || 3600;
    _turnExpiresAt = Date.now() + Math.max(60, ttl - 300) * 1000;
    log.info("rtc", "turn credentials loaded", { servers: turn.iceServers.length });
}

/**
 * Креды истекают (длинный звонок через relay) — просим новые по WS. Вне комнаты
 * нечего продлевать: свежие придут с user-list при следующем входе.
 * Повторный запрос — не чаще раза в минуту (сервер всё равно ответит раз в 30 с).
 */
function ensureTurnCredentials() {
    if (Date.now() < _turnExpiresAt) return;
    if (typeof isJoined === "undefined" || !isJoined) return;
    if (Date.now() - _turnRefreshAskedAt < 60_000) return;
    _turnRefreshAskedAt = Date.now();
    sendSocket({ type: "turn-refresh" });
}

// Периодический refresh. unref не нужен — это setInterval в браузере, не Node.
setInterval(ensureTurnCredentials, 60_000);

/**
 * Создать peer-соединение с пиром.
 *
 * Перфектная негоциация (https://w3c.github.io/webrtc-pc/#perfect-negotiation-example):
 * каждой паре пиров присваиваем стабильную «вежливую» сторону через сравнение
 * `clientId vs userId` — у двух пиров оценка симметрична, ровно один окажется
 * polite, второй impolite. Polite уступает при glare (откатывает свой offer и
 * принимает встречный), impolite давит. Это полностью убирает m-line drift и
 * гонки на встречных setLocalDescription, которые раньше ломали и
 * renegotiation, и ICE restart.
 *
 * `isChatInitiator` — это уже про другую ось: один из пары должен звать
 * `createDataChannel("chat")`, другой слушать `ondatachannel`. Маппится на
 * порядок вступления в комнату (тот, кто уже сидел и зовёт нового — он же
 * открывает чат-канал).
 */
function stunOnlyServers(servers) {
    const out = [];
    for (const srv of servers || []) {
        const urls = (Array.isArray(srv.urls) ? srv.urls : [srv.urls])
            .filter(u => typeof u === "string" && /^stuns?:/i.test(u));
        if (urls.length) out.push({ urls });
    }
    return out;
}

/* Relay-кандидат собеседника при «только напрямую» (dev-журнал демки). */
function isDroppedRelayCandidate(c) {
    return forceDirect && typeof c?.candidate === "string" && / typ relay/.test(c.candidate);
}

function createPeer(userId, isChatInitiator) {

    const peer = new RTCPeerConnection({
        /* Dev-журнал «только напрямую»: без TURN-серверов relay-кандидатов
           у нас нет, а чужие relay-кандидаты отбрасывает handleIce. */
        iceServers: forceDirect ? stunOnlyServers(_iceServersCached) : _iceServersCached,
        /* Dev-режим force-relay: гоним медиа только через TURN — тест relay-пути
           и битрейт-капа без реального CG-NAT. Требует поднятый TURN (иначе
           кандидатов не будет — это ожидаемо для теста). Обычный режим — "all". */
        iceTransportPolicy: (forceRelay || relayPinnedPeers.has(userId)) ? "relay" : "all",
        /* Всё медиа и чат идут одним транспортом. По умолчанию («balanced»)
           инициатор собирает кандидатов отдельно на звук, видео и чат, то есть
           занимает на coturn в 2–3 раза больше allocation'ов, чем нужно: в
           полной комнате это упиралось в user-quota (ошибки 486). */
        bundlePolicy: "max-bundle",
        /* Один DTLS-сертификат на все соединения вкладки — на нём держится
           код безопасности (js/safety-code.js): у участника один отпечаток. */
        certificates: window.VoidSafety?.certificates?.()
    });

    peer._userId = userId;
    peer._createdAt = Date.now();
    /* Ни одно событие не придёт, пока ICE висит в checking — пересчитать
       здоровье по таймеру (reevaluatePeerHealth смотрит на _createdAt). */
    setTimeout(reevaluatePeerHealth, PEER_CONNECT_TROUBLE_MS + 50);
    /* polite/impolite — детерминированно для пары. Сравнение строк стабильно
       и симметрично: одна сторона видит clientId>userId, другая — наоборот.
       На случай теоретического equals-кейса (не может произойти при валидных
       userId серверной проверки) обе будут impolite — в худшем случае offer
       один раз отклонится и пересогласуется. */
    peer._polite = String(clientId) > String(userId);
    peer._makingOffer = false;
    peer._isSettingRemoteAnswerPending = false;
    /* F7: фаза recovery state machine. Защита от зацикливания на нестабильной
       сети: peer прыгает disconnected→connected→disconnected, без фазы каждый
       новый disconnected отменял бы 8s rebuild-таймер активной попытки restart
       и перезапускал grace заново. С фазой повторный disconnected при уже
       активном восстановлении просто игнорится — даём текущей попытке доделать. */
    peer._recoveryPhase = "idle"; // idle | grace | restarting | passive-wait
    /* ICE-кандидаты, прилетевшие раньше setRemoteDescription (например на
       rebuild, когда сторона ещё не получила первый offer): копим тут и
       проливаем сразу после setRemoteDescription. */
    peer._pendingIceCandidates = [];
    /* Помечаем что СЛЕДУЮЩИЙ исходящий offer должен нести rebuild:true —
       сигнал той стороне закрыть свой старый peer и создать новый.
       Используется только в `rebuildPeer`. */
    peer._signalRebuildOnNextOffer = false;
    /* Один отчёт о связности на peer-объект: чем собралось соединение
       (direct/relay) либо что оно провалилось (failed). Уходит в админ-статистику,
       чтобы по реальным данным понять — нужен ли TURN. rebuild создаёт новый
       peer-объект с чистым флагом → считается новой попыткой, так и задумано. */
    peer._iceReported = false;
    /* Соединение хоть раз доходило до `connected`. Ставится СИНХРОННО в
       обработчике connectionstatechange — раньше, чем успеет отработать async
       `reportConnectivity`. Без этого флага звонок, который отработал час и
       развалился от потери сети, попадал в статистику как «соединение не
       установилось»: `reportConnectivity` мог не проставить `_iceReported`
       (см. classifyConnection), и условие провала срабатывало на живом звонке. */
    peer._everConnected = false;
    /* Отчёт «соединение работало и оборвалось» — свой флаг, отдельно от
       `_iceReported` (тот занят отчётом direct/relay и стоит уже у здорового
       звонка). Один отчёт на peer-объект: пересборка даёт новый объект. */
    peer._dropReported = false;
    /* Счётчик срабатываний sig-stuck watchdog. Tier 1 = restartIce, tier 2 =
       rebuildPeer. Сбрасывается на возврате в stable. */
    peer._sigStuckAttempts = 0;

    /* ── Диагностика провала (уходит в failure-лог админки при state=failed) ──
       Собираем ПО ХОДУ, а не постфактум: к моменту failed часть контекста уже не
       восстановить. `_turnAtCreate` — были ли TURN-креды в конфиге на момент
       создания peer'а: creds грузятся асинхронно, первый peer сессии может
       стартовать STUN-only, и это само по себе объяснение провала. */
    peer._createdAt = Date.now();
    peer._turnAtCreate = _iceServersCached.length > STATIC_STUN_SERVERS.length;
    peer._iceErrors = [];
    /** Сколько ICE-кандидатов пира до нас доехало (см. handleIce). */
    peer._remoteCandCount = 0;
    /** Они же по типам: браузер забывает мёртвые пары ещё до слепка провала. */
    peer._remoteCandTypes = {};

    /* Ошибки STUN/TURN — главный диагностический сигнал. 401/403 от coturn =
       протухшие/битые creds, 701 = сервер недостижим (порт/фаервол). Событие
       шумное (на каждый сервер и каждый кандидат), поэтому дедупим по code+url
       и держим не больше ICE_ERR_CAP уникальных. */
    peer.onicecandidateerror = (event) => {
        if (peer._iceErrors.length >= ICE_ERR_CAP) return;
        const code = event.errorCode || 0;
        const url = event.url || "";
        const hit = peer._iceErrors.find(e => e.code === code && e.url === url);
        if (hit) {
            hit.count += 1;
            return;
        }
        peer._iceErrors.push({ code, url, text: event.errorText || "", count: 1 });
    };

    /* Хендлеры вешаем ДО addTrack: addTrack синхронно ставит negotiation-needed
       во флаг, который потом превратится в событие в следующем microtask.
       К этому моменту onnegotiationneeded уже должен быть на месте. */
    peer.onicecandidate = (event) => {
        if (event.candidate) {
            sendSocket({
                type: "ice",
                to: userId,
                candidate: event.candidate
            });
        }
    };

    peer.ontrack = (event) => {
        if (event.track.kind === 'video') {
            /* Видео теперь двух сортов: камера и демка. Камеру узнаём по id
               её MediaStream (camera-state sid, js/camera.js); трек, который
               обогнал camera-state, камера-модуль паркует и сам вернёт в
               handleScreenVideoTrack, если камерой он не окажется. */
            if (window.VoidCam?.routeTrack(peer, userId, event)) return;
            handleScreenVideoTrack(peer, userId, event);
            return;
        }

        // Screen audio arrives in the same stream as the screen video track.
        // The <video> element already plays that stream — skip creating a mic audio el.
        if (event.streams[0]?.getVideoTracks().length > 0) return;

        // Если это ICE restart на существующем peer — у нас уже может быть audio
        // элемент для этого юзера. Переиспользуем его, просто меняем srcObject.
        // Это избегает короткого "пропадания" звука и лишних DOM-узлов.
        let audio = audioMap.get(userId);
        if (!audio) {
            audio = document.createElement("audio");
            audio.autoplay = true;
            audio.playsInline = true;
            document.body.appendChild(audio);
            audioMap.set(userId, audio);
        }
        audio.srcObject = event.streams[0];
        audio.muted = !isSoundOn;
        /* Финальная громкость = per-peer × master из settings. Через хелпер,
           чтобы оба источника применялись одинаково и при ontrack, и при
           движении ползунка громкости в настройках, и при движении арки. */
        applyOutputVolumeForUser(userId);
        /* Маршрутизируем audio в выбранный output device. На Safari/старых
           браузерах функция setSinkId отсутствует — `applyOutputSinkToAudio`
           тихо вернётся. */
        applyOutputSinkToAudio(audio);
        /* iOS Safari часто игнорирует autoplay-атрибут на программно созданном
           <audio> с srcObject, особенно при ICE-restart/rebuild (повторный
           ontrack на существующем элементе). Без явного play() звук не пойдёт
           даже когда контекст и track в порядке. ontrack срабатывает уже
           после user-gesture (вход в комнату был кликом), autoplay-policy
           обычно позволит. Если всё-таки откажет — log warn, и фикс M1.4
           (visibility recovery) поднимет звук на следующем focus'е вкладки. */
        const playPromise = audio.play?.();
        if (playPromise?.catch) {
            playPromise.catch(err =>
                log.warn("rtc", "remote audio play blocked", { userId, err: err?.message || String(err) })
            );
        }

        // Старый analyser привязан к мёртвому source — пересоздаём.
        // Старый rAF-цикл сам остановится (см. monitorVolume).
        analyserMap.delete(userId);
        createVolumeAnalyser(event.streams[0], userId);
    };

    peer.onconnectionstatechange = () => {
        handlePeerConnectionStateChange(userId);
    };

    /* L4: расширенное логирование WebRTC state machines. Раньше логировался
       только `connectionState` через debug — при «у меня нет звука» картины
       не было. ICE state даёт понять где сломалось (checking/disconnected/
       failed). signalingState — где в SDP-обмене застряли. gathering — нет
       ли проблем с сбором кандидатов (NAT/firewall). */
    peer.oniceconnectionstatechange = () => {
        log.info("rtc", "ice state", { userId, state: peer.iceConnectionState });
        /* Для failure-лога: ICE хоть раз сошёлся. Если да, а connectionState
           так и не дошёл до connected — ломался DTLS, а не кандидаты/NAT. */
        const st = peer.iceConnectionState;
        if (st === "connected" || st === "completed") peer._iceEverUp = true;
    };
    peer.onsignalingstatechange = () => {
        log.info("rtc", "signaling state", { userId, state: peer.signalingState });
        if (peer.signalingState === "stable") {
            clearSigStuckTimer(userId);
            peer._sigStuckAttempts = 0;
        } else {
            armSigStuckTimer(peer, userId);
        }
    };
    peer.onicegatheringstatechange = () => {
        log.debug("rtc", "ice gathering", { userId, state: peer.iceGatheringState });
    };

    /* Канон perfect negotiation. Никаких guard'ов на signalingState или роль —
       glare разрешается на стороне получателя через polite/impolite в handleOffer.
       setLocalDescription() без аргументов сам создаёт offer/answer в зависимости
       от текущего signalingState (modern API, поддерживается всеми evergreen
       браузерами начиная с Chrome 80 / FF 75 / Safari 14.1). */
    peer.onnegotiationneeded = async () => {
        try {
            peer._makingOffer = true;
            await peer.setLocalDescription();
            const desc = peer.localDescription;
            // setLocalDescription может в редком случае дать answer, если до
            // того, как наш task пришёл, мы успели получить и применить чужой
            // offer (signalingState уехал в have-remote-offer). Такое бывает
            // на стартовом mesh-handshake: addTrack планирует neg-needed,
            // параллельно прилетает встречный offer и handleOffer его
            // отрабатывает раньше нас. Тогда тут уже создан answer — и
            // отправлять его нужно как answer, не как offer.
            let sdp = desc.sdp;
            if (screenStream?.active) {
                sdp = patchOpusForStereo(sdp);
                /* x-google-* в fmtp видео: бьёт BWE cold-start ramp в зародыше
                   (без него Chrome стартует с 200 kbps и ползёт минуту). */
                sdp = patchVideoStartBitrate(sdp, screenTargetHeight, screenTargetFps, screenStream.id);
            }
            /* L6: warn если SDP подбирается к лимиту сервера (48 KB, MAX_SDP_BYTES
               в lib/handlers.js; порог предупреждения — 3/4 от него). Каждый
               цикл stopScreenShare → startScreenShare может оставить
               orphan-transceiver'ы → SDP пухнет m-line'ами. Если упрётся в
               лимит, server тихо дропнет offer и negotiation залипнет
               в have-local-offer. */
            if (sdp.length > 36_000) {
                log.warn("rtc", "large sdp", { bytes: sdp.length, type: desc.type, userId: peer._userId });
            }
            const msg = { to: peer._userId, type: desc.type };
            if (desc.type === "offer") msg.offer = { type: desc.type, sdp };
            else msg.answer = { type: desc.type, sdp };
            if (desc.type === "offer" && peer._signalRebuildOnNextOffer) {
                msg.rebuild = true;
                peer._signalRebuildOnNextOffer = false;
            }
            sendSocket(msg);
        } catch (err) {
            log.error("rtc", "negotiation failed", { err: err?.message || String(err) });
        } finally {
            peer._makingOffer = false;
        }
    };

    // Чат поверх WebRTC: DataChannel создаёт инициатор, второй слушает datachannel.
    // Делается ДО первого addTrack/setLocalDescription — иначе первый SDP не
    // будет содержать m=application и позже придётся ренеготировать.
    if (typeof setupChatChannelForPeer === "function") {
        setupChatChannelForPeer(peer, userId, !!isChatInitiator);
    }

    /* Tracks добавляем ПОСЛЕ всех хендлеров (особенно onnegotiationneeded).
       addTrack синхронно ставит negotiation-needed во флаг, событие отдаётся
       в следующий microtask — к этому моменту хендлер уже на месте. */
    const outboundStream = processedStream || localStream;
    outboundStream.getTracks().forEach(track => {
        const sender = peer.addTrack(track, outboundStream);
        /* F5: сохраняем ссылку на mic sender, чтобы при выходе мик-трека в
           `ended` можно было подменить track через replaceTrack без полной
           ренегациации. Один аудио-трек на peer — mic; screen-audio добавляется
           отдельно ниже и в screenSenders, не сюда. */
        if (track.kind === "audio") peer._micSender = sender;
    });

    if (screenStream?.active) {
        const senders = [];
        const vt = screenStream.getVideoTracks()[0];
        if (vt) senders.push(peer.addTrack(vt, screenStream));
        const at = screenStream.getAudioTracks()[0];
        if (at) senders.push(peer.addTrack(at, screenStream));
        if (senders.length) screenSenders.set(userId, senders);
        markScreenBoot(senders);
        applyScreenAudioParams(senders);
        /* Video-битрейт этому новому зрителю И пересчёт всем остальным —
           единым пасом ниже, после peers.set (число зрителей выросло → всем
           чуть меньше в рамках SCREEN_UPLOAD_BUDGET). */
        /* H.264 первым — аппаратный энкодер, стабильные 60fps без перегрузки CPU
           (VP9 — софт-энкод, отсюда были фризы). Ставится до первого
           setLocalDescription (onnegotiationneeded ниже), чтобы offer уже шёл
           с H.264 в приоритете. */
        preferH264Video(peer);
    }

    /* Камера: новому пиру — так же, как демка (и только тем, кто умеет её
       показать: caps, js/camera.js). */
    window.VoidCam?.attachPeer(userId, peer);

    peers.set(userId, peer);

    /* Если идёт наша демка и подключился новый зритель — пересчитать video-бюджет
       на всех пирах под возросшее число зрителей. peers.set обязан быть до этого:
       reapply итерирует screenSenders и делает peers.get(userId). На стороне
       зрителя (screenSenders пуст) — no-op. */
    reapplyScreenVideoBudget();

    return peer;
}

/* Видео-трек демки (до камер всё входящее видео было демкой). Вынесено из
   ontrack: сюда же камера-модуль возвращает припаркованный трек, если тот
   оказался не камерой (js/camera.js routeTrack). */
function handleScreenVideoTrack(peer, userId, event) {
    let videoEl = videoMap.get(userId);
    if (!videoEl) {
        videoEl = document.createElement('video');
        videoEl.autoplay = true;
        videoEl.playsInline = true;
        videoEl.muted = true; // audio routed via WebAudio in screen overlay only
        videoMap.set(userId, videoEl);
    }
    videoEl.srcObject = event.streams[0];
    event.track.onended = () => {
        videoMap.delete(userId);
        if (typeof closeScreenOverlay === 'function') {
            /* track.ended может быть «временно» (стример пересобирает peer);
               сохраняем lastWatchedUserId — если в течение auto-reopen
               окна приедет новый трек, авто-реоткроемся. Если стример
               реально выключил демку, придёт screencast-state:false. */
            closeScreenOverlay({ preserveAutoReopen: true });
        }
    };
    /* Hot-swap: оверлей уже открыт для этого user'а, но трек
       пересоздался (sig-stuck rebuild, ICE restart с новым m-line'ом).
       screenOverlayVideo всё ещё держит СТАРЫЙ stream-объект, кадры
       по нему не идут → визуально чёрный экран. Подменяем srcObject
       на новый стрим напрямую, не дожидаясь auto-reopen. */
    if (typeof refreshOverlayStreamIfOpen === 'function') {
        refreshOverlayStreamIfOpen(userId, event.streams[0]);
    }
    /* Watchdog «черный экран»: бывает peer connected, screen-track
       приехал, но frame'ы не декодируются (transceiver direction
       перепутался, codec mismatch, BWE стартовал в 0). Через 5s
       после первого ontrack проверяем framesDecoded; если 0 — дёргаем
       ICE restart, что часто разлепляет негоциацию. Без watchdog'а
       зритель сидит на черном экране, пока не нажмёт re-join. */
    scheduleVideoDecodeWatchdog(peer, userId, event.track.id);
    /* Если пользователь успел кликнуть «watch screen» до того,
       как трек приехал — открыть оверлей сейчас. */
    if (typeof notifyScreenVideoReady === 'function') {
        notifyScreenVideoReady(userId);
    }
}

/**
 * Открыть соединение с новым участником. Создаёт peer, добавляет треки —
 * дальше движок сам сгенерит negotiation-needed → offer уйдёт через
 * onnegotiationneeded.
 *
 * Этот вызов используется ТОЛЬКО для первичного знакомства (получили
 * `new-participant` от сервера). Восстановление существующего peer'а —
 * через `restartPeerIce` или `rebuildPeer`.
 */
function callUser(userId) {
    if (!peers.has(userId)) {
        // isChatInitiator=true — мы уже в комнате, новый юзер только пришёл,
        // значит наш peer открывает чат-канал.
        createPeer(userId, true);
    }
    // Никакого ручного createOffer: addTrack внутри createPeer уже
    // запланировал negotiation-needed.
}

/**
 * Offer по команде соседа сносит наш peer с ним (rebuild). Раньше — безусловно
 * и ДО проверки SDP: пачкой таких сообщений участник комнаты держал нас в
 * вечной пересборке (CPU, выжженная TURN-квота, забитый ответами сигналинг).
 * Теперь: мусор без признаков SDP отбрасываем сразу, а сносить peer по
 * команде одного и того же соседа даём не чаще раза в 10 с. Сервер режет
 * флаг с тем же окном, это вторая линия — для честного пира хватает одной
 * пересборки на эпизод (его собственные предохранители ≤4 в минуту).
 */
const REMOTE_REBUILD_COOLDOWN_MS = 10_000;
const _remoteRebuildAt = new Map(); // userId -> ts последнего сноса по его команде

function looksLikeOfferSdp(offer) {
    const sdp = offer && offer.type === "offer" ? offer.sdp : null;
    return typeof sdp === "string"
        && sdp.startsWith("v=0")
        && /\r?\nm=/.test(sdp)
        && /\r?\na=fingerprint:/.test(sdp);
}

function sdpFingerprint(sdp) {
    if (typeof sdp !== "string") return null;
    const m = sdp.match(/a=fingerprint:(\S+ \S+)/i);
    return m ? m[1].toUpperCase() : null;
}

async function handleOffer(data) {

    if (!looksLikeOfferSdp(data.offer)) {
        log.warn("rtc", "malformed offer dropped", { from: data.from });
        return;
    }

    let rebuild = !!data.rebuild;
    if (rebuild) {
        const last = _remoteRebuildAt.get(data.from) || 0;
        if (Date.now() - last < REMOTE_REBUILD_COOLDOWN_MS) {
            log.debug("rtc", "remote rebuild throttled", { from: data.from });
            rebuild = false;
        } else {
            _remoteRebuildAt.set(data.from, Date.now());
        }
    }

    /* F8: на rebuild ICE-кандидаты от удалённой стороны (с её НОВОГО peer'а)
       могут прилететь раньше rebuild-offer'а — это типичный гонка на медленных
       каналах. Сейчас они сидят в _pendingIceCandidates СТАРОГО локального
       peer'а, который мы сейчас закроем. Сохраняем перед cleanup, чтобы новый
       peer получил их сразу после setRemoteDescription. */
    /* Offer со СВЕЖЕГО peer'а соседа без флага rebuild: он пересобрал свою
       сторону (его сигналинг моргнул и mesh у него умер), а наш старый peer
       ещё числится живым — сервер теперь не шлёт participant-left на короткий
       обрыв WS. Новый DTLS fingerprint на старом peer'е = гарантированный
       провал setRemoteDescription и тишина, поэтому это тот же rebuild. */
    if (!rebuild && sdpFingerprint(peers.get(data.from)?.remoteDescription?.sdp)
        && sdpFingerprint(data.offer?.sdp) !== sdpFingerprint(peers.get(data.from).remoteDescription.sdp)) {
        log.debug("rtc", "offer from a fresh remote peer, rebuilding", { from: data.from });
        rebuild = true;
    }

    let carriedPendingIce = null;
    if (rebuild) {
        const oldPeer = peers.get(data.from);
        if (oldPeer?._pendingIceCandidates?.length) {
            carriedPendingIce = oldPeer._pendingIceCandidates;
        }
        // Сторона решила сделать full rebuild и прислала rebuild:true. Закрываем
        // свой старый peer (если был) — иначе setRemoteDescription упадёт на
        // несовпадении DTLS fingerprint'ов.
        cleanupPeerSlot(data.from);
    }

    let peer = peers.get(data.from);
    if (!peer) {
        // Получили offer первыми → мы chat-receiver, не chat-initiator.
        peer = createPeer(data.from, false);
    }
    if (carriedPendingIce) {
        peer._pendingIceCandidates.push(...carriedPendingIce);
    }

    /* Glare detection. Если мы СЕЙЧАС сами генерируем offer (или ждём
       rollback со старого pendingLocalOffer), и пришёл встречный — это
       collision. Polite сторона уступает (сама сделает implicit rollback
       внутри setRemoteDescription({type:"offer"}) в новом API), impolite
       игнорит входящий, продолжая свой. */
    const offerCollision =
        peer.signalingState !== "stable" && !peer._isSettingRemoteAnswerPending;
    const ignoreOffer = !peer._polite && offerCollision;
    if (ignoreOffer) {
        log.debug("rtc", "ignoring colliding offer (impolite)", { from: data.from });
        return;
    }

    try {
        await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
        await drainPendingIce(peer);
        await peer.setLocalDescription();
        sendSocket({
            type: "answer",
            to: data.from,
            answer: peer.localDescription
        });
    } catch (err) {
        log.warn("rtc", "handleOffer failed", { err: err?.message || String(err) });
    }
}

async function handleAnswer(data) {

    const peer = peers.get(data.from);
    if (!peer) return;

    try {
        peer._isSettingRemoteAnswerPending = true;
        await peer.setRemoteDescription(new RTCSessionDescription(data.answer));
    } catch (err) {
        log.warn("rtc", "handleAnswer failed", { err: err?.message || String(err) });
        return;
    } finally {
        peer._isSettingRemoteAnswerPending = false;
    }
    await drainPendingIce(peer);
}

async function handleIce(data) {

    const peer = peers.get(data.from);
    if (!peer) return;

    /* Сколько кандидатов пира до нас РЕАЛЬНО доехало. Считаем сам факт прихода
       сообщения, до всякой обработки: очередь, rollback и ошибки addIceCandidate
       к вопросу «дошёл ли сигналинг» отношения не имеют.

       Зачем: в failure-логе «кандидатов пира нет» — это вывод из браузерной
       статистики, а она не показывает кандидатов, пока не сформировались пары.
       То есть «сигналинг потерялся» и «пары не сложились» выглядели одинаково.
       Прямой счётчик разводит эти два случая однозначно. */
    peer._remoteCandCount = (peer._remoteCandCount || 0) + 1;
    const candType = / typ (host|srflx|prflx|relay)/.exec(data.candidate?.candidate || "")?.[1];
    if (candType) peer._remoteCandTypes[candType] = (peer._remoteCandTypes[candType] || 0) + 1;

    /* Сетевой пакет с кандидатом мог обогнать соответствующий offer/answer
       (типичная гонка на rebuild и медленных каналах). addIceCandidate в
       таком случае бросает «remote description has not been set» —
       кандидат теряется. Поэтому копим в очередь, проливаем сразу
       после setRemoteDescription. */
    if (isDroppedRelayCandidate(data.candidate)) {
        log.debug("rtc", "remote relay candidate dropped (force direct)", { userId: data.from });
        return;
    }

    if (!peer.remoteDescription) {
        peer._pendingIceCandidates.push(data.candidate);
        return;
    }

    try {
        await peer.addIceCandidate(data.candidate);
    } catch (err) {
        peer._addIceErrs = (peer._addIceErrs || 0) + 1;
        // В момент glare-rollback попытка добавить кандидат шумит зря.
        if (!peer._isSettingRemoteAnswerPending) {
            log.warn("rtc", "ice error", { err: err?.message || String(err) });
        }
    }
}

async function drainPendingIce(peer) {
    if (!peer._pendingIceCandidates || peer._pendingIceCandidates.length === 0) return;
    const queue = peer._pendingIceCandidates;
    peer._pendingIceCandidates = [];
    for (const c of queue) {
        try {
            await peer.addIceCandidate(c);
        } catch (err) {
            peer._addIceErrs = (peer._addIceErrs || 0) + 1;
            log.warn("rtc", "pending ice add failed", { err: err?.message || String(err) });
        }
    }
}

/* ========= PEER HEALTH ========= */

/**
 * Реакция на смену connectionState у peer-соединения.
 * - connected: всё ок, гасим pending recovery таймер.
 * - disconnected: ждём grace, может само починиться. Если нет — recovery.
 * - failed: сломано, recovery без задержки. Кроме первых секунд жизни peer'а
 *   и уже идущей попытки — там ждём (см. PEER_EARLY_FAIL_GRACE_MS).
 */
function handlePeerConnectionStateChange(userId) {
    const peer = peers.get(userId);
    if (!peer) return;

    const state = peer.connectionState;
    /* L4: подняли с debug на info — переходы peer state (connecting →
       connected → disconnected → failed) это ключевой сигнал стабильности
       соединения, видеть всегда полезно. */
    log.info("rtc", "peer state", { userId, state, phase: peer._recoveryPhase });

    if (state === "connected") {
        clearPeerHealthTimer(userId);
        peer._recoveryPhase = "idle";
        /* Ставим ДО async reportConnectivity: дальше этот флаг — единственная
           гарантия, что обрыв уже работавшего звонка не уедет в статистику как
           провал установки соединения. */
        peer._everConnected = true;
        /* Circuit breaker считает ПОДРЯД идущие неудачи восстановления. Без
           сброса на успехе флапающая сеть (4 успешных ICE restart за минуту)
           исчерпала бы лимит и осталась без починки на пятом обрыве — то есть
           защита от зацикливания сама сломала бы recovery. */
        peerRebuilds.delete(userId);
        reportConnectivity(peer);
        reevaluatePeerHealth();
        /* T1.2: peer ожил — стартуем zombie watchdog. Если он был запущен
           ранее (например, после ICE flap connected→disconnected→connected),
           startZombieWatcher сначала остановит предыдущий. */
        startZombieWatcher(userId);
        return;
    }

    if (state === "failed") {
        /* Восстановление уже идёт, и у него свой таймер с пересборкой в конце.
           Повторный failed внутри попытки (та же гонка с 403, см.
           PEER_EARLY_FAIL_GRACE_MS) не должен запускать следующую. */
        if (peer._recoveryPhase === "restarting" || peer._recoveryPhase === "passive-wait") return;

        const age = Date.now() - peer._createdAt;
        if (!peer._everConnected && age < PEER_EARLY_FAIL_GRACE_MS) {
            log.info("rtc", "early failure, waiting for more candidates", { userId, ms: age });
            clearPeerHealthTimer(userId);
            peerHealthTimers.set(userId, setTimeout(() => {
                if (peers.get(userId) === peer && peer.connectionState === "failed") {
                    handlePeerConnectionStateChange(userId);
                }
            }, PEER_EARLY_FAIL_GRACE_MS - age));
            return;
        }

        if (peer._everConnected) {
            /* Звонок работал и развалился (сеть отвалилась, ноут уснул). Это НЕ
               провал установки соединения и не тот случай, где помог бы TURN —
               считаем отдельной метрикой качества. Штатное завершение звонка
               сюда не попадает: там peer закрывается через cleanupPeerSlot, а
               close() событие `failed` не порождает.

               Дедуп ОТДЕЛЬНЫМ флагом, а не общим `_iceReported`. Раньше условие
               было `failed && !_iceReported`, но `_iceReported` уже выставлен
               успешным reportConnectivity — то есть у нормально соединившегося
               звонка обрыв не считался ВООБЩЕ. `dropped` при этом ловил только
               редкий случай «connected, но пару кандидатов классифицировать не
               удалось»: в проде это дало 2 записи против 2000+ direct. */
            if (!peer._dropReported) {
                peer._dropReported = true;
                reportDropped(peer);
            }
        } else if (!peer._iceReported) {
            // Терминальный провал, до connected так и не дошли — это и есть тот
            // случай, где помог бы TURN-релей. Считаем отдельно + шлём диагностику.
            peer._iceReported = true;
            reportFailure(peer);
        }
    }

    if (state === "disconnected") {
        /* F7: если recovery уже в работе — НЕ перезапускать grace, иначе на
           флапающей сети peer бесконечно качается disconnected→grace→restart,
           отменяя 8s rebuild-таймер каждый раз, и до rebuild дело не доходит.
           Активная попытка пусть отрабатывает свой таймер. */
        if (peer._recoveryPhase === "restarting" || peer._recoveryPhase === "passive-wait") {
            return;
        }
        /* T1.2: вышли из connected — гасим zombie watchdog. Recovery state
           machine берёт управление; если восстановимся обратно в connected,
           watchdog запустится заново. */
        stopZombieWatcher(userId);
        clearPeerHealthTimer(userId);
        if (noteDirectFlap(userId)) return;
        peer._recoveryPhase = "grace";
        const t = setTimeout(() => {
            const p = peers.get(userId);
            if (!p) return;
            if (p.connectionState === "connected") return;
            attemptPeerRecovery(userId);
        }, PEER_DISCONNECT_GRACE_MS);
        peerHealthTimers.set(userId, t);
        return;
    }

    if (state === "failed") {
        /* Дошли сюда — попытки в работе нет и ранний grace вышел: recovery
           без задержки, ICE сам больше ничего не починит. */
        stopZombieWatcher(userId);
        clearPeerHealthTimer(userId);
        attemptPeerRecovery(userId);
        reevaluatePeerHealth();
        return;
    }
}

/**
 * F20: пересчитать сводное здоровье mesh-связи и обновить футер-индикатор.
 * "nolink" — есть peer, который так и не соединился за PEER_CONNECT_TROUBLE_MS
 * (собеседника не слышно вообще). "unstable" — peer в failed или в активной
 * фазе recovery (`restarting` / `passive-wait`; grace 5s пропускаем, это
 * штатная дребезга ICE). При пустом peers — ok (мы одни в комнате). Если на
 * странице нет setPeerTrouble (юнит-тест webrtc.js в отрыве) — молчим. */
function reevaluatePeerHealth() {
    if (typeof setPeerTrouble !== "function") return;
    if (typeof isJoined === "undefined" || !isJoined) {
        setPeerTrouble(false);
        return;
    }
    let trouble = false;
    const now = Date.now();
    for (const p of peers.values()) {
        if (p.connectionState === "connected") continue;
        if (!p._everConnected && now - (p._createdAt || now) >= PEER_CONNECT_TROUBLE_MS) {
            trouble = "nolink";
            break;
        }
        if (p.connectionState === "failed"
            || p._recoveryPhase === "restarting" || p._recoveryPhase === "passive-wait") {
            trouble = "unstable";
        }
    }
    setPeerTrouble(trouble);
}

/**
 * Запустить процедуру восстановления peer-соединения.
 * Активная роль = impolite-сторона (детерминированно одна на пару) — она же
 * делает ICE restart. Polite-сторона ждёт окно и затем делает full rebuild,
 * если impolite за это время не починил.
 *
 * Это нужно чтобы избежать одновременных встречных restart'ов: с perfect
 * negotiation glare уже не ломает SDP, но лишняя работа всё равно ни к чему.
 */
function attemptPeerRecovery(userId) {
    const peer = peers.get(userId);
    if (!peer) return;

    /* Circuit breaker + backoff. У zombie-watchdog такой тормоз был всегда, а
       этот путь (failed → recovery → rebuild → снова failed) крутился без
       ограничений: в проде поймали 19 попыток по одному peer'у за 4 минуты.
       Если за минуту не помогли PEER_MAX_REBUILDS попыток — соединение сломано
       структурно, и очередная пересборка только жжёт CPU и плодит SDP-обмен.
       Сдаёмся молча для сети, но громко в лог; peer остаётся в failed, поэтому
       reevaluatePeerHealth честно держит индикатор проблемы зажжённым. */
    const now = Date.now();
    let rec = peerRebuilds.get(userId);
    if (!rec || now - rec.firstAt > PEER_REBUILD_WINDOW_MS) {
        rec = { count: 0, firstAt: now };
        peerRebuilds.set(userId, rec);
    }
    if (rec.count >= PEER_MAX_REBUILDS) {
        log.error("rtc", "peer recovery exhausted, giving up", {
            userId, attempts: rec.count
        });
        clearPeerHealthTimer(userId);
        peer._recoveryPhase = "idle";
        reevaluatePeerHealth();
        return;
    }
    rec.count += 1;
    const backoff = PEER_REBUILD_BACKOFF_MS[
        Math.min(rec.count - 1, PEER_REBUILD_BACKOFF_MS.length - 1)
    ];

    if (!peer._polite) {
        // Impolite — активная сторона.
        log.info("rtc", "ice restart", { userId });
        peer._recoveryPhase = "restarting";
        reevaluatePeerHealth();
        try {
            peer.restartIce();
        } catch (err) {
            log.warn("rtc", "ice restart failed", { err: err?.message || String(err) });
            rebuildPeer(userId);
            return;
        }

        const t = setTimeout(() => {
            const p = peers.get(userId);
            if (!p) return;
            if (p.connectionState === "connected") return;
            log.warn("rtc", "ice restart didn't help, rebuilding", { userId, attempt: rec.count });
            rebuildPeer(userId);
        }, PEER_ICE_RESTART_TIMEOUT_MS + backoff);
        peerHealthTimers.set(userId, t);
    } else {
        // Polite — пассивная сторона. Даём impolite шанс починить.
        log.debug("rtc", "peer broken, waiting for impolite", { userId, ms: PEER_PASSIVE_REBUILD_TIMEOUT_MS + backoff });
        peer._recoveryPhase = "passive-wait";
        reevaluatePeerHealth();
        const t = setTimeout(() => {
            const p = peers.get(userId);
            if (!p) return;
            if (p.connectionState === "connected") return;
            log.warn("rtc", "impolite didn't fix peer, taking over rebuild", { userId, attempt: rec.count });
            rebuildPeer(userId);
        }, PEER_PASSIVE_REBUILD_TIMEOUT_MS + backoff);
        peerHealthTimers.set(userId, t);
    }
}

/** Peer сейчас на прямом пути (классифицирован как direct, не запинен). */
function isPeerOnDirect(peer) {
    return !!peer && peer._iceReported && !peer._isRelay
        && !forceRelay && !forceDirect && !relayPinnedPeers.has(peer._userId);
}

/** TURN вообще есть в конфиге — иначе relay-only оставит пару без кандидатов. */
function hasTurnServers() {
    return (_iceServersCached || []).some(s =>
        [].concat(s.urls || s.url || []).some(u => /^turns?:/.test(u)));
}

/**
 * Учесть уход direct-пары в disconnected. true — флапов набралось, пара
 * переведена на relay (вызывающему grace не нужен).
 */
function noteDirectFlap(userId) {
    const peer = peers.get(userId);
    if (!isPeerOnDirect(peer)) return false;
    const now = Date.now();
    const flaps = (peerDirectFlaps.get(userId) || []).filter(t => now - t <= DIRECT_FLAP_WINDOW_MS);
    flaps.push(now);
    peerDirectFlaps.set(userId, flaps);
    if (flaps.length < DIRECT_FLAP_LIMIT) return false;
    return pinPeerToRelay(userId, "flapping", { flaps: flaps.length });
}

/**
 * Перевести пару на TURN до конца сессии в комнате: iceTransportPolicy="relay"
 * + ICE restart на том же PC (без пересборки и без нового DTLS). Хватает одной
 * стороны: у неё остаются только relay-кандидаты, значит любая пара идёт через
 * TURN. Если движок не дал сменить политику — rebuild (createPeer прочитает
 * relayPinnedPeers). Не помогло за PEER_ICE_RESTART_TIMEOUT_MS — штатный
 * recovery (rebuild).
 */
function pinPeerToRelay(userId, reason, fields) {
    const peer = peers.get(userId);
    if (!peer || relayPinnedPeers.has(userId) || !hasTurnServers()) return false;
    relayPinnedPeers.add(userId);
    peerDirectFlaps.delete(userId);
    log.warn("rtc", "direct path unstable, pinning to relay", { userId, reason, ...fields });
    labEvent("relay-pinned", { userId, reason, ...fields });
    stopZombieWatcher(userId);
    clearPeerHealthTimer(userId);
    try {
        peer.setConfiguration({ ...peer.getConfiguration(), iceTransportPolicy: "relay" });
        peer.restartIce();
    } catch (err) {
        log.warn("rtc", "relay pin via setConfiguration failed, rebuilding", { err: err?.message || String(err) });
        rebuildPeer(userId);
        return true;
    }
    /* Битрейт-капы relay — потолки, ставить заранее безопасно. */
    peer._isRelay = true;
    enqueueScreenParams(() => applyRelayBitrateLimits(peer));
    window.VoidCam?.reapply(userId);
    peer._recoveryPhase = "restarting";
    reevaluatePeerHealth();
    const t = setTimeout(() => {
        const p = peers.get(userId);
        if (!p || p.connectionState === "connected") return;
        log.warn("rtc", "relay pin restart didn't connect, rebuilding", { userId });
        rebuildPeer(userId);
    }, PEER_ICE_RESTART_TIMEOUT_MS);
    peerHealthTimers.set(userId, t);
    return true;
}

/**
 * Пересоздать peer полностью: закрыть старый, создать новый, пометить что
 * первый исходящий offer должен нести rebuild:true (сигнал той стороне тоже
 * пересоздать свой peer — иначе DTLS fingerprint не сойдётся).
 */
function rebuildPeer(userId) {
    cleanupPeerSlot(userId);
    const peer = createPeer(userId, true);
    peer._signalRebuildOnNextOffer = true;
    // addTrack внутри createPeer уже запланировал negotiation-needed —
    // offer уйдёт сам, флаг rebuild подхватится в onnegotiationneeded.
}

function clearPeerHealthTimer(userId) {
    const t = peerHealthTimers.get(userId);
    if (t) {
        clearTimeout(t);
        peerHealthTimers.delete(userId);
    }
}

/**
 * T1.2: запустить zombie watchdog. Старт при переходе peer'а в `connected`.
 * Полный idempotent: повторный вызов сначала стопает предыдущий.
 *
 * Каждые ZOMBIE_CHECK_INTERVAL_MS снимаем `getStats()` и смотрим ДВА счётчика:
 * `inbound-rtp.packetsReceived` по audio-секциям и `candidate-pair.bytesReceived`
 * по рабочим парам (транспорт: ICE consent-checks + RTCP).
 *
 * Мёртвый peer — это когда встали ОБА. Если аудио стоит, а транспорт тикает,
 * peer жив и просто молчит — rebuild такому только рвёт связь (см. длинный
 * комментарий в теле). Circuit breaker не даёт уйти в бесконечный rebuild-loop.
 */
function startZombieWatcher(userId) {
    stopZombieWatcher(userId);
    const peer = peers.get(userId);
    if (!peer) return;

    const state = {
        lastCount: -1,
        lastLink: -1,
        lastGrowthAt: Date.now(),
        startedAt: Date.now(),
        silentLogged: false,
        timer: null
    };

    state.timer = setInterval(async () => {
        const p = peers.get(userId);
        if (!p || p.connectionState !== "connected") {
            stopZombieWatcher(userId);
            return;
        }

        let total = 0;
        let link = 0;
        let rtpRecv = 0;
        let rtpLost = 0;
        try {
            const stats = await p.getStats();
            stats.forEach(r => {
                if (r.type === "inbound-rtp" && r.kind === "audio") {
                    total += r.packetsReceived || 0;
                }
                if (r.type === "inbound-rtp") {
                    rtpRecv += r.packetsReceived || 0;
                    rtpLost += Math.max(0, r.packetsLost || 0);
                }
                /* Транспортный слой: ICE consent-checks и RTCP тикают, пока
                   на том конце есть живой браузер, даже если аудио оттуда не
                   идёт вообще. Это и отличает «молчит» от «умер». */
                if (r.type === "candidate-pair" && (r.selected || r.state === "succeeded")) {
                    link += r.bytesReceived || 0;
                }
            });
        } catch (_) {
            /* getStats может упасть на закрывающемся peer'е — пропускаем тик,
               следующая итерация (или connectionstatechange) разрулит. */
            return;
        }

        const now = Date.now();

        /* WARMUP: первые ZOMBIE_WARMUP_MS просто захватываем baseline.
           До этого момента 0 пакетов — норма (handshake завершился, RTP
           поток ещё не приехал). */
        if (now - state.startedAt < ZOMBIE_WARMUP_MS) {
            state.lastCount = total;
            state.lastLink = link;
            state.lastGrowthAt = now;
            state.lastRecv = rtpRecv;
            state.lastLost = rtpLost;
            return;
        }

        /* Дохнущий direct: потери держатся выше порога несколько тиков подряд.
           Счётчики кумулятивные с начала звонка — берём дельту за тик. */
        const dLost = rtpLost - (state.lastLost ?? rtpLost);
        const dRecv = rtpRecv - (state.lastRecv ?? rtpRecv);
        state.lastRecv = rtpRecv;
        state.lastLost = rtpLost;
        const lossy = dLost >= DIRECT_LOSS_MIN_PKTS && dLost / (dLost + Math.max(0, dRecv)) > DIRECT_LOSS_RATIO;
        state.lossyTicks = lossy ? (state.lossyTicks || 0) + 1 : 0;
        if (state.lossyTicks >= DIRECT_LOSS_TICKS && isPeerOnDirect(p)
            && pinPeerToRelay(userId, "loss", { lossPct: Math.round(100 * dLost / (dLost + Math.max(0, dRecv))) })) {
            return;
        }

        const audioGrew = total > state.lastCount;
        const linkGrew = link > state.lastLink;
        state.lastCount = total;
        state.lastLink = link;

        if (audioGrew) {
            state.lastGrowthAt = now;
            state.silentLogged = false;
            return;
        }

        /* Аудио встало, но транспорт живой → peer на месте, просто не отдаёт
           звук. Так выглядит свёрнутая вкладка, interrupted AudioContext на
           iOS и mute в браузерах, которые глушат поток на источнике. Замер:
           у такого peer'а inbound-rtp стоит намертво, а candidate-pair
           прибавляет ~1.7 KB за 3 с. Пересборка тут не чинит НИЧЕГО (трек на
           той стороне всё равно молчит), зато рвёт живое соединение: до этой
           проверки такой peer получал rebuild каждые ~5 с, а в комнате на 8
           человек это лавина пересборок и новых TURN-allocation'ов — в
           failure-логе она видна как 486 Allocation Quota Reached. */
        if (linkGrew) {
            state.lastGrowthAt = now;
            if (!state.silentLogged) {
                state.silentLogged = true;
                log.info("rtc", "peer silent, link alive - no rebuild", { userId });
            }
            return;
        }

        if (now - state.lastGrowthAt <= ZOMBIE_THRESHOLD_MS) return;

        /* Circuit breaker: ≤2 rebuild'а в минуту на userId. Дальше — peer
           видимо структурно сломан (signalling рассинхрон / NAT не
           переключается / etc.), очередной rebuild только продлит агонию.
           Логируем error и сдаёмся. UI зафиксирует это через peer-trouble
           индикатор когда recovery state machine переведёт peer в failed. */
        const now2 = Date.now();
        let rebuilds = peerZombieRebuilds.get(userId);
        if (!rebuilds || now2 - rebuilds.firstAt > 60_000) {
            rebuilds = { count: 0, firstAt: now2 };
            peerZombieRebuilds.set(userId, rebuilds);
        }
        rebuilds.count += 1;

        if (rebuilds.count > ZOMBIE_MAX_REBUILDS_PER_MINUTE) {
            log.error("rtc", "zombie watchdog exhausted, peer unrecoverable", {
                userId, attempts: rebuilds.count
            });
            stopZombieWatcher(userId);
            return;
        }

        log.warn("rtc", "zombie peer (no inbound audio), rebuilding", {
            userId,
            staleMs: now - state.lastGrowthAt,
            attempt: rebuilds.count
        });
        stopZombieWatcher(userId);
        rebuildPeer(userId);
        /* rebuildPeer создаст новый peer; его connectionstatechange запустит
           следующий watcher уже на свежем объекте, когда дойдёт до connected. */
    }, ZOMBIE_CHECK_INTERVAL_MS);

    peerZombieWatchers.set(userId, state);
}

function stopZombieWatcher(userId) {
    const s = peerZombieWatchers.get(userId);
    if (s) {
        clearInterval(s.timer);
        peerZombieWatchers.delete(userId);
    }
}

/**
 * Через VIDEO_DECODE_WATCHDOG_MS после ontrack(video) проверяем, что декодер
 * реально получил кадры. Если 0 — дёргаем `peer.restartIce()`: типичные
 * причины (perfect negotiation race, направление transceiver'а уехало в
 * inactive из-за гонки rollback'а) лечатся через restart. Если restart не
 * помог за следующее окно — health-state-machine сама дойдёт до rebuild.
 * Идемпотентно: повторный вызов сбрасывает таймер, чтобы не накапливать.
 */
function scheduleVideoDecodeWatchdog(peer, userId, trackId) {
    const prev = videoDecodeWatchdogs.get(userId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(async () => {
        videoDecodeWatchdogs.delete(userId);
        const p = peers.get(userId);
        if (!p || p !== peer) return;
        if (p.connectionState !== "connected") return;
        try {
            const stats = await p.getStats();
            let decoded = null;
            stats.forEach(r => {
                /* Только трек демки: камера в том же peer'е может честно
                   стоять (выключена → 0 кадров), это не повод для restart. */
                if (r.type === "inbound-rtp" && r.kind === "video"
                    && (!trackId || !r.trackIdentifier || r.trackIdentifier === trackId)) {
                    decoded = (decoded || 0) + (r.framesDecoded || 0);
                }
            });
            if (decoded === null) return; // нет inbound video — нечего лечить
            if (decoded > 0) return;      // декодер ожил, всё ок
            log.warn("rtc", "video decode stuck, restarting ice", { userId });
            p.restartIce();
        } catch (err) {
            log.warn("rtc", "decode watchdog failed", { err: err?.message || String(err) });
        }
    }, VIDEO_DECODE_WATCHDOG_MS);
    videoDecodeWatchdogs.set(userId, timer);
}

function clearVideoDecodeWatchdog(userId) {
    const t = videoDecodeWatchdogs.get(userId);
    if (t) {
        clearTimeout(t);
        videoDecodeWatchdogs.delete(userId);
    }
}

/**
 * Двух-эшелонный watchdog застрявшей negotiation:
 *   1-е срабатывание: peer.restartIce() — лёгкая попытка, ICE-restart
 *      генерит новый offer с новыми кред'ми ICE.
 *   2-е срабатывание (если за следующие 12с stable так и не пришёл):
 *      rebuildPeer() — закрываем peer, создаём новый, помечаем
 *      _signalRebuildOnNextOffer=true; противоположная сторона при
 *      получении offer'а с rebuild:true тоже пересоздаст свой peer
 *      (см. handleOffer). Это разлепляет ЛЮБУЮ застрявшую negotiation,
 *      потому что начинаем с нуля.
 *
 * Счётчик попыток peer._sigStuckAttempts сбрасывается на stable.
 */
function armSigStuckTimer(peer, userId) {
    const prev = sigStuckTimers.get(userId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
        sigStuckTimers.delete(userId);
        const p = peers.get(userId);
        if (!p || p !== peer) return;
        if (p.signalingState === "stable") return;

        const attempt = (p._sigStuckAttempts || 0) + 1;
        p._sigStuckAttempts = attempt;

        if (attempt === 1) {
            /* Tier 1: restartIce. Если peer в have-local-offer — restartIce
               сам по себе не разлепит (новый offer не сгенерится пока текущий
               не разрешится). Но если peer в have-remote-offer / другом
               состоянии — может помочь. Если не помог — пройдём в tier 2. */
            log.warn("rtc", "signaling stuck (tier 1), restarting ice", {
                userId, state: p.signalingState
            });
            try {
                p.restartIce();
            } catch (err) {
                log.warn("rtc", "sig-stuck ice restart failed", {
                    err: err?.message || String(err)
                });
            }
            /* Перевзводим таймер вручную — onsignalingstatechange может
               не сработать, если signalingState не меняется при restartIce
               на застрявшем have-local-offer. */
            armSigStuckTimer(p, userId);
            return;
        }

        /* Tier 2 (attempt >= 2): rebuildPeer. Гарантированно разлепляет —
           создаём peer с нуля. Side effect: короткий разрыв медиа на ~1-2с
           пока новый peer не дойдёт до connected. */
        log.warn("rtc", "signaling stuck (tier 2), rebuilding peer", {
            userId, state: p.signalingState
        });
        rebuildPeer(userId);
    }, SIG_STUCK_TIMEOUT_MS);
    sigStuckTimers.set(userId, t);
}

function clearSigStuckTimer(userId) {
    const t = sigStuckTimers.get(userId);
    if (t) {
        clearTimeout(t);
        sigStuckTimers.delete(userId);
    }
}

/**
 * Полностью убрать всё, что связано с пиром: peer-соединение, audio-элемент,
 * video-элемент, screen-senders, анализатор громкости, health-timer.
 * Используется и для штатного выхода участника, и для rebuild peer-а.
 * Локальный микрофон и self-анализатор НЕ трогаются.
 */
function cleanupPeerSlot(userId) {
    /* T1.2: стопаем zombie watchdog первым делом — он держит setInterval
       и getStats() на peer'е, который мы сейчас закроем. peerZombieRebuilds
       НЕ чистим: счётчик переживает rebuild внутри сессии (это и есть
       circuit breaker против infinite loop'а). Очищается по TTL 60s в
       startZombieWatcher или просто остаётся висеть до выхода из комнаты. */
    stopZombieWatcher(userId);
    const peer = peers.get(userId);
    if (peer) {
        peer.close();
        peers.delete(userId);
    }

    const audio = audioMap.get(userId);
    if (audio) {
        audio.remove();
        audioMap.delete(userId);
    }

    /* B5: videoMap чистился только в `event.track.onended`. При network drop /
       kill -9 / закрытии вкладки `onended` может не прийти — <video> с мёртвым
       stream'ом висит в map'е, а у наблюдателя остаётся открытый оверлей с
       замороженной картинкой. Чистим явно здесь.
       preserveAutoReopen: cleanupPeerSlot часто срабатывает на пересборке
       peer'а (WS reconnect стримера, rebuild) — оставляем lastWatchedUserId
       чтобы notifyScreenVideoReady авто-открыл оверлей на новом треке. */
    const videoEl = videoMap.get(userId);
    if (videoEl) {
        videoEl.srcObject = null;
        videoMap.delete(userId);
        if (typeof closeScreenOverlay === "function") {
            closeScreenOverlay({ preserveAutoReopen: true });
        }
    }

    /* B4: screenSenders не очищался — после rebuild пира запись оставалась,
       и `stopScreenShare` потом дёргал removeTrack на закрытом peer'е (не
       падает, но мусор). */
    screenSenders.delete(userId);

    /* Зритель ушёл во время нашей демки — у оставшихся стало больше бюджета,
       пересчитать video-битрейт под уменьшившееся число зрителей. Не шарим →
       screenSenders пуст → no-op. */
    reapplyScreenVideoBudget();

    if (userId !== clientId) {
        analyserMap.delete(userId);
    }

    if (typeof detachChatChannelForUser === "function") {
        detachChatChannelForUser(userId);
    }

    clearPeerHealthTimer(userId);
    clearVideoDecodeWatchdog(userId);
    clearSigStuckTimer(userId);
    _pingCache.delete(userId);
    window.VoidCam?.detachPeer(userId);

    /* F20: peer ушёл — пересчитываем сводное здоровье. Если это был
       единственный «трудный» peer — индикатор вернётся в зелёное. */
    reevaluatePeerHealth();
}

/* ========= TEARDOWN ========= */

function closeAllConnections() {

    [...peers.keys()].forEach(userId => {
        cleanupPeerSlot(userId);
    });

    /* T1.2: при выходе из комнаты сбрасываем zombie-rebuild счётчики. Иначе при
       быстром leave→join в той же комнате старый счётчик сразу заклинит
       circuit breaker, и watchdog не сможет починить новый peer. Внутри
       сессии счётчик жив (60s TTL), и это правильно — там он работает как
       защита от бесконечного rebuild-loop'а. */
    peerZombieRebuilds.clear();
    _remoteRebuildAt.clear();
    /* По той же причине сбрасываем счётчики recovery и отправленных отчётов о
       провале: новая сессия в комнате должна начинаться с чистого листа, иначе
       после leave→join circuit breaker сработает сразу, а первый реальный
       провал новой сессии не попадёт в статистику как уже отчитанный. */
    peerRebuilds.clear();
    peerFailReports.clear();
    relayPinnedPeers.clear();
    peerDirectFlaps.clear();

    stopLocalMedia();

    log.debug("rtc", "stopped");
}

/* Микрофон и аудиоконтекст — без пиров. Выход на телефоне зовёт это первым:
   звук выхода ждёт только перестройки аудиосессии iOS после стопа захвата,
   а не всей разборки пиров (~секунда на iPhone). Повторный вызов — no-op. */
function stopLocalMedia() {
    if (localStream) {
        localStream.getTracks().forEach(track => {
            track.stop();
        });
        localStream = null;
    }

    if (processedStream) {
        processedStream.getTracks().forEach(track => track.stop());
        processedStream = null;
    }

    // Self-анализатор тоже больше не актуален — стрим остановлен.
    analyserMap.delete(clientId);
    analyserMap.clear();

    // Web Audio teardown: рвём граф, закрываем контекст. Без этого RAM
    // течёт на каждый цикл join/leave (B14, M1, M2 из audit.md).
    teardownAudioGraph();
    if (audioContext) {
        try { audioContext.close(); } catch (_) {}
        audioContext = null;
    }
}

/**
 * Закрыть только удалённые peer-соединения, аудио и health-таймеры,
 * НЕ трогая локальный микрофон. Используется при реконнекте сокета:
 * mesh пересоберётся заново, а localStream нам нужен живым.
 */
function closeRemotePeerConnections() {

    [...peers.keys()].forEach(userId => {
        cleanupPeerSlot(userId);
    });

    log.debug("rtc", "peers torn down (local mic preserved)");
}

/* ========= VOLUME ANALYSIS ========= */

function createVolumeAnalyser(stream, userId) {

    /* B11: через общий хелпер с webkit-fallback. Голый `new AudioContext()`
       ронял старый Safari на self-стриме. Если Web Audio нет вообще —
       тихо пропускаем визуализацию громкости (не критичная фича). */
    if (!getOrCreateAudioContext()) return;

    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 256;

    const source = audioContext.createMediaStreamSource(stream);
    source.connect(analyser);

    analyserMap.set(userId, analyser);

    monitorVolume(userId, analyser);
}

function monitorVolume(userId, analyser) {

    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    let lastTick = 0;

    function checkVolume(t) {

        // Self-stop: если в analyserMap уже не наш analyser (ICE restart, rebuild,
        // cleanup) — выходим из rAF-цикла, не плодим зомби-loop'ы.
        if (analyserMap.get(userId) !== analyser) return;

        if (t - lastTick > 33) { // ~30 Hz вместо 60
            lastTick = t;

            analyser.getByteFrequencyData(dataArray);

            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
                sum += dataArray[i];
            }

            if (window.onVolumeChange) {
                window.onVolumeChange(userId, sum / dataArray.length);
            }
        }

        requestAnimationFrame(checkVolume);
    }

    requestAnimationFrame(checkVolume);
}

/* ========= SCREEN SHARING ========= */

/* Сигналит desktop-стороне (Rust), что демонстрация началась/закончилась — чтобы
   шим в lib.rs убрал из таскбара окно-индикатор захвата «… предоставляет доступ
   к вашему экрану» (WebView2 спавнит его сам, API подавить нет). На web no-op:
   window.__TAURI__ отсутствует. */
function emitScreencastActive(active) {
    try {
        window.__TAURI__?.event?.emit("void:screencast-active", { active });
    } catch (_) {}
}

/* ===== Desktop: чистый звук демки через нативный WASAPI loopback =====
   Системный звук БЕЗ нашего процесс-дерева (без голосов void), стримится из Rust
   (screen_audio.rs) через Tauri Channel в AudioWorklet-фидер → MediaStreamTrack
   без голосов и без ducking. Подменяет getDisplayMedia audio на desktop.
   Возвращает трек или null (→ caller логирует, демка идёт без звука). */
async function startNativeScreenAudio() {
    const core = window.__TAURI__?.core;
    if (!core?.invoke || !core?.Channel) return null;
    const ctx = new AudioContext({ sampleRate: 48000 });
    /* AudioContext может стартовать suspended (autoplay-политика); startScreenShare
       зовётся из click-хендлера, так что gesture активен — resume пройдёт. Без
       resume MediaStreamDestination не тикает → трек молчит. */
    if (ctx.state === "suspended") { try { await ctx.resume(); } catch (_) {} }
    await ctx.audioWorklet.addModule("audio/screen-audio-feeder.js");
    const node = new AudioWorkletNode(ctx, "screen-audio-feeder", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
    });
    const dest = ctx.createMediaStreamDestination();
    node.connect(dest);
    const channel = new core.Channel();
    channel.onmessage = (msg) => {
        /* Raw-кадры PCM из Rust приходят как ArrayBuffer; transferable в worklet. */
        if (msg instanceof ArrayBuffer) {
            node.port.postMessage(msg, [msg]);
        } else if (ArrayBuffer.isView(msg)) {
            const buf = msg.buffer.slice(msg.byteOffset, msg.byteOffset + msg.byteLength);
            node.port.postMessage(buf, [buf]);
        }
    };
    await core.invoke("start_screen_audio", { channel });
    screenAudioCtx = ctx;
    screenAudioChannel = channel;
    return dest.stream.getAudioTracks()[0] || null;
}

/* Нативный захват не поднялся. На Windows это population <Win10 2004 — молча
   идём без звука (видео не трогаем). На маке причина ровно одна из двух, и
   обе стоит сказать вслух: старая система (тапов нет до 14.2) либо человек не
   дал «запись звука системы» — иначе демка просто молчит без объяснений.
   Коды приходят из Rust (screen_audio_mac.rs): needs-macos-14-2 / tap-denied. */
function reportNativeAudioFailure(err) {
    if (!window.VoidIsMac) return;
    const reason = String(err?.message || err || "");
    const key = reason.includes("needs-macos-14-2")
        ? "errors.screencast.macos-audio-unsupported"
        : "errors.screencast.macos-audio-denied";
    try {
        window.VoidToast?.showToast(_micT(key), { priority: "warn", duration: 12000 });
    } catch (_) {}
}

function stopNativeScreenAudio() {
    try { window.__TAURI__?.core?.invoke?.("stop_screen_audio"); } catch (_) {}
    screenAudioChannel = null;
    if (screenAudioCtx) {
        const ctx = screenAudioCtx;
        screenAudioCtx = null;
        ctx.close().catch(() => {});
    }
}

/**
 * Подсказка, когда захват экрана зарубила ОС, а не человек.
 *
 * В macOS доступ к содержимому экрана выдаётся не сайту, а ПРИЛОЖЕНИЮ, и
 * живёт в системных настройках («запись экрана»). Пока браузер там не отмечен,
 * getDisplayMedia падает так же, как при закрытом пикере — NotAllowedError, и
 * снаружи это выглядит как «кнопка демонстрации не работает»: ни окна выбора,
 * ни сообщения. Причём после включения галки браузер надо ещё и перезапустить.
 *
 * Отличаем от отмены двумя признаками: Chromium/Edge прямо пишут в message
 * «Permission denied by system», а системный отказ вдобавок прилетает
 * мгновенно — пикера не было, значит закрыть его человек не мог. Порог с
 * запасом: реальный клик по «отмена» быстрее ~400 мс не случается.
 */
const DISPLAY_MEDIA_SYSTEM_DENY_MS = 400;

function reportDisplayMediaFailure(err, askedAt) {
    if (err?.name !== "NotAllowedError" || !window.VoidIsMac) return;
    const bySystem = /system/i.test(err?.message || "");
    const tooFastForHuman = (performance.now() - askedAt) < DISPLAY_MEDIA_SYSTEM_DENY_MS;
    if (!bySystem && !tooFastForHuman) return;   // человек просто закрыл пикер
    log.warn("rtc", "screen capture denied by OS", { err: err?.message || String(err) });
    try {
        const key = window.VoidPlatform === "desktop"
            ? "errors.screencast.macos-permission.desktop"
            : "errors.screencast.macos-permission";
        window.VoidToast?.showToast(_micT(key), {
            priority: "warn",
            duration: 12000
        });
    } catch (_) {}
}

/* ===== Dev-журнал демки (js/screen-lab.js) =====
   Ручные переопределения настроек демки из панели журнала. null — переключатель
   в «авто», работает обычная логика. Читаются в момент применения параметров. */
function labOverride(name) {
    const v = window.VoidScreenLab?.overrides?.[name];
    return v == null ? null : v;
}

function labEvent(kind, data) {
    try { window.VoidScreenLab?.event(kind, data); } catch (_) {}
}

function screenWidthFor(height) {
    return height === 480 ? 854 : height === 720 ? 1280 : 1920;
}

async function startScreenShare(height = 1080, fps = 60, captureAudio = false) {
    screenChosenFps = fps;
    const labFps = labOverride("fps");
    if (labFps) fps = labFps;
    const width = screenWidthFor(height);
    /* Источник «генератор» (dev-журнал): вместо захвата экрана — синтетическая
       картинка ровно N кадров/с со счётчиком кадров, зритель считывает его и
       считает пропуски. Без пикера и без звука. */
    const useGenerator = labOverride("source") === "generator"
        && typeof window.VoidScreenLab?.createGenerator === "function";
    if (useGenerator) captureAudio = false;
    /* На desktop звук демки берём НЕ из getDisplayMedia (он тащит голоса void),
       а нативным WASAPI loopback с исключением нашего процесс-дерева (чисто, без
       ducking). На web/нет-Tauri — старый путь через getDisplayMedia system audio. */
    const isDesktop = window.VoidPlatform === "desktop";
    /* На маке нативный путь — единственный: WKWebView звук в getDisplayMedia не
       отдаёт вовсе, так что без Core Audio tap'а демка там молчит (на Windows
       это выбор «чисто вместо mix с голосами», на маке — «есть или нет»). */
    const useNativeAudio = captureAudio && isDesktop;
    /* audioConstraints применяется ТОЛЬКО на web (на desktop звук берёт нативный
       loopback, см. useNativeAudio). По дефолту getDisplayMedia({audio:true}) даёт
       mono 32-48kHz в opus voip-mode — «телефонно». Просим стерео 48kHz.

       echoCancellation:true на WEB — осознанный компромисс. AEC вычитает из
       захваченного системного звука наш собственный playback (голоса пиров) →
       зритель НЕ слышит сам себя. Цена: AEC при разговоре зрителя поддавливает
       музыку (ducking) — но это меньшее зло, чем слышать свой голос в демке.
       (Чисто без обоих — только на desktop через нативный loopback или на web
       через tab-share, где звук вкладки изолирован сам.)

       noiseSuppression/autoGainControl off — не душить музыку. */
    const audioConstraints = (captureAudio && !useNativeAudio) ? {
        echoCancellation: true,
        noiseSuppression: false,
        autoGainControl: false,
        sampleRate: 48000,
        channelCount: 2
    } : false;
    /* В getDisplayMedia спека ЗАПРЕЩАЕТ min/exact и не гарантирует max
       (только ideal). Если поставить min — браузер бросит «min constraints
       are not supported» ДО показа системного picker'а (так было в 0.9.0,
       видно в багрепорте). Поэтому ideal — единственный source-level хинт;
       реальный cap fps закрепляем на encoder через setParameters.maxFramerate
       в applyDirectScreenVideoParams ниже. */
    /* arming: desktop-сторона заранее ставит WinEvent-хук (до появления окна-
       индикатора), чтобы спрятать его без мелькания. На отмене пикера/ошибке/
       выходе из комнаты шлём active:false — снять хук. На web всё это no-op. */
    if (!useGenerator) {
        try { window.__TAURI__?.event?.emit("void:screencast-arming", {}); } catch (_) {}
    }
    const displayOptions = {
        video: {
            width: { ideal: width },
            height: { ideal: height },
            frameRate: { ideal: fps }
        },
        audio: audioConstraints,
        /* Облагораживаем нативный пикер (перекрасить его нельзя — он вне DOM):
           selfBrowserSurface:"exclude" убирает само окно Void из списка;
           surfaceSwitching:"include" даёт сменить источник без повторного пикера;
           systemAudio:"include" — чекбокс «поделиться звуком» в пикере (звук демки
           запрашиваем всегда). Юзер сам выбирает источник: вкладка → чистый звук,
           весь экран → системный звук (несёт голоса, см. voice-leak выше). */
        selfBrowserSurface: "exclude",
        surfaceSwitching: "include",
        systemAudio: (captureAudio && !useNativeAudio) ? "include" : "exclude"
    };
    let stream;
    const askedAt = performance.now();
    if (useGenerator) {
        stream = window.VoidScreenLab.createGenerator(width, height, fps);
    } else try {
        stream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
    } catch (e) {
        /* Safari (macOS) захват системного звука через getDisplayMedia не
           реализует и отвергает САМ ЗАПРОС с аудио — до показа пикера. Без
           повтора демка на Safari не запускалась бы вообще, хотя видео там
           работает. Повторяем ровно один раз и только если отказ НЕ похож на
           «человек закрыл пикер» (NotAllowedError/AbortError): иначе пикер
           всплыл бы второй раз после отмены. */
        const audioMayBeUnsupported = !!displayOptions.audio
            && e?.name !== "NotAllowedError" && e?.name !== "AbortError";
        if (!audioMayBeUnsupported) {
            emitScreencastActive(false); // отмена пикера / ошибка → снять хук
            reportDisplayMediaFailure(e, askedAt);
            throw e;
        }
        log.warn("rtc", "getDisplayMedia with audio rejected, retrying video-only", {
            err: e?.name || String(e)
        });
        try {
            stream = await navigator.mediaDevices.getDisplayMedia({
                ...displayOptions, audio: false, systemAudio: "exclude"
            });
        } catch (e2) {
            emitScreencastActive(false);
            reportDisplayMediaFailure(e2, askedAt);
            throw e2;
        }
    }
    /* F13: пока юзер выбирал source в нативном промпте, он мог покинуть
       комнату. Tracks уже захвачены (OS-индикатор «вы шарите» горит),
       peer'ов нет — некому передавать. Останавливаем tracks и кидаем
       ошибку, чтобы caller (beginScreenShare) обработал как cancel. */
    if (typeof isJoined !== "undefined" && !isJoined) {
        stream.getTracks().forEach(t => t.stop());
        emitScreencastActive(false); // вышел из комнаты пока выбирал → снять хук
        throw new Error("not-joined");
    }
    screenStream = stream;
    emitScreencastActive(true);
    /* Desktop: подменяем источник звука демки на чистый нативный loopback —
       инжектим трек прямо в screenStream, дальше весь downstream-код (contentHint,
       addTrack пирам, patchOpus, teardown в stopScreenShare) работает без изменений.
       Фейл нативного капта (старый Windows / ошибка) → демка без звука + warn,
       но видео не ломаем (population <Win10 2004 ничтожна). */
    if (useNativeAudio && !useGenerator) {
        try {
            const nativeTrack = await startNativeScreenAudio();
            if (nativeTrack) screenStream.addTrack(nativeTrack);
            else {
                log.warn("rtc", "native screen audio unavailable, demo without sound");
                reportNativeAudioFailure(null);
            }
        } catch (err) {
            log.warn("rtc", "native screen audio capture failed", { err: err?.message || String(err) });
            stopNativeScreenAudio();
            reportNativeAudioFailure(err);
        }
    }
    const videoTrack = screenStream.getVideoTracks()[0];
    const audioTrack = screenStream.getAudioTracks()[0];
    /* contentHint="music" — подсказка W3C, что трек НЕ голос. Chrome переключает
       opus из voip-mode в audio-mode (стерео, без DTX, без VAD-подавления). Без
       этого даже после bitrate-бампа звук остаётся «сжатым». */
    if (audioTrack) {
        try { audioTrack.contentHint = "music"; } catch (_) {}
    }
    /* contentHint="detail" — резкость для скрин-контента (текст/код/UI). Это НЕ
       возврат к лагам: 5-10 fps давал НЕ detail, а degradationPreference=
       "maintain-resolution" (держал разрешение, жал fps). Сейчас degradation=
       "balanced" (см. applyDirectScreenVideoParams) — золотая середина: под
       congestion плавно проседают И fps, И разрешение (не 5fps и не 360p). Статика
       почти бесплатна по битрейту → detail держит её резкой. См. W3C MST § contentHint. */
    if (videoTrack) {
        try { videoTrack.contentHint = labOverride("hint") || "detail"; } catch (_) {}
        /* Констрейнты getDisplayMedia — только ХИНТ: спека запрещает min/exact и
           не обязывает выполнять ideal. На HiDPI (Retina) источник приходит в
           физическом разрешении (напр. 3024x1964 вместо запрошенного 1080p), и
           энкодер получает 6 Мпикс на битрейт, посчитанный под 2 Мпикс. Дальше
           quality scaler / CPU-overuse роняют картинку в кашу. Дожимаем трек
           явным max — это дешевле, чем гнать лишние пиксели до энкодера. Если
           браузер не умеет (Safari) — не беда, ниже подстрахован явный
           scaleResolutionDownBy. */
        try {
            await videoTrack.applyConstraints({
                width: { max: width }, height: { max: height }, frameRate: { max: fps }
            });
        } catch (err) {
            log.debug("rtc", "screen track applyConstraints rejected", { err: err?.message || String(err) });
        }
        const st = videoTrack.getSettings?.() || {};
        log.info("rtc", "screen source", {
            srcW: st.width, srcH: st.height, srcFps: st.frameRate,
            targetH: height, targetFps: fps
        });
        labEvent("screen-start", {
            source: useGenerator ? "generator" : "capture",
            label: videoTrack.label, settings: st,
            capabilities: videoTrack.getCapabilities?.() || null,
            contentHint: videoTrack.contentHint,
            targetH: height, chosenFps: screenChosenFps, targetFps: fps,
            audio: !!screenStream.getAudioTracks()[0], nativeAudio: useNativeAudio,
            codecPref: screenCodecPreference(), viewers: peers.size
        });
    }
    /* Запоминаем целевые параметры — applyDirectScreenVideoParams читает их
       и для каждого peer'а пересчитывает encoder.maxBitrate/maxFramerate.
       Также пригодится при добавлении нового screen-sender'а в новый peer
       (если кто-то ре-джойнится посреди трансляции). */
    screenTargetHeight = height;
    screenTargetFps = fps;
    for (const [userId, peer] of peers) {
        const senders = [];
        if (videoTrack) senders.push(peer.addTrack(videoTrack, screenStream));
        if (audioTrack) senders.push(peer.addTrack(audioTrack, screenStream));
        if (senders.length) screenSenders.set(userId, senders);
        markScreenBoot(senders);
        applyScreenAudioParams(senders);
        preferH264Video(peer);
    }
    /* Video-битрейт — единым пасом ПОСЛЕ цикла, когда screenSenders полностью
       заполнен: так каждый пир получает лимит под итоговое число зрителей
       (иначе ранние пиры считались бы под неполный счёт). relay/direct — внутри. */
    reapplyScreenVideoBudget();
    startScreenAdapt();
    window.VoidCam?.reapplyAll();
    /* `ended` тут означает ровно одно: демку прекратили СНАРУЖИ — кнопкой
       «Остановить показ» браузера или системы. Собственный stopScreenShare()
       снимает этот обработчик до track.stop() (спека `ended` на stop() не
       обещает, но Chromium на маке присылал его асинхронно уже после нашего
       teardown — и весь путь останова проходил второй раз, вместе со звуком).
       Проверка screenStream — второй пояс на тот же случай. */
    videoTrack.onended = () => {
        if (!screenStream) return;
        stopScreenShare();
        if (typeof broadcastScreencastState === 'function') broadcastScreencastState(false);
        if (typeof updateScreencastButton === 'function') updateScreencastButton(false);
        // OS «остановить показ» — тоже звук стопа (self здесь, остальные по WS).
        if (window.VoidSounds) VoidSounds.screencast(false);
    };
}

/**
 * SDP-патч для opus: добавляет stereo=1;sprop-stereo=1;maxaveragebitrate=192000
 * к fmtp-строке opus, чтобы браузер договорился на стерео-передачу вместо mono voip.
 * Применяется только в offer/answer, сгенерированных при активном screenStream.
 */
function patchOpusForStereo(sdp) {
    return sdp.replace(
        /(a=fmtp:\d+ .+?(?:minptime=\d+|useinbandfec=\d+)[^\r\n]*)/g,
        (match) => {
            if (match.includes("stereo=1")) return match;
            /* 256k stereo + full-band sample rate + DTX off (DTX режет
               атаки/sustain в музыке когда уровень падает между нотами). */
            return match + ";stereo=1;sprop-stereo=1;maxaveragebitrate=256000;usedtx=0;maxplaybackrate=48000;sprop-maxcapturerate=48000";
        }
    );
}

/**
 * Google-специфичный SDP-патч, КРИТИЧНЫЙ для качества скринкаста:
 * добавляет в fmtp всех видео-кодеков `x-google-start-bitrate` /
 * `x-google-min-bitrate` / `x-google-max-bitrate`. Это override BWE
 * cold-start — без этих параметров libwebrtc стартует с ~200 kbps и
 * ползёт ступенями 320p→480p→720p→1080p за 40-60 секунд probing'а.
 * `degradationPreference` и `encoding.minBitrate` помогают только при
 * congestion'е, а тут речь о начальной оценке полосы.
 *
 * Не стандарт, но respected'ит Chrome / Edge / Yandex (все Chromium 64+).
 * Firefox / Safari тихо игнорят — ну и пусть, у них своё BWE.
 *
 * Парсим SDP посекционно по `m=` строкам, чтобы случайно не задеть аудио-fmtp.
 */
function patchVideoStartBitrate(sdp, height, fps, streamId) {
    /* Цифры в КБИТАХ для x-google-* (не байтах, как maxBitrate).
       max — потолок (помогает стабильности BWE, см. rtcbits).
       start — УМЕРЕННЫЙ (≤2.5 Mbps): даёт приличную картинку в первые секунды
       без overshoot'а, дальше GCC доезжает до max сам.

       КРИТИЧНО: x-google-min-bitrate НЕ СТАВИМ. Раньше стоял 25% target'а
       (~2800 kbps на 1080p60) — и это была ГЛАВНАЯ причина лагов/осцилляции
       демки: min форсит энкодер слать не ниже него ДАЖЕ когда сеть не тянет
       (особенно screen-content с тяжёлыми keyframe-всплесками) → congestion →
       packet loss → BWE рушится в пол → min форсит назад → снова loss = вечная
       осцилляция «битрейт в бездну → восстановление → опять падение», у зрителя
       каша (потери), при qLim=none на отправителе. Дефолт Chrome — 30kbps, и
       поднимать его «очень опасно вне полностью контролируемой среды» (rtcbits).
       Floor отдаём congestion control'у — он сам найдёт реальную полосу. */
    const target = height >= 1080 ? (fps >= 60 ? 11200 : 7000)
                  : height >= 720  ? (fps >= 60 ? 5600  : 3500)
                  :                   (fps >= 60 ? 2400  : 1500);
    const start = Math.min(2500, target);
    const max   = target;

    const lines = sdp.split(/\r?\n/);
    /* Только m-секция демки (a=msid её стрима): рядом теперь живёт камера, ей
       демочные потолки ни к чему. Без streamId — все video, как раньше. */
    const ownSection = (from) => {
        if (!streamId) return true;
        for (let k = from + 1; k < lines.length && !lines[k].startsWith("m="); k++) {
            if (lines[k].startsWith(`a=msid:${streamId} `)) return true;
        }
        return false;
    };
    let videoPts = null; // Set<string> | null — null когда вне m=video секции
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith("m=")) {
            if (line.startsWith("m=video ") && ownSection(i)) {
                videoPts = new Set();
                const parts = line.split(/\s+/);
                for (let j = 3; j < parts.length; j++) {
                    if (/^\d+$/.test(parts[j])) videoPts.add(parts[j]);
                }
            } else {
                videoPts = null;
            }
            continue;
        }
        if (!videoPts) continue;
        if (!line.startsWith("a=fmtp:")) continue;
        const m = line.match(/^a=fmtp:(\d+) (.*)$/);
        if (!m || !videoPts.has(m[1])) continue;
        if (m[2].includes("x-google-start-bitrate")) continue;
        lines[i] = `a=fmtp:${m[1]} ${m[2]};x-google-start-bitrate=${start};x-google-max-bitrate=${max}`;
    }
    return lines.join("\r\n");
}

/**
 * Поставить H.264 первым предпочитаемым кодеком для видео-transceiver'а.
 *
 * ПОЧЕМУ H.264, а не VP9: у VP9 нет аппаратного энкодера почти ни на одной
 * видеокарте — 1080p60 кодируется СОФТОМ на CPU. На слабых машинах энкодер
 * не вытягивает и отваливается → стрим залипает «как будто 10 кадров», пока
 * стример не перезапустит демку. У H.264 аппаратный энкодер (NVENC/QuickSync/
 * AMF) есть практически везде → стабильные 60fps при нулевой нагрузке на CPU.
 * Качество на тексте у H.264 чуть ниже VP9 при равном битрейте, но это с
 * запасом компенсируется detail-хинтом и поднятым потолком битрейта, а главное
 * — уходят фризы (приоритет стабильности).
 *
 * VP9 оставляем ВТОРЫМ (а не выкидываем) — fallback, если у пира нет H.264
 * (редко, но бывает на нестандартных сборках). Дальше остальное (VP8 и пр.).
 *
 * Зовётся ПЕРЕД setLocalDescription, чтобы offer уже содержал H.264 первым.
 * Если getCapabilities/setCodecPreferences не поддержаны — no-op.
 */
/* ===== Порядок видео-кодеков для демки =====

   Дефолт — H.264 первым: под Windows его кодирует аппаратный NVIDIA MFT, и
   это был осознанный выбор. На маке кодирует VideoToolbox, а у H.264 нет
   инструментов screen-content coding, которые есть у VP9 — для текста и UI
   это может стоить заметной резкости. Проверяется только замером на живой
   машине, поэтому здесь — переключатель, а не смена дефолта.

   Значения: "auto" (не трогаем порядок вообще, отдаём движку),
   "vp9", "h264" (текущий дефолт). Живёт в localStorage, применяется к
   СЛЕДУЮЩЕЙ демонстрации — порядок кодеков фиксируется на негоциации.
   Пульт — window.VoidCodec (см. ниже). */
const SCREEN_CODEC_KEY = "void:screen-codec";

function screenCodecPreference() {
    try {
        const v = localStorage.getItem(SCREEN_CODEC_KEY);
        return (v === "auto" || v === "vp9" || v === "h264") ? v : "h264";
    } catch (_) {
        return "h264";
    }
}

function preferH264Video(peer) {
    if (typeof RTCRtpSender === "undefined" || !RTCRtpSender.getCapabilities) return;
    const mode = screenCodecPreference();
    /* auto — сознательно НЕ вызываем setCodecPreferences: движок сам решает,
       и это третья точка замера наравне с h264/vp9. */
    if (mode === "auto") return;
    const caps = RTCRtpSender.getCapabilities("video");
    if (!caps || !Array.isArray(caps.codecs)) return;
    const isH264 = c => /H264/i.test(c.mimeType);
    const isVP9  = c => /VP9/i.test(c.mimeType);
    const first = mode === "vp9" ? isVP9 : isH264;
    const second = mode === "vp9" ? isH264 : isVP9;
    const preferred = [
        ...caps.codecs.filter(first),
        ...caps.codecs.filter(second),
        ...caps.codecs.filter(c => !first(c) && !second(c))
    ];
    /* Только трансиверы демки: у камеры свой порядок (H.264 → VP8, см.
       js/camera.js) — VP9 софтовый, а энкодеров камеры до 9 разом. */
    const mine = screenSenders.get(peer._userId) || [];
    for (const t of peer.getTransceivers()) {
        if (t.sender?.track?.kind !== "video") continue;
        if (!mine.includes(t.sender)) continue;
        if (typeof t.setCodecPreferences !== "function") continue;
        try {
            t.setCodecPreferences(preferred);
        } catch (err) {
            log.warn("rtc", "setCodecPreferences failed", { err: err?.message || String(err) });
        }
    }
}

/* Пульт для замера кодека из консоли. Диагностика, не пользовательская
   фича — поэтому без UI.

   VoidCodec.get()            — что стоит сейчас
   VoidCodec.set("vp9")       — переключить (перезапустить демку!)
   VoidCodec.report()         — что РЕАЛЬНО кодируется прямо сейчас

   report() отвечает на главный вопрос «почему мыло»: разрешение на выходе
   энкодера (а не то, что запрошено), fps, битрейт, кто кодирует
   (encoderImplementation — аппаратный VideoToolbox или программный) и
   qualityLimitationReason: "cpu" — энкодер не тянет, "bandwidth" — не тянет
   сеть, "none" — упёрлись не в них. */
window.VoidCodec = {
    get() { return screenCodecPreference(); },
    set(mode) {
        if (!["auto", "vp9", "h264"].includes(mode)) {
            console.warn('[VoidCodec] допустимо: "auto" | "vp9" | "h264"');
            return screenCodecPreference();
        }
        try { localStorage.setItem(SCREEN_CODEC_KEY, mode); } catch (_) {}
        console.info(`[VoidCodec] ${mode} — перезапусти демонстрацию, порядок кодеков берётся на негоциации`);
        return mode;
    },
    async report() {
        if (!peers || peers.size === 0) {
            console.info("[VoidCodec] нет активных пиров");
            return [];
        }
        const rows = [];
        for (const [userId, peer] of peers) {
            let stats;
            try { stats = await peer.getStats(); } catch (_) { continue; }
            stats.forEach(r => {
                if (r.type !== "outbound-rtp" || r.kind !== "video") return;
                const codec = r.codecId ? stats.get(r.codecId) : null;
                rows.push({
                    peer: userId,
                    codec: codec?.mimeType || "?",
                    encoder: r.encoderImplementation || "?",
                    out: `${r.frameWidth || "?"}×${r.frameHeight || "?"}`,
                    fps: Math.round(r.framesPerSecond || 0),
                    kbps: r.targetBitrate ? Math.round(r.targetBitrate / 1000) : "?",
                    qLim: r.qualityLimitationReason || "?",
                    scaleDown: r.qualityLimitationResolutionChanges ?? "?"
                });
            });
        }
        if (rows.length && console.table) console.table(rows);
        else console.info("[VoidCodec]", rows);
        return rows;
    }
};

/**
 * Поднять параметры encoder'а на screen-audio sender'е: целевой битрейт 192
 * kbps (по дефолту opus сидит на ~32 kbps voip), networkPriority="high"
 * чтобы при congestion'е звук не резался первым. Без этого даже стерео-захват
 * звучит так же зажато, как и узкополосный mono — кодек просто не выдаёт
 * больше bandwidth.
 */
async function applyScreenAudioParams(senders) {
    const audioSender = senders.find(s => s.track?.kind === "audio");
    if (!audioSender) return;
    try {
        const params = audioSender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        params.encodings[0].maxBitrate = 256000;
        params.encodings[0].networkPriority = "high";
        await audioSender.setParameters(params);
    } catch (err) {
        log.warn("rtc", "screen audio setParameters failed", { err: err?.message || String(err) });
    }
}

/* Во сколько раз даунскейлить кадр ПЕРЕД энкодером: реальное разрешение
   источника / целевое. Нужен, когда источник крупнее запрошенного (Retina-мак,
   4K-монитор при выбранном 720p): без него энкодер жмёт лишние пиксели в тот же
   битрейт и картинка расползается. Источник уже <= цели (обычный случай на
   Windows) → 1, поведение не меняется. */
/* Высота кадра для конкретного зрителя: выбранная цель демки, но не выше
   ступени автоподстройки этого зрителя (sender._adaptH, см. screenAdaptTick). */
function screenSenderHeight(sender) {
    let h = screenTargetHeight;
    if (sender?._adaptH) h = Math.min(h, sender._adaptH);
    if (sender?._bootH) h = Math.min(h, sender._bootH);
    return h;
}

/* ===== Холодный старт демки =====
   До демки по паре шёл только голос, и оценка канала (BWE) сидит на ~0.1-0.5
   Мбит. Полноразмерный ключевой кадр экрана в такой бюджет не лезет: энкодер
   отдаёт один кадр и 8-10 с молчит, пока оценка не подрастёт (журнал
   2026-11-10, оба старта демки на relay). Зритель всё это время смотрит в
   чёрное. Поэтому стартуем с SCREEN_BOOT_LEVELS[0] и каждый тик автоподстройки
   поднимаем до ступени, которую тянет availableOutgoingBitrate пары. Добрались
   до цели или прошло SCREEN_BOOT_MAX_MS — разгон окончен, дальше обычная
   автоподстройка. На хорошем канале первый тик (через ~0.3 с) сразу прыгает на
   полное разрешение. */
const SCREEN_BOOT_LEVELS = [360, 540, 720, 900, 1080];
const SCREEN_BOOT_NEED_BPS = { 540: 600_000, 720: 1_100_000, 900: 1_700_000, 1080: 2_400_000 };
const SCREEN_BOOT_MAX_MS = 20_000;

function markScreenBoot(senders) {
    if (labOverride("adapt") === "off") return;
    const v = senders.find(s => s.track?.kind === "video");
    if (v) v._bootH = SCREEN_BOOT_LEVELS[0];
}

function screenBootTick(userId, st, sender, stats, now) {
    if (!st.bootAt) st.bootAt = now;
    const top = sender._adaptH ? Math.min(screenTargetHeight, sender._adaptH) : screenTargetHeight;
    const avail = selectedCandidatePair(stats)?.availableOutgoingBitrate;
    let h = sender._bootH;
    if (now - st.bootAt >= SCREEN_BOOT_MAX_MS) {
        h = null;
    } else if (avail) {
        for (const lvl of SCREEN_BOOT_LEVELS) {
            if (lvl > h && avail >= SCREEN_BOOT_NEED_BPS[lvl]) h = lvl;
        }
    } else if (st.prev) {
        /* Движок не отдал оценку канала — поднимаемся по ступени за тик. */
        h = SCREEN_BOOT_LEVELS.find(l => l > h) || null;
    }
    if (h && h >= top) h = null;
    if (h === sender._bootH) return;
    log.info("rtc", "screen boot", {
        userId, from: sender._bootH, to: h || top,
        availKbps: avail ? Math.round(avail / 1000) : null
    });
    sender._bootH = h;
    applyScreenSenderParams(userId);
}

/* Переприменить параметры энкодера демки одному зрителю (через общую очередь). */
function applyScreenSenderParams(userId) {
    const peer = peers.get(userId);
    if (!peer) return;
    const senders = screenSenders.get(userId);
    enqueueScreenParams(() => peer._isRelay
        ? applyRelayBitrateLimits(peer)
        : applyDirectScreenVideoParams(senders || [], screenTargetHeight, screenTargetFps));
}

function screenDownscaleFactor(track, targetHeight) {
    const srcH = track?.getSettings?.().height || 0;
    if (!srcH || !targetHeight || srcH <= targetHeight) return 1;
    return Math.round((srcH / targetHeight) * 1000) / 1000;
}

/* Потолок битрейта по картинке, которую энкодер реально получает: пиксели
   после даунскейла × fps захвата × SCREEN_BITS_PER_PIXEL. 1080p60 → 11.2M (как
   раньше), 720p60 → 5M, мак 1440×932@30 → 3.6M. Раньше 1080-таблица давала маку
   8M на relay: переключение рабочих столов выстреливало 6-7 Mbps, у зрителя в
   России буфер рос до 250 мс (журнал 2026-11-01). */
const SCREEN_BITS_PER_PIXEL = 0.09;

function screenBitrateCeiling(sender) {
    const st = sender?.track?.getSettings?.() || {};
    const scale = screenDownscaleFactor(sender?.track, screenSenderHeight(sender));
    const w = (st.width || 1920) / scale;
    const h = (st.height || 1080) / scale;
    const fps = Math.min(screenTargetFps, st.frameRate || screenTargetFps);
    const bps = Math.round(w * h * fps * SCREEN_BITS_PER_PIXEL);
    return Math.max(1_500_000, Math.min(11_200_000, bps));
}

/* Программный энкодер (sender._swEncoder, ставит автоподстройка) — режим
   «держать плавность»: разрешение снижает наша лестница, а libwebrtc не режет
   кадры. В balanced у OpenH264 ограничение fps, наложенное на низком стартовом
   BWE, не снималось никогда (qp 26 между порогами quality scaler'а) → вечные
   ~30 fps при свободном канале. HW-энкодеры остаются на balanced. */
function screenDegradation(sender) {
    return labOverride("degradation") || (sender?._swEncoder ? "maintain-framerate" : "balanced");
}

/* Число зрителей активной демки = сколько пиров сейчас получают screen-video.
   На это число делится SCREEN_UPLOAD_BUDGET в обоих video-сеттерах. max(1,…)
   защищает от деления на ноль (демка без пиров — теоретически, no-op). */
function screenViewerCount() {
    return Math.max(1, screenSenders.size);
}

/* Пересчитать video-битрейт демки на ВСЕХ пирах под текущее число зрителей.
   Зовётся при старте демки и при изменении состава во время трансляции:
   новый зритель вошёл → всем чуть меньше; зритель ушёл → оставшимся больше.
   Идёт единым пасом (а не по одному пиру в цикле addTrack), чтобы избежать
   гонки setParameters, когда ранние пиры получили битрейт под неполный счёт.
   На стороне зрителя (не шарит) screenSenders пуст → безопасный no-op. */
/* Все setParameters демки идут ОДНОЙ очередью: два параллельных вызова на
   одном sender'е конфликтуют (второй падает и уходит в упрощённый заход
   лесенки без degradationPreference). Источники вызовов: старт демки, вход/
   выход зрителя, классификация relay, автоподстройка, dev-журнал. */
let _screenParamsQueue = Promise.resolve();

function enqueueScreenParams(job) {
    _screenParamsQueue = _screenParamsQueue.then(job, job);
    return _screenParamsQueue;
}

function reapplyScreenVideoBudget() {
    return enqueueScreenParams(applyScreenVideoBudgetNow);
}

function applyScreenVideoBudgetNow() {
    if (!screenStream?.active || screenSenders.size === 0) return Promise.resolve();
    const jobs = [];
    for (const [userId, senders] of screenSenders) {
        const peer = peers.get(userId);
        if (!peer) continue;
        if (peer._isRelay) jobs.push(applyRelayBitrateLimits(peer));
        else jobs.push(applyDirectScreenVideoParams(senders, screenTargetHeight, screenTargetFps));
    }
    return Promise.all(jobs);
}

/**
 * Поднять потолок битрейта video-encoder'а для direct-screen sender'а и
 * жёстко закрепить maxFramerate. По дефолту libwebrtc держит ~2-2.5 Mbps
 * на 1080p даже когда сеть свободна — на быстром скролле / видео это
 * выдаёт пиксельные блоки. Цифры подобраны под P2P (LAN/обычный upload):
 *
 *   480p30/60   → 1.5 / 2.4 Mbps
 *   720p30/60   → 3.5 / 5.6 Mbps
 *   1080p30/60  → 7.0 / 11.2 Mbps
 *
 * networkPriority="high" — при congestion'е video не уйдёт ниже mic.
 * maxFramerate — иначе encoder сам решает резать ли fps; на 60fps это
 * частая причина «реальных 30fps» при ideal:60 в constraints.
 *
 * degradationPreference="balanced" — ЗОЛОТАЯ СЕРЕДИНА (осознанный финальный
 * выбор, НЕ флип-флопить). Три варианта и почему именно balanced:
 *   - "maintain-resolution": держит 1080p, режет fps → 5-10 fps под нагрузкой.
 *     Это и были лаги. ОТКЛОНЕНО.
 *   - "maintain-framerate": держит fps, режет разрешение → может упасть до 360p
 *     ради 60fps. «Фпс любой ценой» — не хотим. ОТКЛОНЕНО.
 *   - "balanced": Chromium роняет И fps, И разрешение плавно/пропорционально →
 *     оба адекватны (напр. 900p@45, а не 1080p@5 или 360p@60). ВЫБРАНО.
 * На чистом direct деградации НЕТ вообще (qLim=none) → честные 1080p60. Все три
 * варианта на direct дают 60 — degradationPreference важен ТОЛЬКО под congestion.
 * fps контента это не повышает: фильм 24-30fps так и идёт 30 (дубликаты слать
 * незачем), 60 — на 60fps-источнике (игра/60p). См. W3C MST § degradationPreference.
 *
 * Старт-битрейт (выход из cold-start BWE) — через SDP-патч
 * patchVideoStartBitrate (x-google-start-bitrate / -min-bitrate / -max-bitrate).
 * Не используем encoding.minBitrate: оно нестандарт, Chromium 148 (Edge 148)
 * считает поле read-only и валит весь setParameters → degradationPreference
 * тоже не применяется. SDP-патч надёжнее и работает на всех Chromium-based.
 *
 * Defensive fallback: degradationPreference на корне params — в некоторых
 * версиях Chromium тоже read-only. Если первый setParameters упал — пробуем
 * без degradationPreference, чтобы хотя бы maxBitrate/maxFramerate
 * применились.
 */
async function applyDirectScreenVideoParams(senders, height, fps) {
    const videoSender = senders.find(s => s.track?.kind === "video");
    if (!videoSender) return;
    const ceiling = screenBitrateCeiling(videoSender);
    /* Делим бюджет аплоада на число зрителей: при 1-4 потолок качества не
       достигает лимита (min берёт ceiling → полное 1080p), при многих зрителях
       — режем, чтобы суммарный аплоад шарера держался около SCREEN_UPLOAD_BUDGET. */
    const viewers = screenViewerCount();
    const maxBitrate = labOverride("bitrate") || Math.min(ceiling, Math.round(SCREEN_UPLOAD_BUDGET / viewers));
    const downscale = screenDownscaleFactor(videoSender.track, screenSenderHeight(videoSender));

    const apply = async (withDegradation, withDownscale) => {
        const params = videoSender.getParameters();
        if (!params.encodings || !params.encodings.length) params.encodings = [{}];
        const enc = params.encodings[0];
        enc.maxBitrate = maxBitrate;
        enc.maxFramerate = fps;
        if (withDownscale) enc.scaleResolutionDownBy = downscale;
        enc.networkPriority = "high";
        if (withDegradation) params.degradationPreference = screenDegradation(videoSender);
        await videoSender.setParameters(params);
    };

    /* Три захода, от полного к самому переносимому. setParameters — операция
       «всё или ничего»: одно поле, которого движок не знает, роняет ВЕСЬ вызов,
       и битрейт остаётся дефолтным. degradationPreference и
       scaleResolutionDownBy как раз из таких: WebKit принимает их не во всех
       версиях, и на маке в Safari прежняя двухступенчатая лесенка обрывалась
       на втором шаге — демка уезжала на дефолтные ~руки-вверх настройки
       энкодера. maxBitrate/maxFramerate поддержаны везде, поэтому последний
       заход почти наверняка проходит. */
    try {
        await apply(true, true);
        log.info("rtc", "direct screen video bitrate set", { height, fps, viewers, maxBitrate, downscale });
    } catch (err1) {
        try {
            await apply(false, true);
            log.info("rtc", "direct screen video bitrate set (no degradation pref)", { height, fps, viewers, maxBitrate, downscale });
        } catch (err2) {
            try {
                await apply(false, false);
                log.info("rtc", "direct screen video bitrate set (bitrate only)", { height, fps, viewers, maxBitrate });
            } catch (err3) {
                log.warn("rtc", "direct screen video setParameters failed", { err: err3?.message || String(err3) });
            }
        }
    }
}

function stopScreenShare() {
    for (const [userId, senders] of screenSenders) {
        const peer = peers.get(userId);
        if (peer) {
            for (const sender of senders) peer.removeTrack(sender);
        }
    }
    screenSenders.clear();
    /* Снимаем onended ДО остановки треков: это сигнал «демку прекратили
       снаружи», а мы прекращаем её сами. Иначе останов проходит дважды —
       со вторым broadcast'ом и вторым звуком. */
    screenStream?.getVideoTracks?.().forEach(t => { t.onended = null; });
    screenStream?.getTracks().forEach(t => t.stop());
    screenStream = null;
    /* Останавливаем нативный loopback-захват (no-op если не desktop / не шёл). */
    stopNativeScreenAudio();
    screenTargetHeight = 1080;
    screenTargetFps = 30;
    stopScreenAdapt();
    window.VoidCam?.reapplyAll();
    emitScreencastActive(false);
    labEvent("screen-stop", {});
}

/* ===== Автоподстройка демки (вместо ручного выбора качества) =====

   Цель всегда 1080p60. Если энкодер не успевает (процессор) или упирается в
   канал/потолок битрейта, libwebrtc для экранного контента режет КАДРЫ, а не
   разрешение — журнал демки ловил 1080p@8 у программного OpenH264. Поэтому
   разрешение снижаем сами, ступенями, отдельно для каждого зрителя (в mesh
   у каждого свой энкодер): 1080 → 900 → 720 → 540. Вверх — только после
   долгого запаса, а если после подъёма снова тяжело — подъём блокируется.

   Оценка раз в ADAPT_TICK_MS по outbound-rtp: fps энкодера против того, что
   отдаёт захват (media-source). Статичный экран (захват < 8 fps) не судим —
   там малый fps нормален. Программный энкодер (OpenH264/libvpx или
   powerEfficientEncoder=false) сразу стартует с ADAPT_SW_START_LEVEL. */
const ADAPT_TICK_MS = 2000;
const ADAPT_LEVELS = [1080, 900, 720, 540];
const ADAPT_SW_START_LEVEL = 2;   // 720p
const ADAPT_DOWN_AFTER = 2;       // тиков подряд «тяжело» → шаг вниз (4 с)
const ADAPT_UP_AFTER = 8;         // тиков подряд «с запасом» → шаг вверх (16 с)
const ADAPT_UP_BLOCK_MS = 60_000; // подъём не удержался → не пробуем минуту
let _adaptTimer = null;
let _adaptBootTimer = null;
const _adaptState = new Map();    // userId → { level, prev, bad, good, ... }

function startScreenAdapt() {
    stopScreenAdapt();
    _adaptTimer = setInterval(screenAdaptTick, ADAPT_TICK_MS);
    /* Первый тик почти сразу: на хорошем канале разгон (screenBootTick) тут же
       снимает стартовое малое разрешение, не дожидаясь ADAPT_TICK_MS. */
    _adaptBootTimer = setTimeout(screenAdaptTick, 300);
}

function stopScreenAdapt() {
    if (_adaptTimer) clearInterval(_adaptTimer);
    _adaptTimer = null;
    clearTimeout(_adaptBootTimer);
    _adaptBootTimer = null;
    _adaptState.clear();
}

/* outbound-rtp + media-source одного конкретного трека из снимка getStats.
   До камер видео-отправка в peer'е была одна (демка), и брали «любой video».
   Связка: media-source.trackIdentifier === track.id ← outbound.mediaSourceId.
   Движок без mediaSourceId (старый WebKit) — прежний «любой video», если он
   в снимке единственный. */
function senderVideoStats(stats, track) {
    let src = null;
    const outs = [];
    stats.forEach(r => {
        if (r.type === "media-source" && r.kind === "video" && track && r.trackIdentifier === track.id) src = r;
        else if (r.type === "outbound-rtp" && r.kind === "video") outs.push(r);
    });
    let out = src ? outs.find(o => o.mediaSourceId === src.id) || null : null;
    if (!out && outs.length === 1 && !outs[0].mediaSourceId) out = outs[0];
    return { out, src };
}

function isSoftwareEncoder(out) {
    if (out.powerEfficientEncoder === false) return true;
    return /OpenH264|libvpx|libaom|SVT/i.test(out.encoderImplementation || "");
}

async function screenAdaptTick() {
    if (!screenStream?.active) return;
    if (labOverride("adapt") === "off") return;
    for (const [userId, senders] of screenSenders) {
        const sender = senders.find(s => s.track?.kind === "video");
        const peer = peers.get(userId);
        if (!sender || !peer) continue;
        let st = _adaptState.get(userId);
        if (!st || st.sender !== sender) {
            st = { sender, level: 0, prev: null, bad: 0, good: 0, swChecked: false, upAt: 0, upBlockedUntil: 0, stuck: 0, resetAt: 0 };
            _adaptState.set(userId, st);
        }
        let stats;
        try {
            /* Пара кандидатов (availableOutgoingBitrate) нужна только разгону;
               sender.getStats её отдаёт не везде — тогда спрашиваем peer. */
            stats = sender._bootH ? await peer.getStats() : await sender.getStats();
        } catch (_) { continue; }
        /* Рядом с демкой в снимке peer'а может быть камера — берём строго
           outbound-rtp трека демки. */
        const { out, src } = senderVideoStats(stats, sender.track);
        const now = performance.now();
        if (sender._bootH) screenBootTick(userId, st, sender, stats, now);
        if (!out) continue;
        const prev = st.prev;
        st.prev = { now, frames: out.framesEncoded || 0, bytes: out.bytesSent || 0 };
        if (!prev) continue;

        if (!st.swChecked && (out.encoderImplementation || out.powerEfficientEncoder != null)) {
            st.swChecked = true;
            if (isSoftwareEncoder(out)) {
                sender._swEncoder = true;
                setScreenAdaptLevel(userId, st, Math.max(st.level, ADAPT_SW_START_LEVEL), "software-encoder", out);
                continue;
            }
        }

        const dt = (now - prev.now) / 1000;
        const encFps = (st.prev.frames - prev.frames) / dt;
        const sendBps = (st.prev.bytes - prev.bytes) * 8 / dt;
        const srcFps = src?.framesPerSecond ?? encFps;
        const captureFps = Math.min(screenTargetFps, sender.track?.getSettings?.().frameRate || screenTargetFps);
        /* "bandwidth" бывает двух сортов. Настоящий — энкодер упёрся в цель
           BWE/потолка: шлёт почти столько, сколько разрешено. Ложный — внутреннее
           ограничение libwebrtc осталось от старой низкой оценки канала: цель
           уже мегабиты, а отправка крохи (журнал: tgt 4-5M, факт 0.2-3M, fps 30).
           Ложный разрешение не лечит — его снимаем сменой degradationPreference. */
        const target = out.targetBitrate;
        const bwReal = out.qualityLimitationReason === "bandwidth"
            && (!target || sendBps >= target * 0.7);
        if (out.qualityLimitationReason === "bandwidth" && !bwReal && target > 1_000_000
            && srcFps < captureFps * 0.6) {
            if (++st.stuck >= 3 && now - st.resetAt > 30_000) {
                st.stuck = 0;
                st.resetAt = now;
                resetScreenRestriction(userId, sender, { srcFps, captureFps, sendBps, target });
            }
        } else st.stuck = 0;

        const want = Math.min(srcFps, screenTargetFps);
        if (want < 8) { st.bad = 0; st.good = 0; continue; }
        const limited = out.qualityLimitationReason === "cpu" || bwReal;
        /* Нейтральный замер (лёгкий провал fps без лимита) серию «с запасом» не
           обнуляет — иначе дрожание захвата не дало бы подняться никогда. */
        if (limited && encFps < want * 0.8) { st.bad++; st.good = 0; }
        else if (!limited && encFps >= want * 0.85) { st.good++; st.bad = 0; }
        else st.bad = 0;

        if (st.bad >= ADAPT_DOWN_AFTER && st.level < ADAPT_LEVELS.length - 1) {
            /* Только что поднимались и снова тяжело — эта ступень не тянется. */
            if (st.upAt && now - st.upAt < 20_000) st.upBlockedUntil = now + ADAPT_UP_BLOCK_MS;
            setScreenAdaptLevel(userId, st, st.level + 1, out.qualityLimitationReason, out, encFps, srcFps);
        } else if (st.good >= ADAPT_UP_AFTER && st.level > 0 && now >= st.upBlockedUntil) {
            st.upAt = now;
            setScreenAdaptLevel(userId, st, st.level - 1, "headroom", out, encFps, srcFps);
        }
    }
}

/* Сбросить накопленные ограничения libwebrtc: смена degradationPreference
   очищает restrictions адаптера. Туда и обратно — режим остаётся прежним. */
function resetScreenRestriction(userId, sender, info) {
    log.info("rtc", "screen adapt reset", {
        userId, srcFps: Math.round(info.srcFps), captureFps: info.captureFps,
        sendKbps: Math.round(info.sendBps / 1000), targetKbps: Math.round(info.target / 1000)
    });
    enqueueScreenParams(async () => {
        const want = screenDegradation(sender);
        const alt = want === "maintain-framerate" ? "balanced" : "maintain-framerate";
        for (const pref of [alt, want]) {
            try {
                const params = sender.getParameters();
                params.degradationPreference = pref;
                await sender.setParameters(params);
            } catch (err) {
                log.debug("rtc", "screen adapt reset rejected", { err: err?.message || String(err) });
                return;
            }
        }
    });
}

function setScreenAdaptLevel(userId, st, level, reason, out, encFps, srcFps) {
    const from = ADAPT_LEVELS[st.level];
    st.level = level;
    st.bad = 0;
    st.good = 0;
    st.sender._adaptH = ADAPT_LEVELS[level];
    log.info("rtc", "screen adapt", {
        userId, from, to: ADAPT_LEVELS[level], reason,
        encFps: encFps != null ? Math.round(encFps) : null,
        srcFps: srcFps != null ? Math.round(srcFps) : null,
        encoder: out?.encoderImplementation || null
    });
    applyScreenSenderParams(userId);
}

/* Переключатель в панели журнала поменялся посреди демки: дотянуть захват
   (fps), подсказку контента и параметры энкодера на всех зрителях. Кодек и
   источник так не меняются — они берутся при следующем запуске демки. */
function labReapplyScreen() {
    return enqueueScreenParams(labReapplyScreenNow);
}

async function labReapplyScreenNow() {
    if (!screenStream?.active) return;
    const track = screenStream.getVideoTracks()[0];
    const fps = labOverride("fps") || screenChosenFps;
    if (track && fps !== screenTargetFps) {
        screenTargetFps = fps;
        try {
            await track.applyConstraints({
                width: { max: screenWidthFor(screenTargetHeight) },
                height: { max: screenTargetHeight },
                frameRate: { max: fps }
            });
        } catch (err) {
            log.debug("rtc", "lab applyConstraints rejected", { err: err?.message || String(err) });
        }
    }
    const hint = labOverride("hint") || "detail";
    if (track && track.contentHint !== hint) {
        try { track.contentHint = hint; } catch (_) {}
    }
    await applyScreenVideoBudgetNow();
}

/* ===== DEV: peer-HUD (включается из dev-меню «оверлей статистики») =====
   Живой per-peer замер для отладки. По каждому пиру: conn=direct/RELAY (relay =
   потолок ~3 Мбит через 1-vCPU VPS), rtt; для голоса — kbps + loss%; для демки —
   разрешение@fps + kbps + qLim + loss%. Доступ только в dev-режиме (кнопка в
   настройках видна лишь при активном devMode). */
let _hudTimer = null;
const _hudPrev = new Map(); // userId → { vbytes, abytes, ts }

async function _collectPeerHud() {
    if (!peers || peers.size === 0) return null;
    const now = performance.now();
    const lines = [];
    for (const [userId, peer] of peers) {
        let stats;
        try { stats = await peer.getStats(); } catch (_) { continue; }
        let aout = null, arin = null;
        stats.forEach(r => {
            if (r.type === "outbound-rtp" && r.kind === "audio" && r.mediaSourceId
                && peer._micSender?.track && stats.get(r.mediaSourceId)?.trackIdentifier === peer._micSender.track.id) aout = r;
            else if (r.type === "outbound-rtp" && r.kind === "audio" && !aout) aout = r;
            else if (r.type === "remote-inbound-rtp" && r.kind === "audio") arin = r;
        });
        /* Демка и камера — отдельные outbound'ы одного peer'а. */
        const scrTrack = (screenSenders.get(userId) || []).find(s => s.track?.kind === "video")?.track;
        const vout = scrTrack ? senderVideoStats(stats, scrTrack).out : null;
        const camTrack = window.VoidCam?.localTrack?.();
        const cout = camTrack ? senderVideoStats(stats, camTrack).out : null;
        let vrin = null;
        stats.forEach(r => { if (vout && r.type === "remote-inbound-rtp" && r.localId === vout.id) vrin = r; });
        const pair = selectedCandidatePair(stats);
        const lc = pair && stats.get(pair.localCandidateId);
        const rc = pair && stats.get(pair.remoteCandidateId);
        const conn = (lc?.candidateType === "relay" || rc?.candidateType === "relay") ? "RELAY⚠" : "direct";
        const proto = (lc?.protocol || rc?.protocol || "?").toUpperCase();
        const rtt = pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000)
                  : (arin?.roundTripTime != null ? Math.round(arin.roundTripTime * 1000) : "?");
        const prev = _hudPrev.get(userId) || { vbytes: 0, abytes: 0, ts: 0 };
        const dt = prev.ts ? (now - prev.ts) / 1000 : 0;
        const nick = (typeof nicknameMap !== "undefined" && nicknameMap.get?.(userId)) || String(userId).slice(0, 8);
        let line = `${nick}  ${conn} ${proto}  rtt=${rtt}ms`;
        if (aout) {
            const kbps = dt ? Math.round(((aout.bytesSent - prev.abytes) * 8) / 1000 / dt) : 0;
            const loss = arin?.fractionLost != null ? (arin.fractionLost * 100).toFixed(1) : "?";
            line += `\n   voice: ${kbps}kbps loss=${loss}%`;
        }
        if (vout) {
            const kbps = dt ? Math.round(((vout.bytesSent - prev.vbytes) * 8) / 1000 / dt) : 0;
            const loss = vrin?.fractionLost != null ? (vrin.fractionLost * 100).toFixed(1) : "?";
            /* encoderImplementation — главный маркер «почему мыло»: HW-энкодер
               (MediaFoundation/VideoToolbox) против software (OpenH264/libvpx),
               который на 1080p упирается в CPU и роняет разрешение. */
            line += `\n   screen: ${vout.frameWidth || 0}x${vout.frameHeight || 0}@${Math.round(vout.framesPerSecond || 0)} ${kbps}kbps qLim=${vout.qualityLimitationReason || "?"} loss=${loss}%`;
            line += `\n   enc: ${vout.encoderImplementation || "?"}`;
        }
        if (cout) {
            const kbps = dt ? Math.round(((cout.bytesSent - (prev.cbytes || 0)) * 8) / 1000 / dt) : 0;
            const tier = window.VoidCam?.tierInfo?.(userId);
            line += `\n   cam: ${cout.frameWidth || 0}x${cout.frameHeight || 0}@${Math.round(cout.framesPerSecond || 0)} ${kbps}kbps ${tier?.id || "?"} qLim=${cout.qualityLimitationReason || "?"} enc=${cout.encoderImplementation || "?"}`;
        }
        _hudPrev.set(userId, { vbytes: vout?.bytesSent || 0, abytes: aout?.bytesSent || 0, cbytes: cout?.bytesSent || 0, ts: now });
        lines.push(line);
    }
    return lines.length ? lines.join("\n") : null;
}

function toggleDebugHud() {
    if (_hudTimer) {
        clearInterval(_hudTimer);
        _hudTimer = null;
        _hudPrev.clear();
        document.getElementById("__scDebug")?.remove();
        return;
    }
    const el = document.createElement("div");
    el.id = "__scDebug";
    el.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;" +
        "background:rgba(0,0,0,.85);color:#7CFC00;font:11px/1.5 monospace;" +
        "padding:8px 10px;border-radius:4px;pointer-events:none;white-space:pre;max-width:62ch;";
    el.textContent = "peer-hud: запуск…";
    document.body.appendChild(el);
    _hudPrev.clear();
    _hudTimer = setInterval(async () => {
        el.textContent = (await _collectPeerHud()) || "peer-hud: нет активных пиров (нужна комната)";
    }, 1000);
}

/* Диагностический отчёт для кнопки «скопировать диагностику» (dev-настройки). */
async function collectDiagReport() {
    const report = {
        version: window.VoidVersion || null,
        platform: window.VoidPlatform || "web",
        ua: navigator.userAgent,
        room: (typeof currentRoomCode !== "undefined") ? currentRoomCode : null,
        forceRelay: !!forceRelay,
        ts: new Date().toISOString(),
        peers: []
    };
    if (peers) {
        for (const [userId, peer] of peers) {
            let stats;
            try { stats = await peer.getStats(); } catch (_) { continue; }
            let pair = null;
            stats.forEach(r => {
                if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r;
            });
            const scrTrack = (screenSenders.get(userId) || []).find(s => s.track?.kind === "video")?.track;
            const vout = scrTrack ? senderVideoStats(stats, scrTrack).out : null;
            const lc = pair && stats.get(pair.localCandidateId);
            const rc = pair && stats.get(pair.remoteCandidateId);
            report.peers.push({
                userId,
                nick: (typeof nicknameMap !== "undefined" && nicknameMap.get?.(userId)) || null,
                conn: (lc?.candidateType === "relay" || rc?.candidateType === "relay") ? "relay" : (pair ? "direct" : "n/a"),
                proto: lc?.protocol || null,
                rttMs: pair?.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null,
                iceState: peer.iceConnectionState,
                recoveryPhase: peer._recoveryPhase,
                relay: !!peer._isRelay,
                encoder: vout?.encoderImplementation || null,
                screen: vout ? `${vout.frameWidth}x${vout.frameHeight}@${Math.round(vout.framesPerSecond || 0)}` : null
            });
        }
    }
    return report;
}

/* Force-relay: пересобираем активные peer'ы, чтобы новый iceTransportPolicy
   применился (он читается в createPeer при создании peer'а). */
function setForceRelay(on) {
    forceRelay = !!on;
    if (on) forceDirect = false;
    rebuildAllPeers();
}

/* Путь медиа для dev-журнала: "auto" | "relay" | "direct". */
function setForcePath(mode) {
    forceRelay = mode === "relay";
    forceDirect = mode === "direct";
    rebuildAllPeers();
}

/* Обход по СНИМКУ ключей: rebuildPeer удаляет userId из peers и тут же
   кладёт обратно, а живой итератор Map заново посещает добавленный ключ —
   цикл по peers.keys() крутился бесконечно, пока Chromium не упирался в
   лимит 500 RTCPeerConnection («Cannot create so many PeerConnections»). */
function rebuildAllPeers() {
    if (!peers) return;
    for (const userId of [...peers.keys()]) rebuildPeer(userId);
}

/* Экспорт для dev-настроек (settings.js). HUD включается ТОЛЬКО из dev-меню
   (кнопка «оверлей статистики») — хоткея нет. Вызовы гейтятся devMode в UI. */
if (typeof window !== "undefined") {
    window.__voidToggleHud = toggleDebugHud;
    window.__voidCollectDiag = collectDiagReport;
    window.__voidSetForceRelay = setForceRelay;
    window.__voidSetForcePath = setForcePath;
    window.__voidLabReapply = labReapplyScreen;
}

/**
 * RTT до пира в миллисекундах. Использует данные, которые WebRTC уже считает
 * по STUN keepalive / RTCP — никаких дополнительных пакетов и нагрузки на сервер.
 * Возвращает null если пир ещё не соединён или статистика недоступна.
 */
const _pingCache = new Map(); // userId → { value, ts }
const _PING_CACHE_TTL = 1500;

async function getPeerPing(userId) {
    const peer = peers.get(userId);
    if (!peer) return null;

    const cached = _pingCache.get(userId);
    if (cached && Date.now() - cached.ts < _PING_CACHE_TTL) return cached.value;

    try {
        const stats = await peer.getStats();
        let nominated = null;
        let fallback = null;

        stats.forEach(report => {
            if (report.type !== "candidate-pair") return;
            if (report.state !== "succeeded") return;
            if (typeof report.currentRoundTripTime !== "number") return;

            const ms = Math.round(report.currentRoundTripTime * 1000);
            if (report.nominated) nominated = ms;
            else if (fallback == null) fallback = ms;
        });

        const value = nominated ?? fallback;
        _pingCache.set(userId, { value, ts: Date.now() });
        return value;
    } catch {
        return null;
    }
}

/* ========= DUMP STATS (L5) =========
 *
 * Диагностический хелпер: собирает getStats со ВСЕХ активных peer'ов и
 * выводит таблицу в консоль. Юзер пишет «лагает / нет звука» — говоришь
 * ему «открой консоль, набери log.dumpStats()», получаешь по каждому
 * peer'у строку с RTT, jitter, packets-lost, bytesSent/Received.
 *
 * Биндим в window.log.dumpStats после первого createPeer, чтобы не делать
 * это на каждый звонок. log.js загружается раньше webrtc.js — window.log
 * гарантированно есть.
 */
async function dumpPeerStats() {
    if (!peers.size) {
        console.info("[stats] no active peers");
        return [];
    }
    const rows = [];
    for (const [userId, peer] of peers) {
        const row = {
            userId,
            state: peer.connectionState,
            ice: peer.iceConnectionState,
            sig: peer.signalingState
        };
        try {
            const stats = await peer.getStats();
            stats.forEach(r => {
                if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") {
                    row.rtt_ms = Math.round((r.currentRoundTripTime || 0) * 1000);
                    row.sent_kb = Math.round((r.bytesSent || 0) / 1024);
                    row.recv_kb = Math.round((r.bytesReceived || 0) / 1024);
                }
                if (r.type === "inbound-rtp" && r.kind === "audio") {
                    row.in_jitter_ms = Math.round((r.jitter || 0) * 1000);
                    row.in_lost = r.packetsLost || 0;
                    row.in_packets = r.packetsReceived || 0;
                }
                if (r.type === "outbound-rtp" && r.kind === "audio") {
                    row.out_packets = r.packetsSent || 0;
                    row.out_retrans = r.retransmittedPacketsSent || 0;
                }
            });
        } catch (err) {
            row.error = err?.message || String(err);
        }
        rows.push(row);
    }
    console.table(rows);
    return rows;
}

if (typeof window !== "undefined" && window.log) {
    window.log.dumpStats = dumpPeerStats;
    window.log.bugReport = bugReport;
}

/**
 * One-liner для багрепортов: собирает всё, что нужно мне для диагностики, в
 * один JSON. Юзер делает `copy(await log.bugReport())` → пастит сообщение.
 * Внутри:
 *   - history: ring buffer log'а (последние 300 записей)
 *   - peers: getStats по каждому активному peer'у
 *   - окружение: версия, URL, userAgent, viewport, online-status
 *   - идентификаторы текущей сессии: room code + clientId
 */
async function bugReport() {
    const peerStats = peers.size ? await dumpPeerStats() : [];
    const history = window.log?.dump?.() || [];
    const report = {
        ts: new Date().toISOString(),
        version: window.VoidVersion || "unknown",
        url: location.href,
        userAgent: navigator.userAgent,
        viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
        online: navigator.onLine,
        room: typeof currentRoomCode !== "undefined" ? currentRoomCode : null,
        userId: typeof clientId !== "undefined" ? clientId : null,
        peerCount: peers.size,
        peers: peerStats,
        history
    };
    log.info("boot", "bug report generated", {
        entries: history.length, peers: peerStats.length
    });
    return JSON.stringify(report, null, 2);
}

/* ========= CONNECTIVITY REPORT =========
 *
 * Сообщаем серверу, КАК собралось peer-соединение — напрямую (host/srflx/prflx)
 * или через relay (TURN). Сервер копит счётчики, админка показывает воронку
 * direct/relay/failed. По этим реальным цифрам потом и решается вопрос — стоит
 * ли вообще поднимать TURN. Никаких лишних пакетов: читаем ту же статистику,
 * что WebRTC уже считает по STUN/RTCP.
 */

/**
 * Определить тип установленного соединения по активной паре кандидатов.
 * Возвращает "relay" если ХОТЯ БЫ одна сторона (локальная или удалённая)
 * сидит на TURN, "direct" если обе пробились напрямую, null — если статистику
 * прочитать не удалось (тогда отчёт не шлём, чтобы не врать в цифрах).
 */
/* Активная candidate-pair из снимка getStats.
   Раньше брали ТОЛЬКО пару с `nominated`. Флаг проставляется не в тот же
   момент, что событие `connected`, и заполняется браузерами по-разному —
   если номинированной пары в снимке ещё нет, отчёт direct/relay не уходил
   ВООБЩЕ (Firefox давал 43% всех записей failure-лога). Плюс номинированных
   пар бывает НЕСКОЛЬКО (журнал 2026-11-10: три nominated, байты шли по одной) —
   peer-HUD брал первую попавшуюся и рисовал «direct UDP» на relay-звонке.
   Порядок: transport.selectedCandidatePairId → самая нагруженная nominated →
   любая succeeded → самая нагруженная вообще (WebKit держит активную пару без
   nominated и не всегда в "succeeded" — тогда по ней хотя бы идут байты). */
function selectedCandidatePair(stats) {
    let nominated = null;
    let succeeded = null;
    let busiest = null;
    let selectedId = null;
    const load = r => (r.bytesReceived || 0) + (r.bytesSent || 0);
    stats.forEach(report => {
        if (report.type === "transport" && report.selectedCandidatePairId && !selectedId) {
            selectedId = report.selectedCandidatePairId;
        }
        if (report.type !== "candidate-pair") return;
        if (load(report) > 0 && (!busiest || load(report) > load(busiest))) busiest = report;
        if (report.state !== "succeeded") return;
        if (report.nominated && (!nominated || load(report) > load(nominated))) nominated = report;
        if (!succeeded) succeeded = report;
    });
    return (selectedId && stats.get(selectedId)) || nominated || succeeded || busiest || null;
}

async function classifyConnection(peer) {
    try {
        const stats = await peer.getStats();
        const pair = selectedCandidatePair(stats);
        if (!pair) return null;

        const local = stats.get(pair.localCandidateId);
        const remote = stats.get(pair.remoteCandidateId);
        if (!local && !remote) return null;

        const isRelay = c => c && c.candidateType === "relay";
        if (!isRelay(local) && !isRelay(remote)) return { result: "direct", via: null };
        /* Чем МЫ дошли до TURN: udp / tcp / tls. Известно только стороне, у
           которой relay-кандидат свой (relayProtocol); если relay только у пира —
           его путь он отчитает сам. Нужно, чтобы видеть, сколько людей держится
           на TCP/TLS-запасных путях (VPN без UDP, прокси только-443). */
        const via = isRelay(local) ? (local.relayProtocol || null) : null;
        return { result: "relay", via };
    } catch {
        return null;
    }
}

/** Кап уникальных ICE-ошибок на peer (см. onicecandidateerror в createPeer). */
const ICE_ERR_CAP = 6;

/**
 * Peer ушёл в "failed" — шлём отчёт вместе с диагностическим слепком, чтобы в
 * админке было видно не только «5% не собрались», но и ПОЧЕМУ: TURN не выдал
 * relay-кандидатов / UDP заблокирован / creds отвергнуты / remote-кандидаты не
 * доехали вовсе.
 *
 * Порядок важен. Синхронную часть снимаем ПЕРВОЙ: сразу после этого вызова
 * recovery state machine может закрыть peer (rebuildPeer), и getStats отвалится.
 * Поэтому stats-часть — best-effort в try/catch, а сам отчёт уходит в любом
 * случае: счётчик iceFailed терять нельзя.
 *
 * Приватность: из статистики берём только ТИПЫ кандидатов и их количество.
 * Никаких адресов/портов — ни своих, ни пира.
 */
async function reportFailure(peer) {
    const userId = peer._userId;

    /* Дедуп на сессию: один сломанный peer пересобирается несколько раз, и без
       этого счётчика каждая пересборка слала отдельный «провал» — счётчик
       failed мерил попытки, а не сломанные соединения. Отчёт уходит с первой
       попытки, номер попытки едет в diag.attempt. */
    let fails = peerFailReports.get(userId);
    if (!fails) {
        fails = { count: 0 };
        peerFailReports.set(userId, fails);
    }
    fails.count += 1;
    if (fails.count > 1) {
        log.debug("rtc", "failure already reported for peer, skipping", {
            userId, attempt: fails.count
        });
        return;
    }

    const diag = {
        ms: Date.now() - (peer._createdAt || Date.now()),
        turn: !!peer._turnAtCreate,
        relayOnly: !!forceRelay,
        ice: peer.iceConnectionState,
        /* Провал объявляет connectionState, а в слепок до сих пор ехал только
           iceConnectionState — это РАЗНЫЕ машины состояний, и в логе из-за
           этого встречались пары вроде «провал при ice connected». Пишем обе. */
        conn: peer.connectionState,
        gather: peer.iceGatheringState,
        sig: peer.signalingState,
        /* Кандидаты пира, доехавшие по сигналингу (не из браузерной статистики). */
        rc: peer._remoteCandCount || 0,
        rcTypes: peer._remoteCandTypes || {},
        /* Сколько из них браузер отверг (addIceCandidate бросил: чужой ufrag
           после пересборки, кандидат старой сессии). */
        addErr: peer._addIceErrs || 0,
        iceUp: !!peer._iceEverUp,
        errs: peer._iceErrors || [],
        platform: (typeof IS_DESKTOP !== "undefined" && IS_DESKTOP) ? "desktop" : "web",
        ua: navigator.userAgent.slice(0, 160),
        /* effectiveType — это КЛАСС СКОРОСТИ канала, а не тип сети: Chromium
           отдаёт "4g" и на проводном ethernet, Firefox/Safari не отдают ничего.
           Имя `net` читалось как «мобильный интернет» и вводило в заблуждение
           при разборе логов — поле называется effType именно поэтому. */
        effType: navigator.connection?.effectiveType || "",
        attempt: fails.count,
        local: {},
        remote: {},
        pairs: {}
    };

    try {
        const stats = await peer.getStats();
        const bump = (obj, key) => { if (key) obj[key] = (obj[key] || 0) + 1; };
        stats.forEach(r => {
            if (r.type === "local-candidate") bump(diag.local, r.candidateType);
            else if (r.type === "remote-candidate") bump(diag.remote, r.candidateType);
            else if (r.type === "candidate-pair") bump(diag.pairs, r.state);
            else if (r.type === "transport" && r.dtlsState) diag.dtls = r.dtlsState;
        });
    } catch (err) {
        // Peer уже закрыт recovery-веткой — отправим то, что успели снять синхронно.
        log.debug("rtc", "failure diag stats unavailable", { err: err?.message || String(err) });
    }

    sendSocket({ type: "ice-report", result: "failed", diag });
}

/**
 * Соединение РАБОТАЛО и оборвалось (потеря сети, спящий ноут, обрыв у пира).
 * Считается отдельно от failed: это метрика стабильности живых звонков, а не
 * проходимости NAT — TURN тут ничего бы не изменил. Диагностический слепок не
 * шлём: getStats снимается уже после разрушения транспорта и показывает пустые
 * списки кандидатов, что раньше и давало ложный вердикт «сигналинг потерян».
 */
function reportDropped(peer) {
    log.info("rtc", "established connection dropped", {
        userId: peer._userId,
        aliveMs: Date.now() - (peer._createdAt || Date.now())
    });
    sendSocket({ type: "ice-report", result: "dropped" });
}

/**
 * Один раз на peer-объект отправить отчёт об успешной связности.
 * Зовётся при переходе peer в "connected". Дополнительно — при relay
 * понижает битрейт video-sender'ов (screencast) для экономии трафика
 * на TURN-сервере; voice трогать нет смысла (Opus и так ~32-48 kbps).
 */
async function reportConnectivity(peer) {
    if (peer._iceReported) return;

    /* Событие `connected` может опережать появление succeeded-пары в getStats.
       Раньше на этом молча теряли отчёт — соединение не попадало ни в direct,
       ни в relay, а его последующий обрыв засчитывался как провал установки.
       Даём второй шанс через секунду, прежде чем сдаться. */
    let cls = await classifyConnection(peer);
    /* WebKit заполняет статистику пар заметно позже Chromium — две попытки. */
    for (const delay of [1000, 3000]) {
        if (cls) break;
        await new Promise(r => setTimeout(r, delay));
        if (peer._iceReported) return;
        if (peer.connectionState !== "connected") return;
        cls = await classifyConnection(peer);
    }
    if (!cls) {
        log.warn("rtc", "connected but candidate pair unavailable, not classified", {
            userId: peer._userId
        });
        return;
    }
    if (peer._iceReported) return; // мог измениться, пока ждали getStats
    peer._iceReported = true;
    const { result, via } = cls;
    sendSocket(via ? { type: "ice-report", result, via } : { type: "ice-report", result });
    labEvent("conn-classified", { userId: peer._userId, result, via: via || null });

    if (result === "relay") {
        peer._isRelay = true;
        await enqueueScreenParams(() => applyRelayBitrateLimits(peer));
    }
    /* Параметры камеры — заново на живом соединении: до первой негоциации
       setParameters мог не принять encodings, плюс relay-кап. */
    window.VoidCam?.reapply(peer._userId);
}

/**
 * При connection через TURN-relay режем битрейт VIDEO-sender'ов.
 *
 * Зачем: voice (Opus, ~48 kbps) на TURN-сервере не нагружает канал; резать
 * его не нужно. А screencast через relay идёт через VPS дважды (ingress от
 * стримера + egress зрителю), так что video лимитируем.
 *
 * Цифры: maxBitrate RELAY_SCREEN_MAX_BITRATE (8 Mbps, ПОТОЛОК на пик движения),
 * fps = цель демки (60), degradationPreference="balanced". Раньше было 3 Mbps /
 * 30 fps «ради 1 vCPU coturn» — замер журналом демки (2026-10-31) это опроверг:
 * при 3 Mbps relay-трафика CPU сервера 3-4 %, сам coturn ~2 %, ~1100 pps, ноль
 * UDP-ошибок. Этот кап и был главным «локом на 30» у relay-пар (≈ треть звонков).
 * Cap — потолок, не постоянный битрейт: статика экрана почти бесплатна, средний
 * egress ≪ cap. Разрешение под нагрузкой снижает автоподстройка (screenAdaptTick).
 *
 * НЕ трогаем audio-sender'ы — ни mic (voice), ни screen-audio (music-mode
 * 256 kbps, критично для качества демки и в общем балансе это копейки).
 */
async function applyRelayBitrateLimits(peer) {
    /* Только демка: у камеры свой relay-кап (js/camera.js), иначе на неё
       легли бы демочные 8M/60fps. */
    const senders = screenSenders.get(peer._userId) || [];
    /* Тот же бюджет-на-зрителя, что и для direct: relay-потолок 8 Mbps, при
       большом числе зрителей делённый бюджет опускает его ниже (6 зрителей →
       ~4.7 Mbps, 9 → ~3.1 Mbps). */
    const viewers = screenViewerCount();
    for (const sender of senders) {
        if (!sender.track) continue;
        if (sender.track.kind !== "video") continue;
        const videoCap = labOverride("bitrate")
            || Math.min(screenBitrateCeiling(sender), RELAY_SCREEN_MAX_BITRATE, Math.round(SCREEN_UPLOAD_BUDGET / viewers));
        const apply = async (withDegradation, withDownscale) => {
            const params = sender.getParameters();
            if (!params.encodings || !params.encodings.length) params.encodings = [{}];
            const enc = params.encodings[0];
            enc.maxBitrate = videoCap;
            /* Даунскейл до выбранного разрешения (Retina/4K-источник крупнее
               цели), дальше balanced режет сам под congestion. */
            if (withDownscale) {
                enc.scaleResolutionDownBy = screenDownscaleFactor(sender.track, screenSenderHeight(sender));
            }
            enc.maxFramerate = labOverride("fps") || screenTargetFps;
            if (withDegradation) params.degradationPreference = screenDegradation(sender);
            await sender.setParameters(params);
        };
        /* Лесенка та же, что в applyDirectScreenVideoParams: отказ от одного
           необязательного поля не должен оставлять relay-плечо без потолка
           битрейта — на нём висит нагрузка coturn. */
        try {
            await apply(true, true);
            log.info("rtc", "relay video bitrate capped", { userId: peer._userId, viewers, videoCap });
        } catch (err1) {
            try {
                await apply(false, true);
                log.info("rtc", "relay video bitrate capped (no degradation pref)", { userId: peer._userId, viewers, videoCap });
            } catch (err2) {
                try {
                    await apply(false, false);
                    log.info("rtc", "relay video bitrate capped (bitrate only)", { userId: peer._userId, viewers, videoCap });
                } catch (err3) {
                    log.warn("rtc", "relay video bitrate cap failed", { err: err3?.message || String(err3) });
                }
            }
        }
    }
}
