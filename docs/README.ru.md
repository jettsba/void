<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/lockup-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="media/lockup-light.png">
    <img src="media/lockup-light.png" width="177" alt="void">
  </picture>
</h1>

<p>голосовые комнаты, после которых ничего не остается.<br>без аккаунтов, без истории, без данных на сервере.</p>

<p>
  <a href="https://app.void-room.space"><img src="media/pill-nav-web_ru.png" width="217" alt="открыть в браузере"></a>
  <a href="#скачать"><img src="media/pill-nav-download_ru.png" width="124" alt="скачать"></a>
  <a href="ARCHITECTURE.ru.md"><img src="media/pill-nav-how_ru.png" width="200" alt="как это устроено"></a>
  <a href="https://void-room.space"><img src="media/pill-nav-site_ru.png" width="98" alt="сайт"></a>
  <br>
  <a href="https://web.tribute.tg/d/WyY"><img src="media/pill-support_ru.png" width="260" alt="поддержать разработчика"></a>
  <a href="../README.md"><img src="media/pill-lang-en.png" width="124" alt="english"></a>
</p>

<img src="media/room-chat_ru.webp" width="100%" alt="комната void: пять человек и открытый чат">

</div>

<br>

void — голосовой чат для небольших компаний. открыл комнату, скинул ссылку, говоришь. голос, видео, чат и файлы идут напрямую между устройствами через WebRTC. сервер только знакомит участников и не видит ни одного пакета разговора.

когда выходит последний, комнаты больше нет. базы данных, где она могла бы остаться, просто не существует.

## главное

- **никакой регистрации.** ник и код из пяти символов. работает в любом современном браузере, есть приложения для windows и macos.
- **напрямую и зашифровано.** звонок по полному mesh, DTLS-SRTP, до 10 человек. если сеть не пускает напрямую, TURN-релей пересылает пакеты, которые сам расшифровать не может.
- **проверяется, а не обещается.** в каждой комнате есть код безопасности из пяти символов, выведенный из ключей всех участников. одинаковый у всех значит, что посередине никого нет, включая сервер.
- **все, что нужно для созвона.** камеры, демонстрация экрана до 1080p60 со звуком системы, чат с ответами, файлы до 100 МБ, шумоподавление на устройстве (RNNoise).
- **друзья без аккаунтов.** твоя личность — ключ на устройстве. сервер сводит анонимные токены, чтобы показать, кто в сети, и не знает, кто с кем дружит.
- **держит связь.** perfect negotiation, автоматический ICE restart, сторож для пиров, которые «подключены», но молчат, комнаты переживают перезапуск сервера.

## галерея

<p align="center">
  <img src="media/gallery_ru.webp" width="100%" alt="галерея: демонстрация экрана, комната на телефоне, две камеры, панель друзей">
</p>

## как это устроено

<p align="center">
  <img src="media/how-scheme_ru.webp" width="79.5%" alt="обычный звонок идет через сервер, звонок в void идет напрямую">
</p>

сервер занимается только сигналингом: передает пару килобайт служебных данных (SDP и ICE-кандидаты) от одного браузера другому и выходит из игры. комнаты живут в обычном `Map` в памяти: код и список тех, кто внутри.

медиа идет от пира к пиру, поэтому на сервере нечего записывать и некому отдавать. полная картина с математикой mesh, запасным путем через релей и честными ограничениями — в **[ARCHITECTURE.ru.md](ARCHITECTURE.ru.md)**.

## код безопасности

<img src="media/security-code_ru.webp" width="49.4%" align="left" alt="окно кода безопасности с пятью символами">

<br><br>
короткий код поверх отпечатков WebRTC легко подделать: тот, кто сидит посередине, за секунды подбирает сертификат под нужные пять символов.<br>
в void работает commit-reveal, та же идея, что в ZRTP: никто не может выбрать свой отпечаток, уже увидев чужие. сверяйте символы голосом, а не в чате.

<br clear="left">

## скачать

<p align="center">
  <a href="https://app.void-room.space"><img src="media/btn-web_ru.png" width="32.6%" alt="открыть в браузере"></a>
  <a href="https://github.com/jettsba/void/releases/latest/download/void_installer.exe"><img src="media/btn-windows_ru.png" width="32.6%" alt="скачать для windows"></a>
  <a href="https://github.com/jettsba/void/releases/latest/download/void.dmg"><img src="media/btn-macos_ru.png" width="32.6%" alt="скачать для macos"></a>
</p>

в приложении есть иконка в трее со статусом комнаты, глобальные хоткеи, ссылки `void://`, нативный захват звука для демонстрации без голосов собеседников и подписанные автообновления.

<details>
<summary>macos: первый запуск блокируется</summary>
<br>

приложение пока не нотаризовано apple. открой **системные настройки → конфиденциальность и безопасность**, пролистай вниз и нажми **все равно открыть**. это нужно один раз. или в терминале:

```bash
xattr -dr com.apple.quarantine /Applications/Void.app
```

</details>

## запустить у себя

```bash
git clone https://github.com/jettsba/void.git
cd void
npm ci
npm start          # http://localhost:3000
```

<p>
  <img src="media/stack_ru.png" width="100%" alt="стек: node.js 20, express, ws · vanilla js, WebRTC, Web Audio, RNNoise · tauri 2, rust · docker, caddy, coturn">
  <a href="ARCHITECTURE.ru.md#карта-кода"><img src="media/card-codemap_ru.png" width="100%" alt="карта кода"></a>
</p>

## еще

<p>
  <a href="https://habr.com/ru/articles/1056888/"><img src="media/card-article_ru.png" width="100%" alt="как я случайно создал голосовой чат, который невозможно прослушать, на хабре"></a>
  <a href="ARCHITECTURE.ru.md"><img src="media/card-architecture_ru.png" width="49.6%" alt="архитектура"></a>
  <a href="SECURITY.ru.md"><img src="media/card-security_ru.png" width="49.6%" alt="политика безопасности"></a>
  <a href="CONTRIBUTING.ru.md"><img src="media/card-contributing_ru.png" width="49.6%" alt="как помочь проекту"></a>
  <a href="https://github.com/jettsba/void/releases"><img src="media/card-releases_ru.png" width="49.6%" alt="релизы"></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/divider-footer-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="media/divider-footer-light.png">
    <img src="media/divider-footer-light.png" width="100%" alt="">
  </picture>
</p>

<p align="center">
  <a href="https://t.me/casheaterr"><img src="media/pill-crafted.png" width="260" alt="crafted by jettsba"></a>
  <a href="../LICENSE"><img src="media/pill-license.png" width="260" alt="AGPL-3.0 license"></a>
</p>
