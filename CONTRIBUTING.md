<p>
  <a href="README.md"><img src="docs/media/pill-back_en.png" width="183" alt="back to readme"></a>
  <a href="docs/CONTRIBUTING.ru.md"><img src="docs/media/pill-lang-ru.png" width="124" alt="русский"></a>
</p>

# contributing

void is a solo project, but bug reports, ideas and pull requests are welcome.

## reporting bugs

open an [issue](https://github.com/jettsba/void/issues/new/choose) with what you did, what you expected and what happened. calls break in network-specific ways, so mention your browser or app version, your OS, and whether you were on wi-fi, mobile data or a VPN. the version is at the bottom of the settings panel.

security problems go through [SECURITY.md](SECURITY.md), not public issues.

## running locally

```bash
npm ci
npm start            # http://localhost:3000
npm test             # unit tests, also run in CI before every deploy
npm run test:e2e     # end-to-end calls in three headless chromium tabs
```

to test a call, open two browser windows (or a normal and a private one) and join the same room. every server setting is described in `.env.example`, and the overall design and code map are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## pull requests

- open an issue first for anything bigger than a small fix, so we can agree on the approach.
- keep it plain: vanilla JavaScript, no frameworks, no build step, no new runtime dependencies without a strong reason.
- nothing that stores conversations, tracks users or adds accounts. privacy here is architectural, not a setting.
- every user-facing string goes in both english and russian (`public/settings.js`).
- run `npm test` before pushing, and describe how you tested the change in a real call.

by contributing, you agree that your code is released under the project's [AGPL-3.0](LICENSE) license.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/divider-footer-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/media/divider-footer-light.png">
    <img src="docs/media/divider-footer-light.png" width="100%" alt="">
  </picture>
</p>

<p align="center">
  <a href="https://t.me/casheaterr"><img src="docs/media/pill-crafted.png" width="260" alt="crafted by jettsba"></a>
  <a href="LICENSE"><img src="docs/media/pill-license.png" width="260" alt="AGPL-3.0 license"></a>
</p>
