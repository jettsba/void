<p>
  <a href="README.ru.md"><img src="media/pill-back_ru.png" width="183" alt="назад к readme"></a>
  <a href="../CONTRIBUTING.md"><img src="media/pill-lang-en.png" width="124" alt="english"></a>
</p>

# как помочь проекту

void делает один человек, но баг-репорты, идеи и pull request'ы приветствуются.

## баги

откройте [issue](https://github.com/jettsba/void/issues/new/choose): что делали, что ожидали и что произошло. звонки ломаются по-разному в разных сетях, поэтому укажите версию браузера или приложения, ОС и были ли вы на wi-fi, мобильном интернете или за VPN. версия написана внизу панели настроек.

уязвимости — через [политику безопасности](SECURITY.ru.md), не в публичные issue.

## запуск локально

```bash
npm ci
npm start            # http://localhost:3000
npm test             # unit-тесты, гоняются в CI перед каждым деплоем
npm run test:e2e     # end-to-end звонки в трех headless-вкладках chromium
```

чтобы проверить звонок, откройте два окна браузера (или обычное и приватное) и зайдите в одну комнату. все настройки сервера описаны в `.env.example`, а общее устройство и карта кода — в [ARCHITECTURE.ru.md](ARCHITECTURE.ru.md).

## pull request'ы

- для всего крупнее мелкого фикса сначала откройте issue, чтобы договориться о подходе.
- без усложнений: чистый JavaScript, без фреймворков, без сборки, без новых runtime-зависимостей без веской причины.
- ничего, что хранит разговоры, следит за пользователями или добавляет аккаунты. приватность здесь заложена в архитектуру, а не спрятана в настройках.
- каждая строка интерфейса — на английском и русском (`public/settings.js`).
- перед пушем запустите `npm test` и напишите, как проверяли изменение в настоящем звонке.

отправляя код, вы соглашаетесь, что он выходит под лицензией проекта [AGPL-3.0](../LICENSE).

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
