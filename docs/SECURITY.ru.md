<p>
  <a href="README.ru.md"><img src="media/pill-back_ru.png" width="183" alt="назад к readme"></a>
  <a href="../SECURITY.md"><img src="media/pill-lang-en.png" width="124" alt="english"></a>
</p>

# политика безопасности

void построен вокруг одного обещания: у сервера никогда нет вашего разговора. если нашли способ это сломать или что-то еще, что ставит пользователей под угрозу, пожалуйста, сначала напишите мне приватно.

## как сообщить об уязвимости

- **лучше всего:** [приватный репорт на GitHub](https://github.com/jettsba/void/security/advisories/new)
- **или:** личное сообщение, контакты на [jettsba.dev](https://jettsba.dev)

не открывайте публичный issue для уязвимости. опишите, что нашли, как воспроизвести и что получает атакующий. короткий proof of concept очень помогает.

отвечу за несколько дней. после исправления и релиза с радостью укажу вас в списке изменений, если не хотите остаться анонимом.

## что входит в рамки

входит:

- сервер сигналинга (`server.js`, `lib/`) и продакшен на `void-room.space`, `app.void-room.space`
- веб-клиент (`public/`) и desktop-приложение для windows и macos (`src-tauri/`, `installer/`, `uninstaller/`)
- все, что позволяет подслушать, зайти или сорвать звонок, куда вас не звали, выдать себя за участника, обойти код безопасности, деанонимизировать пользователей или злоупотребить TURN-релеем

не входит:

- объемный DoS и подкрутка лимитов без конкретного импакта
- атаки, которым нужно скомпрометированное устройство или вредоносное расширение браузера
- ограничения, которые уже описаны в [ARCHITECTURE.ru.md](ARCHITECTURE.ru.md#честные-ограничения)

проверяйте на своих комнатах или локальном инстансе (`npm start`), а не на чужих звонках.

## прошлые аудиты

версия 1.7.0 закрыла 24 находки автоматизированного аудита безопасности продакшена: сессионные токены, подписанные билеты для закрытых комнат, доступ к TURN только для участников, подтверждение перед входом по ссылке и усиление desktop-приложения. подробности — в [списке изменений](https://github.com/jettsba/void/releases).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/divider-footer-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="media/divider-footer-light.png">
    <img src="media/divider-footer-light.png" width="100%" alt="">
  </picture>
</p>

<p align="center">
  <a href="https://jettsba.dev"><img src="media/pill-crafted.png" width="260" alt="crafted by jettsba"></a>
  <a href="../LICENSE"><img src="media/pill-license.png" width="260" alt="AGPL-3.0 license"></a>
</p>
