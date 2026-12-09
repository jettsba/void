/* ========= SCREENCAST ========= */

/**
 * Скрыть оверлейный элемент (модалку или fullscreen-видео-оверлей).
 * Перед `inert + aria-hidden` явно блюрим сфокусированного потомка: в Chrome
 * inert делает это сам синхронно, но Яндекс-браузер (и некоторые версии
 * других Chromium-форков) фокус сбрасывает асинхронно — варн
 * "Blocked aria-hidden on element with focused descendant" успевает
 * выстрелить.
 */
function hideOverlayElement(el) {
    if (el.contains(document.activeElement) && document.activeElement !== document.body) {
        document.activeElement.blur();
    }
    el.setAttribute("inert", "");
    el.setAttribute("aria-hidden", "true");
}

function handleScreencastBtnClick() {
    if (roomScreencasterId && roomScreencasterId !== clientId) {
        showRoomToast(_t("errors.screencast.busy"));
        return;
    }
    if (isScreencasting) {
        stopScreenShare();
        broadcastScreencastState(false);
        updateScreencastButton(false);
        // Звук стопа скринкаста — слышат все (self здесь, остальные по WS).
        if (window.VoidSounds) VoidSounds.screencast(false);
        return;
    }
    beginScreenShare();
}

/* Старт демки — сразу системный пикер, без промежуточного окна (качество
   подстраивается само, звук всегда вкл; на web пользователь может снять
   «звук» в самом пикере браузера). Повторный вход режем флагом: двойной клик
   до появления пикера открыл бы его дважды и дважды проиграл звук старта. */
let _scStarting = false;
async function beginScreenShare() {
    if (_scStarting || isScreencasting) return;
    _scStarting = true;
    try {
        /* Цель 1080p60, дальше автоподстройка (webrtc.js, screenAdaptTick). */
        await startScreenShare(1080, 60, true);
        isScreencasting = true;
        broadcastScreencastState(true);
        updateScreencastButton(true);
        updateParticipantScreenState(clientId, true);
        // Звук старта скринкаста — слышат все (self здесь, остальные по WS).
        if (window.VoidSounds) VoidSounds.screencast(true);
    } catch (e) {
        log.debug("rtc", "screen share cancelled", { err: e?.message || String(e) });
    } finally {
        _scStarting = false;
    }
}

function broadcastScreencastState(isOn) {
    sendSocket({ type: "screencast-state", room: currentRoomCode, userId: clientId, screen: isOn });
    if (!isOn) {
        isScreencasting = false;
        roomScreencasterId = null;
        updateParticipantScreenState(clientId, false);
    } else {
        roomScreencasterId = clientId;
    }
    syncScreencastBtnBlocked();
}

function updateScreencastButton(isOn) {
    screencastBtn.classList.toggle("active", isOn);
    screencastBtn.classList.toggle("sc-btn-blocked", !isOn && !!roomScreencasterId && roomScreencasterId !== clientId);
    if (!screencastBtn.classList.contains("control-btn-stub")) {
        screencastBtn.setAttribute("aria-label", isOn ? _t("controls.screencast.stop") : _t("controls.screencast.share"));
    }
}

function updateParticipantScreenState(userId, isSharing) {
    const el = participantElements?.get(userId) ||
        document.querySelector(`.participant[data-user-id="${userId}"]`);
    if (!el) return;
    el.classList.toggle("screensharing", isSharing);
    if (!isSharing && el.classList.contains("blob-active")) {
        const arc = el.querySelector(".volume-arc");
        if (arc) closeVolumeArc(arc); // also removes .blob-active via hook
    }
}

function handleScreencastStateMsg(data) {
    const { userId, screen } = data;
    if (screen) {
        roomScreencasterId = userId;
    } else if (roomScreencasterId === userId) {
        roomScreencasterId = null;
        /* Стример осознанно выключил демку — сбрасываем lastWatched, чтобы
           следующий запуск НЕ авто-открывал оверлей у зрителя. Иначе:
           зритель свернул просмотр / альт-табнулся в игру → стример рестартнул
           демку → оверлей сам разворачивается на фуллскрин поверх игры.
           Auto-reopen остаётся для peer-rebuild сценариев (cleanupPeerSlot,
           participant-left) — там lastWatched сохраняется отдельно. */
        closeScreenOverlay();
    }
    updateParticipantScreenState(userId, screen);
    syncScreencastBtnBlocked();
}

