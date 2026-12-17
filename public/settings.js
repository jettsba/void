/* ========= SETTINGS + I18N =========
   Единый модуль: словари, t(), applyI18n(), localStorage state, панель.
   Загружается ПЕРВЫМ скриптом — script.js/chat.js используют t() и слушают
   событие "void:locale-changed" чтобы перерисовать динамические надписи.
*/

(function () {
    "use strict";

    const APP_VERSION = "1.16.2";
    /* Экспортируем версию в window — log.bugReport() кладёт её в отчёт,
       чтобы было видно с какой версии собран дамп. */
    window.VoidVersion = APP_VERSION;

    /* Platform-флаг. desktop-bootstrap.js в <head> уже выставляет
       window.VoidPlatform="desktop" и html.desktop класс при наличии
       Tauri runtime (без FOUC). Здесь — fallback для web-сборки. */
    if (!window.VoidPlatform) window.VoidPlatform = "web";

    const STORAGE_KEY = "void:settings";
    /**
     * audioInId / audioOutId — deviceId выбранных устройств; пустая строка =
     * «системное по умолчанию» (passes constraints без явного deviceId).
     * audioInGain — множитель для GainNode в audio-графе (0..1.5, 1.0 = unity).
     * audioOutGain — мастер-громкость для всех `<audio>` элементов peers
     *               и системных звуков (0..1.0).
     */
    const DEFAULTS = {
        lang: "ru",
        streamer: false,
        nickname: "",
        audioInId: "",
        audioOutId: "",
        /* Камера (js/camera.js). Локальная настройка, не в SYNC_KEYS: у
           каждого устройства свои камеры. Смена посреди звонка — на лету. */
        videoInId: "",
        audioInGain: 1.0,
        audioOutGain: 1.0,
        /* Шумоподавление (RNNoise + штатный NS). Применяется при следующем
           (пере)входе в комнату — как и смена микрофона. webrtc.js читает
           через VoidSettings.getNoiseSuppression() при сборке аудио-графа. */
        noiseSuppression: true,
        /* Своя фронталка на своём экране — зеркалом (как в зеркале). Тыловую
           не зеркалим никогда, собеседникам кадр уходит как есть. Локальная. */
        camMirror: true,
        /* Тема амбиентного фона приложения. См. public/js/background.js —
           three themes registry. На лендинг не влияет. */
        bgTheme: "silence",
        /* Сезонная тема (реестр и даты — js/themes.js): "" = по календарю
           (в окне темы — она), "void" = всегда обычная, "<id>" = эта тема,
           когда она в своём окне. Локальная. */
        theme: "",
        /* Пользовательский масштаб интерфейса. Применяется как множитель
           к корневому font-size поверх auto-scale (см. base.css :root).
           inline-скрипт в <head> index.html читает это ДО загрузки CSS,
           чтобы избежать FOUC. Слайдер в панели — 70..150%. */
        uiScale: 1.0,
        /* Desktop-only настройки. В web-сборке игнорируются, но сериализуются
           одинаково — чтобы settings panel UI не разваливался при переключении.
           closeAction: "minimize" (default) — close → hide-to-tray;
                        "close" — close → quit. */
        closeAction: "minimize",
        autoStart: false,
        /* Общий выключатель глобальных хоткеев (desktop). Управляется в
           app-settings.js (модалка «горячие клавиши»), но хранится в этом же
           STORAGE_KEY — поэтому держим поле и здесь, иначе saveState() затёр бы
           его при любом изменении других настроек.
           С v1.1.1 дефолт — ВЫКЛ, и для новых, и для тех, кто обновился:
           дефолтные комбинации пересекались с внутриигровыми биндами. Никакой
           миграции «старым оставим включёнными» тут нет намеренно — жаловались
           как раз действующие пользователи, а про смену дефолта им рассказывает
           баннер «что нового» (public/changelog.js). */
        hotkeysEnabled: false,
        /* Громкость звуков приложения (тоглы/сообщения/вход-выход). Множитель
           поверх базы синтеза; 0..1.5, дефолт 1.0. sfxEnabled — общий
           выключатель. Консюмер — js/audio.js (VoidSounds.setSfxVolume/Enabled)
           по событию void:audio-sfx-changed. */
        sfxVolume: 1.0,
        sfxEnabled: true
    };

    const BG_THEMES = ["silence", "nebula", "grid", "mesh"];

    const AUDIO_IN_GAIN_MIN = 0;
    const AUDIO_IN_GAIN_MAX = 1.5;
    const AUDIO_OUT_GAIN_MIN = 0;
    const AUDIO_OUT_GAIN_MAX = 1.0;
    const AUDIO_SFX_VOLUME_MIN = 0;
    const AUDIO_SFX_VOLUME_MAX = 1.5;

    const UI_SCALE_MIN = 0.7;
    const UI_SCALE_MAX = 1.5;

    /** Лимит длины кастомного ника — синхронизирован с серверным
     *  `NICKNAME_MAX_LEN` в lib/security.js. Управляющие символы
     *  стрипаем (C0/C1), пробелы схлопываем — как делает сервер. */
    const NICKNAME_MAX_LEN = 32;
    const NICKNAME_CONTROL_RX = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f]", "g");

    function sanitizeNickname(raw) {
        if (typeof raw !== "string") return "";
        return raw
            .replace(NICKNAME_CONTROL_RX, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, NICKNAME_MAX_LEN);
    }

    function clampGain(v, min, max) {
        if (typeof v !== "number" || !isFinite(v)) return min;
        return Math.max(min, Math.min(max, v));
    }

    const DICTIONARY = {
        ru: {
            "intro.question": "что есть музыка жизни?",
            "intro.welcome": "добро пожаловать!",

            "header.chat.show": "показать чат",
            "header.chat.close": "скрыть чат",
            "header.chat.label.idle": "чат",
            "header.chat.label.open": "закрыть",
            "header.settings": "настройки",

            "room.empty": "тут пока никого",

            "entry.placeholder": "код комнаты",
            "entry.join": "войти",
            "entry.or": "или",
            "entry.create": "создать комнату →",

            "controls.mute": "выключить микрофон",
            "controls.deaf": "выключить звук",
            "controls.screencast.soon": "демонстрация (скоро)",
            "controls.camera": "камера",
            "controls.camera.on": "включить камеру",
            "controls.camera.off": "выключить камеру",
            "cam.you": "ты",
            "cam.focus": "крупно",
            "cam.unfocus": "вернуть в сетку",
            "cam.volume": "громкость",
            "cam.flip": "сменить камеру",
            "cam.screen": "экран",
            "cam.local": "локально",
            "errors.camera.denied": "нет доступа к камере — разреши его в настройках браузера",
            "errors.camera.denied.mac": "нет доступа к камере — разреши void: системные настройки → конфиденциальность → камера",
            "errors.camera.notfound": "камера не найдена",
            "errors.camera.busy": "камера занята другим приложением",
            "errors.camera.failed": "не удалось включить камеру",
            "errors.camera.lost": "камера отключилась",
            "settings.video.camera": "камера",
            "settings.video.mirror": "зеркалить себя",
            "settings.video.mirror.hint": "только фронталка и только у тебя на экране — собеседники видят как есть",
            "controls.screencast.share": "показать экран",
            "controls.screencast.stop": "остановить показ",
            "controls.leave": "выйти",

            "chat.title": "чат",
            "chat.empty": "сообщений еще нет",
            "chat.placeholder": "сообщение…",
            "chat.attach": "прикрепить",
            "chat.attach.full": "прикрепить файл",
            "chat.send": "отправить",
            "chat.jump": "к новым",
            "chat.drop": "отпусти, чтобы прикрепить",
            "chat.lightbox": "просмотр изображения",
            "chat.close": "закрыть",
            "chat.you": "ты",
            "chat.send.failed": "не удалось отправить файл",
            "chat.file.tooBig": "файл больше {mb} мб",
            "chat.folder.scanning": "упаковка…",
            "chat.folder.packing": "упаковка {p}%",
            "chat.folder.wait": "дождись, пока архив упакуется",
            "chat.folder.empty": "папка {name} пустая",
            "chat.folder.failed": "не получилось упаковать папку {name}",
            "chat.download": "скачать",
            "chat.download.saved": "файл сохранен",
            "chat.unknown": "неизвестный",
            "chat.exe.badge": "это исполняемый файл — запускай,\nтолько если доверяешь отправителю",
            "chat.exe.confirm": "это программа — нажми еще раз, чтобы сохранить",
            "chat.download.failed": "не удалось сохранить",
            "chat.remove": "убрать",
            "chat.image": "изображение",
            "chat.file": "файл",
            "chat.like": "лайк",
            "chat.copy": "копировать",
            "chat.copy-selection": "копировать выделенное",
            "chat.copy-all": "копировать все",
            "chat.reply": "ответить",
            "chat.reply.image": "фото",
            "chat.reply.cancel": "отменить ответ",
            "chat.reply.gone": "этого сообщения уже нет в чате",
            "entry.paste": "вставить",
            "chat.open-link": "открыть ссылку",
            "chat.like.add": "лайкнуть",
            "chat.like.remove": "убрать лайк",
            "chat.dislike": "дизлайк",
            "chat.dislike.add": "дизлайкнуть",
            "chat.dislike.remove": "убрать дизлайк",

            "footer.ready": "готово",
            "footer.connected": "подключено",
            "footer.connecting": "подключение",
            "footer.reconnecting": "переподключение",
            "footer.reconnecting.attempt": "переподключение {attempt}/{total}",
            "footer.unstable": "связь нестабильна",
            "footer.nolink": "соединение…",
            "footer.error": "ошибка",
            "footer.copy.streamer": "пригласить",
            "footer.roomCode": "комната #{code}",

            "ping.empty": "нет участников",
            "room.sheet.peers": "участники · пинг",

            "errors.room-not-found": "комната не найдена",
            "errors.room-full": "комната заполнена",
            "errors.connection-failed": "не удалось подключиться к серверу",
            "errors.mic-blocked": "нет доступа к микрофону",
            "errors.mic-blocked.title": "микрофон заблокирован",
            "errors.mic-blocked.body": "в адресной строке слева нажми на иконку микрофона и разреши доступ - после чего обнови страницу.",
            "errors.mic-blocked.body.ios": "открой настройки iOS → safari → камера и микрофон, разреши доступ для этого сайта и обнови страницу",
            "errors.mic-blocked.body.android": "открой меню браузера → настройки сайта → разрешения → микрофон, разреши доступ и обнови страницу",
            "errors.mic-blocked.cta": "понятно",
            "hints.mic-permission-incoming": "сейчас браузер спросит разрешение на микрофон",
            "hints.mic-permission-incoming.macos": "сейчас macos спросит доступ к микрофону",
            "errors.create-failed": "не удалось создать комнату",
            "errors.code-taken": "не удалось подобрать свободный код — попробуй еще раз",
            "errors.join-session-invalid": "сессия недействительна — попробуй еще раз",
            "errors.connection-lost": "соединение потеряно",
            "errors.room-closed": "вход закрыт",
            "errors.rate-limited": "слишком много попыток — подожди немного",
            "errors.server-full": "сервер переполнен — попробуй через минуту",
            "errors.id-collision": "сессия с этим id уже активна — обнови страницу",
            "errors.unknown": "что-то пошло не так",
            "errors.screencast.busy": "демонстрация уже идет в этой комнате",
            "errors.mic-lost": "микрофон отключился — пробую восстановить",
            "errors.mic-lost.failed": "не удалось восстановить микрофон — попробуй перезайти",
            "errors.mic-device-gone": "выбранного микрофона нет — взял системный",
            "errors.screencast.macos-permission": "macos не пускает браузер к экрану — системные настройки → конфиденциальность и безопасность → запись экрана, включи браузер и перезапусти его",
            "errors.screencast.macos-permission.desktop": "macos не пускает void к экрану — системные настройки → конфиденциальность и безопасность → запись экрана, включи void и перезапусти его",
            "errors.screencast.macos-audio-denied": "macos не дал писать звук системы — демка идет без звука. системные настройки → конфиденциальность и безопасность → запись звука системы, включи void",
            "errors.screencast.macos-audio-unsupported": "звук демки на маке работает с macos 14.2 и новее — на этой системе демка идет без звука",

            "screencast.watch": "смотреть",
            "screencast.screen": "экран",
            "screencast.title": "демонстрация экрана",
            "screencast.fullscreen": "на весь экран",
            "screencast.volume": "громкость",
            "screencast.loading": "загрузка демки",

            "settings.title": "настройки",
            "settings.cat.profile": "профиль",
            "settings.cat.audio": "устройства",
            "settings.cat.interface": "интерфейс",
            "settings.cat.hotkeys": "горячие клавиши",
            "settings.cat.app": "приложение",
            "settings.cat.dev": "dev.tools",

            "hotkeys.master": "горячие клавиши",
            "hotkeys.master.hint": "общий выключатель всех комбинаций",
            "hotkeys.action.toggleMic": "микрофон вкл/выкл",
            "hotkeys.action.toggleSound": "звук вкл/выкл",
            "hotkeys.action.toggleWindow": "показать/скрыть окно",
            "hotkeys.action.leaveRoom": "покинуть комнату",
            "hotkeys.action.toggleCamera": "камера вкл/выкл",
            "hotkeys.webhint": "в web-версии хоткеи работают только при открытой вкладке",
            "hotkeys.restore": "восстановить",
            "hotkeys.cap.mouse3": "колесо-клик",
            "hotkeys.cap.mouse4": "мышь 4",
            "hotkeys.cap.mouse5": "мышь 5",
            "hotkeys.cap.wheelUp": "колесо ↑",
            "hotkeys.cap.wheelDown": "колесо ↓",

            "app.title": "настройки приложения",
            "app.close.label": "при закрытии окна",
            "app.close.hint": "что делает кнопка закрытия окна",
            "app.close.minimize.title": "свернуть в трей",
            "app.close.minimize.sub": "продолжит работать в фоне",
            "app.close.quit.title": "закрыть полностью",
            "app.close.quit.sub": "выход из приложения",
            "app.autostart.label": "запускать void при старте системы",
            "app.updates.label": "обновления",
            "app.updates.current": "текущая версия",
            "app.updates.btn": "проверить обновления",
            "app.updates.available": "доступна {v}",
            "app.updates.update": "обновить",
            "app.updates.downloading": "загрузка {p}%",
            "app.updates.latest": "версия актуальна",
            "app.updates.failed": "не удалось проверить",

            "whatsnew.banner": "void обновлен до {v}",
            "whatsnew.cta": "что нового",
            "whatsnew.close": "закрыть",
            "changelog.title": "история изменений",
            "changelog.current": "текущая",

            "settings.lang": "язык интерфейса",
            "settings.streamer": "режим стримера",
            "settings.streamer.hint": "скрывает код комнаты в футере",
            "settings.nick": "имя",
            "settings.nick.hint": "оставь пустым — будет случайное на каждый вход",
            "settings.nick.placeholder": "твое имя",
            "settings.nick.save": "сохранить",
            "settings.nick.saved": "сохранено",

            "settings.audio": "звук",
            "settings.audio.mic": "микрофон",
            "settings.audio.speakers": "динамики",
            "settings.audio.default": "системное по умолчанию",
            "settings.audio.gainIn": "усиление",
            "settings.audio.gainOut": "громкость",
            "settings.audio.test": "тест",
            "settings.audio.permHint": "разреши доступ к микрофону, чтобы видеть имена устройств",
            "settings.audio.noSinkId": "выбор колонок недоступен в этом браузере — звук идет в системное устройство по умолчанию",
            "settings.audio.applyOnRejoin": "новый микрофон подключится при следующем входе в комнату",
            "settings.audio.noise": "шумоподавление",
            "settings.audio.noise.hint": "убирает фоновый шум микрофона",
            "settings.audio.sfx": "громкость звуков",
            "settings.audio.sfx.hint": "тоглы, сообщения, вход и выход",
            "settings.audio.testMic": "проверить микрофон",
            "settings.audio.testMicStop": "остановить",
            "settings.audio.testSpk": "проверить звук",
            "settings.audio.testMic.fail": "нет доступа к микрофону",
            "settings.audio.device": "устройство",
            "settings.uiScale.apply": "применить",
            "friends.title": "друзья",
            "friends.add.qr.hint.desk": "покажи другу",
            "friends.add.qr.face": "твой qr-код",
            "friends.add.once": "одноразовый",
            "friends.add.qr.note": "друг сканирует его в void или просто камерой телефона",
            "friends.add.qr.note.desk": "друг наводит камеру телефона — у него откроется приглашение",
            "friends.scan.friend": "сканировать qr друга",
            "friends.add.code.hint": "ник#0000",
            "friends.add.link.hint": "в любой чат",
            "friends.req.from": "зовет тебя в друзья",
            "friends.req.sent": "заявка отправлена",
            "friends.pair.body": "это отпечаток вашей дружбы. его вычисляют ваши устройства из ключей, которыми вы обменялись, когда добавили друг друга.",
            "friends.pair.hint": "у тебя и у {nick} символы должны совпасть.\nкод не меняется, пока вы друзья",
            "friends.transfer.enter.note": "код — на другом устройстве: профиль → мои устройства → добавить → показать код",
            "friends.toast.tag-not-found": "нет такого кода или человек не в сети",
            "friends.toast.tag-invalid": "нужен код вида ник#0000",
            "friends.transfer.qr": "показать qr",
            "friends.code.copy": "скопировать {tag}",
            "friends.pair.title": "код дружбы",
            "friends.scan.unknown": "это не qr-код void",
            "friends.scan.nocam": "камера недоступна",
            "friends.scan.hint": "наведи камеру на qr-код",
            "friends.scan": "сканировать qr",
            "friends.link.copy": "скопировать ссылку",
            "friends.add.link": "ссылка",
            "friends.add.code.mine": "твой код",
            "friends.add.code.placeholder": "ник#0000",
            "friends.add.code": "по коду",
            "friends.add.qr.hint": "свой или друга",
            "friends.add.qr": "qr-код",
            "friends.req.empty.hint": "добавить друга — кнопка «+» справа внизу",
            "friends.via.code": "по коду",
            "friends.pill.aria": "друзья: в сети {online}, заявок {requests}",
            "friends.tab.friends": "друзья",
            "friends.tab.requests": "заявки",
            "friends.status.online": "в сети",
            "friends.status.offline": "не в сети",
            "friends.status.room": "в комнате #{code}",
            "friends.status.here": "в этой комнате",
            "friends.closed": "вход закрыт",
            "friends.join": "войти в #{code}",
            "friends.empty": "друзей пока нет",
            "friends.empty.hint": "нажми на человека в комнате дважды — откроется его профиль. или «+» справа внизу",
            "friends.req.incoming": "входящие",
            "friends.req.outgoing": "отправленные",
            "friends.req.waiting": "ждем ответа",
            "friends.req.empty": "заявок нет",
            "friends.via.room": "из комнаты",
            "friends.via.link": "по ссылке",
            "friends.someone": "кто-то",
            "friends.accept": "принять",
            "friends.decline": "отклонить",
            "friends.link.hint": "ссылка одноразовая и работает, пока ты в сети",
            "friends.profile": "профиль",
            "friends.alias": "как подписать",
            "friends.remove": "удалить из друзей",
            "friends.remove.confirm": "точно удалить?",
            "friends.not-friend": "не в друзьях",
            "friends.add": "добавить в друзья",
            "friends.add.open": "открыть профиль",
            "friends.tag.own": "это твой же код",
            "friends.cancel": "отмена",
            "friends.invisible": "невидимка",
            "friends.invisible.hint": "друзья видят тебя не в сети, а ты их — как обычно",
            "friends.transfer.show": "показать код",
            "friends.transfer.enter": "ввести код",
            "friends.transfer.wait": "введи этот код на другом устройстве · {time}",
            "friends.devices": "мои устройства",
            "friends.devices.add": "добавить",
            "friends.devices.add.title": "добавить устройство",
            "friends.devices.show.hint": "для нового устройства",
            "friends.devices.enter.hint": "с другого устройства",
            "friends.devices.note": "сервер ничего не хранит. данные синхронизируются напрямую, когда два устройства в сети одновременно",
            "friends.devices.here": "текущее",
            "friends.devices.this": "это устройство",
            "friends.devices.online": "в сети · синхронизировано",
            "friends.devices.seen": "был {time}",
            "friends.devices.unlink": "отвязать",
            "friends.devices.sure": "точно?",
            "friends.devices.other": "другое устройство",
            "friends.devices.os.other": "устройство",
            "friends.devices.app.app": "приложение",
            "friends.devices.app.web": "браузер",
            "friends.dl.ask": "связать устройства?",
            "friends.dl.done": "устройства связаны",
            "friends.dl.fail": "не удалось связать",
            "friends.dl.body": "профиль, друзья и настройки будут синхронизироваться между этим и другим устройством.",
            "friends.dl.hint": "сервер ничего не хранит — данные идут напрямую между вашими устройствами",
            "friends.dl.go": "связать",
            "friends.dl.going": "связываем…",
            "friends.dl.done.status": "профиль, друзья и настройки уже синхронизированы.",
            "friends.dl.done.body": "дальше все обновляется само, когда на обоих устройствах открыт void. изменения, сделанные офлайн, приедут при следующей встрече устройств.",
            "friends.dl.ok": "понятно",
            "friends.dl.fail.gone": "второе устройство не ответило",
            "friends.dl.fail.code": "код не найден или устарел",
            "friends.dl.fail.offline": "нет связи с сервером",
            "friends.dl.fail.body": "откройте void на обоих устройствах и попробуйте еще раз.",
            "friends.dl.fail.hint": "ключи не передавались — ничего не утекло",
            "friends.dl.close": "закрыть",
            "friends.dl.retry": "еще раз",
            "friends.toast.unlinked": "это устройство отвязали: ключ и друзья здесь стерты",
            "friends.ios.hint": "safari может стереть данные сайта, если не заходить неделю. добавь void на экран «домой» или перенеси друзей в приложение",
            "friends.link.title": "приглашение в друзья",
            "friends.link.question": "тебя зовут в друзья по ссылке. принять?",
            "friends.link.accept": "принять",
            "friends.link.app": "открыть в приложении",
            "friends.link.app.hint": "друзья в браузере и в приложении — разные списки",
            "friends.toast.incoming": "{nick} хочет добавить тебя в друзья",
            "friends.toast.added": "{nick} теперь в друзьях",
            "friends.toast.declined": "заявку отклонили",
            "friends.toast.unreachable": "не получилось отправить заявку",
            "friends.toast.limit": "в списке уже 100 друзей",
            "friends.toast.link-dead": "ссылка уже не работает",
            "friends.toast.link-own": "это твоя же ссылка",
            "friends.toast.link-sent": "заявка отправлена — ждем ответа",
            "friends.toast.offline": "нет связи с сервером",
            "friends.toast.transfer-target": "готово — друзья перенесены сюда",
            "friends.toast.transfer-not-found": "код не найден или устарел",
            "friends.toast.transfer-own": "это код с этого же устройства",
            "friends.toast.transfer-failed": "перенос не удался",

            "settings.bg": "фон",
            "settings.theme": "тема",
            "settings.uiScale": "масштаб интерфейса",
            "settings.uiScale.hint": "размер всех элементов: текста, кнопок, аватаров",

            "settings.support": "поддержать",
            "settings.hint": "нажми, чтобы открыть настройки",
            "support.title": "спасибо, что ты здесь",
            "support.body": "void полностью бесплатный и без рекламы. если нравится — можешь поддержать чашкой кофе, это поможет держать сервер и развивать сервис дальше.",
            "support.copy.title": "скопировать адрес",
            "support.copied": "скопировано",
            "support.qr.show": "показать qr",
            "support.qr.title": "qr-код адреса",
            "support.qr.close": "закрыть",
            "support.coin.btc": "bitcoin",
            "support.coin.eth": "ethereum (erc-20)",
            "support.coin.usdt": "usdt (tron, trc-20)",
            "support.method.bank": "банковская карта",
            "support.method.bank.sub": "через tribute",
            "support.or": "или",

            "settings.bug": "сообщить о проблеме",
            "settings.download": "скачать приложение",
            "settings.admin": "админ-панель",
            "dev.devtools": "открыть devtools",
            "dev.hud": "оверлей статистики",
            "dev.lab": "журнал демки",
            "dev.copyDiag": "скопировать диагностику",
            "dev.copyDiag.done": "скопировано",
            "dev.forceRelay": "принудительный relay",
            "dev.forceRelay.hint": "гнать медиа через turn — тест relay-пути",
            "bug.title": "сообщить о проблеме",
            "bug.body": "опиши, что пошло не так или что хотелось бы добавить. к заявке автоматически приложится короткий технический лог — поможет быстрее разобраться. код комнаты и id участников в нем заменяются анонимными метками.",
            "bug.desc.placeholder": "опиши проблему или предложение",
            "bug.contact.placeholder": "контакт (почта / telegram), по желанию",
            "bug.contact.hint": "необязательно, но так смогу ответить",
            "bug.submit": "отправить",
            "bug.submitting": "отправляю…",
            "bug.error": "не удалось отправить — попробуй еще раз",
            "bug.error.rate": "слишком много заявок — подожди немного",
            "bug.error.empty": "напиши пару слов о проблеме",
            "bug.thanks.title": "спасибо!",
            "bug.thanks.body": "заявка отправлена. постараюсь разобраться как можно скорее.",
            "bug.thanks.close": "закрыть",

            "invite.hint": "нажми на код внизу — там код и ссылка для друзей",
            "invite.button-title": "пригласить",
            "invite.code-label": "комната",
            "invite.copy-link": "скопировать ссылку",
            "invite.copied": "скопировано",
            "roomClose.close": "закрыть вход",
            "roomClose.unvote": "отменить",
            "roomClose.open": "открыть",
            "roomClose.closed": "вход закрыт",
            "roomClose.you": "ты",
            "sas.label": "код безопасности",
            "sas.title": "код безопасности",
            "sas.mini.error": "код не сошелся",
            "sas.mini.timeout": "код не сверен",
            "sas.status.timeout": "не удалось сверить код со всеми участниками. возможно, у кого-то старая версия void — или соединение пытаются перехватить. перезайдите в комнату",
            "sas.status.alone": "код появится, когда в комнате будет кто-то еще",
            "sas.status.pending": "сверяем ключи со всеми участниками…",
            "sas.status.error": "ключ одного из участников не совпал с обещанным — соединение могло быть перехвачено. перезайдите в комнату",
            "sas.status.unavailable": "этот браузер не умеет показывать код безопасности",
            "sas.body": "это отпечаток шифрования вашего разговора. если у всех символы совпадают — разговор защищен.",
            "sas.hint": "код меняется, когда кто-то входит или выходит",
            "sas.close": "понятно",

            "deeplink.invite": "вас пригласили в комнату #{code}",
            "deeplink.open-app": "открыть в приложении",
            "deeplink.continue-web": "продолжить в браузере",
            "deeplink.fallback": "приложение не открылось?",
            "deeplink.download": "скачать приложение",
            "deeplink.join": "войти",
            "deeplink.cancel": "отмена"
        },
        en: {
            "intro.question": "what is the music of life?",
            "intro.welcome": "welcome!",

            "header.chat.show": "show chat",
            "header.chat.close": "close chat",
            "header.chat.label.idle": "chat",
            "header.chat.label.open": "close",
            "header.settings": "settings",

            "room.empty": "no one here yet",

            "entry.placeholder": "enter code",
            "entry.join": "join",
            "entry.or": "or",
            "entry.create": "open a new room →",

            "controls.mute": "mute",
            "controls.deaf": "deaf",
            "controls.screencast.soon": "screencast (soon)",
            "controls.camera": "camera",
            "controls.camera.on": "turn camera on",
            "controls.camera.off": "turn camera off",
            "cam.you": "you",
            "cam.focus": "focus",
            "cam.unfocus": "back to grid",
            "cam.volume": "volume",
            "cam.flip": "switch camera",
            "cam.screen": "screen",
            "cam.local": "local",
            "errors.camera.denied": "no camera access — allow it in the browser settings",
            "errors.camera.denied.mac": "no camera access — allow void in System Settings → Privacy & Security → Camera",
            "errors.camera.notfound": "no camera found",
            "errors.camera.busy": "the camera is busy in another app",
            "errors.camera.failed": "couldn't start the camera",
            "errors.camera.lost": "camera disconnected",
            "settings.video.camera": "camera",
            "settings.video.mirror": "mirror my video",
            "settings.video.mirror.hint": "front camera only, on your screen only — others see it as is",
            "controls.screencast.share": "share screen",
            "controls.screencast.stop": "stop sharing",
            "controls.leave": "leave",

            "chat.title": "chat",
            "chat.empty": "no messages yet",
            "chat.placeholder": "message…",
            "chat.attach": "attach",
            "chat.attach.full": "attach file",
            "chat.send": "send",
            "chat.jump": "jump to newest",
            "chat.drop": "drop to attach",
            "chat.lightbox": "image preview",
            "chat.close": "close",
            "chat.you": "you",
            "chat.send.failed": "failed to send file",
            "chat.file.tooBig": "file larger than {mb} mb",
            "chat.folder.scanning": "packing…",
            "chat.folder.packing": "packing {p}%",
            "chat.folder.wait": "wait until the archive is packed",
            "chat.folder.empty": "folder {name} is empty",
            "chat.folder.failed": "could not pack folder {name}",
            "chat.download": "download",
            "chat.download.saved": "file saved",
            "chat.unknown": "unknown",
            "chat.exe.badge": "this is an executable file —\nrun it only if you trust the sender",
            "chat.exe.confirm": "this is a program — click again to save",
            "chat.download.failed": "save failed",
            "chat.remove": "remove",
            "chat.image": "image",
            "chat.file": "file",
            "chat.like": "like",
            "chat.copy": "copy",
            "chat.copy-selection": "copy selection",
            "chat.copy-all": "copy all",
            "chat.reply": "reply",
            "chat.reply.image": "photo",
            "chat.reply.cancel": "cancel reply",
            "chat.reply.gone": "that message is no longer in the chat",
            "entry.paste": "paste",
            "chat.open-link": "open link",
            "chat.like.add": "like",
            "chat.like.remove": "unlike",
            "chat.dislike": "dislike",
            "chat.dislike.add": "dislike",
            "chat.dislike.remove": "remove dislike",

            "footer.ready": "ready",
            "footer.connected": "connected",
            "footer.connecting": "connecting",
            "footer.reconnecting": "reconnecting",
            "footer.reconnecting.attempt": "reconnecting {attempt}/{total}",
            "footer.unstable": "connection unstable",
            "footer.nolink": "connecting…",
            "footer.error": "error",
            "footer.copy.streamer": "invite",
            "footer.roomCode": "room #{code}",

            "ping.empty": "no peers",
            "room.sheet.peers": "peers · ping",

            "errors.room-not-found": "room not found",
            "errors.room-full": "room is full",
            "errors.connection-failed": "could not connect to server",
            "errors.mic-blocked": "microphone blocked",
            "errors.mic-blocked.title": "microphone is blocked",
            "errors.mic-blocked.body": "click the mic icon in the address bar and allow access, then reload the page.",
            "errors.mic-blocked.body.ios": "open ios settings → safari → camera & microphone, allow access for this site and reload",
            "errors.mic-blocked.body.android": "open browser menu → site settings → permissions → microphone, allow access and reload",
            "errors.mic-blocked.cta": "got it",
            "hints.mic-permission-incoming": "browser will ask for microphone access",
            "hints.mic-permission-incoming.macos": "macos will ask for microphone access",
            "errors.create-failed": "could not create room",
            "errors.code-taken": "could not pick a free code — try again",
            "errors.join-session-invalid": "session invalid — try again",
            "errors.connection-lost": "connection lost",
            "errors.room-closed": "room closed",
            "errors.rate-limited": "too many attempts — wait a bit",
            "errors.server-full": "server is full — try again in a minute",
            "errors.id-collision": "session id is already active — refresh the page",
            "errors.unknown": "something went wrong",
            "errors.screencast.busy": "screen share is already active in this room",
            "errors.mic-lost": "mic disconnected — trying to restore",
            "errors.mic-lost.failed": "couldn't restore mic — try rejoining",
            "errors.mic-device-gone": "selected mic is gone — switched to the system one",
            "errors.screencast.macos-permission": "macos blocks screen capture for the browser — system settings → privacy & security → screen recording, enable your browser and restart it",
            "errors.screencast.macos-permission.desktop": "macos blocks screen capture for void — system settings → privacy & security → screen recording, enable void and restart it",
            "errors.screencast.macos-audio-denied": "macos denied system audio recording — the demo goes without sound. system settings → privacy & security → system audio recording, enable void",
            "errors.screencast.macos-audio-unsupported": "demo sound on mac needs macos 14.2 or newer — this demo goes without sound",

            "screencast.watch": "watch",
            "screencast.screen": "screen",
            "screencast.title": "screen share",
            "screencast.fullscreen": "fullscreen",
            "screencast.volume": "volume",
            "screencast.loading": "loading screen",

            "settings.title": "settings",
            "settings.cat.profile": "profile",
            "settings.cat.audio": "devices",
            "settings.cat.interface": "interface",
            "settings.cat.hotkeys": "hotkeys",
            "settings.cat.app": "application",
            "settings.cat.dev": "dev.tools",

            "hotkeys.master": "hotkeys",
            "hotkeys.master.hint": "master switch for all shortcuts",
            "hotkeys.action.toggleMic": "mic on/off",
            "hotkeys.action.toggleSound": "sound on/off",
            "hotkeys.action.toggleWindow": "show/hide window",
            "hotkeys.action.leaveRoom": "leave room",
            "hotkeys.action.toggleCamera": "camera on/off",
            "hotkeys.webhint": "in the web version hotkeys work only while the tab is open",
            "hotkeys.restore": "restore",
            "hotkeys.cap.mouse3": "middle click",
            "hotkeys.cap.mouse4": "mouse 4",
            "hotkeys.cap.mouse5": "mouse 5",
            "hotkeys.cap.wheelUp": "wheel ↑",
            "hotkeys.cap.wheelDown": "wheel ↓",

            "app.title": "application settings",
            "app.close.label": "on window close",
            "app.close.hint": "what the close button does",
            "app.close.minimize.title": "minimize to tray",
            "app.close.minimize.sub": "keeps running in the background",
            "app.close.quit.title": "quit completely",
            "app.close.quit.sub": "exits the app",
            "app.autostart.label": "launch void on system startup",
            "app.updates.label": "updates",
            "app.updates.current": "current version",
            "app.updates.btn": "check for updates",
            "app.updates.available": "{v} available",
            "app.updates.update": "update",
            "app.updates.downloading": "downloading {p}%",
            "app.updates.latest": "up to date",
            "app.updates.failed": "check failed",

            "whatsnew.banner": "void updated to {v}",
            "whatsnew.cta": "what's new",
            "whatsnew.close": "close",
            "changelog.title": "changelog",
            "changelog.current": "current",

            "settings.lang": "interface language",
            "settings.streamer": "streamer mode",
            "settings.streamer.hint": "hides room code in the footer",
            "settings.nick": "name",
            "settings.nick.hint": "leave empty — a random one each visit",
            "settings.nick.placeholder": "your name",
            "settings.nick.save": "save",
            "settings.nick.saved": "saved",

            "settings.audio": "audio",
            "settings.audio.mic": "microphone",
            "settings.audio.speakers": "speakers",
            "settings.audio.default": "system default",
            "settings.audio.gainIn": "gain",
            "settings.audio.gainOut": "volume",
            "settings.audio.test": "test",
            "settings.audio.permHint": "grant microphone access to see device names",
            "settings.audio.noSinkId": "speaker selection isn't supported in this browser — using system default",
            "settings.audio.applyOnRejoin": "the new microphone will be picked up the next time you join a room",
            "settings.audio.noise": "noise suppression",
            "settings.audio.noise.hint": "removes microphone background noise",
            "settings.audio.sfx": "app sounds",
            "settings.audio.sfx.hint": "toggles, messages, join and leave",
            "settings.audio.testMic": "test microphone",
            "settings.audio.testMicStop": "stop",
            "settings.audio.testSpk": "test sound",
            "settings.audio.testMic.fail": "no microphone access",
            "settings.audio.device": "device",
            "settings.uiScale.apply": "apply",
            "friends.title": "friends",
            "friends.add.qr.hint.desk": "show it to a friend",
            "friends.add.qr.face": "your qr code",
            "friends.add.once": "single use",
            "friends.add.qr.note": "a friend scans it in void or just with a phone camera",
            "friends.add.qr.note.desk": "a friend points a phone camera at it and gets the invite",
            "friends.scan.friend": "scan a friend's qr",
            "friends.add.code.hint": "nick#0000",
            "friends.add.link.hint": "for any chat",
            "friends.req.from": "wants to be friends",
            "friends.req.sent": "request sent",
            "friends.pair.body": "this is the fingerprint of your friendship. your devices compute it from the keys you exchanged when you added each other.",
            "friends.pair.hint": "you and {nick} should see the same symbols.\nthe code stays the same while you are friends",
            "friends.transfer.enter.note": "the code is on the other device: profile → my devices → add → show code",
            "friends.toast.tag-not-found": "no such code, or they are offline",
            "friends.toast.tag-invalid": "use the nick#0000 format",
            "friends.transfer.qr": "show qr",
            "friends.code.copy": "copy {tag}",
            "friends.pair.title": "friendship code",
            "friends.scan.unknown": "not a void qr code",
            "friends.scan.nocam": "camera unavailable",
            "friends.scan.hint": "point the camera at a qr code",
            "friends.scan": "scan qr",
            "friends.link.copy": "copy link",
            "friends.add.link": "link",
            "friends.add.code.mine": "your code",
            "friends.add.code.placeholder": "nick#0000",
            "friends.add.code": "by code",
            "friends.add.qr.hint": "yours or a friend's",
            "friends.add.qr": "qr code",
            "friends.req.empty.hint": "to add a friend — the «+» button at the bottom right",
            "friends.via.code": "via code",
            "friends.pill.aria": "friends: {online} online, {requests} requests",
            "friends.tab.friends": "friends",
            "friends.tab.requests": "requests",
            "friends.status.online": "online",
            "friends.status.offline": "offline",
            "friends.status.room": "in room #{code}",
            "friends.status.here": "in this room",
            "friends.closed": "room is closed",
            "friends.join": "join #{code}",
            "friends.empty": "no friends yet",
            "friends.empty.hint": "tap someone in a room twice to open their profile. or «+» at the bottom right",
            "friends.req.incoming": "incoming",
            "friends.req.outgoing": "sent",
            "friends.req.waiting": "waiting for an answer",
            "friends.req.empty": "no requests",
            "friends.via.room": "from a room",
            "friends.via.link": "via link",
            "friends.someone": "someone",
            "friends.accept": "accept",
            "friends.decline": "decline",
            "friends.link.hint": "single use, works while you are online",
            "friends.profile": "profile",
            "friends.alias": "your label",
            "friends.remove": "remove friend",
            "friends.remove.confirm": "remove for sure?",
            "friends.not-friend": "not a friend",
            "friends.add": "add friend",
            "friends.add.open": "open profile",
            "friends.tag.own": "this is your own code",
            "friends.cancel": "cancel",
            "friends.invisible": "invisible",
            "friends.invisible.hint": "friends see you offline, you still see them",
            "friends.transfer.show": "show code",
            "friends.transfer.enter": "enter code",
            "friends.transfer.wait": "enter this code on the other device · {time}",
            "friends.devices": "my devices",
            "friends.devices.add": "add",
            "friends.devices.add.title": "add a device",
            "friends.devices.show.hint": "for the new device",
            "friends.devices.enter.hint": "from the other device",
            "friends.devices.note": "the server stores nothing. data syncs directly whenever two devices are online at the same time",
            "friends.devices.here": "current",
            "friends.devices.this": "this device",
            "friends.devices.online": "online · in sync",
            "friends.devices.seen": "seen {time}",
            "friends.devices.unlink": "unlink",
            "friends.devices.sure": "sure?",
            "friends.devices.other": "other device",
            "friends.devices.os.other": "device",
            "friends.devices.app.app": "app",
            "friends.devices.app.web": "browser",
            "friends.dl.ask": "link devices?",
            "friends.dl.done": "devices linked",
            "friends.dl.fail": "couldn't link",
            "friends.dl.body": "profile, friends and settings will sync between this device and the other one.",
            "friends.dl.hint": "the server stores nothing — data goes straight between your devices",
            "friends.dl.go": "link",
            "friends.dl.going": "linking…",
            "friends.dl.done.status": "profile, friends and settings are in sync.",
            "friends.dl.done.body": "from now on it updates by itself whenever void is open on both devices. changes made offline arrive the next time the devices meet.",
            "friends.dl.ok": "got it",
            "friends.dl.fail.gone": "the other device didn't answer",
            "friends.dl.fail.code": "code not found or expired",
            "friends.dl.fail.offline": "no connection to the server",
            "friends.dl.fail.body": "open void on both devices and try again.",
            "friends.dl.fail.hint": "no keys were sent — nothing leaked",
            "friends.dl.close": "close",
            "friends.dl.retry": "try again",
            "friends.toast.unlinked": "this device was unlinked: its key and friends are wiped",
            "friends.ios.hint": "safari may wipe site data after a week without visits. add void to the home screen or move friends to the app",
            "friends.link.title": "friend invite",
            "friends.link.question": "you were invited to be friends. accept?",
            "friends.link.accept": "accept",
            "friends.link.app": "open in the app",
            "friends.link.app.hint": "friends in the browser and in the app are separate lists",
            "friends.toast.incoming": "{nick} wants to be friends",
            "friends.toast.added": "{nick} is now your friend",
            "friends.toast.declined": "request declined",
            "friends.toast.unreachable": "could not send the request",
            "friends.toast.limit": "you already have 100 friends",
            "friends.toast.link-dead": "this link no longer works",
            "friends.toast.link-own": "this is your own link",
            "friends.toast.link-sent": "request sent — waiting for an answer",
            "friends.toast.offline": "no connection to the server",
            "friends.toast.transfer-target": "done — friends moved to this device",
            "friends.toast.transfer-not-found": "code not found or expired",
            "friends.toast.transfer-own": "this code is from this device",
            "friends.toast.transfer-failed": "transfer failed",

            "settings.bg": "background",
            "settings.theme": "theme",
            "settings.uiScale": "interface scale",
            "settings.uiScale.hint": "size of all elements: text, buttons, avatars",

            "settings.support": "support",
            "settings.hint": "tap to open settings",
            "support.title": "thanks for being here",
            "support.body": "void is completely free and ad-free. if you like it — you can support it with a cup of coffee, it helps keep the server running and keep developing the service.",
            "support.copy.title": "copy address",
            "support.copied": "copied",
            "support.qr.show": "show qr",
            "support.qr.title": "address qr code",
            "support.qr.close": "close",
            "support.coin.btc": "bitcoin",
            "support.coin.eth": "ethereum (erc-20)",
            "support.coin.usdt": "usdt (tron, trc-20)",
            "support.method.bank": "bank card",
            "support.method.bank.sub": "via tribute",
            "support.or": "or",

            "settings.bug": "report a bug",
            "settings.download": "download the app",
            "settings.admin": "admin panel",
            "dev.devtools": "open devtools",
            "dev.hud": "stats overlay",
            "dev.lab": "screen journal",
            "dev.copyDiag": "copy diagnostics",
            "dev.copyDiag.done": "copied",
            "dev.forceRelay": "force relay",
            "dev.forceRelay.hint": "route media via turn — test relay path",
            "bug.title": "report a bug",
            "bug.body": "describe what went wrong or what you'd like to see added. a short technical log will be attached automatically — it helps me figure out the issue faster. the room code and participant ids in it are replaced with anonymous tags.",
            "bug.desc.placeholder": "describe the problem or suggestion",
            "bug.contact.placeholder": "contact (email / telegram), optional",
            "bug.contact.hint": "optional, lets me reach back if needed",
            "bug.submit": "send",
            "bug.submitting": "sending…",
            "bug.error": "couldn't send — please try again",
            "bug.error.rate": "too many submissions — wait a bit",
            "bug.error.empty": "write a couple of words first",
            "bug.thanks.title": "thanks!",
            "bug.thanks.body": "your report is on its way. i'll look into it as soon as i can.",
            "bug.thanks.close": "close",

            "invite.hint": "tap the code below — share it or copy a link",
            "invite.button-title": "invite",
            "invite.code-label": "room code",
            "invite.copy-link": "copy link",
            "invite.copied": "copied",
            "roomClose.close": "close the room",
            "roomClose.unvote": "cancel",
            "roomClose.open": "open",
            "roomClose.closed": "room closed",
            "roomClose.you": "you",
            "sas.label": "security code",
            "sas.title": "security code",
            "sas.mini.error": "code mismatch",
            "sas.mini.timeout": "not verified",
            "sas.status.timeout": "couldn't verify the code with everyone. someone may be on an old version of void — or the connection is being intercepted. rejoin the room",
            "sas.status.alone": "the code appears once someone else is in the room",
            "sas.status.pending": "checking keys with everyone…",
            "sas.status.error": "someone's key didn't match what they committed to — the connection may be intercepted. rejoin the room",
            "sas.status.unavailable": "this browser can't show a security code",
            "sas.body": "a fingerprint of your call's encryption. if everyone sees the same symbols — the call is secure.",
            "sas.hint": "the code changes whenever someone joins or leaves",
            "sas.close": "got it",

            "deeplink.invite": "you've been invited to room #{code}",
            "deeplink.open-app": "open in the app",
            "deeplink.continue-web": "continue in browser",
            "deeplink.fallback": "app didn't open?",
            "deeplink.download": "download the app",
            "deeplink.join": "join",
            "deeplink.cancel": "cancel"
        }
    };

    /* ===== state ===== */

    let state = { ...DEFAULTS };

    function loadState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
                if (parsed.lang === "ru" || parsed.lang === "en") state.lang = parsed.lang;
                if (typeof parsed.streamer === "boolean") state.streamer = parsed.streamer;
                if (typeof parsed.nickname === "string") {
                    /* Пропускаем через тот же sanitize, что и при save — на случай
                       если в storage попало что-то из старой/чужой версии. */
                    state.nickname = sanitizeNickname(parsed.nickname);
                }
                if (typeof parsed.audioInId === "string") state.audioInId = parsed.audioInId.slice(0, 200);
                if (typeof parsed.audioOutId === "string") state.audioOutId = parsed.audioOutId.slice(0, 200);
                if (typeof parsed.videoInId === "string") state.videoInId = parsed.videoInId.slice(0, 200);
                if (typeof parsed.audioInGain === "number" && isFinite(parsed.audioInGain)) {
                    state.audioInGain = clampGain(parsed.audioInGain, AUDIO_IN_GAIN_MIN, AUDIO_IN_GAIN_MAX);
                }
                if (typeof parsed.audioOutGain === "number" && isFinite(parsed.audioOutGain)) {
                    state.audioOutGain = clampGain(parsed.audioOutGain, AUDIO_OUT_GAIN_MIN, AUDIO_OUT_GAIN_MAX);
                }
                if (typeof parsed.noiseSuppression === "boolean") state.noiseSuppression = parsed.noiseSuppression;
                if (typeof parsed.camMirror === "boolean") state.camMirror = parsed.camMirror;
                if (typeof parsed.bgTheme === "string") {
                    /* Миграция: старое имя темы "void-grid" → "grid". */
                    const bg = parsed.bgTheme === "void-grid" ? "grid" : parsed.bgTheme;
                    if (BG_THEMES.indexOf(bg) !== -1) state.bgTheme = bg;
                }
                if (parsed.theme === "void" || window.VoidThemes?.get(parsed.theme)) state.theme = parsed.theme;
                if (typeof parsed.uiScale === "number" && isFinite(parsed.uiScale)) {
                    state.uiScale = clampGain(parsed.uiScale, UI_SCALE_MIN, UI_SCALE_MAX);
                }
                if (parsed.closeAction === "minimize" || parsed.closeAction === "close") {
                    state.closeAction = parsed.closeAction;
                }
                if (typeof parsed.autoStart === "boolean") state.autoStart = parsed.autoStart;
                if (typeof parsed.hotkeysEnabled === "boolean") state.hotkeysEnabled = parsed.hotkeysEnabled;
                if (typeof parsed.sfxVolume === "number" && isFinite(parsed.sfxVolume)) {
                    state.sfxVolume = clampGain(parsed.sfxVolume, AUDIO_SFX_VOLUME_MIN, AUDIO_SFX_VOLUME_MAX);
                }
                if (typeof parsed.sfxEnabled === "boolean") state.sfxEnabled = parsed.sfxEnabled;
            }
        } catch {
            /* приватный режим, мусор в storage — игнорим, остаются дефолты */
        }
    }

    function saveState() {
        try {
            /* closeAction / autoStart / hotkeysEnabled живут в этом же
               STORAGE_KEY, но переключаются из app-settings.js (модалки
               приложения) напрямую в localStorage. Наш in-memory снимок этих
               полей мог устареть → перечитываем свежие значения перед записью,
               иначе saveState() при смене ЛЮБОЙ другой настройки (язык, фон,
               масштаб…) затёр бы выбор пользователя обратно в дефолт. Именно
               это ломало превью категории «application» (всегда tray · off). */
            const fresh = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
            if (fresh.closeAction === "close" || fresh.closeAction === "minimize") {
                state.closeAction = fresh.closeAction;
            }
            if (typeof fresh.autoStart === "boolean") state.autoStart = fresh.autoStart;
            if (typeof fresh.hotkeysEnabled === "boolean") state.hotkeysEnabled = fresh.hotkeysEnabled;
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch {
            /* квота, приватный режим — настройка проживёт сессию */
        }
    }

    /* ===== device sync (js/friends/net.js, tasks/device-sync-plan.md) =====
       Settings that follow the person, not the machine. Mic/speaker ids, gains,
       ui scale, streamer mode and the desktop-only app settings stay local.
       Every local change stamps its key; a stamp of 0 = never touched here,
       so untouched defaults never override the other device. */
    const SYNC_KEYS = ["nickname", "lang", "noiseSuppression", "bgTheme", "sfxVolume", "sfxEnabled"];
    const SYNC_META_KEY = "void:settings-sync";
    let syncMeta = {};
    try {
        const m = JSON.parse(localStorage.getItem(SYNC_META_KEY) || "{}");
        if (m && typeof m === "object") for (const k of SYNC_KEYS) if (Number(m[k]) > 0) syncMeta[k] = Number(m[k]);
    } catch { /* no storage — stamps live for the session */ }
    let applyingSync = false;

    function saveSyncMeta() {
        try { localStorage.setItem(SYNC_META_KEY, JSON.stringify(syncMeta)); } catch { /* quota */ }
    }
    function stamp(key) {
        if (applyingSync) return;
        syncMeta[key] = Date.now();
        saveSyncMeta();
        document.dispatchEvent(new CustomEvent("void:settings-sync-changed"));
    }
    function getSynced() {
        const out = {};
        for (const k of SYNC_KEYS) out[k] = { v: state[k], at: syncMeta[k] || 0 };
        return out;
    }
    /* Takes the already-merged winners; applies the ones newer than ours
       through the normal setters, so every listener reacts as to a click. */
    function applySynced(remote) {
        if (!remote || typeof remote !== "object") return;
        const setters = {
            nickname: setNickname, lang: setLang, noiseSuppression: setNoiseSuppression,
            bgTheme: setBgTheme, sfxVolume: setSfxVolume, sfxEnabled: setSfxEnabled,
        };
        let touched = false;
        for (const k of SYNC_KEYS) {
            const r = remote[k];
            const at = Number(r?.at) || 0;
            if (!at || at < (syncMeta[k] || 0) || (at === (syncMeta[k] || 0) && JSON.stringify(r.v) === JSON.stringify(state[k]))) continue;
            applyingSync = true;
            try { setters[k](r.v); } catch (e) { console.warn("[settings] sync", k, e); }
            applyingSync = false;
            syncMeta[k] = at;
            touched = true;
        }
        if (touched) {
            saveSyncMeta();
            /* Panel may be open: refresh controls the setters don't touch. */
            applyAudioControlsFromState();
            applySfxUI();
            if (document.activeElement !== nickInputEl) applyNickInputUI();
            updateCatValues();
        }
    }

    /* ===== translation ===== */

    function t(key, vars) {
        const dict = DICTIONARY[state.lang] || DICTIONARY.ru;
        let v = dict[key];
        if (v == null) v = (DICTIONARY.ru[key] != null ? DICTIONARY.ru[key] : key);
        if (vars) {
            v = v.replace(/\{(\w+)\}/g, (_, name) =>
                vars[name] != null ? String(vars[name]) : `{${name}}`
            );
        }
        return v;
    }

    /* ===== DOM application =====
       Поддерживаемые атрибуты:
         data-i18n="key"                       → textContent
         data-i18n-attr="title:keyA;aria:keyB" → set множественных атрибутов
         data-i18n-placeholder="key"           → placeholder (input/textarea)
    */
    function applyI18n(root) {
        const scope = root || document;

        scope.querySelectorAll("[data-i18n]").forEach(el => {
            const key = el.getAttribute("data-i18n");
            if (!key) return;
            el.textContent = t(key);
        });

        scope.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
            const key = el.getAttribute("data-i18n-placeholder");
            if (!key) return;
            el.setAttribute("placeholder", t(key));
        });

        scope.querySelectorAll("[data-i18n-attr]").forEach(el => {
            const spec = el.getAttribute("data-i18n-attr");
            if (!spec) return;
            spec.split(";").forEach(pair => {
                const [attrRaw, keyRaw] = pair.split(":");
                if (!attrRaw || !keyRaw) return;
                const attr = attrRaw.trim();
                const key = keyRaw.trim();
                if (!attr || !key) return;
                /* title даёт browser tooltip при hover — намеренно не применяем,
                   UI без подсказок. Accessibility сохраняется через aria-label. */
                if (attr === "title") return;
                el.setAttribute(attr, t(key));
            });
        });

        /* Удаляем все inline title="..." — они fallback'ом проставлены в HTML
           и показывают tooltip до прихода applyI18n + после (мы их не пишем
           через i18n, но статический атрибут остаётся). */
        scope.querySelectorAll("[title]").forEach(el => el.removeAttribute("title"));
    }

    /* ===== public state mutators ===== */

    function setLang(lang) {
        if (lang !== "ru" && lang !== "en") return;
        if (state.lang === lang) return;
        state.lang = lang;
        document.documentElement.lang = lang;
        saveState();
        stamp("lang");
        applyI18n();
        applyLangToggleUI();
        document.dispatchEvent(new CustomEvent("void:locale-changed", { detail: { lang } }));
    }

    function setStreamer(on) {
        const next = !!on;
        if (state.streamer === next) return;
        state.streamer = next;
        saveState();
        applyStreamerAttr();
        applyStreamerToggleUI();
        document.dispatchEvent(new CustomEvent("void:streamer-changed", { detail: { on: next } }));
    }

    function getLang() { return state.lang; }
    function getStreamer() { return state.streamer; }
    function getNickname() { return state.nickname || ""; }
    function getAudioInId() { return state.audioInId || ""; }
    function getAudioOutId() { return state.audioOutId || ""; }
    function getVideoInId() { return state.videoInId || ""; }
    function getAudioInGain() { return state.audioInGain; }
    function getAudioOutGain() { return state.audioOutGain; }
    function getSfxVolume() { return state.sfxVolume; }
    function getSfxEnabled() { return state.sfxEnabled; }
    function getBgTheme() { return state.bgTheme; }
    function getUiScale() { return state.uiScale; }
    function getNoiseSuppression() { return state.noiseSuppression; }
    function getCamMirror() { return state.camMirror !== false; }

    function setCamMirror(on) {
        const next = !!on;
        if (state.camMirror === next) return;
        state.camMirror = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:cam-mirror-changed", { detail: { on: next } }));
    }

    function setNoiseSuppression(on) {
        const next = !!on;
        if (state.noiseSuppression === next) return;
        state.noiseSuppression = next;
        saveState();
        stamp("noiseSuppression");
        document.dispatchEvent(new CustomEvent("void:noise-suppression-changed", { detail: { on: next } }));
    }

    function setBgTheme(name) {
        if (BG_THEMES.indexOf(name) === -1) return;
        if (state.bgTheme === name) return;
        state.bgTheme = name;
        saveState();
        stamp("bgTheme");
        applyBgThemeSegUI();
        /* background.js слушает это событие и плавно переключает фон. */
        document.dispatchEvent(new CustomEvent("void:bg-theme-changed", { detail: { theme: name } }));
    }

    function setUiScale(v) {
        const next = clampGain(v, UI_SCALE_MIN, UI_SCALE_MAX);
        if (state.uiScale === next) return;
        state.uiScale = next;
        saveState();
        /* Применяем сразу: --ui-scale на :root → font-size пересчитается,
           всё, что в rem, перерисуется в новом масштабе без перезагрузки. */
        document.documentElement.style.setProperty("--ui-scale", next);
        applyUiScaleSliderUI();
    }

    function setAudioInId(id) {
        const next = typeof id === "string" ? id.slice(0, 200) : "";
        if (state.audioInId === next) return;
        state.audioInId = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:audio-in-device-changed", { detail: { deviceId: next } }));
    }

    function setVideoInId(id) {
        const next = typeof id === "string" ? id.slice(0, 200) : "";
        if (state.videoInId === next) return;
        state.videoInId = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:video-in-device-changed", { detail: { deviceId: next } }));
    }

    function setAudioOutId(id) {
        const next = typeof id === "string" ? id.slice(0, 200) : "";
        if (state.audioOutId === next) return;
        state.audioOutId = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:audio-out-device-changed", { detail: { deviceId: next } }));
    }

    function setAudioInGain(v) {
        const next = clampGain(v, AUDIO_IN_GAIN_MIN, AUDIO_IN_GAIN_MAX);
        if (state.audioInGain === next) return;
        state.audioInGain = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:audio-in-gain-changed", { detail: { gain: next } }));
    }

    function setAudioOutGain(v) {
        const next = clampGain(v, AUDIO_OUT_GAIN_MIN, AUDIO_OUT_GAIN_MAX);
        if (state.audioOutGain === next) return;
        state.audioOutGain = next;
        saveState();
        document.dispatchEvent(new CustomEvent("void:audio-out-gain-changed", { detail: { gain: next } }));
    }

    function setSfxVolume(v) {
        const next = clampGain(v, AUDIO_SFX_VOLUME_MIN, AUDIO_SFX_VOLUME_MAX);
        if (state.sfxVolume === next) return;
        state.sfxVolume = next;
        saveState();
        stamp("sfxVolume");
        document.dispatchEvent(new CustomEvent("void:audio-sfx-changed", { detail: { volume: next, enabled: state.sfxEnabled } }));
    }

    function setSfxEnabled(on) {
        const next = !!on;
        if (state.sfxEnabled === next) return;
        state.sfxEnabled = next;
        saveState();
        stamp("sfxEnabled");
        document.dispatchEvent(new CustomEvent("void:audio-sfx-changed", { detail: { volume: state.sfxVolume, enabled: next } }));
    }

    /**
     * Сеттер кастомного ника. Пустая строка ⇒ «сбросить, пусть генерируется».
     * Возвращает фактически сохранённое значение (после sanitize).
     * Слушатели: addParticipant/nicknameMap/currentUsername в app.js.
     */
    function setNickname(raw) {
        const next = sanitizeNickname(raw);
        if (state.nickname === next) return next;
        state.nickname = next;
        saveState();
        stamp("nickname");
        document.dispatchEvent(new CustomEvent("void:nickname-changed", { detail: { nickname: next } }));
        return next;
    }

    function applyStreamerAttr() {
        const app = document.getElementById("app");
        if (!app) return;
        if (state.streamer) app.dataset.streamer = "on";
        else delete app.dataset.streamer;
    }

    /* ===== settings hint ===== */

    const HINT_KEY = "void:hint-settings";

    function buildSettingsHint() {
        if (localStorage.getItem(HINT_KEY)) return;
        const el = document.createElement("div");
        el.className = "settings-hint";
        el.id = "settingsHint";
        el.setAttribute("aria-hidden", "true");
        el.innerHTML = `
            <svg class="settings-hint-arrow" viewBox="0 0 12 16" fill="none" aria-hidden="true">
                <path d="M6 14V2M1.5 7.5L6 2L10.5 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="settings-hint-text" data-i18n="settings.hint">${t("settings.hint")}</span>
        `;
        document.body.appendChild(el);
        setTimeout(() => el.classList.add("is-visible"), 600);
    }

    function dismissSettingsHint() {
        const el = document.getElementById("settingsHint");
        if (!el) return;
        localStorage.setItem(HINT_KEY, "1");
        el.classList.remove("is-visible");
        el.addEventListener("transitionend", () => el.remove(), { once: true });
    }

    /* ===== panel UI ===== */

    let panelEl, scrimEl, gearBtn, langSegEl, streamerInputEl, bgThemeSegEl, themeSegEl;
    let nickFormEl, nickInputEl, nickSavedEl, nickSavedTimer = null;
    let uiScaleEl, uiScaleValueEl, uiScaleApplyEl, scalePreviewInnerEl;
    let noiseToggleEl, spkMeterFillEl, camMirrorToggleEl;
    let sfxToggleEl, sfxVolumeEl, sfxVolumeValueEl, sfxVolumeRowEl;
    let micTestBtnEl;
    let micDropdown, spkDropdown, camDropdown,
        micGainEl, spkGainEl,
        micGainValueEl, spkGainValueEl,
        micMeterFillEl, spkTestBtnEl,
        audioHintEl;
    /* Ожидающий применения масштаб (слайдер двигается — превью живёт сразу,
       глобальный --ui-scale меняется только по клику на «применить»). */
    let pendingUiScale = null;
    let supportBtnEl, supportModalEl, supportQrModalEl, supportQrFigureEl, supportQrLabelEl;
    let bugBtnEl, bugModalEl, bugFormViewEl, bugSuccessViewEl,
        bugDescEl, bugContactEl, bugSubmitEl, bugErrorEl;
    /* Чтобы не дать спамить кнопкой submit на медленной сети. */
    let bugSubmitting = false;
    /* Dev-режим (админ-режим): кнопка админ-панели, dev-категория, галочка у
       версии, dev-модалка. Показываются только при активном devMode (см.
       js/dev-mode.js, событие void:devmode-changed). */
    let devCatBtnEl, devCheckEl, devModalEl = null, forceRelayEl;

    /* Адреса намеренно зашиты в код: они привязаны к одному автору,
       никакой динамики тут не нужно. Если кошельки сменятся — правка здесь
       (и заодно перегенерить картинки в public/static/qr/). */
    const SUPPORT_BANK_URL = "https://web.tribute.tg/d/WyY";
    const SUPPORT_COINS = [
        { id: "btc",  labelKey: "support.coin.btc",  address: "bc1qqny8g5zy2a7eyzdj9dknl55gj6hdqh2kejcut3", qr: "static/qr/btc.png" },
        { id: "eth",  labelKey: "support.coin.eth",  address: "0x7DD7912D37bD498f2F920079d89D500C5aB970ca", qr: "static/qr/eth.png" },
        { id: "usdt", labelKey: "support.coin.usdt", address: "TA2rJmmDujhuL1b2PDZwKhPDUufQkkG665",        qr: "static/qr/usdt.png" }
    ];
    /* Изолированный preview-stream/analyser для уровня микрофона в панели.
       Включается на open, гасится на close. Не трогает основной localStream. */
    let previewStream = null;
    let previewCtx = null;
    let previewAnalyser = null;
    let previewRaf = null;
    let previewLastDeviceId = null;

    /* Эквалайзер выхода (динамики): отдельный AudioContext/analyser, к которому
       подключаем все играющие удалённые медиа-стримы (peer-audio, screen-overlay).
       Анализ не трогает воспроизведение — элементы продолжают играть в свой sink.
       Живёт только пока открыта аудио-модалка. */
    let spkMeterCtx = null;
    let spkMeterAnalyser = null;
    let spkMeterRaf = null;
    let spkMeterSources = [];

    function buildPanel() {
        if (document.getElementById("settingsPanel")) return;

        scrimEl = document.createElement("div");
        scrimEl.className = "settings-scrim";
        scrimEl.id = "settingsScrim";
        scrimEl.setAttribute("aria-hidden", "true");

        panelEl = document.createElement("aside");
        panelEl.className = "settings-panel";
        panelEl.id = "settingsPanel";
        panelEl.setAttribute("aria-hidden", "true");
        panelEl.setAttribute("role", "dialog");
        panelEl.setAttribute("aria-label", t("settings.title"));
        panelEl.innerHTML = `
            <div class="settings-panel-inner">
                <header class="settings-header">
                    <span class="settings-title" data-i18n="settings.title">${t("settings.title")}</span>
                    <button type="button" class="settings-close" id="settingsClose" aria-label="${t("chat.close")}" data-i18n-attr="aria-label:chat.close">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 6l12 12"/>
                            <path d="M18 6L6 18"/>
                        </svg>
                    </button>
                </header>

                <nav class="settings-cats">
                    <button type="button" class="settings-cat" id="settingsCatProfile">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <circle cx="12" cy="8" r="3.6"/>
                            <path d="M4.5 20.5c0-3.6 3.4-5.5 7.5-5.5s7.5 1.9 7.5 5.5"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.profile">${t("settings.cat.profile")}</span>
                        <span class="settings-cat-value" id="catValueProfile"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>

                    <button type="button" class="settings-cat" id="settingsCatAudio">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="9" y="3" width="6" height="11" rx="3"/>
                            <path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.audio">${t("settings.cat.audio")}</span>
                        <span class="settings-cat-value" id="catValueAudio"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>

                    <button type="button" class="settings-cat" id="settingsCatInterface">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <circle cx="12" cy="12" r="9"/>
                            <path d="M12 3v18a9 9 0 0 0 0-18z"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.interface">${t("settings.cat.interface")}</span>
                        <span class="settings-cat-value" id="catValueInterface"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>

                    <button type="button" class="settings-cat" id="settingsHotkeysBtn">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="2" y="6" width="20" height="12" rx="2"/>
                            <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.hotkeys">${t("settings.cat.hotkeys")}</span>
                        <span class="settings-cat-value" id="catValueHotkeys"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>

                    <button type="button" class="settings-cat" id="settingsAppBtn">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <circle cx="12" cy="12" r="3.2"/>
                            <path d="M12 2v3.2M12 18.8V22M2 12h3.2M18.8 12H22M4.9 4.9l2.3 2.3M16.8 16.8l2.3 2.3M19.1 4.9l-2.3 2.3M7.2 16.8l-2.3 2.3"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.app">${t("settings.cat.app")}</span>
                        <span class="settings-cat-value" id="catValueApp"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>

                    <button type="button" class="settings-cat settings-cat--dev" id="settingsCatDev">
                        <svg class="settings-cat-icon" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13 5l-2 14"/>
                        </svg>
                        <span class="settings-cat-label" data-i18n="settings.cat.dev">${t("settings.cat.dev")}</span>
                        <span class="settings-cat-value" id="catValueDev"></span>
                        <svg class="settings-cat-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
                    </button>
                </nav>

                <button type="button" class="settings-bug-btn" id="settingsBugBtn"
                    aria-haspopup="dialog" aria-controls="bugModal"
                    data-i18n-attr="aria-label:settings.bug"
                    aria-label="${t("settings.bug")}">
                    <svg class="settings-bug-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M5 3v18"/>
                        <path d="M5 4h12l-2 3 2 3H5"/>
                    </svg>
                    <span class="settings-bug-label" data-i18n="settings.bug">${t("settings.bug")}</span>
                </button>

                <a class="settings-dl-btn" id="settingsDlBtn"
                    href="https://void-room.space/#download"
                    target="_blank" rel="noopener">
                    <svg class="settings-bug-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 4v11"/>
                        <path d="M7.5 10.5L12 15l4.5-4.5"/>
                        <path d="M5 19h14"/>
                    </svg>
                    <span class="settings-bug-label" data-i18n="settings.download">${t("settings.download")}</span>
                </a>

                <footer class="settings-footer">
                    <div class="settings-footer-meta">
                        <span class="settings-footer-pillrow">
                            <button type="button" class="settings-footer-pill">void v${APP_VERSION}</button>
                            <span class="settings-devmode-check" aria-hidden="true">
                                <svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-11"/></svg>
                            </span>
                        </span>
                        <a class="settings-footer-author"
                           href="https://t.me/casheaterr"
                           target="_blank"
                           rel="noopener noreferrer">by jettsba</a>
                    </div>
                    <button type="button" class="settings-support-btn" id="settingsSupportBtn"
                        aria-haspopup="dialog" aria-controls="supportModal">
                        <svg class="settings-support-heart" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 21s-7-4.35-9.5-8.5C.7 9 2.6 5 6.2 5c2 0 3.4 1.1 4.3 2.4l1.5 2 1.5-2C14.4 6.1 15.8 5 17.8 5c3.6 0 5.5 4 3.7 7.5C19 16.65 12 21 12 21z"/>
                        </svg>
                        <span class="settings-support-label" data-i18n="settings.support">${t("settings.support")}</span>
                    </button>
                </footer>
            </div>
        `;

        document.body.appendChild(scrimEl);
        document.body.appendChild(panelEl);

        /* Контролы категорий живут в собственных модалках (profile/audio/interface),
           а не внутри самой панели. Строим их ДО получения ссылок на элементы —
           id сохранены, поэтому вся существующая логика ниже работает без правок,
           меняется только место поиска (document вместо panelEl). */
        buildCategoryModals();

        const $ = (id) => document.getElementById(id);
        langSegEl = $("settingsLangSeg");
        bgThemeSegEl = $("settingsBgThemeSeg");
        themeSegEl = $("settingsThemeSeg");
        streamerInputEl = $("settingsStreamerInput");
        nickFormEl = $("settingsNickForm");
        nickInputEl = $("settingsNickInput");
        nickSavedEl = $("settingsNickSaved");
        micGainEl = $("settingsMicGain");
        spkGainEl = $("settingsSpkGain");
        micGainValueEl = $("settingsMicGainValue");
        spkGainValueEl = $("settingsSpkGainValue");
        micMeterFillEl = $("settingsMicMeterFill");
        spkTestBtnEl = $("settingsSpkTest");
        micTestBtnEl = $("settingsMicTest");
        sfxToggleEl = $("settingsSfxToggle");
        sfxVolumeEl = $("settingsSfxVolume");
        sfxVolumeValueEl = $("settingsSfxVolumeValue");
        sfxVolumeRowEl = $("settingsSfxVolumeRow");
        audioHintEl = $("settingsAudioHint");
        uiScaleEl = $("settingsUiScale");
        uiScaleValueEl = $("settingsUiScaleValue");
        uiScaleApplyEl = $("settingsUiScaleApply");
        scalePreviewInnerEl = $("scalePreviewInner");
        noiseToggleEl = $("settingsNoiseToggle");
        camMirrorToggleEl = $("settingsCamMirrorToggle");
        spkMeterFillEl = $("settingsSpkMeterFill");

        micDropdown = createDropdown($("settingsMicDropdown"), {
            onChange: (v) => {
                setAudioInId(v);
                restartPreview();
                showAudioHint(t("settings.audio.applyOnRejoin"));
            }
        });
        spkDropdown = createDropdown($("settingsSpkDropdown"), {
            onChange: (v) => setAudioOutId(v)
        });
        if ($("settingsCamDropdown")) {
            camDropdown = createDropdown($("settingsCamDropdown"), {
                onChange: (v) => setVideoInId(v)
            });
        }

        bindAudioControls();

        langSegEl.addEventListener("click", e => {
            const btn = e.target.closest(".vseg-btn");
            if (!btn) return;
            setLang(btn.dataset.val);
            updateCatValues();
        });

        themeSegEl?.addEventListener("click", e => {
            const btn = e.target.closest(".bg-thumb");
            if (!btn) return;
            setTheme(btn.dataset.val);
        });
        applyThemeSegUI();

        bgThemeSegEl?.addEventListener("click", e => {
            const btn = e.target.closest(".bg-thumb");
            if (!btn) return;
            setBgTheme(btn.dataset.val);
            updateCatValues();
        });

        streamerInputEl.addEventListener("change", () => {
            setStreamer(streamerInputEl.checked);
        });

        camMirrorToggleEl?.addEventListener("change", () => {
            setCamMirror(camMirrorToggleEl.checked);
        });

        noiseToggleEl?.addEventListener("change", () => {
            /* Применяется на лету (webrtc слушает void:noise-suppression-changed
               и пересобирает mic-граф, если в комнате). Подсказку не дублируем —
               она уже есть строкой под лейблом. */
            setNoiseSuppression(noiseToggleEl.checked);
        });

        nickFormEl.addEventListener("submit", (e) => {
            e.preventDefault();
            const saved = setNickname(nickInputEl.value);
            /* После sanitize реальное значение может отличаться от ввода
               (обрезали пробелы / control chars / длину). Возвращаем
               пользователю то, что реально сохранили. */
            nickInputEl.value = saved;
            flashNickSaved();
            updateCatValues();
        });

        scrimEl.addEventListener("click", closePanel);
        panelEl.querySelector("#settingsClose").addEventListener("click", closePanel);

        /* Категории, контролы которых лежат в собственных модалках. Хоткеи и
           «приложение» открываются делегатом в app-settings.js (id сохранены). */
        panelEl.querySelector("#settingsCatProfile")
            .addEventListener("click", () => openCatModal(profileModalEl, onProfileModalOpen));
        panelEl.querySelector("#settingsCatAudio")
            .addEventListener("click", () => openCatModal(audioModalEl, onAudioModalOpen));
        panelEl.querySelector("#settingsCatInterface")
            .addEventListener("click", () => openCatModal(interfaceModalEl, onInterfaceModalOpen));

        supportBtnEl = panelEl.querySelector("#settingsSupportBtn");
        supportBtnEl?.addEventListener("click", openSupportModal);

        bugBtnEl = panelEl.querySelector("#settingsBugBtn");
        bugBtnEl?.addEventListener("click", openBugModal);

        /* «скачать приложение» → лендинг, секция загрузок (лендинг сам плавно
           доезжает до #download). Новая вкладка, чтобы не рвать звонок.
           Прячем в desktop-приложении и на телефонах/планшетах: под них
           десктопного клиента нет. */
        const dlBtnEl = panelEl.querySelector("#settingsDlBtn");
        if (dlBtnEl) {
            const ua = navigator.userAgent || "";
            const isTouchDevice = /android|iphone|ipad|ipod/i.test(ua)
                || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
            if (window.__TAURI__ || isTouchDevice) {
                dlBtnEl.hidden = true;
            } else {
                dlBtnEl.addEventListener("click", () => {
                    dlBtnEl.href = state.lang === "en"
                        ? "https://void-room.space/en/#download"
                        : "https://void-room.space/#download";
                });
            }
        }

        /* ===== Dev-режим ===== */
        devCheckEl = panelEl.querySelector(".settings-devmode-check");
        devCatBtnEl = panelEl.querySelector("#settingsCatDev");
        devCatBtnEl?.addEventListener("click", () => openCatModal(devModalEl, onDevModalOpen));
        panelEl.querySelector(".settings-footer-pill")
            ?.addEventListener("click", () => window.VoidChangelogModal?.open());
        panelEl.querySelector(".settings-footer-author")
            ?.addEventListener("click", (e) => {
                e.preventDefault();
                const url = e.currentTarget.href;
                if (typeof openExternalUrl === "function") openExternalUrl(url);
                else window.open(url, "_blank", "noopener,noreferrer");
            });
        document.addEventListener("void:devmode-changed", revealDevUi);
        if (window.VoidDev?.isEnabled()) revealDevUi();

        buildSupportModal();
        buildBugModal();
        buildDevModal();

        document.addEventListener("keydown", e => {
            if (e.key !== "Escape") return;
            /* Закрываем по иерархии: QR → support → bug → cat-modal → панель. */
            if (supportQrModalEl?.classList.contains("is-open")) { closeSupportQr(); return; }
            if (supportModalEl?.classList.contains("is-open")) { closeSupportModal(); return; }
            if (bugModalEl?.classList.contains("is-open")) { closeBugModal(); return; }
            if (currentCatModal) { closeCatModal(currentCatModal); return; }
            if (panelEl.classList.contains("is-open")) closePanel();
        });
    }

    /* ===== category modals (profile / audio / interface) ===== */

    let profileModalEl = null, audioModalEl = null, interfaceModalEl = null;
    let currentCatModal = null, lastCatTrigger = null;

    function buildCatModalShell(id, titleKey, bodyHTML, iconSvg) {
        const el = document.createElement("div");
        el.className = "cat-modal";
        el.id = id;
        el.setAttribute("aria-hidden", "true");
        el.setAttribute("role", "dialog");
        el.setAttribute("aria-modal", "true");
        el.innerHTML = `
            <div class="cat-modal-backdrop" data-cat-close></div>
            <div class="cat-modal-card">
                <header class="cat-modal-header">
                    <span class="cat-modal-heading">
                        ${iconSvg ? `<span class="cat-modal-ic" aria-hidden="true">${iconSvg}</span>` : ""}
                        <span class="cat-modal-title" data-i18n="${titleKey}">${t(titleKey)}</span>
                    </span>
                    <button type="button" class="cat-modal-close" data-cat-close
                        aria-label="${t("chat.close")}" data-i18n-attr="aria-label:chat.close">
                        <svg class="cat-modal-x" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 6l12 12"/>
                            <path d="M18 6L6 18"/>
                        </svg>
                        <!-- Phones: the category is a page, this is «back» (settings.css). -->
                        <svg class="cat-modal-back" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M15 5l-7 7 7 7"/>
                        </svg>
                    </button>
                </header>
                <div class="cat-modal-body">${bodyHTML}</div>
            </div>
        `;
        document.body.appendChild(el);
        el.querySelectorAll("[data-cat-close]").forEach(b =>
            b.addEventListener("click", () => closeCatModal(el)));
        return el;
    }

    function buildCategoryModals() {
        if (document.getElementById("catModalProfile")) return;

        profileModalEl = buildCatModalShell("catModalProfile", "settings.cat.profile", `
            <div class="profile-card">
                <span class="fr-blob fr-blob--big is-online profile-blob" aria-hidden="true"></span>
                <button type="button" class="profile-tag" id="profileTag">
                    <span class="swap">
                        <span class="swap-main profile-tag-line"><span class="profile-name" id="profileName">—</span><span class="profile-code" id="profileCode"></span></span>
                        <span class="swap-alt" data-i18n="invite.copied">${t("invite.copied")}</span>
                    </span>
                </button>
            </div>

            <div class="iface-divider"></div>

            <div class="field-block">
                <span class="field-label" data-i18n="settings.nick">${t("settings.nick")}</span>
                <span class="field-hint" data-i18n="settings.nick.hint">${t("settings.nick.hint")}</span>
                <form class="settings-nick-form" id="settingsNickForm" autocomplete="off">
                    <input
                        type="text"
                        id="settingsNickInput"
                        class="settings-nick-input"
                        maxlength="${NICKNAME_MAX_LEN}"
                        data-i18n-placeholder="settings.nick.placeholder"
                        placeholder="${t("settings.nick.placeholder")}"
                        spellcheck="false"
                    />
                    <button
                        type="submit"
                        class="settings-nick-save"
                        id="settingsNickSave"
                        data-i18n-attr="aria-label:settings.nick.save"
                        aria-label="${t("settings.nick.save")}"
                    >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M5 12l5 5 9-11"/>
                        </svg>
                    </button>
                    <span class="settings-nick-saved" id="settingsNickSaved" aria-live="polite" data-i18n="settings.nick.saved">${t("settings.nick.saved")}</span>
                </form>
            </div>

            <div class="profile-friends" id="profileFriendsSlot"></div>
        `, `<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c0-3.6 3.4-5.5 7.5-5.5s7.5 1.9 7.5 5.5"/></svg>`);

        /* Audio devices: vertical faders + worded test buttons on desktop,
           per-device rows with square icon buttons on phones. Picked once,
           when the modal is built; both sets of styles live in settings.css. */
        const audioDevicesHtml = matchMedia("(max-width: 640px)").matches ? `
            <div class="audio-devs">
                <div class="adev">
                    <div class="adev-head">
                        <span class="adev-label" data-i18n="settings.audio.mic">${t("settings.audio.mic")}</span>
                        <span class="adev-value" id="settingsMicGainValue"><b>100</b>%</span>
                    </div>
                    <div class="settings-dropdown audio-device" id="settingsMicDropdown">
                        <button type="button" class="settings-dropdown-trigger"
                            aria-haspopup="listbox" aria-expanded="false"
                            aria-label="${t("settings.audio.mic")}">
                            <span class="settings-dropdown-current" data-default-label="settings.audio.default">${t("settings.audio.default")}</span>
                            <svg class="settings-dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M6 9l6 6 6-6"/>
                            </svg>
                        </button>
                        <ul class="settings-dropdown-menu" role="listbox" aria-hidden="true"></ul>
                    </div>
                    <div class="adev-ctl">
                        <div class="adev-level">
                            <input type="range" id="settingsMicGain" class="hslider"
                                min="0" max="150" step="1" aria-label="${t("settings.audio.gainIn")}"/>
                            <div class="ameter" aria-hidden="true"><div class="ameter-fill" id="settingsMicMeterFill"></div></div>
                        </div>
                        <button type="button" class="audio-testbtn" id="settingsMicTest">
                            <svg class="testbtn-ico ico-rec" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle class="testbtn-ico-dot" cx="12" cy="12" r="2.5"/></svg>
                            <svg class="testbtn-ico ico-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>
                            <span class="testbtn-label" data-i18n="settings.audio.testMic">${t("settings.audio.testMic")}</span>
                        </button>
                    </div>
                </div>
                <div class="adev">
                    <div class="adev-head">
                        <span class="adev-label" data-i18n="settings.audio.speakers">${t("settings.audio.speakers")}</span>
                        <span class="adev-value" id="settingsSpkGainValue"><b>100</b>%</span>
                    </div>
                    <div class="settings-dropdown audio-device" id="settingsSpkDropdown">
                        <button type="button" class="settings-dropdown-trigger"
                            aria-haspopup="listbox" aria-expanded="false"
                            aria-label="${t("settings.audio.speakers")}">
                            <span class="settings-dropdown-current" data-default-label="settings.audio.default">${t("settings.audio.default")}</span>
                            <svg class="settings-dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M6 9l6 6 6-6"/>
                            </svg>
                        </button>
                        <ul class="settings-dropdown-menu" role="listbox" aria-hidden="true"></ul>
                    </div>
                    <div class="adev-ctl">
                        <div class="adev-level">
                            <input type="range" id="settingsSpkGain" class="hslider"
                                min="0" max="100" step="1" aria-label="${t("settings.audio.gainOut")}"/>
                            <div class="ameter ameter--screen" aria-hidden="true"><div class="ameter-fill" id="settingsSpkMeterFill"></div></div>
                        </div>
                        <button type="button" class="audio-testbtn" id="settingsSpkTest">
                            <svg class="testbtn-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5v13l10.5-6.5z"/></svg>
                            <span class="testbtn-label" data-i18n="settings.audio.testSpk">${t("settings.audio.testSpk")}</span>
                        </button>
                    </div>
                </div>
            </div>
` : `
            <div class="audio-faders">
                <div class="fader-card">
                    <div class="fader-top">
                        <div class="fader-valrow">
                            <span class="fader-value" id="settingsMicGainValue"><b>100</b>%</span>
                        </div>
                        <div class="fader-rail">
                            <div class="vslider-wrap">
                                <input type="range" id="settingsMicGain" class="vslider"
                                    min="0" max="150" step="1" aria-label="${t("settings.audio.gainIn")}"/>
                            </div>
                            <div class="vmeter" aria-hidden="true">
                                <div class="vmeter-fill" id="settingsMicMeterFill"></div>
                                <div class="vmeter-grid"></div>
                            </div>
                        </div>
                        <span class="fader-label" data-i18n="settings.audio.mic">${t("settings.audio.mic")}</span>
                    </div>
                    <div class="settings-dropdown audio-device" id="settingsMicDropdown">
                        <button type="button" class="settings-dropdown-trigger"
                            aria-haspopup="listbox" aria-expanded="false"
                            aria-label="${t("settings.audio.mic")}">
                            <span class="settings-dropdown-current" data-default-label="settings.audio.default">${t("settings.audio.default")}</span>
                            <svg class="settings-dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M6 9l6 6 6-6"/>
                            </svg>
                        </button>
                        <ul class="settings-dropdown-menu" role="listbox" aria-hidden="true"></ul>
                    </div>
                </div>

                <div class="fader-card">
                    <div class="fader-top">
                        <div class="fader-valrow">
                            <span class="fader-value" id="settingsSpkGainValue"><b>100</b>%</span>
                        </div>
                        <div class="fader-rail">
                            <div class="vslider-wrap">
                                <input type="range" id="settingsSpkGain" class="vslider"
                                    min="0" max="100" step="1" aria-label="${t("settings.audio.gainOut")}"/>
                            </div>
                            <div class="vmeter vmeter--screen" aria-hidden="true">
                                <div class="vmeter-fill" id="settingsSpkMeterFill"></div>
                                <div class="vmeter-grid"></div>
                            </div>
                        </div>
                        <span class="fader-label" data-i18n="settings.audio.speakers">${t("settings.audio.speakers")}</span>
                    </div>
                    <div class="settings-dropdown audio-device" id="settingsSpkDropdown">
                        <button type="button" class="settings-dropdown-trigger"
                            aria-haspopup="listbox" aria-expanded="false"
                            aria-label="${t("settings.audio.speakers")}">
                            <span class="settings-dropdown-current" data-default-label="settings.audio.default">${t("settings.audio.default")}</span>
                            <svg class="settings-dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M6 9l6 6 6-6"/>
                            </svg>
                        </button>
                        <ul class="settings-dropdown-menu" role="listbox" aria-hidden="true"></ul>
                    </div>
                </div>

                <button type="button" class="audio-testbtn" id="settingsMicTest">
                    <svg class="testbtn-ico ico-rec" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle class="testbtn-ico-dot" cx="12" cy="12" r="2.5"/></svg>
                    <svg class="testbtn-ico ico-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>
                    <span class="testbtn-label" data-i18n="settings.audio.testMic">${t("settings.audio.testMic")}</span>
                </button>
                <button type="button" class="audio-testbtn" id="settingsSpkTest">
                    <svg class="testbtn-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5v13l10.5-6.5z"/></svg>
                    <span class="testbtn-label" data-i18n="settings.audio.testSpk">${t("settings.audio.testSpk")}</span>
                </button>
            </div>
`;

        audioModalEl = buildCatModalShell("catModalAudio", "settings.cat.audio", `
${audioDevicesHtml}
            <div class="iface-divider cam-dev-divider" hidden></div>

            <div class="iface-row cam-dev-row" id="settingsCamRow" hidden>
                <span class="toggle-row-label" data-i18n="settings.video.camera">${t("settings.video.camera")}</span>
                <div class="settings-dropdown audio-device" id="settingsCamDropdown">
                    <button type="button" class="settings-dropdown-trigger"
                        aria-haspopup="listbox" aria-expanded="false"
                        aria-label="${t("settings.video.camera")}">
                        <span class="settings-dropdown-current" data-default-label="settings.audio.default">${t("settings.audio.default")}</span>
                        <svg class="settings-dropdown-chevron" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 9l6 6 6-6"/>
                        </svg>
                    </button>
                    <ul class="settings-dropdown-menu" role="listbox" aria-hidden="true"></ul>
                </div>
            </div>

            <label class="toggle-row cam-dev-row" id="settingsCamMirrorRow" hidden>
                <span class="toggle-row-text">
                    <span class="toggle-row-label" data-i18n="settings.video.mirror">${t("settings.video.mirror")}</span>
                    <span class="toggle-row-hint" data-i18n="settings.video.mirror.hint">${t("settings.video.mirror.hint")}</span>
                </span>
                <span class="vswitch">
                    <input type="checkbox" id="settingsCamMirrorToggle"/>
                    <span class="vswitch-track"></span>
                </span>
            </label>

            <div class="iface-divider"></div>

            <label class="toggle-row">
                <span class="toggle-row-text">
                    <span class="toggle-row-label" data-i18n="settings.audio.noise">${t("settings.audio.noise")}</span>
                    <span class="toggle-row-hint" data-i18n="settings.audio.noise.hint">${t("settings.audio.noise.hint")}</span>
                </span>
                <span class="vswitch">
                    <input type="checkbox" id="settingsNoiseToggle"/>
                    <span class="vswitch-track"></span>
                </span>
            </label>

            <div class="iface-divider"></div>

            <label class="toggle-row">
                <span class="toggle-row-text">
                    <span class="toggle-row-label" data-i18n="settings.audio.sfx">${t("settings.audio.sfx")}</span>
                    <span class="toggle-row-hint" data-i18n="settings.audio.sfx.hint">${t("settings.audio.sfx.hint")}</span>
                </span>
                <span class="vswitch">
                    <input type="checkbox" id="settingsSfxToggle"/>
                    <span class="vswitch-track"></span>
                </span>
            </label>
            <div class="sfx-volume-row" id="settingsSfxVolumeRow">
                <input type="range" id="settingsSfxVolume" class="hslider"
                    min="0" max="150" step="5" aria-label="${t("settings.audio.sfx")}"/>
                <span class="scale-value" id="settingsSfxVolumeValue">100%</span>
            </div>

        `, `<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`);

        interfaceModalEl = buildCatModalShell("catModalInterface", "settings.cat.interface", `
            <div class="iface-row">
                <span class="iface-label" data-i18n="settings.lang">${t("settings.lang")}</span>
                <div class="vseg" id="settingsLangSeg" role="tablist">
                    <button type="button" class="vseg-btn" data-val="ru" role="tab">ru</button>
                    <button type="button" class="vseg-btn" data-val="en" role="tab">en</button>
                </div>
            </div>

            <!-- Seasonal themes (js/themes.js): the row exists only while some theme
                 is in its window; cards are rebuilt on every open (applyThemeSegUI). -->
            <div class="iface-divider" id="settingsThemeDivider" style="display:none"></div>

            <div class="iface-block" id="settingsThemeRow" style="display:none">
                <span class="iface-text">
                    <span class="iface-label" data-i18n="settings.theme">${t("settings.theme")}</span>
                </span>
                <div class="bg-thumbs" id="settingsThemeSeg" role="tablist"></div>
            </div>

            <div class="iface-divider"></div>

            <div class="iface-block" id="settingsBgThemeRow">
                <span class="iface-label" data-i18n="settings.bg">${t("settings.bg")}</span>
                <div class="bg-thumbs" id="settingsBgThemeSeg" role="tablist">
                    <!-- Названия тем намеренно НЕ локализованы — техника фона, не интерфейс. -->
                    <button type="button" class="bg-thumb" data-val="silence" role="tab">
                        <span class="bg-thumb-prev bg-thumb-prev--silence"></span>
                        <span class="bg-thumb-name">silence<span class="bg-thumb-dot"></span></span>
                    </button>
                    <button type="button" class="bg-thumb" data-val="nebula" role="tab">
                        <span class="bg-thumb-prev bg-thumb-prev--nebula"></span>
                        <span class="bg-thumb-name">nebula<span class="bg-thumb-dot"></span></span>
                    </button>
                    <button type="button" class="bg-thumb" data-val="grid" role="tab">
                        <span class="bg-thumb-prev bg-thumb-prev--grid"></span>
                        <span class="bg-thumb-name">grid<span class="bg-thumb-dot"></span></span>
                    </button>
                    <button type="button" class="bg-thumb" data-val="mesh" role="tab">
                        <span class="bg-thumb-prev bg-thumb-prev--mesh">
                            <svg class="bg-thumb-mesh-svg" viewBox="0 0 140 58" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
                                <g class="mesh-links">
                                    <line x1="16" y1="14" x2="40" y2="10"/>
                                    <line x1="16" y1="14" x2="30" y2="32"/>
                                    <line x1="40" y1="10" x2="30" y2="32"/>
                                    <line x1="40" y1="10" x2="58" y2="24"/>
                                    <line x1="30" y1="32" x2="50" y2="46"/>
                                    <line x1="58" y1="24" x2="50" y2="46"/>
                                    <line x1="58" y1="24" x2="78" y2="14"/>
                                    <line x1="78" y1="14" x2="84" y2="38"/>
                                    <line x1="58" y1="24" x2="84" y2="38"/>
                                    <line x1="78" y1="14" x2="104" y2="28"/>
                                    <line x1="84" y1="38" x2="104" y2="28"/>
                                    <line x1="84" y1="38" x2="98" y2="50"/>
                                    <line x1="104" y1="28" x2="98" y2="50"/>
                                    <line x1="104" y1="28" x2="122" y2="16"/>
                                    <line x1="104" y1="28" x2="126" y2="42"/>
                                    <line x1="122" y1="16" x2="126" y2="42"/>
                                </g>
                                <g class="mesh-nodes">
                                    <circle cx="16" cy="14" r="1.1"/>
                                    <circle cx="40" cy="10" r="1.1"/>
                                    <circle cx="30" cy="32" r="1.1"/>
                                    <circle cx="58" cy="24" r="1.1"/>
                                    <circle cx="50" cy="46" r="1"/>
                                    <circle cx="78" cy="14" r="1.1"/>
                                    <circle cx="84" cy="38" r="1.1"/>
                                    <circle cx="104" cy="28" r="1.1"/>
                                    <circle cx="98" cy="50" r="1"/>
                                    <circle cx="122" cy="16" r="1.1"/>
                                    <circle cx="126" cy="42" r="1"/>
                                </g>
                            </svg>
                        </span>
                        <span class="bg-thumb-name">mesh<span class="bg-thumb-dot"></span></span>
                    </button>
                </div>
            </div>

            <div class="iface-divider"></div>

            <div class="iface-block" id="settingsUiScaleRow">
                <span class="iface-label" data-i18n="settings.uiScale">${t("settings.uiScale")}</span>
                <span class="iface-hint" data-i18n="settings.uiScale.hint">${t("settings.uiScale.hint")}</span>
                <div class="scale-preview">
                    <span class="scale-preview-inner" id="scalePreviewInner">
                        <span class="fr-blob is-online scale-preview-avatar" aria-hidden="true"></span>
                        <span class="scale-preview-name" id="scalePreviewName">—</span>
                        <span class="scale-preview-meta">void</span>
                    </span>
                </div>
                <div class="scale-control">
                    <input type="range" id="settingsUiScale" class="hslider"
                        min="70" max="150" step="5" aria-label="${t("settings.uiScale")}"/>
                    <span class="scale-value" id="settingsUiScaleValue">100%</span>
                    <button type="button" class="scale-apply" id="settingsUiScaleApply" disabled
                        data-i18n-attr="aria-label:settings.uiScale.apply"
                        aria-label="${t("settings.uiScale.apply")}">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-11"/></svg>
                    </button>
                </div>
            </div>

            <div class="iface-divider"></div>

            <div class="iface-row">
                <span class="iface-text">
                    <span class="iface-label" data-i18n="settings.streamer">${t("settings.streamer")}</span>
                    <span class="iface-hint" data-i18n="settings.streamer.hint">${t("settings.streamer.hint")}</span>
                </span>
                <label class="vswitch">
                    <input type="checkbox" id="settingsStreamerInput"/>
                    <span class="vswitch-track"></span>
                </label>
            </div>
        `, `<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="1.4"/><path d="M3 9.5h18M7 13.5h7"/></svg>`);


        applyI18n(profileModalEl);
        applyI18n(audioModalEl);
        applyI18n(interfaceModalEl);
    }

    function openCatModal(el, onOpen) {
        if (!el) return;
        lastCatTrigger = document.activeElement;
        currentCatModal = el;
        el.classList.add("is-open");
        el.setAttribute("aria-hidden", "false");
        if (typeof onOpen === "function") onOpen();
        /* Как у панели: пальцем/мышью фокус на карточку, не на «назад» —
           иначе WebKit рисует программный фокус как :focus-visible и кнопка
           висит подсвеченной до первого клика мимо. */
        requestAnimationFrame(() => {
            if (_lastInputWasKeyboard) {
                el.querySelector(".cat-modal-close")?.focus({ preventScroll: true });
                return;
            }
            const card = el.querySelector(".cat-modal-card") || el;
            if (!card.hasAttribute("tabindex")) card.setAttribute("tabindex", "-1");
            card.focus({ preventScroll: true });
        });
    }

    function closeCatModal(el) {
        if (!el) return;
        el.classList.remove("is-open");
        el.setAttribute("aria-hidden", "true");
        if (el === audioModalEl) { stopPreview(); stopSpkMeter(); stopMicTest(); }
        if (el === currentCatModal) currentCatModal = null;
        updateCatValues();
        /* Возвращаем фокус на строку категории, с которой модалка открыта. */
        if (_lastInputWasKeyboard && lastCatTrigger && typeof lastCatTrigger.focus === "function") {
            lastCatTrigger.focus({ preventScroll: true });
        } else if (el.contains(document.activeElement)) {
            document.activeElement.blur();
        }
        lastCatTrigger = null;
    }

    function onAudioModalOpen() {
        applyAudioControlsFromState();
        populateDeviceSelects();
        startPreview();
        startSpkMeter();
    }

    function onInterfaceModalOpen() {
        applyLangToggleUI();
        applyStreamerToggleUI();
        applyBgThemeSegUI();
        applyThemeSegUI();
        applyUiScaleSliderUI();
        const name = state.nickname || window.currentUsername || "void";
        const nameEl = document.getElementById("scalePreviewName");
        if (nameEl) nameEl.textContent = name;
    }

    function onProfileModalOpen() {
        applyNickInputUI();
        populateProfileCard();
    }

    /* Короткий UID (FNV-1a → 8 hex). Технический ID — UPPERCASE по гайду. */
    function populateProfileCard() {
        const name = state.nickname || window.currentUsername || "";
        updateProfileName(name, false);
        window.VoidFriendsUI?.mountProfile(
            document.getElementById("profileFriendsSlot"),
            document.getElementById("profileTag"));
    }

    function updateProfileName(name, animate) {
        const nameEl = document.getElementById("profileName");
        if (!nameEl) return;
        const apply = () => {
            nameEl.textContent = (typeof displayNick === "function" ? displayNick(name) : name) || "—";
            const premium = typeof isPremiumNickname === "function" && isPremiumNickname(name);
            nameEl.classList.toggle("premium", !!premium);
        };
        if (!animate) { apply(); return; }
        nameEl.classList.add("is-swapping");
        setTimeout(() => {
            apply();
            nameEl.classList.remove("is-swapping");
        }, 140);
    }

    /* Ник поменялся (в поле профиля / из комнаты) — обновляем карточку профиля
       на лету. Раньше карточка обновлялась только при переоткрытии окна. */
    document.addEventListener("void:nickname-changed", () => {
        updateProfileName(state.nickname || window.currentUsername || "", true);
        updateCatValues();
    });

    /* Сводные значения справа в строках категорий — короткий отпечаток
       текущего состояния, как в макете («en · silence · 100%»). */
    function updateCatValues() {
        const set = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text || "";
        };
        set("catValueProfile", state.nickname || (window.currentUsername || ""));
        set("catValueAudio", `in ${Math.round(state.audioInGain * 100)} / out ${Math.round(state.audioOutGain * 100)}`);
        set("catValueInterface", `${state.lang} · ${state.bgTheme}`);
        /* hotkeysEnabled / closeAction / autoStart живут в том же STORAGE_KEY,
           но переключаются из app-settings.js — поэтому читаем СВЕЖИЕ значения
           из localStorage, а не из (возможно устаревшего) state. */
        let hkEnabled = state.hotkeysEnabled;
        let closeAction = state.closeAction;
        let autoStart = state.autoStart;
        try {
            const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
            if (typeof raw.hotkeysEnabled === "boolean") hkEnabled = raw.hotkeysEnabled;
            if (raw.closeAction === "close" || raw.closeAction === "minimize") closeAction = raw.closeAction;
            if (typeof raw.autoStart === "boolean") autoStart = raw.autoStart;
        } catch {}
        /* Поля английские во всех остальных категориях — держим "on"/"off"
           без русификации, иначе одно русское слово выбивается из ряда. */
        set("catValueHotkeys", hkEnabled ? "on" : "off");
        set("catValueApp", `${closeAction === "close" ? "close" : "tray"} · ${autoStart ? "on" : "off"}`);
    }

    /* ===== support modal ===== */
    function buildSupportModal() {
        if (document.getElementById("supportModal")) return;

        const coinsHtml = SUPPORT_COINS.map(c => `
            <div class="support-coin" data-coin="${c.id}">
                <span class="support-coin-label" data-i18n="${c.labelKey}">${t(c.labelKey)}</span>
                <div class="support-coin-row">
                    <button type="button" class="support-coin-addr"
                        data-address="${c.address}"
                        data-i18n-attr="aria-label:support.copy.title"
                        aria-label="${t("support.copy.title")}">
                        <span class="support-coin-addr-text">${c.address}</span>
                        <span class="support-coin-copied" data-i18n="support.copied">${t("support.copied")}</span>
                    </button>
                    <button type="button" class="support-coin-qr"
                        data-address="${c.address}" data-coin-id="${c.id}"
                        data-i18n-attr="aria-label:support.qr.show"
                        aria-label="${t("support.qr.show")}">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/>
                            <path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 19h1M20 14v1.5"/>
                        </svg>
                    </button>
                </div>
            </div>
        `).join("");

        supportModalEl = document.createElement("div");
        supportModalEl.className = "support-modal";
        supportModalEl.id = "supportModal";
        supportModalEl.setAttribute("aria-hidden", "true");
        supportModalEl.setAttribute("role", "dialog");
        supportModalEl.setAttribute("aria-labelledby", "supportTitle");
        supportModalEl.innerHTML = `
            <div class="support-backdrop" id="supportBackdrop"></div>
            <div class="support-card">
                <button type="button" class="support-close" id="supportClose"
                    data-i18n-attr="aria-label:support.qr.close"
                    aria-label="${t("support.qr.close")}">
                    <svg class="cat-modal-x" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 6l12 12"/>
                        <path d="M18 6L6 18"/>
                    </svg>
                    <svg class="cat-modal-back" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
                </button>
                <div class="support-content">
                    <div class="support-head">
                        <svg class="support-head-heart" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M12 21s-7-4.35-9.5-8.5C.7 9 2.6 5 6.2 5c2 0 3.4 1.1 4.3 2.4l1.5 2 1.5-2C14.4 6.1 15.8 5 17.8 5c3.6 0 5.5 4 3.7 7.5C19 16.65 12 21 12 21z"/>
                        </svg>
                        <h2 class="support-title" id="supportTitle" data-i18n="support.title">${t("support.title")}</h2>
                    </div>
                    <p class="support-body" data-i18n="support.body">${t("support.body")}</p>
                    <div class="support-methods">
                        <a class="support-method" id="supportBankBtn" href="${SUPPORT_BANK_URL}"
                            target="_blank" rel="noopener noreferrer">
                            <svg class="support-method-icon" viewBox="0 0 24 24" aria-hidden="true">
                                <rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h3"/>
                            </svg>
                            <span class="support-method-text">
                                <span class="support-method-title" data-i18n="support.method.bank">${t("support.method.bank")}</span>
                                <span class="support-method-sub" data-i18n="support.method.bank.sub">${t("support.method.bank.sub")}</span>
                            </span>
                            <svg class="support-method-end" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16L16 8M9.5 8H16v6.5"/></svg>
                        </a>
                    </div>
                    <div class="support-or" aria-hidden="true"><span data-i18n="support.or">${t("support.or")}</span></div>
                    <div class="support-coins">${coinsHtml}</div>
                </div>
            </div>
        `;

        supportQrModalEl = document.createElement("div");
        supportQrModalEl.className = "support-qr-modal";
        supportQrModalEl.id = "supportQrModal";
        supportQrModalEl.setAttribute("aria-hidden", "true");
        supportQrModalEl.setAttribute("role", "dialog");
        supportQrModalEl.innerHTML = `
            <div class="support-qr-backdrop" id="supportQrBackdrop"></div>
            <div class="support-qr-card">
                <button type="button" class="support-qr-close" id="supportQrClose"
                    data-i18n-attr="aria-label:support.qr.close"
                    aria-label="${t("support.qr.close")}">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 6l12 12"/>
                        <path d="M18 6L6 18"/>
                    </svg>
                </button>
                <span class="support-qr-title" id="supportQrLabel" data-i18n="support.qr.title">${t("support.qr.title")}</span>
                <div class="support-qr-figure" id="supportQrFigure" aria-hidden="true"></div>
                <span class="support-qr-addr" id="supportQrAddr"></span>
            </div>
        `;

        document.body.appendChild(supportModalEl);
        document.body.appendChild(supportQrModalEl);

        supportQrFigureEl = supportQrModalEl.querySelector("#supportQrFigure");
        supportQrLabelEl = supportQrModalEl.querySelector("#supportQrAddr");

        supportModalEl.querySelector("#supportBackdrop").addEventListener("click", closeSupportModal);
        supportModalEl.querySelector("#supportClose").addEventListener("click", closeSupportModal);

        supportModalEl.querySelector("#supportBankBtn").addEventListener("click", (e) => {
            e.preventDefault();
            if (typeof openExternalUrl === "function") openExternalUrl(SUPPORT_BANK_URL);
            else window.open(SUPPORT_BANK_URL, "_blank", "noopener,noreferrer");
        });

        supportModalEl.querySelectorAll(".support-coin-addr").forEach(btn => {
            btn.addEventListener("click", () => copySupportAddress(btn));
        });
        supportModalEl.querySelectorAll(".support-coin-qr").forEach(btn => {
            btn.addEventListener("click", () => {
                const addr = btn.dataset.address || "";
                const coin = SUPPORT_COINS.find(c => c.id === btn.dataset.coinId);
                openSupportQr(addr, coin ? t(coin.labelKey) : "", coin ? coin.qr : "");
            });
        });

        supportQrModalEl.querySelector("#supportQrBackdrop").addEventListener("click", closeSupportQr);
        supportQrModalEl.querySelector("#supportQrClose").addEventListener("click", closeSupportQr);
    }

    function openSupportModal() {
        if (!supportModalEl) return;
        supportModalEl.classList.add("is-open");
        supportModalEl.setAttribute("aria-hidden", "false");
    }

    function closeSupportModal() {
        if (!supportModalEl) return;
        supportModalEl.classList.remove("is-open");
        supportModalEl.setAttribute("aria-hidden", "true");
        /* QR закроем тоже — он бессмыслен без родительской модалки. */
        closeSupportQr();
    }

    function openSupportQr(address, coinLabel, qrSrc) {
        if (!supportQrModalEl || !supportQrFigureEl) return;
        const src = qrSrc || "";
        const alt = coinLabel || t("support.qr.title");
        /* QR рисуется из адреса общим рендером (js/qr.js) — в стиле войда.
           PNG из static/qr — запасной вариант, если рендер не загрузился. */
        supportQrFigureEl.innerHTML = "";
        const fig = supportQrFigureEl;
        const fallback = () => { if (src) fig.innerHTML = `<img src="${src}" alt="${alt}" draggable="false">`; };
        if (window.VoidQR) window.VoidQR.svg(address).then(svg => { fig.innerHTML = svg; }).catch(fallback);
        else fallback();
        if (supportQrLabelEl) supportQrLabelEl.textContent = address;
        const titleEl = supportQrModalEl.querySelector("#supportQrLabel");
        if (titleEl) titleEl.textContent = alt;
        supportQrModalEl.classList.add("is-open");
        supportQrModalEl.setAttribute("aria-hidden", "false");
    }

    function closeSupportQr() {
        if (!supportQrModalEl) return;
        supportQrModalEl.classList.remove("is-open");
        supportQrModalEl.setAttribute("aria-hidden", "true");
    }

    async function copySupportAddress(btnEl) {
        const addr = btnEl.dataset.address || "";
        if (!addr) return;
        try {
            await navigator.clipboard.writeText(addr);
        } catch (_) {
            /* fallback: невидимый textarea + execCommand для старых браузеров /
               http-контекстов. clipboard-API требует secure context. */
            try {
                const ta = document.createElement("textarea");
                ta.value = addr;
                ta.style.position = "fixed";
                ta.style.opacity = "0";
                document.body.appendChild(ta);
                ta.select();
                document.execCommand("copy");
                document.body.removeChild(ta);
            } catch (_) { return; }
        }
        btnEl.classList.add("is-copied");
        clearTimeout(btnEl._copyT);
        btnEl._copyT = setTimeout(() => btnEl.classList.remove("is-copied"), 1200);
    }

    /* ===== bug-report modal ===== */

    /** Кэп на длину описания/контакта. Сервер тоже валидирует — здесь UX-кэп. */
    const BUG_DESC_MAX = 5000;
    const BUG_CONTACT_MAX = 200;

    function buildBugModal() {
        if (document.getElementById("bugModal")) return;

        bugModalEl = document.createElement("div");
        bugModalEl.className = "bug-modal";
        bugModalEl.id = "bugModal";
        bugModalEl.setAttribute("aria-hidden", "true");
        bugModalEl.setAttribute("role", "dialog");
        bugModalEl.setAttribute("aria-labelledby", "bugTitle");
        bugModalEl.innerHTML = `
            <div class="bug-backdrop" id="bugBackdrop"></div>
            <div class="bug-card">
                <button type="button" class="bug-close" id="bugClose"
                    data-i18n-attr="aria-label:bug.thanks.close"
                    aria-label="${t("bug.thanks.close")}">
                    <svg class="cat-modal-x" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 6l12 12"/>
                        <path d="M18 6L6 18"/>
                    </svg>
                    <svg class="cat-modal-back" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>
                </button>

                <div class="bug-view bug-view--form" id="bugFormView">
                    <div class="bug-head">
                        <svg class="bug-head-ic" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M5 3v18"/>
                            <path d="M5 4h12l-2 3 2 3H5"/>
                        </svg>
                        <h2 class="bug-title" id="bugTitle" data-i18n="bug.title">${t("bug.title")}</h2>
                    </div>
                    <p class="bug-body" data-i18n="bug.body">${t("bug.body")}</p>

                    <form class="bug-form" id="bugForm" autocomplete="off">
                        <textarea
                            id="bugDesc"
                            class="bug-input bug-input--desc"
                            rows="5"
                            maxlength="${BUG_DESC_MAX}"
                            data-i18n-placeholder="bug.desc.placeholder"
                            placeholder="${t("bug.desc.placeholder")}"
                            required
                        ></textarea>

                        <div class="bug-field">
                            <input
                                type="text"
                                id="bugContact"
                                class="bug-input"
                                maxlength="${BUG_CONTACT_MAX}"
                                data-i18n-placeholder="bug.contact.placeholder"
                                placeholder="${t("bug.contact.placeholder")}"
                            />
                            <span class="bug-hint" data-i18n="bug.contact.hint">${t("bug.contact.hint")}</span>
                        </div>

                        <div class="bug-error" id="bugError" aria-live="polite"></div>

                        <button type="submit" class="bug-submit" id="bugSubmit"
                            data-label-idle="${t("bug.submit")}"
                            data-label-sending="${t("bug.submitting")}">
                            <span class="bug-submit-label" data-i18n="bug.submit">${t("bug.submit")}</span>
                        </button>
                    </form>
                </div>

                <div class="bug-view bug-view--success" id="bugSuccessView" hidden>
                    <svg class="bug-success-heart" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 21s-7-4.35-9.5-8.5C.7 9 2.6 5 6.2 5c2 0 3.4 1.1 4.3 2.4l1.5 2 1.5-2C14.4 6.1 15.8 5 17.8 5c3.6 0 5.5 4 3.7 7.5C19 16.65 12 21 12 21z"/>
                    </svg>
                    <h2 class="bug-title" data-i18n="bug.thanks.title">${t("bug.thanks.title")}</h2>
                    <p class="bug-body" data-i18n="bug.thanks.body">${t("bug.thanks.body")}</p>
                    <button type="button" class="bug-success-close" id="bugSuccessClose" data-i18n="bug.thanks.close">${t("bug.thanks.close")}</button>
                </div>
            </div>
        `;

        document.body.appendChild(bugModalEl);

        bugFormViewEl    = bugModalEl.querySelector("#bugFormView");
        bugSuccessViewEl = bugModalEl.querySelector("#bugSuccessView");
        bugDescEl        = bugModalEl.querySelector("#bugDesc");
        bugContactEl     = bugModalEl.querySelector("#bugContact");
        bugSubmitEl      = bugModalEl.querySelector("#bugSubmit");
        bugErrorEl       = bugModalEl.querySelector("#bugError");

        bugModalEl.querySelector("#bugBackdrop").addEventListener("click", closeBugModal);
        bugModalEl.querySelector("#bugClose").addEventListener("click", closeBugModal);
        bugModalEl.querySelector("#bugSuccessClose").addEventListener("click", closeBugModal);
        bugModalEl.querySelector("#bugForm").addEventListener("submit", submitBugReport);
    }

    /* ===== Dev-режим: показ UI + инструменты ===== */

    /* Реакция на активацию dev-режима (событие void:devmode-changed): раскрываем
       dev-категорию в настройках и мигаем галочкой у версии. */
    function revealDevUi() {
        /* Класс .dev-on на панели показывает dev-категорию (см. settings.css).
           Остальные dev-инструменты живут в её модалке «разработчик». */
        panelEl?.classList.add("dev-on");
        flashDevCheck();
    }

    function flashDevCheck() {
        if (!devCheckEl) return;
        devCheckEl.classList.add("is-visible");
        clearTimeout(devCheckEl._t);
        devCheckEl._t = setTimeout(() => devCheckEl.classList.remove("is-visible"), 1500);
    }

    /* Админка живёт на соседнем поддомене admin.* (app.X → admin.X, локально
       admin.localhost:порт). Открываем через общий хелпер openExternalUrl
       (desktop→open_external, web→новый таб) — в WebView2 window.open новых
       окон не создаёт. База: VoidApiBase (прод в bundled) либо origin страницы. */
    function openAdminPanel() {
        const url = new URL(window.VoidApiBase || window.location.origin);
        const host = url.hostname;
        url.hostname = /^(localhost|[\d.]+)$/.test(host) ? "admin.localhost" : "admin." + host.replace(/^app\./, "");
        url.pathname = "/";
        openExternalUrl(url.origin + "/");
    }

    function buildDevModal() {
        if (document.getElementById("catModalDev")) return;
        const devIcon = `<svg viewBox="0 0 24 24"><path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13 5l-2 14"/></svg>`;
        const devtoolsTile = window.VoidPlatform === "desktop" ? `
                <button type="button" class="dev-tile" id="devOpenDevtools">
                    <svg class="dev-tile-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/></svg>
                    <span class="dev-tile-label" data-i18n="dev.devtools">${t("dev.devtools")}</span>
                </button>` : "";
        devModalEl = buildCatModalShell("catModalDev", "settings.cat.dev", `
            <div class="dev-grid">
                <button type="button" class="dev-tile" id="devAdminPanel"
                    data-i18n-attr="aria-label:settings.admin" aria-label="${t("settings.admin")}">
                    <svg class="dev-tile-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="4.5" y="11" width="3.6" height="9" rx="0.6"/>
                        <rect x="10.2" y="5" width="3.6" height="15" rx="0.6"/>
                        <rect x="15.9" y="14" width="3.6" height="6" rx="0.6"/>
                    </svg>
                    <span class="dev-tile-label" data-i18n="settings.admin">${t("settings.admin")}</span>
                </button>
                ${devtoolsTile}
                <button type="button" class="dev-tile" id="devToggleHud">
                    <svg class="dev-tile-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 20h8"/></svg>
                    <span class="dev-tile-label" data-i18n="dev.hud">${t("dev.hud")}</span>
                </button>
                <button type="button" class="dev-tile" id="devScreenLab">
                    <svg class="dev-tile-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="12" rx="1.5"/><circle cx="12" cy="11" r="2.2"/><path d="M8 20h8"/></svg>
                    <span class="dev-tile-label" data-i18n="dev.lab">${t("dev.lab")}</span>
                </button>
                <button type="button" class="dev-tile" id="devCopyDiag">
                    <svg class="dev-tile-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="1.4"/><path d="M5 15V5.5A1.5 1.5 0 0 1 6.5 4H15"/></svg>
                    <span class="dev-tile-label" data-i18n="dev.copyDiag">${t("dev.copyDiag")}</span>
                </button>
            </div>
            <label class="toggle-row">
                <span class="toggle-row-text">
                    <span class="toggle-row-label" data-i18n="dev.forceRelay">${t("dev.forceRelay")}</span>
                    <span class="toggle-row-hint" data-i18n="dev.forceRelay.hint">${t("dev.forceRelay.hint")}</span>
                </span>
                <span class="vswitch">
                    <input type="checkbox" id="devForceRelay"/>
                    <span class="vswitch-track"></span>
                </span>
            </label>
        `, devIcon);

        devModalEl.querySelector("#devAdminPanel")?.addEventListener("click", openAdminPanel);
        devModalEl.querySelector("#devOpenDevtools")?.addEventListener("click", () => {
            try { window.__TAURI__?.core?.invoke("open_devtools"); } catch (_) {}
        });
        devModalEl.querySelector("#devToggleHud")?.addEventListener("click", () => {
            try { window.__voidToggleHud?.(); } catch (_) {}
        });
        devModalEl.querySelector("#devScreenLab")?.addEventListener("click", () => {
            try { window.VoidScreenLab?.togglePanel(); } catch (_) {}
        });
        devModalEl.querySelector("#devCopyDiag")?.addEventListener("click", copyDiagnostics);
        forceRelayEl = devModalEl.querySelector("#devForceRelay");
        forceRelayEl?.addEventListener("change", () => {
            try { window.__voidSetForceRelay?.(forceRelayEl.checked); } catch (_) {}
        });
        applyI18n(devModalEl);
    }

    function onDevModalOpen() {
        /* Синхронизируем тумблер с реальным состоянием (на случай если его
           меняли, а модалку переоткрыли). */
        if (forceRelayEl) forceRelayEl.checked = (typeof forceRelay !== "undefined") && !!forceRelay;
    }

    async function copyDiagnostics() {
        let text;
        try {
            const rep = window.__voidCollectDiag ? await window.__voidCollectDiag() : {};
            text = JSON.stringify(rep, null, 2);
        } catch (e) {
            text = "diag error: " + (e && e.message ? e.message : String(e));
        }
        let ok = false;
        try {
            await navigator.clipboard.writeText(text);
            ok = true;
        } catch (_) {
            try {
                const ta = document.createElement("textarea");
                ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
                document.body.appendChild(ta); ta.select();
                document.execCommand("copy"); document.body.removeChild(ta);
                ok = true;
            } catch (_) {}
        }
        const btn = devModalEl?.querySelector("#devCopyDiag .dev-tile-label");
        if (ok && btn) {
            const prev = btn.textContent;
            btn.textContent = t("dev.copyDiag.done");
            clearTimeout(btn._t);
            btn._t = setTimeout(() => { btn.textContent = prev; }, 1200);
        }
    }

    function openBugModal() {
        if (!bugModalEl) return;
        /* Возвращаемся к форме (на случай если предыдущее открытие закончилось success). */
        showBugFormView();
        bugErrorEl.textContent = "";
        bugErrorEl.classList.remove("is-visible");
        bugModalEl.classList.add("is-open");
        bugModalEl.setAttribute("aria-hidden", "false");
        /* Микро-задержка чтобы анимация открытия не съела focus. На таче не
           фокусируем вовсе: клавиатура выпрыгивала сама, iOS зумил страницу под
           поле и оставлял её съехавшей со скроллами в обе стороны. */
        if (!window.matchMedia?.("(pointer: coarse)").matches) {
            setTimeout(() => bugDescEl?.focus(), 60);
        }
    }

    function closeBugModal() {
        if (!bugModalEl) return;
        bugModalEl.classList.remove("is-open");
        bugModalEl.setAttribute("aria-hidden", "true");
    }

    function showBugFormView() {
        bugFormViewEl.hidden = false;
        bugSuccessViewEl.hidden = true;
    }

    function showBugSuccessView() {
        bugFormViewEl.hidden = true;
        bugSuccessViewEl.hidden = false;
    }

    async function submitBugReport(e) {
        e.preventDefault();
        if (bugSubmitting) return;

        const description = (bugDescEl.value || "").trim();
        const contact = (bugContactEl.value || "").trim().slice(0, BUG_CONTACT_MAX);

        if (!description) {
            showBugError(t("bug.error.empty"));
            return;
        }

        bugSubmitting = true;
        bugSubmitEl.disabled = true;
        bugSubmitEl.querySelector(".bug-submit-label").textContent =
            bugSubmitEl.dataset.labelSending;
        bugErrorEl.classList.remove("is-visible");

        /* log.bugReport() возвращает JSON-строку. На свежей вкладке без peers
           она будет короткой; в активной комнате — до десятков КБ. Сервер
           сам режет до safe-limit'а, здесь не паримся о размере. */
        let report = "";
        try {
            if (window.log?.bugReport) report = await window.log.bugReport();
        } catch (_) { /* не критично — отправим без него */ }

        try {
            const res = await fetch((window.VoidApiBase || "") + "/api/report-bug", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    description: description.slice(0, BUG_DESC_MAX),
                    contact,
                    report,
                    lang: state.lang
                })
            });
            if (res.status === 429) {
                showBugError(t("bug.error.rate"));
                return;
            }
            if (!res.ok) {
                showBugError(t("bug.error"));
                return;
            }
            /* Очищаем форму, чтобы при следующем открытии было чисто. */
            bugDescEl.value = "";
            bugContactEl.value = "";
            showBugSuccessView();
        } catch (_) {
            showBugError(t("bug.error"));
        } finally {
            bugSubmitting = false;
            bugSubmitEl.disabled = false;
            bugSubmitEl.querySelector(".bug-submit-label").textContent =
                bugSubmitEl.dataset.labelIdle;
        }
    }

    function showBugError(msg) {
        bugErrorEl.textContent = msg;
        bugErrorEl.classList.add("is-visible");
    }

    function applyLangToggleUI() {
        if (!langSegEl) return;
        langSegEl.querySelectorAll(".vseg-btn").forEach(b => {
            b.classList.toggle("is-active", b.dataset.val === state.lang);
        });
    }

    function applyStreamerToggleUI() {
        if (!streamerInputEl) return;
        streamerInputEl.checked = !!state.streamer;
    }

    /** Синхронизирует слайдер «масштаб интерфейса» с текущим state.uiScale.
     *  Сбрасывает pending-значение и гасит кнопку «применить» (мы только что
     *  привели слайдер к уже применённому масштабу). */
    function applyUiScaleSliderUI() {
        if (!uiScaleEl) return;
        const pct = Math.round(state.uiScale * 100);
        uiScaleEl.value = String(pct);
        if (uiScaleValueEl) uiScaleValueEl.textContent = pct + "%";
        pendingUiScale = null;
        setScaleApplyEnabled(false);
        applyScalePreview(state.uiScale);
    }

    /* Превью масштаба: показываем будущий размер относительно уже применённого
       (модалка сама отрисована в текущем масштабе, поэтому previewScale=1 при
       совпадении). transform-origin слева — превью «растёт» вправо, не прыгает. */
    function applyScalePreview(targetScale) {
        if (!scalePreviewInnerEl) return;
        const rel = targetScale / (state.uiScale || 1);
        scalePreviewInnerEl.style.transform = `scale(${rel})`;
    }

    function setScaleApplyEnabled(on) {
        if (!uiScaleApplyEl) return;
        uiScaleApplyEl.disabled = !on;
        uiScaleApplyEl.classList.toggle("is-active", !!on);
    }

    /* Cards = «void» + every theme in its window (js/themes.js). No theme in
       season → the whole row is hidden: nothing to choose. "" (by calendar)
       shows as what is really on now. Re-run on every open of the modal. */
    const THEME_VOID_PREV = `<svg viewBox="-32 0 204 58" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <circle class="theme-prev-ring" cx="70" cy="32" r="13"/><circle class="theme-prev-dot" cx="70" cy="32" r="2"/></svg>`;
    function applyThemeSegUI() {
        if (!themeSegEl) return;
        const themes = window.VoidThemes?.available() || [];
        const show = themes.length > 0;
        document.getElementById("settingsThemeRow").style.display = show ? "" : "none";
        document.getElementById("settingsThemeDivider").style.display = show ? "" : "none";
        if (!show) return;
        const ids = themes.map(th => th.id).join(",");
        if (themeSegEl.dataset.ids !== ids) {
            themeSegEl.dataset.ids = ids;
            const card = (val, name, prev, mod) =>
                `<button type="button" class="bg-thumb" data-val="${val}" role="tab">` +
                `<span class="bg-thumb-prev theme-prev${mod}">${prev}</span>` +
                `<span class="bg-thumb-name">${name}<span class="bg-thumb-dot"></span></span></button>`;
            themeSegEl.innerHTML = card("void", "void", THEME_VOID_PREV, "") +
                themes.map(th => card(th.id, th.name, th.preview, ` theme-prev--${th.id}`)).join("");
        }
        const cur = window.VoidThemes.current() || "void";
        themeSegEl.querySelectorAll(".bg-thumb").forEach(b => {
            b.classList.toggle("is-active", b.dataset.val === cur);
        });
    }
    function getTheme() { return state.theme; }
    function setTheme(name) {
        if (name !== "void" && !window.VoidThemes?.get(name)) return;
        state.theme = name;
        saveState();
        document.dispatchEvent(new CustomEvent("void:theme-changed", { detail: { theme: name } }));
        applyThemeSegUI();
    }

    function applyBgThemeSegUI() {
        if (!bgThemeSegEl) return;
        bgThemeSegEl.querySelectorAll(".bg-thumb").forEach(b => {
            b.classList.toggle("is-active", b.dataset.val === state.bgTheme);
        });
    }

    /* ===== AUDIO devices / sliders ===== */

    /* Колёсико мыши над range-слайдером: крутим вверх — громче, вниз — тише.
       Меняем value и диспатчим штатный `input` — вся логика (setAudioInGain,
       лейблы) остаётся одна. preventDefault, чтобы колесо не скроллило модалку.

       Шаг считаем не по знаку дельты, а щелчками из VoidWheel (js/config.js):
       на мыши это по-прежнему один шаг за щелчок, а тачпад macOS перестаёт
       гнать ползунок в упор за один свайп. */
    const WHEEL_STEP = 5;
    function attachWheelToSlider(el) {
        if (!el) return;
        el.addEventListener("wheel", (e) => {
            if (el.disabled) return;
            e.preventDefault();
            const notches = window.VoidWheel
                ? window.VoidWheel.notches(e)
                : (e.deltaY < 0 ? 1 : -1);
            if (!notches) return;
            const min = Number(el.min), max = Number(el.max);
            const next = Math.min(max, Math.max(min, Number(el.value) + notches * WHEEL_STEP));
            if (next === Number(el.value)) return;
            el.value = next;
            el.dispatchEvent(new Event("input", { bubbles: true }));
        }, { passive: false });
    }

    function bindAudioControls() {
        if (!micGainEl) return;

        micGainEl.addEventListener("input", () => {
            const v = Number(micGainEl.value) / 100;
            setAudioInGain(v);
            updateGainLabels();
            updateCatValues();
            /* Если идёт проверка микрофона — сразу применяем новый уровень. */
            if (_micTestGain) _micTestGain.gain.value = v;
        });
        spkGainEl.addEventListener("input", () => {
            const v = Number(spkGainEl.value) / 100;
            setAudioOutGain(v);
            updateGainLabels();
            updateCatValues();
        });
        attachWheelToSlider(micGainEl);
        attachWheelToSlider(spkGainEl);

        if (uiScaleEl) {
            /* input — НЕ применяем масштаб глобально (иначе модалка и сам
               слайдер пересчитываются под курсором). Вместо этого: обновляем
               цифру, двигаем превью в реальном времени и «зажигаем» кнопку
               применения. Глобальный --ui-scale меняется только по клику на
               галочку справа от слайдера. */
            uiScaleEl.addEventListener("input", () => {
                const next = Number(uiScaleEl.value) / 100;
                pendingUiScale = next;
                if (uiScaleValueEl) uiScaleValueEl.textContent = uiScaleEl.value + "%";
                applyScalePreview(next);
                setScaleApplyEnabled(Math.abs(next - state.uiScale) > 1e-6);
            });
        }

        uiScaleApplyEl?.addEventListener("click", () => {
            if (pendingUiScale == null) return;
            setUiScale(pendingUiScale);
            /* applyUiScaleSliderUI пересинхронит превью/кнопку под новый масштаб. */
            applyUiScaleSliderUI();
            updateCatValues();
        });

        spkTestBtnEl?.addEventListener("click", () => playTestTone());
        micTestBtnEl?.addEventListener("click", toggleMicTest);

        /* Громкость звуков приложения: слайдер + выключатель. */
        sfxVolumeEl?.addEventListener("input", () => {
            setSfxVolume(Number(sfxVolumeEl.value) / 100);
            applySfxUI();
            updateCatValues();
        });
        attachWheelToSlider(sfxVolumeEl);
        sfxToggleEl?.addEventListener("change", () => {
            setSfxEnabled(sfxToggleEl.checked);
            applySfxUI();
        });

        /* devicechange — пользователь воткнул наушники, поменял USB-микрофон.
           Перебираем список без участия пользователя. */
        if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
            navigator.mediaDevices.addEventListener("devicechange", () => {
                if (audioModalEl?.classList.contains("is-open")) {
                    populateDeviceSelects();
                }
            });
        }
    }

    /* ===== custom dropdown =====
       Полностью свой компонент: нативный <select> рендерит popup OS-средствами
       и не уважает CSS (особенно <option> на тёмной теме на Windows/Linux).
       Свой даёт hover/keyboard-nav/скруглённые углы — попадает в эстетику. */
    function createDropdown(rootEl, opts) {
        const onChange = opts?.onChange || (() => {});
        const triggerEl = rootEl.querySelector(".settings-dropdown-trigger");
        const currentEl = rootEl.querySelector(".settings-dropdown-current");
        const menuEl = rootEl.querySelector(".settings-dropdown-menu");
        const defaultLabelKey = currentEl?.dataset.defaultLabel || "settings.audio.default";

        let value = "";
        let options = [];   // [{value, label}]
        let isOpen = false;
        let activeIndex = -1;

        function syncLabel() {
            if (!currentEl) return;
            const found = options.find(o => o.value === value);
            currentEl.textContent = found ? found.label : t(defaultLabelKey);
        }

        function render() {
            menuEl.innerHTML = "";
            options.forEach((opt, i) => {
                const li = document.createElement("li");
                li.className = "settings-dropdown-option";
                li.setAttribute("role", "option");
                li.dataset.value = opt.value;
                li.textContent = opt.label;
                if (opt.value === value) {
                    li.classList.add("is-selected");
                    li.setAttribute("aria-selected", "true");
                }
                li.addEventListener("click", (e) => {
                    e.stopPropagation();
                    pickByIndex(i);
                });
                li.addEventListener("mouseenter", () => setActive(i));
                menuEl.appendChild(li);
            });
            syncLabel();
        }

        function setActive(i) {
            activeIndex = i;
            Array.from(menuEl.children).forEach((el, idx) => {
                el.classList.toggle("is-active", idx === i);
            });
            /* Скроллим в видимую область, если меню длиннее видимой части. */
            const active = menuEl.children[i];
            if (active && typeof active.scrollIntoView === "function") {
                active.scrollIntoView({ block: "nearest" });
            }
        }

        function pickByIndex(i) {
            const opt = options[i];
            if (!opt) return;
            setValue(opt.value, /*fireChange*/ true);
            close();
            triggerEl.focus();
        }

        function setOptions(list) {
            options = list.slice();
            render();
        }

        function setValue(v, fireChange) {
            const prev = value;
            value = v == null ? "" : String(v);
            Array.from(menuEl.children).forEach(el => {
                const isSel = el.dataset.value === value;
                el.classList.toggle("is-selected", isSel);
                if (isSel) el.setAttribute("aria-selected", "true");
                else el.removeAttribute("aria-selected");
            });
            syncLabel();
            if (fireChange && prev !== value) onChange(value);
        }

        function open() {
            if (isOpen) return;
            isOpen = true;
            rootEl.classList.add("is-open");
            menuEl.setAttribute("aria-hidden", "false");
            triggerEl.setAttribute("aria-expanded", "true");
            const idx = options.findIndex(o => o.value === value);
            setActive(idx >= 0 ? idx : 0);
        }

        function close() {
            if (!isOpen) return;
            isOpen = false;
            rootEl.classList.remove("is-open");
            menuEl.setAttribute("aria-hidden", "true");
            triggerEl.setAttribute("aria-expanded", "false");
        }

        triggerEl.addEventListener("click", (e) => {
            e.stopPropagation();
            isOpen ? close() : open();
        });

        triggerEl.addEventListener("keydown", (e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (!isOpen) { open(); return; }
                const step = e.key === "ArrowDown" ? 1 : -1;
                setActive((activeIndex + step + options.length) % options.length);
            } else if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (!isOpen) open();
                else pickByIndex(activeIndex);
            } else if (e.key === "Escape" && isOpen) {
                e.preventDefault();
                e.stopPropagation();
                close();
            } else if (e.key === "Tab" && isOpen) {
                /* Tab — закрываем, но не отменяем default: фокус уйдёт штатно. */
                close();
            }
        });

        /* Клик вне дропдауна — закрыть. Один листенер на все инстансы — ок. */
        document.addEventListener("click", (e) => {
            if (isOpen && !rootEl.contains(e.target)) close();
        });

        return { setOptions, setValue, getValue: () => value };
    }

    /* Desktop faders fill bottom-up, phone meters left to right. */
    function meterAxis(fill) {
        return fill.classList.contains("vmeter-fill") ? "height" : "width";
    }

    function updateGainLabels() {
        /* «100%»: число и знак (см. .adev-value). */
        const fmt = (v) => `<b>${Math.round(v * 100)}</b>%`;
        if (micGainValueEl) micGainValueEl.innerHTML = fmt(state.audioInGain);
        if (spkGainValueEl) spkGainValueEl.innerHTML = fmt(state.audioOutGain);
        /* Метр динамиков НЕ привязан к положению фейдера — он показывает реальный
           воспроизводимый уровень (см. startSpkMeter, эквалайзер выхода). */
    }

    function applyAudioControlsFromState() {
        if (!micGainEl) return;
        micGainEl.value = String(Math.round(state.audioInGain * 100));
        spkGainEl.value = String(Math.round(state.audioOutGain * 100));
        updateGainLabels();
        if (noiseToggleEl) noiseToggleEl.checked = !!state.noiseSuppression;
        if (camMirrorToggleEl) camMirrorToggleEl.checked = getCamMirror();
        applySfxUI();
    }

    /* Синк UI «громкость звуков приложения»: слайдер, значение, тоггл + гашение
       слайдера когда звуки выключены (disabled + .is-disabled). */
    function applySfxUI() {
        const pct = Math.round(state.sfxVolume * 100);
        if (sfxVolumeEl) {
            sfxVolumeEl.value = String(pct);
            sfxVolumeEl.disabled = !state.sfxEnabled;
        }
        if (sfxVolumeValueEl) sfxVolumeValueEl.textContent = pct + "%";
        if (sfxToggleEl) sfxToggleEl.checked = !!state.sfxEnabled;
        if (sfxVolumeRowEl) sfxVolumeRowEl.classList.toggle("is-disabled", !state.sfxEnabled);
    }

    async function populateDeviceSelects() {
        if (!micDropdown) return;
        if (!navigator.mediaDevices?.enumerateDevices) {
            showAudioHint(t("settings.audio.noSinkId"));
            return;
        }

        let devices = [];
        try {
            devices = await navigator.mediaDevices.enumerateDevices();
        } catch (_) {
            return;
        }

        const ins = devices.filter(d => d.kind === "audioinput");
        const outs = devices.filter(d => d.kind === "audiooutput");

        fillDropdown(micDropdown, ins, state.audioInId, "microphone", "audioInId");
        fillDropdown(spkDropdown, outs, state.audioOutId, "speaker", "audioOutId");

        /* Камера: строка видна, только если в системе есть хоть одна. Телефон
           выбор не показывает: iOS отдаёт каждый модуль отдельным устройством
           (Back Dual Wide, Ultra Wide, Telephoto…), а фронт/тыл и так
           переключает кнопка на своей плитке. */
        const cams = devices.filter(d => d.kind === "videoinput");
        const phone = matchMedia("(hover: none) and (pointer: coarse)").matches;
        const camRow = document.getElementById("settingsCamRow");
        if (camRow) {
            camRow.hidden = !cams.length || phone;
            if (camRow.previousElementSibling?.classList.contains("cam-dev-divider")) {
                camRow.previousElementSibling.hidden = !cams.length;
            }
        }
        const mirrorRow = document.getElementById("settingsCamMirrorRow");
        if (mirrorRow) mirrorRow.hidden = !cams.length;
        if (camDropdown && cams.length) fillDropdown(camDropdown, cams, state.videoInId, "camera", "videoInId");

        /* setSinkId есть только в Chrome/Edge/Firefox 116+; в Safari отсутствует.
           Если API недоступен — гасим dropdown и пишем подсказку. */
        const supportsSinkId = "setSinkId" in HTMLMediaElement.prototype;
        const spkRoot = document.getElementById("settingsSpkDropdown");
        if (!supportsSinkId) {
            spkRoot?.classList.add("is-disabled");
            spkRoot?.querySelector(".settings-dropdown-trigger")?.setAttribute("disabled", "");
            if (spkTestBtnEl) spkTestBtnEl.disabled = true;
            showAudioHint(t("settings.audio.noSinkId"));
            return;
        } else {
            spkRoot?.classList.remove("is-disabled");
            spkRoot?.querySelector(".settings-dropdown-trigger")?.removeAttribute("disabled");
            if (spkTestBtnEl) spkTestBtnEl.disabled = false;
        }

        /* enumerateDevices возвращает имена устройств ТОЛЬКО когда у пользователя
           уже выдан permission на микрофон. Если нет — labels пустые, и юзер
           видит «Microphone 1 / Microphone 2». Подсказываем что делать. */
        const hasLabels = devices.some(d => d.label && d.label.length > 0);
        if (!hasLabels) {
            showAudioHint(t("settings.audio.permHint"));
        } else {
            hideAudioHint();
        }
    }

    function fillDropdown(dropdown, list, savedId, kindLabel, stateKey) {
        const opts = [
            { value: "", label: t("settings.audio.default") }
        ];
        list.forEach((d, i) => {
            opts.push({
                value: d.deviceId,
                label: d.label || `${kindLabel} ${i + 1}`
            });
        });
        dropdown.setOptions(opts);
        /* Если сохранённый id больше не существует — fallback на default. */
        const exists = !savedId || list.some(d => d.deviceId === savedId);
        dropdown.setValue(exists ? (savedId || "") : "", /*fireChange*/ false);
        if (!exists && savedId) {
            if (stateKey === "audioInId") setAudioInId("");
            else if (stateKey === "videoInId") setVideoInId("");
            else setAudioOutId("");
        }
    }

    function showAudioHint(text) {
        if (!audioHintEl) return;
        audioHintEl.textContent = text;
        audioHintEl.classList.add("is-visible");
    }
    function hideAudioHint() {
        if (!audioHintEl) return;
        audioHintEl.textContent = "";
        audioHintEl.classList.remove("is-visible");
    }

    /* ===== mic-level preview =====
       Отдельный поток (не трогает основной localStream) — нужен, чтобы юзер
       видел реакцию уровня при выборе устройства и крутил усиление с
       feedback'ом. Запрашиваем только при открытой панели. */

    async function startPreview() {
        stopPreview();
        if (!navigator.mediaDevices?.getUserMedia) return;
        const id = state.audioInId;
        previewLastDeviceId = id || "default";
        try {
            const constraints = {
                audio: id ? { deviceId: { exact: id } } : true,
                video: false
            };
            previewStream = await navigator.mediaDevices.getUserMedia(constraints);
        } catch (_) {
            /* нет permission / устройство пропало — просто молчим, meter
               останется на нуле. Подсказка про permission уже видна. */
            return;
        }
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            previewCtx = new Ctx();
            const src = previewCtx.createMediaStreamSource(previewStream);
            previewAnalyser = previewCtx.createAnalyser();
            previewAnalyser.fftSize = 256;
            previewAnalyser.smoothingTimeConstant = 0.5;
            src.connect(previewAnalyser);
            runPreviewLoop();
            /* Лейблы могли быть пустыми до permission — теперь они есть,
               пере-наполняем select'ы. */
            populateDeviceSelects();
        } catch (_) {
            stopPreview();
        }
    }

    function runPreviewLoop() {
        if (!previewAnalyser) return;
        const data = new Uint8Array(previewAnalyser.frequencyBinCount);
        const tick = () => {
            if (!previewAnalyser || !micMeterFillEl) { previewRaf = null; return; }
            previewAnalyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            const avg = sum / data.length;
            /* avg в [0..255]; нормальная речь даёт 20..50, громкий звук — 80+.
               Применяем gain (как множитель), отображаем в процентах от ~80.
               Если уперлись в 100% — фактически юзер «в полку». */
            const withGain = avg * state.audioInGain;
            const pct = Math.min(100, (withGain / 80) * 100);
            /* Вертикальный метр — заполняется снизу вверх (height, не width). */
            micMeterFillEl.style[meterAxis(micMeterFillEl)] = pct.toFixed(1) + "%";
            /* Цветная подсветка «слишком громко»: дорисуем класс по порогу. */
            micMeterFillEl.classList.toggle("is-hot", pct > 92);
            previewRaf = requestAnimationFrame(tick);
        };
        tick();
    }

    function stopPreview() {
        if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = null; }
        if (previewStream) {
            previewStream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
            previewStream = null;
        }
        if (previewCtx) {
            try { previewCtx.close(); } catch (_) {}
            previewCtx = null;
        }
        previewAnalyser = null;
        if (micMeterFillEl) {
            micMeterFillEl.style[meterAxis(micMeterFillEl)] = "0%";
            micMeterFillEl.classList.remove("is-hot");
        }
    }

    /* ===== mic test (loopback) =====
       «Проверить микрофон»: играем то, что ловит выбранный вход, в выбранный
       выход, ПРИМЕНЯЯ усиление микрофона (audioInGain) через GainNode — иначе был
       бы raw. Фидбэк (mic слышит колонки) ожидаем — это и есть проверка. БЕЗ
       авто-стопа: играет пока юзер не нажмёт «остановить» (или не закроет
       модалку). Свой поток/контекст (не previewStream) — чтобы не завязываться на
       lifecycle метра. */
    let _micTestCtx = null, _micTestStream = null, _micTestGain = null;

    async function toggleMicTest() {
        if (_micTestCtx) { stopMicTest(); return; }
        if (!navigator.mediaDevices?.getUserMedia) return;
        try {
            const id = state.audioInId;
            _micTestStream = await navigator.mediaDevices.getUserMedia({
                audio: id ? { deviceId: { exact: id } } : true,
                video: false
            });
            const Ctx = window.AudioContext || window.webkitAudioContext;
            _micTestCtx = new Ctx();
            /* setSinkId у AudioContext (Chrome 110+/WebView2) — в выбранный выход. */
            if (_micTestCtx.setSinkId && state.audioOutId) {
                try { await _micTestCtx.setSinkId(state.audioOutId); } catch (_) {}
            }
            const src = _micTestCtx.createMediaStreamSource(_micTestStream);
            _micTestGain = _micTestCtx.createGain();
            _micTestGain.gain.value = state.audioInGain;   // применяем усиление микрофона
            src.connect(_micTestGain).connect(_micTestCtx.destination);
            setMicTestActive(true);
        } catch (_) {
            stopMicTest();
            showAudioHint(t("settings.audio.testMic.fail"));
        }
    }

    function stopMicTest() {
        if (_micTestCtx) { try { _micTestCtx.close(); } catch (_) {} _micTestCtx = null; }
        _micTestGain = null;
        if (_micTestStream) {
            _micTestStream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
            _micTestStream = null;
        }
        setMicTestActive(false);
    }

    /* Иконка record ↔ stop + подпись «проверить микрофон» ↔ «остановить». */
    function setMicTestActive(on) {
        if (!micTestBtnEl) return;
        micTestBtnEl.classList.toggle("is-active", on);
        const label = micTestBtnEl.querySelector(".testbtn-label");
        if (label) {
            const key = on ? "settings.audio.testMicStop" : "settings.audio.testMic";
            label.dataset.i18n = key;
            label.textContent = t(key);
        }
    }

    /* ===== speaker output meter (эквалайзер выхода) ===== */

    function startSpkMeter() {
        stopSpkMeter();
        if (!spkMeterFillEl) return;
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        try {
            spkMeterCtx = new Ctx();
            spkMeterAnalyser = spkMeterCtx.createAnalyser();
            spkMeterAnalyser.fftSize = 256;
            spkMeterAnalyser.smoothingTimeConstant = 0.6;
            /* Подключаем все играющие удалённые медиа: <audio>/<video> с
               MediaStream-srcObject (peer-голос, демонстрация экрана). Локальный
               mic в DOM-аудио не сидит, поэтому в метр выхода не попадёт. */
            const media = Array.from(document.querySelectorAll("audio, video"));
            for (const el of media) {
                const s = el.srcObject;
                if (s && typeof s.getAudioTracks === "function" && s.getAudioTracks().length) {
                    try {
                        const src = spkMeterCtx.createMediaStreamSource(s);
                        src.connect(spkMeterAnalyser);
                        spkMeterSources.push(src);
                    } catch (_) { /* стрим без аудио / уже подключён — пропускаем */ }
                }
            }
            runSpkMeterLoop();
        } catch (_) {
            stopSpkMeter();
        }
    }

    function runSpkMeterLoop() {
        if (!spkMeterAnalyser) return;
        const data = new Uint8Array(spkMeterAnalyser.frequencyBinCount);
        const tick = () => {
            if (!spkMeterAnalyser || !spkMeterFillEl) { spkMeterRaf = null; return; }
            spkMeterAnalyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            const avg = sum / data.length;
            /* Умножаем на текущую мастер-громкость — метр отражает то, что
               реально слышно. Нормируем к ~80 как у mic-метра. */
            const withVol = avg * state.audioOutGain;
            const pct = Math.min(100, (withVol / 80) * 100);
            spkMeterFillEl.style[meterAxis(spkMeterFillEl)] = pct.toFixed(1) + "%";
            spkMeterRaf = requestAnimationFrame(tick);
        };
        tick();
    }

    function stopSpkMeter() {
        if (spkMeterRaf) { cancelAnimationFrame(spkMeterRaf); spkMeterRaf = null; }
        spkMeterSources.forEach(s => { try { s.disconnect(); } catch (_) {} });
        spkMeterSources = [];
        if (spkMeterCtx) {
            try { spkMeterCtx.close(); } catch (_) {}
            spkMeterCtx = null;
        }
        spkMeterAnalyser = null;
        if (spkMeterFillEl) spkMeterFillEl.style[meterAxis(spkMeterFillEl)] = "0%";
    }

    async function restartPreview() {
        if (audioModalEl?.classList.contains("is-open")) {
            await startPreview();
        }
    }

    /* ===== speaker test ===== */

    function playTestTone() {
        /* Короткий синтез-тон на ВЫБРАННОМ устройстве (VoidSounds.testOnDevice
           поднимает отдельный одноразовый AudioContext с setSinkId именно к нему,
           не трогая основной звук). */
        if (window.VoidSounds) window.VoidSounds.testOnDevice(state.audioOutId);
    }

    function applyNickInputUI() {
        if (!nickInputEl) return;
        /* Если у пользователя есть сохранённый ник — показываем его.
           Иначе — текущее сгенерированное имя (window.currentUsername выставляет
           app.js после generateAndAssignUsername). Так пользователь видит,
           «как его сейчас зовут», и может либо принять/отредактировать,
           либо очистить поле, чтобы вернуться к рандомной генерации. */
        const stored = state.nickname || "";
        const active = (typeof window !== "undefined" && window.currentUsername) || "";
        nickInputEl.value = stored || active;
    }

    function flashNickSaved() {
        if (!nickSavedEl) return;
        nickSavedEl.classList.add("is-visible");
        if (nickSavedTimer) clearTimeout(nickSavedTimer);
        nickSavedTimer = setTimeout(() => {
            nickSavedEl.classList.remove("is-visible");
            nickSavedTimer = null;
        }, 1400);
    }

    /* M5.6 (v0.9.21): focus trap внутри открытой панели. До этого Tab из
       панели вылетал наружу — на скрытые под scrim'ом кнопки страницы.
       Helper зацикливает Tab между первым и последним focusable элементом
       внутри panelEl. Возвращает cleanup-функцию для closePanel. */
    let _settingsTrapCleanup = null;

    function trapSettingsFocus() {
        if (!panelEl) return null;
        const sel = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        const onKey = (e) => {
            if (e.key !== "Tab") return;
            const items = Array.from(panelEl.querySelectorAll(sel))
                .filter(n => !n.hasAttribute("disabled") && n.offsetParent !== null);
            if (items.length === 0) return;
            const first = items[0];
            const last = items[items.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        };
        panelEl.addEventListener("keydown", onKey);
        return () => panelEl.removeEventListener("keydown", onKey);
    }

    function openPanel() {
        if (!panelEl) return;
        dismissSettingsHint();
        /* Контролы переехали в модалки категорий и инициализируются на open
           соответствующей модалки (превью микрофона, список устройств, поле
           ника). Здесь — только освежаем сводные значения в списке категорий
           (ник/язык/масштаб могли измениться извне). */
        updateCatValues();
        panelEl.classList.add("is-open");
        panelEl.setAttribute("aria-hidden", "false");
        scrimEl.classList.add("is-open");
        scrimEl.setAttribute("aria-hidden", "false");
        if (gearBtn) gearBtn.setAttribute("aria-expanded", "true");
        /* Tab-trap + начальный фокус на close-кнопку. Без начального фокуса
           внутри панели Tab бы продолжил с gearBtn и вылетел за пределы
           (DOM-порядок ≠ визуальный порядок). preventScroll — чтобы открытие
           панели не дёргало основной layout. */
        _settingsTrapCleanup = trapSettingsFocus();
        /* Открыли пальцем/мышью — фокус на саму панель, не на крестик: Safari
           рисует программный фокус как :focus-visible, и крестик открывался
           подсвеченным до первого тапа мимо. С клавиатуры — как раньше. */
        requestAnimationFrame(() => {
            if (_lastInputWasKeyboard) {
                panelEl.querySelector("#settingsClose")?.focus({ preventScroll: true });
            } else {
                if (!panelEl.hasAttribute("tabindex")) panelEl.setAttribute("tabindex", "-1");
                panelEl.focus({ preventScroll: true });
            }
        });
    }

    /* Модальность последнего ввода. Нужна ровно в одном месте — решить, вернуть
       ли фокус на gear-кнопку при закрытии панели (см. closePanel). Слушаем в
       фазе capture, чтобы отметка успела встать до обработчиков закрытия. */
    let _lastInputWasKeyboard = false;
    document.addEventListener("keydown", () => { _lastInputWasKeyboard = true; }, true);
    document.addEventListener("pointerdown", () => { _lastInputWasKeyboard = false; }, true);

    function closePanel() {
        if (!panelEl) return;
        /* Если открыта модалка категории — закрываем её вместе с панелью
           (заодно гасит превью микрофона через closeCatModal/stopPreview). */
        if (currentCatModal) closeCatModal(currentCatModal);
        stopPreview();
        stopSpkMeter();
        panelEl.classList.remove("is-open");
        panelEl.setAttribute("aria-hidden", "true");
        scrimEl.classList.remove("is-open");
        scrimEl.setAttribute("aria-hidden", "true");
        if (gearBtn) gearBtn.setAttribute("aria-expanded", "false");
        _settingsTrapCleanup?.();
        _settingsTrapCleanup = null;
        /* Фокус возвращаем на gear-кнопку — keyboard-only-юзер иначе теряет
           ориентацию. Но ТОЛЬКО если панель закрыли с клавиатуры.

           Мышью это давало залипшую шестерёнку: логотип показывает её на
           `:hover`, `[aria-expanded="true"]` и `:focus-visible`. Первые два к
           моменту закрытия сняты, а вот программный `focus()` браузеры
           засчитывают за `:focus-visible` по собственной эвристике — WebKit
           охотнее прочих. В итоге на маке шестерёнка оставалась гореть, хотя
           курсор давно в стороне. Мышиному пользователю возврат фокуса не
           нужен вовсе: снимаем фокус с уходящей панели и всё.

           Внутри панели фокус оставлять нельзя в любом случае — она уходит
           в aria-hidden. */
        if (_lastInputWasKeyboard) {
            gearBtn?.focus({ preventScroll: true });
        } else if (panelEl.contains(document.activeElement)) {
            document.activeElement.blur();
        }
    }

    function bindBrandTrigger() {
        gearBtn = document.getElementById("brandSettingsBtn");
        if (!gearBtn) return;
        gearBtn.addEventListener("click", e => {
            e.preventDefault();
            if (panelEl?.classList.contains("is-open")) closePanel();
            else openPanel();
        });
    }

    /* ===== bootstrap ===== */

    /* Values set before device sync existed carry no stamp, so they were
       never sent (a nickname from 1.10 stayed on its device forever). Give a
       non-default unstamped value the lowest real stamp: it beats a device
       that never touched the key, and loses to any explicit change. */
    function adoptLegacySyncStamps() {
        for (const k of SYNC_KEYS) {
            if (syncMeta[k]) continue;
            if (JSON.stringify(state[k]) !== JSON.stringify(DEFAULTS[k])) syncMeta[k] = 1;
        }
    }

    function init() {
        loadState();
        adoptLegacySyncStamps();
        /* Язык, выбранный в кастомном установщике, инжектится главным процессом
           один раз через initialization_script (window.__VOID_INSTALLER_LANG__).
           Перебивает сохранённый — это свежий осознанный выбор юзера при установке.
           Маркер на стороне Rust уже удалён, так что применяется только раз. */
        const installerLang = window.__VOID_INSTALLER_LANG__;
        if (installerLang === "ru" || installerLang === "en") {
            state.lang = installerLang;
            saveState();
        }
        document.documentElement.lang = state.lang;
        applyStreamerAttr();
        applyI18n();

        buildPanel();
        bindBrandTrigger();
        applyLangToggleUI();
        applyStreamerToggleUI();
        applyBgThemeSegUI();
        applyUiScaleSliderUI();
        applyNickInputUI();
        updateCatValues();
        /* Применяем сохранённый uiScale на корень. Inline-скрипт в <head>
           уже сделал это до загрузки CSS (без FOUC), но дублируем для
           случая, когда state.uiScale пришёл из дефолтов / был перезаписан
           в loadState нормализацией. */
        document.documentElement.style.setProperty("--ui-scale", state.uiScale);
        /* Hint показываем ТОЛЬКО после того, как intro-экран ушёл и
           пользователь увидел шапку с шестерёнкой. Иначе стрелка торчит
           поверх intro и сбивает с толку. Event диспатчит intro.js из
           unlockApp() и skipIntroAndShowApp(). Если app уже visible на
           момент init (race / intro отключён) — строим сразу. */
        if (document.querySelector(".app.visible")) {
            buildSettingsHint();
        } else {
            document.addEventListener("void:app-unlocked", buildSettingsHint, { once: true });
        }
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        init();
    }

    /* ===== exports ===== */
    window.VoidI18n = { t, applyI18n, getLang };
    window.VoidSettings = {
        getLang, getStreamer, getNickname,
        getAudioInId, getAudioOutId, getAudioInGain, getAudioOutGain, getVideoInId,
        getSfxVolume, getSfxEnabled,
        getBgTheme, getUiScale, getTheme, setTheme,
        setLang, setStreamer, setNickname,
        setAudioInId, setAudioOutId, setAudioInGain, setAudioOutGain,
        setSfxVolume, setSfxEnabled,
        setBgTheme, setUiScale,
        getNoiseSuppression, setNoiseSuppression,
        getCamMirror, setCamMirror,
        getSynced, applySynced, SYNC_KEYS,
        openPanel, closePanel,
        /* Освежить сводные значения строк категорий. Зовётся из app-settings.js
           после изменения хоткеев / app-настроек, чьи модалки живут там. */
        refreshCats: () => updateCatValues()
    };
})();
