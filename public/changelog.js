/* ============ CHANGELOG — история изменений void ============
   Единственный файл с заметками к релизам. Читают его:
     - js/changelog.js — окно «история изменений» (клик по пилюле версии
       в футере настроек; ссылка внизу окна «что нового»);
     - js/desktop/whats-new.js — баннер «void обновлён» + окно «что нового»
       после обновления (desktop — бинарь, web — страница): берёт запись, у которой
       `version` совпадает с версией запущенного приложения.

   На выкатке: новая запись — В НАЧАЛО массива. Микрофикс, о котором нечего
   сказать, — записи не добавляем: тогда нет ни баннера, ни строки в истории.

   Правила записи:
   - `version` — ровно версия релиза ("1.12.0"). У старых сводок по минорам
     (до 1.0) — "0.12": одна запись на всю ветку.
   - `date` — YYYY-MM-DD, дата выкатки.
   - Строка = пункт. Нижним регистром, без точки в конце, без «ё» (голос
     интерфейса — rules/VOID_STYLE_GUIDE.md).
   - Подпункт — строка, начинающаяся с «- » (обычный минус с пробелом). Она
     раскрывает ближайший обычный пункт выше и рисуется под ним веткой, бледнее.
     Подпунктов у одного пункта может быть несколько.
   - `ru` обязателен, `en` желателен: если списка на языке интерфейса нет —
     покажем русский.
   - npm test проверяет: версии уникальны, идут от новой к старой и не выше
     текущей, у каждой записи есть дата и непустой `ru`.

   Предпросмотр баннера до выкатки: `VoidWhatsNewPreview("1.12.0")` в консоли. */