function syncScreencastBtnBlocked() {
    const blocked = !!roomScreencasterId && roomScreencasterId !== clientId;
    screencastBtn.classList.toggle("sc-btn-blocked", blocked);
    // Hard-disable: prevent any click when someone else is sharing
    if (blocked) {
        screencastBtn.setAttribute("aria-disabled", "true");
        screencastBtn.disabled = true;
    } else if (!screencastBtn.classList.contains("control-btn-stub")) {
        screencastBtn.removeAttribute("aria-disabled");
        screencastBtn.disabled = false;
    }
}

let screenOverlayUserId = null;
let screenOverlayTrackCleanup = null;
let pendingScreenOverlayUserId = null;
let pendingScreenOverlayTimer = null;
/* Запоминаем юзера, которого смотрели — для двух сценариев:
   1) Peer пересоберётся (WS reconnect стримера, rebuild peer'а, sig-stuck) —
      cleanupPeerSlot закроет оверлей с preserveAutoReopen, новый трек
      придёт через ontrack через 1-5 секунд → auto-reopen.
   2) Стример выключил демку и сразу запустил новую (другое разрешение/
      без звука/etc) — screencast-state приходит false→true, новые tracks,
      новый ontrack → auto-reopen.
   TTL 5 минут — щедрый запас на случай задержек negotiation и того что
   стример что-то возится. Сбрасывается ТОЛЬКО на явное закрытие
   юзером (Esc / X-кнопка) или выходе из комнаты. */
let lastWatchedUserId = null;
let lastWatchedExpiresAt = 0;
const _AUTO_REOPEN_TTL_MS = 5 * 60_000;

/* Громкость/mute демки, управляемые кнопкой громкости в оверлее.
   demoVolume — множитель поверх мастер-громкости (0..1), demoMuted — явный mute
   кнопкой. Session-scoped: сохраняются между открытиями оверлея (как на YouTube),
   сбрасываются на перезагрузку. */
let demoVolume = 1;
let demoMuted = false;
let _volContainerEl = null;
let _volSliderEl = null;
let _volSliderBound = false;

/* Screen-audio playback: ИГРАЕМ НАТИВНО через <video>.srcObject (без
   AudioContext-роутинга и без `<audio>` обёрток). Это критично для Windows
   ducking: Chrome специально пометил HTMLMediaElement playback с WebRTC
   remote-audio как часть «ducking session» (Chromium codereview 281814/281483
   от 2014) — Windows такой playback НЕ дакает на 80% при активном mic'е.
   AudioContext.destination — отдельный render-stream вне этого opt-out, и
   через него playback демки дакался при разговоре зрителя.
   Громкость и mute контролируются прямыми свойствами screenOverlayVideo:
   .volume, .muted, .setSinkId. */
function setScreenOverlayAudioMuted(_muted) {
    /* Зовётся из controls.js при переключении room-sound-тоггла. Реальное
       muted-состояние всегда пересчитываем в syncScreenOverlayMuted (учитывает
       и demoMuted кнопки громкости, и !isSoundOn). Аргумент игнорим — читаем
       isSoundOn напрямую. */
    syncScreenOverlayMuted();
}

/* Единый источник истины для screenOverlayVideo.muted: демку глушит ЛИБО кнопка
   громкости (demoMuted), ЛИБО выключенный room-sound (!isSoundOn). */
function syncScreenOverlayMuted() {
    if (!screenOverlayVideo) return;
    const soundOff = (typeof isSoundOn !== "undefined" && !isSoundOn);
    screenOverlayVideo.muted = demoMuted || soundOff;
    updateVolumeBtnUI();
}

/* ===== Кнопка/слайдер громкости демки в оверлее ===== */

function _volContainer() { return _volContainerEl || (_volContainerEl = document.getElementById("screenOverlayVolume")); }

/* Клик по иконке — toggle mute. */
function toggleDemoMute() {
    demoMuted = !demoMuted;
    /* Размьютили при нулевой громкости — вернём слышимый уровень, иначе off ничего
       не даст. */
    if (!demoMuted && demoVolume === 0) demoVolume = 1;
    applyMasterVolumeToScreenOverlay();
    syncScreenOverlayMuted();
}

/* Слайдер/колёсико — множитель громкости демки поверх мастер-громкости. */
function setDemoVolume(v) {
    demoVolume = Math.max(0, Math.min(1, v));
    /* Тронул слайдер при активном mute — снимаем mute (звук возвращается). */
    if (demoVolume > 0 && demoMuted) demoMuted = false;
    applyMasterVolumeToScreenOverlay();
    syncScreenOverlayMuted();
}

