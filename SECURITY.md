<p>
  <a href="README.md"><img src="docs/media/pill-back_en.png" width="183" alt="back to readme"></a>
  <a href="docs/SECURITY.ru.md"><img src="docs/media/pill-lang-ru.png" width="124" alt="русский"></a>
</p>

# security policy

void is built around one promise: the server never has your conversation. if you find a way to break that, or anything else that puts users at risk, please tell me privately first.

## reporting a vulnerability

- **preferred:** [report it privately on GitHub](https://github.com/jettsba/void/security/advisories/new)
- **or:** a direct message, contacts are on [jettsba.dev](https://jettsba.dev)

please don't open a public issue for a vulnerability. include what you found, how to reproduce it, and what an attacker gains. a short proof of concept helps a lot.

you'll get a reply within a few days. once it's fixed and released, i'm happy to credit you in the changelog, unless you'd rather stay anonymous.

## scope

in scope:

- the signalling server (`server.js`, `lib/`) and the production deployment at `void-room.space`, `app.void-room.space`
- the web client (`public/`) and the desktop app for windows and macos (`src-tauri/`, `installer/`, `uninstaller/`)
- anything that lets someone listen to, join or disrupt a call they weren't invited to, impersonate a participant, defeat the security code, deanonymize users or abuse the TURN relay

out of scope:

- volumetric denial of service and rate-limit tuning without a concrete impact
- attacks that need a compromised device or a malicious browser extension
- the limits already documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#honest-limits)

please test against your own rooms or a local instance (`npm start`), not other people's calls.

## past audits

version 1.7.0 closed 24 findings from an automated security review of the production service: session tokens, signed tickets for closed rooms, TURN access limited to participants, confirmation before joining by link, and desktop hardening. see the [changelog](https://github.com/jettsba/void/releases) for details.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/divider-footer-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/media/divider-footer-light.png">
    <img src="docs/media/divider-footer-light.png" width="100%" alt="">
  </picture>
</p>

<p align="center">
  <a href="https://jettsba.dev"><img src="docs/media/pill-crafted.png" width="260" alt="crafted by jettsba"></a>
  <a href="LICENSE"><img src="docs/media/pill-license.png" width="260" alt="AGPL-3.0 license"></a>
</p>