window.VoidChangelog = [
    {
        version: "1.16.4",
        date: "2026-12-24",
        ru: [
            "в приглашении по ссылке главная кнопка теперь «продолжить в браузере»"
        ],
        en: [
            "the main button in a link invite is now “continue in browser”"
        ]
    },
    {
        version: "1.16.0",
        date: "2026-12-13",
        ru: [
            "папку теперь можно перетащить в чат — она отправится архивом",
            "у файлов в чате появились иконки по типу",
            "обновлены картинки на страницах сайта",
            "обновлена документация репозитория"
        ],
        en: [
            "you can drag a folder into the window to send it as an archive",
            "files in chat now have icons by type",
            "updated the images on the website pages",
            "the repository documentation has been updated"
        ]
    },
    {
        version: "1.15.1",
        date: "2026-12-12",
        ru: [
            "исправлены залипающие нажатия при включенной камере в мобильной версии",
            "исправлена снежная шапка у окон на телефоне",
            "на сайте появились страницы с ответами на частые вопросы"
        ],
        en: [
            "fixed missed taps on the control buttons with the camera on",
            "fixed the snow cap on windows on phones",
            "the website now has pages answering common questions"
        ]
    },
    {
        version: "1.15.0",
        date: "2026-12-11",
        ru: [
            "добавлены ответы в чате",
            "доработан лайк в чате — теперь ставится двойным тапом по сообщению или по пустому месту рядом с ним",
            "при открытии фото в чате фон затемняется сильнее",
            "исправлен интерфейс в полноэкранном режиме",
            "исправлено наложение текста в интерфейсе",
            "исправлено выделение текста в меню на мобильной версии"
        ],
        en: [
            "added replies in chat",
            "like with a double tap on phones — on a message or on the empty space beside it",
            "the background gets darker when a chat photo is open",
            "fixed the interface in fullscreen mode",
            "fixed overlapping text in the interface",
            "fixed text selection in the menu on mobile"
        ]
    },
    {
        version: "1.14.1",
        date: "2026-12-10",
        ru: [
            "ссылку-приглашение можно вставить в поле кода через ctrl/cmd+v",
            "множественные исправления новогодней темы",
            "исправления интерфейса мобильной версии"
        ],
        en: [
            "an invite link can be pasted into the code field with ctrl/cmd+v",
            "several fixes to the new year theme",
            "mobile interface fixes"
        ]
    },
    {
        version: "1.14.0",
        date: "2026-12-09",
        ru: [
            "новогодняя тема ho-ho-ho!: снег, гирлянды, сугробы на кнопках и леденец вместо лайка",
            "- работает с 1 декабря по 15 января, выключить можно в настройках → интерфейс → тема",
            "- с 15 декабря у всех колпаки, а по клику на свою аватарку — сюрприз",
            "- поздравление в чате запускает салют, а в полночь на новый год будет кое-что еще",
            "сообщения от разработчика: важные новости теперь приходят баннером сверху",
            "превью масштаба интерфейса показывает аватарку вместо букв"
        ],
        en: [
            "ho-ho-ho! new year theme: snow, garlands, snow on buttons and a candy cane instead of the like",
            "- runs from december 1 to january 15, you can turn it off in settings → interface → theme",
            "- everyone gets a hat from december 15, and clicking your own avatar has a surprise",
            "- a greeting in chat sets off fireworks, and there is something more at midnight on new year",
            "messages from the developer: important news now arrives as a banner at the top",
            "the interface scale preview shows an avatar instead of letters"
        ]
    },
    {
        version: "1.13.6",
        date: "2026-12-01",
        ru: [
            "интерфейс на экране входа на десктопе больше не поднимается",
            "убраны следы за ползунком громкости камеры на телефоне",
            "выход из комнаты на телефоне стал быстрее",
            "- также исправлено воспроизведение звука выхода"
        ],
        en: [
            "the interface on the desktop start screen no longer shifts up",
            "removed trails behind the camera volume slider on phones",
            "leaving a room on phones is faster",
            "- the leave sound playback is fixed too"
        ]
    },
    {
        version: "1.13.5",
        date: "2026-12-01",
        ru: [
            "исправлено залипание клавиш при включенной камере на телефоне",
            "клик по маленькой плитке камеры теперь сразу разворачивает ее в фокус",
            "ники под участниками стоят ровно и не налезают друг на друга",
            "- иконки внутри участников уменьшаются вместе с ними",
            "исправлена иконка громкости на плитке камеры",
            "на миниатюре камеры ник больше не обрезается",
            "экран входа на десктопе больше не съезжает вверх при запуске",
            "кнопка «назад» в настройках больше не горит подсвеченной"
        ],
        en: [
            "fixed buttons sticking on phones with the camera on",
            "clicking a small camera tile now brings it straight into focus",
            "nicknames under participants sit centred and no longer overlap",
            "- icons inside participants shrink along with them",
            "fixed the volume icon on a camera tile",
            "a camera thumbnail no longer cuts the nickname",
            "the desktop start screen no longer shifts up on launch",
            "the back button in settings no longer stays highlighted"
        ]
    },
    {
        version: "1.13.4",
        date: "2026-11-30",
        ru: [
            "улучшена отзывчивость кнопок на телефоне",
            "комнаты создаются быстрее",
            "вход в комнату стал заметно быстрее",
            "кнопки на плитке камеры стали одного размера",
            "- громкость на телефоне раскрывается тапом и сворачивается вместе с кнопками",
            "код комнаты можно вставить из буфера: пкм или двойным тапом на телефоне",
            "в настройках телефона больше нет списка из всех модулей камеры",
            "приложение на домашнем экране больше не сдвигает экран входа при запуске"
        ],
        en: [
            "buttons on phones are more responsive",
            "rooms are created faster",
            "joining a room got noticeably faster",
            "camera tile buttons are now the same size",
            "- on phones the volume slider opens with a tap and closes with the buttons",
            "paste a room code from the clipboard: right-click, or double-tap on a phone",
            "phone settings no longer list every camera module",
            "the home-screen app no longer shifts the entry screen on launch"
        ]
    },
    {
        version: "1.13.3",
        date: "2026-11-29",
        ru: [
            "в настройках устройств можно отключить зеркало своей фронталки",
            "смена камеры на iphone больше не зависает",
            "кнопка смены камеры стала крупнее",
            "кнопки на телефоне больше не залипают в подсвеченном состоянии",
            "страницы «сообщить о проблеме» и «поддержать» на телефоне больше не съезжают",
            "в приложении на домашнем экране нет случайного зума двойным тапом",
            "комната не пропадает, если последний участник ненадолго потерял сеть",
            "переподключение после обрыва сети стало стабильнее"
        ],
        en: [
            "device settings can turn off mirroring of your front camera",
            "switching cameras on iphone no longer freezes",
            "the switch camera button is bigger",
            "buttons on phones no longer stay stuck highlighted",
            "the report a problem and support pages no longer shift on phones",
            "no accidental double-tap zoom in the home screen app",
            "a room no longer disappears when its last member briefly loses network",
            "reconnecting after a network drop is more reliable"
        ]
    },
    {
        version: "1.13.2",
        date: "2026-11-28",
        ru: [
            "окно обновления стало компактным",
            "камера включается без пустой паузы",
            "- плитка появляется сразу с индикатором, кадр проявляется, как только камера проснется",
            "кнопки внизу плавно перестраиваются в ряд при переходе к камерам",
            "ник под миниатюрой больше не обрезается без причины",
            "на телефоне теперь можно сменить камеру",
            "камера с телефона на большом экране стала четче"
        ],
        en: [
            "the update window is now compact",
            "turning on the camera no longer leaves an empty pause",
            "- the tile appears right away with an indicator, the picture fades in once the camera wakes up",
            "the bottom buttons now flow smoothly into one row when cameras appear",
            "nicknames under thumbnails no longer get cut off for no reason",
            "on a phone you can switch cameras",
            "a phone camera now looks sharper on a big screen"
        ]
    },
    {
        version: "1.13.1",
        date: "2026-11-28",
        ru: [
            "при отправке файла теперь видно, сколько уже отправилось",
            "- полоса и размер «12 / 50 mb» — и у отправителя, и у получателя",
            "в браузере тоже появился баннер «что нового» после обновления",
            "- если пропустил несколько обновлений, покажет всю историю"
        ],
        en: [
            "sending a file now shows how much has gone out",
            "- a bar and a “12 / 50 mb” counter, for both sender and receiver",
            "the browser version now shows a “what's new” banner after updates too",
            "- missed a few updates? it shows all of them at once"
        ]
    },
    {
        version: "1.13.0",
        date: "2026-11-28",
        ru: [
            "в void теперь можно включить камеру",
            "- вид в комнате полностью адаптивный",
            "- качество автоматически подстраивается",
            "- работает вместе с демкой экрана",
            "раздел «аудио» в настройках теперь называется «устройства»",
            "сканер qr-кода в друзьях теперь и в приложении",
            "микрофон на телефоне сам оживает после сворачивания, экран не гаснет во время звонка",
            "блобы теперь плавнее появляются, уходят и переезжают"
        ],
        en: [
            "you can now turn on your camera in void",
            "- the room layout is fully adaptive",
            "- quality adjusts automatically",
            "- works alongside screen sharing",
            "the “audio” settings section is now called “devices”",
            "the friends qr scanner now works in the app too",
            "the phone mic recovers on its own after minimizing, the screen stays on during a call",
            "participant blobs appear, leave and move more smoothly"
        ],
    },
    {
        version: "1.12.2",
        date: "2026-11-24",
        ru: [
            "недействительная ссылка в друзья сразу говорит, что она больше не работает",
            "исправлена клавиатура в окне горячих клавиш на desktop"
        ],
        en: [
            "a dead friend link now says so right away",
            "fixed the keyboard in the desktop hotkeys window"
        ],
    },
    {
        version: "1.12.1",
        date: "2026-11-23",
        ru: [
            "void адаптирован под формат pwa-приложения",
            "исправлен баг долгого открытия комнат на телефоне",
            "ник теперь переезжает на все связанные устройства",
            "- другие настройки, заданные до появления синхронизации, также будут перенесены",
            "доработан интерфейс на мобильной версии: подсказки, шапка и кнопка «создать комнату»",
            "аватар больше не уезжает при открытии чата на iphone"
        ],
        en: [
            "void is adapted for use as a pwa app",
            "fixed rooms taking long to open on phones",
            "your nickname now carries over to all linked devices",
            "- other settings set before sync existed carry over too",
            "polished the mobile interface: hints, header and the «create room» button",
            "the avatar no longer drifts when the chat opens on iphone"
        ],
    },
    {
        version: "1.12.0",
        date: "2026-11-23",
        ru: [
            "появилась история изменений: открывается при нажатии на версию настройках",
            "- там все обновления void, начиная с первой версии"
        ],
        en: [
            "a changelog is here: click the version at the bottom of settings",
            "- every void update, from the first version to this one"
        ],
    },
    {
        version: "1.11.0",
        date: "2026-11-23",
        ru: [
            "добавлена полноценная синхронизация данных между устройствами",
            "в профиле добавлен список связанных устройств",
            "перенос на другое устройство теперь забирает и настройки: ник, язык, тему, звуки",
            "полностью переработан интерфейс на телефоне",
            "код комнаты вводится в любой раскладке",
            "кнопка входа в комнату стала стрелкой",
            "громкость звуков приложения сохраняется после перезапуска",
            "удаленные друзья больше не возвращаются после переноса",
        ],
        en: [
            "full data sync between your devices",
            "your profile now lists your linked devices",
            "moving to another device now brings your settings too: nick, language, theme, sounds",
            "the phone interface was fully reworked",
            "the room code can be typed in any keyboard layout",
            "the join button is now an arrow",
            "app sound volume is kept after a restart",
            "removed friends no longer come back after a device move",
        ],
    },
    {
        version: "1.10.0",
        date: "2026-11-22",
        ru: [
            "теперь в void есть друзья. добавляй людей из комнаты, по qr, ссылке или по нику",
            "- все по-прежнему приватно: void ничего не знает о твоих друзьях. список хранится только на твоем устройстве, у каждой дружбы свой секретный ключ",
            "- видно, кто из друзей онлайн и в какой он комнате, зайти к нему можно в один клик",
            "режим невидимки и перенос списка друзей на другое устройство через qr",
            "профиль человека открывается двойным кликом по нему в комнате",
            "обновлен внешний вид: окна, кнопки, отступы и анимации приведены к одному стилю",
            "у кода комнаты появилась кнопка копирования",
            "длинные уведомления на телефоне больше не обрезаются",
        ],
        en: [
            "void now has friends. add people from a room, by qr, by link or by a nick#0000 code",
            "- still private: void knows nothing about your friends. the list lives only on your device, every friendship has its own key",
            "- see which friends are online and in which room, and join them in one click",
            "invisible mode and moving your friends list to another device via qr",
            "double-click someone in a room to open their profile",
            "refreshed look: windows, buttons, spacing and animations now share one style",
            "the room code got a copy button",
            "long notifications on phones no longer get cut off",
        ],
    },
    {
        version: "1.9.4",
        date: "2026-11-14",
        ru: [
            "демонстрация экрана теперь занимает окно целиком, вместе с верхней полосой",
            "исправлен внешний вид клавиатуры в настройках для macos",
            "- кнопка win на windows-раскладке теперь отображается логотипом",
            "кнопки play/pause на клавиатуре больше не проигрывают звук входа в комнату",
            "переключатели в настройках снова выглядят как переключатели",
        ],
        en: [
            "screen share now fills the whole window, top strip included",
            "the hotkeys keyboard on mac now looks like a real mac keyboard",
            "- the win key on the windows layout now shows the logo",
            "keyboard play/pause keys no longer play the room join sound",
            "toggles in settings look like toggles again",
        ],
    },
    {
        version: "1.9.3",
        date: "2026-11-13",
        ru: [
            "на маке демонстрация экрана теперь идет со звуком",
            "- в демку попадает звук системы, но не голоса собеседников",
            "- при первой демонстрации macos спросит доступ к записи звука системы",
            "иконка вкладки в safari — светящееся кольцо без фона",
        ],
        en: [
            "on mac, screen share now has sound",
            "- system audio goes into the demo, the voices of other people do not",
            "- on the first share macos will ask for system audio recording access",
            "tab icon in safari — a glowing ring with no background",
        ],
    },
    {
        version: "1.9.2",
        date: "2026-11-11",
        ru: [
            "если прямое соединение с собеседником начинает сбоить, звонок сам переходит на резервный канал",
            "звонок больше не рвется, когда у собеседника на секунду пропадает интернет",
            "демонстрация экрана показывает картинку сразу, без черного экрана в первые секунды",
            "кнопка демонстрации сразу открывает выбор экрана, без промежуточного окна",
        ],
        en: [
            "when the direct connection to a peer starts failing, the call switches to a backup route on its own",
            "calls no longer drop when a peer loses internet for a second",
            "screen share shows the picture right away, no black screen in the first seconds",
            "the screen share button opens the screen picker right away, no extra dialog",
        ],
    },
    {
        version: "1.9.1",
        date: "2026-11-02",
        ru: [
            "демонстрация экрана плавнее на компьютерах без аппаратного кодирования видео",
            "меньше подтормаживаний у зрителя при резкой смене картинки",
        ],
        en: [
            "smoother screen sharing on computers without hardware video encoding",
            "fewer stutters for viewers on sudden full-screen changes, like switching desktops",
        ],
    },
    {
        version: "1.9.0",
        date: "2026-11-01",
        ru: [
            "демонстрация экрана стала плавнее",
            "качество демонстрации подстраивается само — выбирать разрешение и частоту кадров больше не нужно",
            "статус-бар не врет, если с кем-то из комнаты не удалось соединиться",
        ],
        en: [
            "screen sharing is smoother now",
            "screen share quality adjusts by itself — no need to pick resolution and frame rate anymore",
            "the status bar no longer says «connected» when someone in the room can't be reached",
        ],
    },
    {
        version: "1.8.0",
        date: "2026-10-30",
        ru: [
            "void теперь доступен на macos — скачать можно на void-room.space",
            "снова сохраняются файлы и картинки из чата",
            "прикрепленный файл можно отправить по enter",
            "программы в чате помечены значком, пояснение — при наведении",
            "регуляторы громкости на тачпаде крутятся быстрее",
            "мелкие правки интерфейса",
        ],
        en: [
            "void is now available on macos — get it at void-room.space",
            "saving files and images from the chat works again",
            "an attached file can now be sent with enter",
            "programs in the chat are marked with an icon, hover it for details",
            "volume sliders move faster on a touchpad",
            "small interface fixes",
        ],
    },
    {
        version: "1.7.0",
        date: "2026-10-25",
        ru: [
            "большое техническое обновление: void стал еще безопаснее",
            "закрытую комнату больше нельзя занять или открыть снаружи — в том числе пока сервер обновляется",
            "- свои возвращаются после обрыва связи и обновления сервера сами, разговор не прерывается",
            "вход по ссылке теперь всегда спрашивает подтверждение",
            "код безопасности больше нельзя «заморозить»: если он долго не сходится, появится предупреждение",
            "чат защищен от флуда и от подмены чужих картинок и файлов",
            "программы, присланные в чат, помечаются и сохраняются только повторным нажатием",
            "- сохраненные файлы из чата windows теперь считает скачанными из интернета и предупредит перед запуском",
            "двойное нажатие на «создать» или «войти» больше не выкидывает из комнаты",
        ],
        en: [
            "a big technical update: void is now even more secure",
            "a closed room can no longer be taken over or opened from outside — not even while the server updates",
            "- your people get back in on their own after a dropped connection or a server update, the call keeps going",
            "joining through a link now always asks for confirmation",
            "the security code can no longer be \"frozen\": if it takes too long to match, you'll see a warning",
            "the chat is protected from flooding and from someone swapping other people's images and files",
            "programs sent in the chat are marked and only saved on a second click",
            "- windows now treats files saved from the chat as downloaded from the internet and warns before running them",
            "double-clicking create or join no longer kicks you out of the room",
        ],
    },
    {
        version: "1.6.0",
        date: "2026-10-11",
        ru: [
            "добавлен код безопасности звонка: разговор защищен, если символы у всех совпадают",
            "- символы в панели связи внизу, нажми на них, чтобы узнать подробнее",
            "вход в комнату можно закрыть, когда согласятся все участники",
            "- свои вернутся даже после обрыва связи или перезапуска приложения",
            "шумоподавление бережнее к тихому голосу",
            "приложение теперь загружается быстрее",
        ],
        en: [
            "call security code added: if everyone sees the same symbols, the call is secure",
            "- the symbols live in the connection panel below, tap them to learn more",
            "a room can now be closed to newcomers once everyone agrees",
            "- your people still get back in after a dropped connection or an app restart",
            "noise suppression is gentler with quiet voices",
            "the app loads faster",
        ],
    },
    {
        version: "1.5.0",
        date: "2026-09-17",
        ru: [
            "гифки в чате теперь воспроизводятся",
            "голоса собеседников больше не хрипят, когда у тебя выключен микрофон",
            "стабильнее связь в больших комнатах",
            "- свернутое окно или заблокированный телефон у кого-то из участников больше не рвут соединение",
            "участники ровнее располагаются на экране, особенно на телефоне",
            "из поля ввода в чате пропали лишние полосы прокрутки",
        ],
        en: [
            "gifs in the chat now play",
            "other people's voices no longer crackle while your mic is off",
            "steadier connection in big rooms",
            "- a minimized window or a locked phone no longer drops anyone's connection",
            "participants are laid out more evenly, especially on phones",
            "no more stray scrollbars in the chat input",
        ],
    },
    {
        version: "1.4.0",
        date: "2026-09-03",
        ru: [
            "звонок теперь подключается в сетях, где раньше не соединялся",
            "- появился запасной путь на случай, если провайдер режет основной",
            "в многолюдных комнатах связь устанавливается надежнее",
            "первый собеседник больше не остается без резервного канала связи",
        ],
        en: [
            "calls now connect on networks where they used to fail",
            "- a fallback route was added in case the provider blocks the main one",
            "connections hold up better in crowded rooms",
            "the first person you connect to no longer ends up without a fallback route",
        ],
    },
    {
        version: "1.3.0",
        date: "2026-09-02",
        ru: [
            "зажатая горячая клавиша больше не переключает состояние без остановки",
            "звук старта и остановки демонстрации больше не двоится",
            "если выбранный микрофон пропал, берется системный вместо ошибки «нет доступа»",
            "фон пересчитывается при переносе окна между экранами разной плотности",
            "ambient-фон замирает, когда в системе включено «уменьшение движения»",
            "шестеренка в логотипе больше не залипает после закрытия настроек",
            "большое количество изменений для поддержки macOS в веб-версии",
            "- масштаб на retina, отрисовка шрифта, демонстрация экрана, горячие клавиши, громкость колесом и прочее",
        ],
        en: [
            "holding a hotkey no longer toggles it over and over",
            "screen share start and stop sounds no longer play twice",
            "if the selected mic is gone, the system one is used instead of a no-access error",
            "the background is recalculated when the window moves between displays of different density",
            "the ambient background freezes when the system asks for reduced motion",
            "the gear icon no longer sticks after the settings panel closes",
            "a big pass on macOS support in the web version",
            "- ui scale on retina, type rendering, screen sharing, hotkeys, volume by wheel and more",
        ],
    },
    {
        version: "1.2.0",
        date: "2026-09-01",
        ru: [
            "переработана отрисовка фона: убраны полосы и ступени на градиентах",
            "- он также стал легче и меньше нагружает видеокарту",
            "демонстрация экрана больше не мылит картинку на retina-экранах",
            "на macOS в настройках теперь отображается маковская клавиатура",
        ],
        en: [
            "the ambient background was rebuilt: no more bands and steps on gradients",
            "- it also got lighter on the GPU than before",
            "screen sharing no longer looks blurry on retina displays",
            "on macOS the settings now show a mac keyboard layout",
        ],
    },
    {
        version: "1.1.1",
        date: "2026-08-24",
        ru: [
            "горячие клавиши теперь выключены по умолчанию: включить можно в настройках",
            "на тильду (~) теперь можно назначить бинд без ctrl и shift",
            "карта клавиатуры в настройках стала полной — с цифрами, F-рядом, стрелками и мышью",
            "появилась кнопка «восстановить» — для возврата комбинаций по умолчанию",
        ],
        en: [
            "hotkeys are now off by default: turn them on in settings",
            "the tilde key (~) can be bound on its own, without ctrl or shift",
            "the keyboard map in settings is now complete — numbers, F-row, arrows and a mouse",
            "added a «restore» button to bring back the default bindings",
        ],
    },
    {
        version: "1.1.0",
        date: "2026-08-13",
        ru: [
            "обновления сервиса больше не прерывают разговор",
            "после обновления показывается баннер со списком изменений",
            "аватар больше не схлопывается при демонстрации экрана",
            "участник плавно гаснет при выходе из комнаты",
        ],
        en: [
            "service updates no longer interrupt your call",
            "now shows a banner with a list of changes after an update",
            "the avatar no longer collapses when you go quiet during a screen share",
            "participants fade out smoothly when they leave the room",
        ],
    },
    {
        version: "1.0.0",
        date: "2026-08-11",
        ru: [
            "релиз 1.0",
            "- соединение стало стабильнее в сложных сетях",
            "- горячие клавиши можно повесить на кнопки мыши",
            "- много визуальных правок",
        ],
        en: [
            "release 1.0",
            "- steadier connections on tricky networks",
            "- hotkeys can be bound to mouse buttons",
            "- lots of visual fixes",
        ],
    },
    {
        version: "0.16",
        date: "2026-07-14",
        ru: [
            "в комнату теперь помещается до 10 человек",
            "- новая раскладка участников на экране",
            "качество демонстрации подстраивается под число зрителей",
        ],
        en: [
            "rooms now fit up to 10 people",
            "- a new layout for participants on screen",
            "screen share quality adapts to the number of viewers",
        ],
    },
    {
        version: "0.15",
        date: "2026-07-03",
        ru: [
            "громкость звуков приложения настраивается в настройках",
            "проверка микрофона и динамиков переработана",
            "у демонстрации появился свой регулятор громкости",
            "- панель управления демонстрацией прячется сама",
            "в чате появился дизлайк",
            "исправлены ссылки, скачивание и перетаскивание файлов в чате",
            "в микшере windows приложение теперь называется void",
        ],
        en: [
            "app sound volume can be set in settings",
            "mic and speaker tests were reworked",
            "screen share got its own volume control",
            "- the screen share controls hide on their own",
            "the chat got a dislike reaction",
            "fixed links, downloads and drag-and-drop of files in the chat",
            "the app is now called void in the windows volume mixer",
        ],
    },
    {
        version: "0.14",
        date: "2026-07-01",
        ru: [
            "у сообщений в чате появилось меню: копировать, сохранить, открыть ссылку, лайкнуть",
        ],
        en: [
            "chat messages got a menu: copy, save, open link, like",
        ],
    },
    {
        version: "0.13",
        date: "2026-06-30",
        ru: [
            "новые звуки интерфейса: микрофон, звук, демонстрация, сообщения",
        ],
        en: [
            "new interface sounds: mic, sound, screen share, messages",
        ],
    },
    {
        version: "0.12",
        date: "2026-06-26",
        ru: [
            "настройки переделаны и разложены по категориям",
            "у приложения свое меню в трее",
            "демонстрация экрана в приложении",
            "- аппаратное кодирование видео: меньше нагрузка, плавнее картинка",
            "- звук демки без голосов собеседников",
            "- смотреть демонстрацию можно на весь экран",
            "интерфейс приложения больше не раздувается на 2k и 4k мониторах",
            "кнопка «проверить обновления» в настройках",
            "при запуске больше нет белой вспышки",
        ],
        en: [
            "settings were redesigned and split into categories",
            "the app has its own tray menu",
            "screen sharing in the app",
            "- hardware video encoding: less load, smoother picture",
            "- demo sound without the other people's voices",
            "- shared screens can be watched full screen",
            "the app interface no longer looks oversized on 2k and 4k monitors",
            "a «check for updates» button in settings",
            "no more white flash on launch",
        ],
    },
    {
        version: "0.11",
        date: "2026-06-17",
        ru: [
            "свой установщик и деинсталлятор в стиле void",
            "в трее можно скопировать код и ссылку комнаты",
            "ссылки-приглашения открываются сразу в приложении",
        ],
        en: [
            "a custom installer and uninstaller in the void style",
            "the tray can copy the room code and link",
            "invite links open straight in the app",
        ],
    },
    {
        version: "0.10",
        date: "2026-06-04",
        ru: [
            "появилось приложение void для windows",
            "- сворачивается в трей",
            "- глобальные горячие клавиши",
            "- обновляется само",
            "интерфейс подстраивается под любой экран",
            "- масштаб можно поменять в настройках",
            "шумоподавление всегда включено",
            "звук демонстрации стал стерео и чище",
            "вышедшие участники больше не зависают в комнате призраками",
        ],
        en: [
            "the void app for windows is out",
            "- hides to the tray",
            "- global hotkeys",
            "- updates itself",
            "the interface adapts to any screen",
            "- the scale can be changed in settings",
            "noise suppression is always on",
            "screen share audio is now stereo and cleaner",
            "people who left no longer hang in the room as ghosts",
        ],
    },
    {
        version: "0.9",
        date: "2026-05-26",
        ru: [
            "темы фона на выбор: тишина, туманность, сетка",
            "клик по коду комнаты: скопировать код или ссылку",
            "- по ссылке заходишь в комнату сразу",
            "реакции сердечками в чате",
            "на iphone и android звук и ввод кода работают как надо",
            "звук демонстрации без искажений",
            "после обрыва сети звонок снова переподключается сам",
        ],
        en: [
            "background themes to choose from: silence, nebula, grid",
            "click the room code to copy the code or a link",
            "- the link takes you straight into the room",
            "heart reactions in the chat",
            "sound and code entry work properly on iphone and android",
            "screen share audio without distortion",
            "the call reconnects on its own after a network drop again",
        ],
    },
    {
        version: "0.8",
        date: "2026-05-19",
        ru: [
            "добавлен резервный сервер связи для сетей, где прямое соединение не проходит",
        ],
        en: [
            "a backup relay server for networks where a direct connection can't get through",
        ],
    },
    {
        version: "0.5",
        date: "2026-05-16",
        ru: [
            "кнопка «сообщить о баге» в настройках",
            "полосы прокрутки в стиле void",
        ],
        en: [
            "a «report a bug» button in settings",
            "scrollbars in the void style",
        ],
    },
    {
        version: "0.4",
        date: "2026-05-15",
        ru: [
            "реакции в чате",
            "смена ника видна всем сразу",
            "звук демонстрации без эха и двойного воспроизведения",
            "звонок надежнее восстанавливается после сбоев",
            "все работает быстрее",
        ],
        en: [
            "chat reactions",
            "nick changes show up for everyone right away",
            "screen share audio without echo or double playback",
            "calls recover more reliably after glitches",
            "everything runs faster",
        ],
    },
    {
        version: "0.3",
        date: "2026-05-14",
        ru: [
            "выбор микрофона и динамиков",
            "регуляторы громкости в настройках",
        ],
        en: [
            "mic and speaker selection",
            "volume controls in settings",
        ],
    },
    {
        version: "0.2",
        date: "2026-05-14",
        ru: [
            "свой ник в настройках",
            "подсказка, если браузер не дал доступ к микрофону",
        ],
        en: [
            "your own nick in settings",
            "a hint when the browser blocks the mic",
        ],
    },
    {
        version: "0.1",
        date: "2026-05-09",
        ru: [
            "первая версия: голосовые комнаты по коду, чат и демонстрация экрана",
        ],
        en: [
            "the first version: voice rooms by code, chat and screen sharing",
        ],
    },
];