/* Иконка (on/off) + рендер кастомного слайдера по текущему demoVolume/demoMuted. */
function updateVolumeBtnUI() {
    const c = _volContainer();
    const silent = demoMuted || demoVolume === 0;
    if (c) c.classList.toggle("is-muted", silent);
    renderDemoVolumeSlider();
}

/* Кастомный вертикальный слайдер (div-track/fill/handle в стиле volume-arc):
   заливка снизу до текущего уровня, круглый хэндл на этом уровне. */
function renderDemoVolumeSlider() {
    const slider = _volSliderEl || (_volSliderEl = document.getElementById("screenOverlayVolSlider"));
    if (!slider) return;
    const pct = Math.round(demoVolume * 100);
    const fill = slider.querySelector(".screen-overlay-volfill");
    const handle = slider.querySelector(".screen-overlay-volhandle");
    if (fill) fill.style.height = pct + "%";
    if (handle) handle.style.bottom = pct + "%";
    slider.setAttribute("aria-valuenow", String(pct));
}

/* Один раз навешиваем drag (pointer) на слайдер и wheel на контейнер (±5%,
   как у volume-arc). Зовётся из app.js на init. */
function initDemoVolumeSlider() {
    if (_volSliderBound) return;
    const slider = document.getElementById("screenOverlayVolSlider");
    const container = _volContainer();
    if (!slider || !container) return;
    _volSliderBound = true;

    const track = slider.querySelector(".screen-overlay-voltrack") || slider;
    const valueFromY = (clientY) => {
        const rect = track.getBoundingClientRect();
        /* Верх дорожки = 1 (max), низ = 0 (min). */
        return Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    };

    let dragging = false;
    let pid = null;
    const onMove = (e) => { if (!dragging) return; e.preventDefault(); setDemoVolume(valueFromY(e.clientY)); };
    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        slider.classList.remove("is-dragging");
        try { slider.releasePointerCapture(pid); } catch (_) {}
        pid = null;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
    };
    slider.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        dragging = true;
        pid = e.pointerId;
        try { slider.setPointerCapture(pid); } catch (_) {}
        slider.classList.add("is-dragging");
        setDemoVolume(valueFromY(e.clientY));
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    });

    /* Колёсико — ±5% за щелчок. На всём контейнере, чтобы крутить даже наведясь
       на иконку. Щелчки считает VoidWheel (js/config.js): мышь — как раньше,
       по событию на щелчок; тачпад macOS копится в пикселях, иначе один свайп
       двумя пальцами выкручивал громкость в упор. */
    container.addEventListener("wheel", (e) => {
        e.preventDefault();
        const notches = window.VoidWheel
            ? window.VoidWheel.notches(e)
            : (e.deltaY < 0 ? 1 : -1);
        if (!notches) return;
        setDemoVolume(demoVolume + notches * 0.05);
    }, { passive: false });

    renderDemoVolumeSlider();
}

/**
 * Вызывается из webrtc.js peer.ontrack после того, как видео-трек экрана
 * приехал и привязан к videoEl.
 *
 * Два сценария авто-открытия:
 *   1. pending — юзер кликнул «watch screen» ДО прибытия трека (race на старте).
 *   2. lastWatched — оверлей был открыт, peer пересобрался (WS reconnect стримера
 *      или rebuild), либо стример пере-запустил демку с другими настройками;
 *      в окне auto-reopen TTL восстанавливаем просмотр сами, иначе зритель
 *      видит «черный экран».
 *
 * Диагностические логи решений — чтобы при следующем баге сразу было видно,
 * по какой причине оверлей открылся или НЕ открылся.
 */
function notifyScreenVideoReady(userId) {
    if (pendingScreenOverlayUserId === userId) {
        pendingScreenOverlayUserId = null;
        clearTimeout(pendingScreenOverlayTimer);
        pendingScreenOverlayTimer = null;
        log.info("rtc", "screen overlay auto-open: pending", { userId });
        openScreenOverlay(userId);
        return;
    }
    if (lastWatchedUserId === userId && Date.now() < lastWatchedExpiresAt) {
        log.info("rtc", "screen overlay auto-open: lastWatched", { userId });
        openScreenOverlay(userId);
        return;
    }
    log.debug("rtc", "screen overlay auto-open skipped", {
        userId,
        reason: lastWatchedUserId !== userId ? "different-user" :
                Date.now() >= lastWatchedExpiresAt ? "ttl-expired" : "no-pending"
    });
}

