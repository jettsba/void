<div align="center">

<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/lockup-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/media/lockup-light.png">
    <img src="docs/media/lockup-light.png" width="177" alt="void">
  </picture>
</h1>

<p>voice rooms that leave no trace.<br>no accounts, no history, nothing stored on the server.</p>

<p>
  <a href="https://app.void-room.space"><img src="docs/media/pill-nav-web_en.png" width="192" alt="open in browser"></a>
  <a href="#download"><img src="docs/media/pill-nav-download_en.png" width="132" alt="download"></a>
  <a href="docs/ARCHITECTURE.md"><img src="docs/media/pill-nav-how_en.png" width="166" alt="how it works"></a>
  <a href="https://void-room.space/en"><img src="docs/media/pill-nav-site_en.png" width="124" alt="website"></a>
  <br>
  <a href="https://web.tribute.tg/d/WyY"><img src="docs/media/pill-support_en.png" width="243" alt="support the developer"></a>
  <a href="docs/README.ru.md"><img src="docs/media/pill-lang-ru.png" width="124" alt="русский"></a>
</p>

<img src="docs/media/room-chat_en.webp" width="100%" alt="a void room with five people and the chat open">

</div>

<br>

void is a voice chat for small groups. open a room, send the link, talk. voice, video, chat and files travel straight between your devices over WebRTC. the server only introduces you to each other and never sees a single packet of the call.

when the last person leaves, the room is gone. there is no database for it to stay in.

## highlights

- **nothing to sign up for.** pick a nickname, share a five-character code. works in any modern browser, with native apps for windows and macos.
- **direct and encrypted.** a full-mesh P2P call with DTLS-SRTP, up to 10 people. when a network blocks the direct path, a TURN relay forwards packets it can't decrypt.
- **verifiable, not promised.** every room shows a five-symbol security code derived from everyone's keys. if all of you see the same symbols, nobody is in the middle, the server included.
- **everything a call needs.** cameras, screen sharing up to 1080p60 with system audio, chat with replies, files up to 100 MB, on-device noise suppression (RNNoise).
- **friends without accounts.** your identity is a key on your device. the server matches anonymous tokens to show who's online and never learns who is friends with whom.
- **built to stay up.** perfect negotiation, automatic ICE restarts, a watchdog for peers that look connected but carry no audio, rooms that survive a server restart.

## gallery

<p align="center">
  <img src="docs/media/gallery_en.webp" width="100%" alt="gallery: screen sharing, a room on a phone, two cameras, the friends panel">
</p>

## how it works

<p align="center">
  <img src="docs/media/how-scheme_en.webp" width="79.5%" alt="a usual call goes through a server, a void call goes directly between people">
</p>

the server does signalling only: it passes a couple of kilobytes of connection setup (SDP and ICE candidates) from one browser to the other and steps aside. rooms live in a plain `Map` in memory, a code and a list of who's inside.

media goes peer to peer, so there's nothing on the server to record or hand over. the full picture, with the mesh math, the relay fallback and the honest limits, is in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## security code

<img src="docs/media/security-code_en.webp" width="49.4%" align="left" alt="the security code dialog with five symbols">

<br><br><br>
a short code over WebRTC fingerprints is easy to fake: whoever sits in the middle picks a certificate that collides with five symbols in seconds.<br>
void uses commit-reveal, the same idea as ZRTP, so nobody can choose their fingerprint after seeing the others. compare the symbols out loud, not in the chat.

<br clear="left">

## download

<p align="center">
  <a href="https://app.void-room.space"><img src="docs/media/btn-web_en.png" width="32.6%" alt="open in browser"></a>
  <a href="https://github.com/jettsba/void/releases/latest/download/void_installer.exe"><img src="docs/media/btn-windows_en.png" width="32.6%" alt="download for windows"></a>
  <a href="https://github.com/jettsba/void/releases/latest/download/void.dmg"><img src="docs/media/btn-macos_en.png" width="32.6%" alt="download for macos"></a>
</p>

the desktop app adds a tray icon with live room status, global hotkeys, `void://` links, a native screen-audio capture that leaves out other people's voices, and signed auto-updates.

<details>
<summary>macos: the first launch is blocked</summary>
<br>

the app isn't notarized by apple yet. open **system settings → privacy & security**, scroll down and click **open anyway**. you only do this once. or run:

```bash
xattr -dr com.apple.quarantine /Applications/Void.app
```

</details>

## run it yourself

```bash
git clone https://github.com/jettsba/void.git
cd void
npm ci
npm start          # http://localhost:3000
```

<p>
  <img src="docs/media/stack_en.png" width="100%" alt="stack: node.js 20, express, ws · vanilla js, WebRTC, Web Audio, RNNoise · tauri 2, rust · docker, caddy, coturn">
  <a href="docs/ARCHITECTURE.md#code-map"><img src="docs/media/card-codemap_en.png" width="100%" alt="code map"></a>
</p>

## more

<p>
  <a href="https://habr.com/ru/articles/1056888/"><img src="docs/media/card-article_en.png" width="100%" alt="how i accidentally built a voice chat that can't be wiretapped, on habr (in russian)"></a>
  <a href="docs/ARCHITECTURE.md"><img src="docs/media/card-architecture_en.png" width="49.6%" alt="architecture"></a>
  <a href="SECURITY.md"><img src="docs/media/card-security_en.png" width="49.6%" alt="security policy"></a>
  <a href="CONTRIBUTING.md"><img src="docs/media/card-contributing_en.png" width="49.6%" alt="contributing"></a>
  <a href="https://github.com/jettsba/void/releases"><img src="docs/media/card-releases_en.png" width="49.6%" alt="releases"></a>
</p>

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
