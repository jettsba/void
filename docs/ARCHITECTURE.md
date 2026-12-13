<p>
  <a href="../README.md"><img src="media/pill-back_en.png" width="183" alt="back to readme"></a>
  <a href="ARCHITECTURE.ru.md"><img src="media/pill-lang-ru.png" width="124" alt="русский"></a>
</p>

# how void works

void is three small pieces: a signalling server that introduces browsers to each other, WebRTC connections that carry everything else, and an optional TURN relay for networks where a direct connection is impossible.

<p align="center">
  <img src="media/how-scheme_en.webp" width="79.5%" alt="a usual call goes through a server, a void call goes directly between people">
</p>

## the server only introduces people

the server's job is signalling. it takes a connection description (SDP) from one side, hands it to the other and forwards a handful of ICE candidates. that's a couple of kilobytes of text per pair, and then it's out of the loop. it never receives a byte of audio, video, chat or files.

there is no database. a room is an entry in a plain `Map` in the server's memory: a code and the list of who's inside. when the last person leaves, the entry is deleted and nothing remains. the server keeps only two small files on disk: aggregate usage counters, with no room codes, nicknames or IP addresses in them, and a list of hashed friend handles (see below).

## media goes peer to peer

<p align="center">
  <img src="media/how-mesh_en.webp" width="79.5%" alt="five people, ten direct connections">
</p>

**full mesh, everyone to everyone.** the server never mixes audio, so each participant connects to every other one: `N·(N−1)/2` connections. that's why a room holds at most **10 people**. going beyond that needs an SFU in the middle, and an SFU puts the media back on a server.

<p align="center">
  <img src="media/how-relay_en.webp" width="79.5%" alt="traffic through a TURN relay when a direct path fails">
</p>

**a relay only when the direct path fails.** behind symmetric NAT or carrier-grade NAT (common on mobile), roughly a third of pairs can't connect directly and fall back to a TURN relay (coturn). it forwards packets that are still encrypted. it sees both IP addresses and how long the session lasts, and only participants of a room get credentials for it.

audio, video and screen sharing are encrypted with DTLS-SRTP, with keys negotiated between the browsers. chat and files go over an RTCDataChannel inside the same DTLS session. the shortest path is also the lowest latency: the audio doesn't loop through a datacenter in another country.

## why the call can't be listened to from the outside

the server never has the conversation, so it can't leak it, store it or hand it over. the relay carries ciphertext only. the remaining attack is a man in the middle on signalling: the server, or someone who controls it, could swap fingerprints and sit between two people.

the **security code** closes that gap. each room shows five symbols derived from every participant's DTLS fingerprint. a naive hash over the fingerprints isn't enough: an attacker who announces their fingerprint last can grind a certificate until the short code matches, which takes seconds. so void uses commit-reveal, as in ZRTP. everyone first commits to a hash of their fingerprint and a fresh nonce, and reveals it only after all commitments are in. nobody can adjust their key after seeing the others. five distinct symbols out of 25 give about one chance in 6.4 million per attempt, and the code changes every time the set of participants does.

compare the code out loud. a code compared in the chat proves nothing, because the chat would pass through the same man in the middle.

## friends without accounts

<img src="media/friends-panel_en.webp" width="36.3%" align="left" alt="the friends panel: who is online and who is in a room">

there's no sign-up, so there's nothing to hold a friend list. each device generates an ECDH key pair. two friends derive a shared secret, and from it a daily token like `HMAC(secret, "online|role|date")`. both send their tokens to the server, which matches identical ones and tells each side the other is online. the server sees opaque tokens. it doesn't learn your keys or who is friends with whom. the one thing it stores is a hash of each `name#0198` handle bound to a hash of its key, so nobody can take over someone else's handle.

<br clear="left">

your own devices sync the list between themselves through the same tokens, encrypted with a key only they share.

## staying connected

real networks drop packets, change IPs and kill idle connections. void handles that with perfect negotiation, immediate ICE restart and a full peer rebuild if a restart isn't enough, a watchdog that watches inbound packet counters and catches peers that report `connected` while carrying nothing, and a grace period so a short signalling drop isn't treated as leaving. after a server restart, the clients that come back rebuild the room from their own state, and a closed room stays closed thanks to a signed ticket.

## honest limits

- **the endpoints.** "can't be listened to" is about the path between people. malware on a device can record audio before it is ever encrypted, and no P2P design helps with that.
- **the web client.** in the browser, the JavaScript comes from the same server you are checking. the security code still detects a swap on the network, but a fully malicious server could ship a client that lies. the desktop app ships its interface inside the signed binary and doesn't have this problem.
- **room size.** 10 people, because of the mesh.
- **the relay sees metadata.** IP addresses and session length, never content.

## code map

| path | what's there |
|---|---|
| `server.js`, `lib/` | express + ws: rooms, signalling, limits, TURN credentials, friends presence, stats |
| `public/webrtc.js` | peer connections, perfect negotiation, recovery, noise suppression, screen sharing |
| `public/chat.js` | data channel protocol, chunked file transfer |
| `public/js/` | the rest of the client, one module per concern: room, controls, camera, safety code, friends, desktop glue |
| `src-tauri/` | the desktop app: tray, hotkeys, deep links, updater, native screen-audio capture (WASAPI, Core Audio) |
| `installer/`, `uninstaller/` | the custom windows installer |
| `tests/` | unit tests (`npm test`, run in CI) and Playwright end-to-end calls |

configuration lives in `.env.example`, with a comment on every variable.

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