/**
 * Hot-swap srcObject у открытого оверлея, если новый видео-трек пришёл для
 * того же user'а, кого уже смотрим. Без этого после sig-stuck rebuild или
 * track-replace зритель видит чёрный экран: screenOverlayVideo держит
 * ссылку на СТАРЫЙ stream-объект (у которого video-track уже удалён),
 * новый stream висит в videoMap.get(userId).srcObject — но напрямую не
 * привязан к видимому элементу.
 */
/* Лоадер первого кадра. После смены srcObject <video> пуст, пока декодер не
   отдаст кадр; на статичном экране шарера следующий кадр может не прийти
   секундами (журнал 2026-11-10: 8-10 с чёрного на старте демки). Держим
   .is-waiting, пока у элемента нет размеров кадра; снимаем по первому кадру. */
let _overlayWaitCleanup = null;
function watchOverlayFirstFrame() {
    _overlayWaitCleanup?.();
    _overlayWaitCleanup = null;
    const v = screenOverlayVideo;
    if (!v || !screenOverlay) return;
    const hasFrame = () => v.readyState >= 2 && v.videoWidth > 0;
    if (hasFrame()) { screenOverlay.classList.remove("is-waiting"); return; }
    screenOverlay.classList.add("is-waiting");
    const done = () => {
        if (!hasFrame()) return;
        screenOverlay.classList.remove("is-waiting");
        _overlayWaitCleanup?.();
        _overlayWaitCleanup = null;
    };
    const events = ["loadeddata", "resize", "playing"];
    events.forEach(e => v.addEventListener(e, done));
    _overlayWaitCleanup = () => events.forEach(e => v.removeEventListener(e, done));
}

function stopOverlayFirstFrameWatch() {
    _overlayWaitCleanup?.();
    _overlayWaitCleanup = null;
    screenOverlay?.classList.remove("is-waiting");
}

function refreshOverlayStreamIfOpen(userId, stream) {
    if (screenOverlayUserId !== userId) return;
    if (!screenOverlayVideo) return;
    if (screenOverlayVideo.srcObject === stream) return;
    log.info("rtc", "screen overlay hot-swap stream", { userId });
    screenOverlayVideo.srcObject = stream;
    watchOverlayFirstFrame();
    applyMasterVolumeToScreenOverlay();
    applySinkIdToScreenOverlay();
    syncScreenOverlayMuted();
    /* Обновим cleanup-листенеры на новый stream — старые висят на мёртвом. */
    screenOverlayTrackCleanup?.();
    const videoTrack = stream.getVideoTracks?.()[0];
    const onEnded = () => closeScreenOverlay({ preserveAutoReopen: true });
    const onRemoveTrack = e => {
        if (e.track?.kind === "video") closeScreenOverlay({ preserveAutoReopen: true });
    };
    videoTrack?.addEventListener("ended", onEnded);
    stream.addEventListener?.("removetrack", onRemoveTrack);
    screenOverlayTrackCleanup = () => {
        videoTrack?.removeEventListener("ended", onEnded);
        stream.removeEventListener?.("removetrack", onRemoveTrack);
    };
}

/**
 * Применить мастер-громкость к screenOverlayVideo. Зовётся при open и при
 * изменении настроек громкости (event "void:audio-out-gain-changed").
 */
function applyMasterVolumeToScreenOverlay() {
    if (!screenOverlayVideo) return;
    const master = (typeof getMasterOutputGain === "function") ? getMasterOutputGain() : 1;
    /* Итоговая громкость = мастер × множитель кнопки громкости демки. */
    screenOverlayVideo.volume = Math.max(0, Math.min(1, master * demoVolume));
}

/**
 * Применить выбранное output-устройство (settings → audio out device) к
 * screenOverlayVideo. На Safari/старых браузерах setSinkId отсутствует —
 * тихо игнорим. */
async function applySinkIdToScreenOverlay() {
    if (!screenOverlayVideo) return;
    if (typeof screenOverlayVideo.setSinkId !== "function") return;
    const id = window.VoidSettings?.getAudioOutId?.() || "";
    try { await screenOverlayVideo.setSinkId(id); } catch (_) {}
}

document.addEventListener("void:audio-out-gain-changed", applyMasterVolumeToScreenOverlay);
document.addEventListener("void:audio-out-device-changed", applySinkIdToScreenOverlay);

/* ===== Авто-скрытие контролов при бездействии (YouTube-style) ===== */
let _controlsHideTimer = null;
let _pointerOnScreenControls = false;
const _CONTROLS_IDLE_MS = 2500;

function showScreenControls() {
    if (!screenOverlay) return;
    screenOverlay.classList.add("controls-active");
    scheduleControlsHide();
}

function scheduleControlsHide() {
    clearTimeout(_controlsHideTimer);
    _controlsHideTimer = setTimeout(() => {
        /* Курсор на контроле (наведён слайдер громкости и т.п.) — не прячем,
           перепланируем, чтобы не схлопнуть открытый слайдер. */
        if (_pointerOnScreenControls) { scheduleControlsHide(); return; }
        screenOverlay?.classList.remove("controls-active");
    }, _CONTROLS_IDLE_MS);
}

function stopScreenControlsIdle() {
    clearTimeout(_controlsHideTimer);
    _controlsHideTimer = null;
    _pointerOnScreenControls = false;
    screenOverlay?.classList.remove("controls-active");
}

function setPointerOnScreenControls(on) { _pointerOnScreenControls = on; }

function openScreenOverlay(userId) {
    const videoEl = videoMap.get(userId);
    if (!videoEl?.srcObject) {
        /* Race: socket «started sharing» прилетел, а WebRTC-трек ещё нет.
           Запоминаем намерение и ждём сигнала из ontrack. Таймаут 5 сек —
           если трек не приедет, чистим pending. */
        pendingScreenOverlayUserId = userId;
        clearTimeout(pendingScreenOverlayTimer);
        pendingScreenOverlayTimer = setTimeout(() => {
            pendingScreenOverlayUserId = null;
            pendingScreenOverlayTimer = null;
        }, 5000);
        return;
    }
    pendingScreenOverlayUserId = null;
    clearTimeout(pendingScreenOverlayTimer);
    pendingScreenOverlayTimer = null;

    const stream = videoEl.srcObject;

    screenOverlayUserId = userId;
    /* Запоминаем для auto-reopen в notifyScreenVideoReady. TTL обновляется
       при каждом успешном open — пока юзер смотрит, окно живёт; явное закрытие
       (Esc, кнопка, screencast-state:false) обнулит. */
    lastWatchedUserId = userId;
    lastWatchedExpiresAt = Date.now() + _AUTO_REOPEN_TTL_MS;
    screenOverlayVideo.srcObject = stream;
    watchOverlayFirstFrame();
    /* Нативный playback аудио через video-элемент — попадает в Chrome WebRTC
       ducking opt-out (codereview 281814), Windows не дакает на 80% при
       активном mic'е. См. комментарий у setScreenOverlayAudioMuted выше.
       muted пересчитываем через syncScreenOverlayMuted (demoMuted || !isSoundOn). */
    applyMasterVolumeToScreenOverlay();
    applySinkIdToScreenOverlay();
    syncScreenOverlayMuted();
    /* Явный play() — autoplay attribute не всегда срабатывает после смены
       srcObject (особенно на reopen с другим stream). Promise может отказать
       если autoplay policy не позволяет unmuted playback без user gesture —
       но openScreenOverlay всегда зовётся из click handler. */
    const playPromise = screenOverlayVideo.play?.();
    if (playPromise && playPromise.catch) playPromise.catch(() => {});
    screenOverlay.removeAttribute("inert");
    screenOverlay.setAttribute("aria-hidden", "false");
    clearTimeout(_screenOverlayGoneTimer);
    if (screenOverlay.classList.contains("is-gone")) {
        screenOverlay.classList.remove("is-gone");
        void screenOverlay.offsetWidth; // back in layout at opacity 0, so it fades in
    }
    screenOverlay.classList.add("is-visible");
    /* Демка накрыла сцену камер — их кадры никто не видит, просим 0. */
    window.VoidCamStage?.refreshDemand();
    showScreenControls();

    screenOverlayTrackCleanup?.();
    const videoTrack = stream.getVideoTracks?.()[0];
    /* preserveAutoReopen: track может закончиться из-за пересборки peer'а;
       не запрещаем будущий auto-reopen. Юзерское закрытие (Esc / button)
       идёт через закрытия БЕЗ флага и сбрасывает lastWatched. */
    const onEnded = () => closeScreenOverlay({ preserveAutoReopen: true });
    const onRemoveTrack = e => {
        if (e.track?.kind === "video") closeScreenOverlay({ preserveAutoReopen: true });
    };
    videoTrack?.addEventListener("ended", onEnded);
    stream.addEventListener?.("removetrack", onRemoveTrack);
    screenOverlayTrackCleanup = () => {
        videoTrack?.removeEventListener("ended", onEnded);
        stream.removeEventListener?.("removetrack", onRemoveTrack);
    };
}

/**
 * @param {{preserveAutoReopen?: boolean}} [opts]
 *   preserveAutoReopen=true означает «закрытие из-за teardown peer'а, не из-за
 *   юзерского жеста» — оставляем lastWatchedUserId/Expires, чтобы новый трек
 *   через notifyScreenVideoReady авто-реоткрыл оверлей. Дефолт false — юзер
 *   закрыл сам (Esc, кнопка, fullscreen-close), реоткрывать не надо.
 */
/* Desktop fullscreen демки = нативный fullscreen ОКНА Tauri (см.
   toggleScreenFullscreen). Состояние держим здесь, чтобы close/Esc могли выйти. */
let _screenNativeFs = false;
let _screenOverlayGoneTimer = 0;
function _setDesktopScreenFs(on) {
    _screenNativeFs = on;
    screenOverlay.classList.toggle("is-fullscreen", on);
    document.documentElement.classList.toggle("screen-native-fs", on);
    try { window.__TAURI__?.window?.getCurrentWindow?.()?.setFullscreen?.(on); } catch (_) {}
}

function closeScreenOverlay(opts) {
    if (!screenOverlay) return;
    if (_screenNativeFs) {
        _setDesktopScreenFs(false); // desktop: выйти из нативного fullscreen окна
    } else if (document.fullscreenElement === screenOverlay) {
        document.exitFullscreen?.();
    } else if (document.webkitFullscreenElement === screenOverlay) {
        document.webkitExitFullscreen?.();
    }
    screenOverlay.classList.remove("is-visible");
    /* After the fade, drop it out of the render tree (.is-gone): iOS Safari
       tints its bars from it and kept them black after the demo. */
    clearTimeout(_screenOverlayGoneTimer);
    _screenOverlayGoneTimer = setTimeout(() => {
        if (!screenOverlay.classList.contains("is-visible")) screenOverlay.classList.add("is-gone");
    }, 300);
    window.VoidCamStage?.refreshDemand(true);
    stopOverlayFirstFrameWatch();
    stopScreenControlsIdle();
    hideOverlayElement(screenOverlay);
    if (screenOverlayVideo) {
        screenOverlayVideo.srcObject = null;
        screenOverlayVideo.muted = true;
    }
    screenOverlayTrackCleanup?.();
    screenOverlayTrackCleanup = null;
    screenOverlayUserId = null;
    if (!opts || !opts.preserveAutoReopen) {
        lastWatchedUserId = null;
        lastWatchedExpiresAt = 0;
    }
}

function toggleScreenFullscreen() {
    /* Desktop (WebView2): HTML Fullscreen API ломает аппаратный видео-путь
       (DirectComposition overlay) → демка виснет на 1 кадре. В оконном режиме
       видео идёт обычным compositing-путём и плавно. Поэтому делаем fullscreen
       НАТИВНО на окне Tauri, а оверлей (fixed inset:0 + .is-fullscreen) его
       заполняет — видео остаётся в плавном пути, titlebar прячется по CSS-классу
       html.screen-native-fs. На web — обычный HTML Fullscreen API (рабочий). */
    if (window.VoidPlatform === "desktop") {
        _setDesktopScreenFs(!_screenNativeFs);
        return;
    }
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) {
        (document.exitFullscreen || document.webkitExitFullscreen)?.call(document);
        return;
    }
    if (isIOS && screenOverlayVideo?.webkitEnterFullscreen) {
        screenOverlayVideo.webkitEnterFullscreen();
        return;
    }
    (screenOverlay.requestFullscreen || screenOverlay.webkitRequestFullscreen)?.call(screenOverlay);
}

function handleScreencastRejected() {
    if (isScreencasting) {
        stopScreenShare();
        isScreencasting = false;
        updateScreencastButton(false);
        updateParticipantScreenState(clientId, false);
    }
    showRoomToast(_t("errors.screencast.busy"));
}

function showRoomToast(text) {
    /* С v0.9.16 — поверх unified toast-host (public/js/toasts.js). priority
       "warn" — это уведомления вроде screencast.busy / mic-lost: не
       критичная ошибка, но нужно внимание юзера. */
    window.VoidToast?.showToast(text, { priority: "warn" });
}
